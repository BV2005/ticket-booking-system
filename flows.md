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

**Join:** customer calls `POST /waitlist` for an event+category when no seats are available. Row inserted with `status = 'waiting'`, `queue_position` auto-increments (FIFO).

**Trigger — on booking cancellation:**
```
1. Booking cancellation flips show_seats.status → 'available' for the freed seats
   (inside the same transaction as booking_seats/bookings status update)
2. AFTER the cancellation transaction commits, enqueue a job per freed seat:
   "tryAssignWaitlist(showSeatId, categoryId, eventId)"
3. Worker picks up job:
     a. SELECT next waitlist_entries WHERE event_id=?, category_id=?, status='waiting'
        ORDER BY queue_position ASC LIMIT 1 FOR UPDATE SKIP LOCKED
     b. if none → seat just stays 'available' for normal browsing
     c. if found → transaction:
          - UPDATE show_seats SET status = 'held' WHERE id = showSeatId AND status = 'available'
          - UPDATE waitlist_entries SET status='offered', offered_show_seat_id=showSeatId,
                offer_expires_at = now() + OFFER_TTL
          - set Redis key offer:{waitlistEntryId} with EX OFFER_TTL (mirrors expiry, same
            pattern as seat holds)
     d. send email: time-limited link  /waitlist/offer/:waitlistEntryId/accept
```

`FOR UPDATE SKIP LOCKED` avoids two concurrent sweep jobs (e.g. two cancellations at once) both grabbing the same waitlist entry.

**Customer accepts within TTL:**
```
POST /waitlist/offer/:id/accept
  → validate status == 'offered' and offer_expires_at > now()
  → run normal booking-confirmation transaction using offered_show_seat_id
  → waitlist_entries.status = 'converted'
```

**Offer expires unaccepted:**
```
Same expiry-sweep pattern as seat holds:
  → waitlist_entries.status = 'expired'
  → show_seats.status back to 'available'
  → immediately re-run tryAssignWaitlist for the same seat/category
    (offers to the next person in line)
```

This chains naturally — every expiry or decline just re-triggers the same assignment job, so the queue drains itself without a separate "retry" mechanism.
