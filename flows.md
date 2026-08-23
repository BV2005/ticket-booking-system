# Core Flows: Seat Hold, Concurrency, Waitlist

## 1. Seat Hold (with TTL)

**Trigger:** customer selects a seat on the map.

```
1. API receives POST /bookings/hold { showSeatId }
2. Acquire Redis lock:  SET hold:{showSeatId} {customerId} NX EX <TTL_SECONDS>
     - NX fails → seat already held by someone else → 409 Conflict, no DB write
     - NX succeeds → proceed
3. Postgres transaction:
     a. SELECT status FROM show_seats WHERE id = showSeatId FOR UPDATE
     b. if status != 'available' → ROLLBACK, release Redis key → 409 Conflict
        (handles the case where seat was booked directly, bypassing a hold — e.g. admin action)
     c. UPDATE show_seats SET status = 'held' WHERE id = showSeatId
     d. INSERT INTO seat_holds (show_seat_id, customer_id, expires_at) 
        VALUES (showSeatId, customerId, now() + TTL)
        -- protected additionally by uniq_active_hold_per_seat partial index
     e. COMMIT
4. Broadcast via WebSocket: event:{eventId} → { showSeatId, status: 'held' }
5. Return holdId + expiresAt to client (client starts a visible countdown)
```

**Release (checkout abandonment or explicit cancel):**
```
1. Redis key expires naturally (TTL) OR client calls DELETE /bookings/hold/:holdId
2. Worker's expiry sweep (see §3) or the explicit-release handler:
     a. UPDATE seat_holds SET released = true WHERE id = holdId AND released = false
     b. UPDATE show_seats SET status = 'available' WHERE id = showSeatId AND status = 'held'
     c. DEL hold:{showSeatId} in Redis (idempotent if already expired)
3. Broadcast: event:{eventId} → { showSeatId, status: 'available' }
```

## 2. Concurrency Protection (two customers, same seat, same instant)

Two layers, deliberately redundant:

**Layer 1 — Redis `SET NX`:** the fast-path race resolver. Only one of two simultaneous requests can `SET ... NX` successfully; the loser gets an immediate 409 without touching Postgres. Handles the common case cheaply under load.

**Layer 2 — Postgres `SELECT ... FOR UPDATE` + partial unique index:** the durable guarantee. Even if Redis were skipped, unavailable, or a race occurred between the Redis check and the Postgres write, the `SELECT ... FOR UPDATE` row lock serializes concurrent transactions on the same `show_seat` row, and `uniq_active_hold_per_seat` rejects a second active hold insert outright (transaction fails, caller gets 409).

This means correctness does **not** depend on Redis being perfectly consistent — Redis is a performance/UX optimization (fast rejection, TTL-based expiry), Postgres is the actual source of truth and final arbiter.

Same pattern applies at booking confirmation time — re-validate the hold belongs to the requesting customer and hasn't expired, inside a transaction, before flipping `show_seats.status` to `'booked'`.

## 3. Expiry Sweep (belt-and-braces for hold TTL)

Redis TTL expiry is passive — nothing "happens" in Postgres automatically when a Redis key dies. Two complementary mechanisms:

- **Redis keyspace notifications** (`notify-keyspace-events Ex`): subscribe to expiry events, on `hold:{showSeatId}` expiring, enqueue a BullMQ job to release that seat immediately.
- **Backup sweep job** (runs every ~30s in the worker): `SELECT * FROM seat_holds WHERE released = false AND expires_at < now()` → release each. Catches anything the notification path missed (e.g. Redis restart, missed pub/sub message). Idempotent by design (`WHERE released = false`).

## 4. Waitlist Auto-Assignment Flow

**Join:** customer calls `POST /waitlist { eventId, categoryId, seatsRequested }` (1-10, default
1). Allowed any time the category exists — not only once it's fully sold out, since a customer
may want more seats together than are currently free — rejected only if `seatsRequested` exceeds
the category's total seat count or the event has already started. Row inserted with
`status = 'waiting'`, `queue_position` auto-increments (FIFO); a `try-assign-waitlist` job is
also enqueued immediately in case enough seats are already free to match right away.

**Trigger — whenever a category's available-seat pool may have changed** (a booking
cancellation, a declined/expired match, or any single released hold):
```
1. The triggering action commits (seats flip to 'available' in the same transaction).
2. Enqueue a "try-assign-waitlist" job for that (eventId, categoryId) — one job covers the
   whole category, not one job per seat, since a single trigger can free several seats at once.
3. Worker runs a best-fit loop, repeating until it stops matching:
     a. SELECT up to 10 available show_seats for this event+category FOR UPDATE SKIP LOCKED
     b. if none available → stop
     c. SELECT the earliest-queued 'waiting' entry whose seats_requested <= how many are
        available right now (best fit, not an exact-count match) FOR UPDATE SKIP LOCKED
     d. if none fits → stop (e.g. the next entry in line wants more than is currently free)
     e. if found → transaction:
          - UPDATE waitlist_entries SET status='offered' WHERE id=? AND status='waiting'
          - UPDATE show_seats SET status='held' for exactly seats_requested of the available seats
          - INSERT INTO seat_holds (..., waitlist_entry_id) for each of those seats,
            expires_at = now() + OFFER_TTL   -- ordinary seat_holds rows, not a separate table
     f. mirror each seat's hold in Redis (SET hold:{showSeatId} ... EX OFFER_TTL), broadcast
        seat:update + waitlist:update, enqueue a "send-waitlist-offer" email job
     g. loop back to (a) — more seats may still be free for the next entry in line
```

`FOR UPDATE SKIP LOCKED` on both the seat rows and the waitlist row prevents two concurrent
triggers (e.g. two cancellations landing at once) from double-assigning the same seats or the
same entry.

**A match is just a hold — confirming it is the ordinary flow:**
```
POST /bookings/confirm { holdIds }
  → same transaction as any purchase; these holds happen to carry waitlist_entry_id
  → waitlist_entries.status = 'converted' for any entries whose holds are all in this booking
```
There is no separate "offer" record or accept endpoint — the match *is* a `seat_holds` row, so
it shows up in "Your reservation" with a live countdown like anything else, and is confirmed the
same way.

**Declining, or one seat of a multi-seat match lapsing/being released:**
```
DELETE /bookings/hold/:holdId  (explicit decline / manual swap)
  OR the hold's TTL expires (same Redis-notification + 30s-sweep mechanism as ordinary holds)
  → that one seat_hold is released, show_seats reverts to 'available'
  → check: does this waitlist entry still have any other released=false holds?
      - yes → entry stays 'offered' as-is; nothing else happens. This is what lets a customer
        swap out one seat of a multi-seat match for one they pick themselves, without losing
        the rest of the match or their place in line.
      - no (this was the last seat from the match) → waitlist_entries.status='waiting' again,
        queue_position re-stamped with a fresh value (sent to the BACK of the FIFO line, not
        dropped) — except once the event has already started, when it's marked 'expired'
        outright instead, since there's no future match worth requeuing for.
  → re-run try-assign-waitlist for that (eventId, categoryId), excluding the just-requeued
    entry from this one triggering run — so a customer who releases a seat isn't immediately
    handed the very same seat back before they get a chance to pick something else. The
    exclusion only applies to this one triggering release; the entry is fully eligible for any
    later match.
```

This all funnels through one `releaseHold` function and one `tryAssignWaitlist` job regardless
of *why* a seat came free — ordinary hold expiry, booking cancellation, a declined match, or a
manual per-seat swap all converge on the same code path, so the queue drains itself without a
bespoke retry mechanism.
