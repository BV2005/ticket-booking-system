# System Design Write-Up

## Seat Hold & TTL Mechanism

Each seat, for a given show, is represented by a row in `show_seats` with a status of
`available`, `held`, or `booked`. When a customer selects a seat, the API attempts a Redis
`SET hold:{showSeatId} {customerId} NX EX <ttl>`. The `NX` flag makes this atomic: if the key
already exists, the command fails and the request is rejected immediately with no database
write — this is the fast path for the common case of two people clicking the same seat.

On success, the API opens a Postgres transaction, re-checks the seat's status with
`SELECT ... FOR UPDATE`, flips it to `held`, and inserts a row into `seat_holds` with an
`expires_at` timestamp. The insert is protected by a partial unique index on
`show_seat_id WHERE released = false`, so even if two requests somehow got past the Redis
check, only one hold row can exist per seat at the database level. Postgres, not Redis, is
the durable source of truth; Redis exists purely to make the common case fast and to provide
native key expiry.

Expiry itself is handled two ways for reliability: Redis keyspace notifications fire an event
when a `hold:*` key dies, which enqueues a release job immediately; and a backup sweep job runs
every ~30 seconds, scanning for `seat_holds` rows with `released = false` and
`expires_at < now()`, releasing anything the notification path missed (e.g. after a Redis
restart). Both release the seat back to `available` and broadcast the change over WebSocket, so
every client viewing that show's seat map updates without a refresh.

## Concurrency Prevention

Concurrency correctness is deliberately layered rather than relying on a single mechanism.
Redis's `SET NX` handles the vast majority of simultaneous-click races cheaply and rejects the
loser before any database work happens. Underneath that, Postgres provides two independent
guarantees: the `SELECT ... FOR UPDATE` row lock during hold creation serializes any concurrent
transactions touching the same seat, and the partial unique index makes a second active hold
impossible to insert even under a race. The same pattern repeats at booking confirmation — the
hold's ownership and expiry are re-validated inside a transaction immediately before the seat
is flipped to `booked`, and `booking_seats.show_seat_id` is unique, so a seat cannot end up in
two confirmed bookings regardless of timing. The practical effect is that correctness never
depends on Redis behaving perfectly; Redis is a latency optimization, and Postgres is the final
arbiter.

## Waitlist Auto-Assignment Flow

Customers join a waitlist per `(event, seat category)`, not per specific seat, since specific
seats aren't known to be free yet, and they specify how many seats they need (`seats_requested`,
1-10) rather than always queuing for exactly one. Joining is allowed at any time a category
exists — not only once it's fully sold out — since a customer may want more seats together (say,
a family wanting adjoining seats) than are currently free; a request is only turned away if it
asks for more seats than the category has in total. Entries carry a `queue_position` from a
`BIGSERIAL`, giving strict FIFO ordering that isn't vulnerable to clock-precision ties; declining
or losing a match re-stamps `queue_position` with a fresh value, sending the entry to the *back*
of the line rather than dropping it.

Whenever a category's available-seat pool may have changed — a cancellation, a declined or
expired match, or a single released hold — an assignment job (`tryAssignWaitlist`) runs a
best-fit loop against the *currently available* seats in that category: it repeatedly looks up
the earliest-queued `waiting` entry whose `seats_requested` is less than or equal to however many
seats are free right now (not only an exact match, so a bigger release than one party needs still
gets used), reserves that many for them, and keeps going against what's left until either the
pool is exhausted or the next entry in line wants more than remains. `SELECT ... FOR UPDATE SKIP
LOCKED` on both the seat rows and the waitlist row prevents two concurrent triggers (e.g. two
cancellations at once) from double-assigning the same seats or the same entry.

A match does **not** create a separate "offer" record — it's just an ordinary `seat_holds` row
(or several, for a multi-seat request), each tagged with `waitlist_entry_id` and given
`OFFER_TTL_SECONDS` instead of the browsing `HOLD_TTL_SECONDS`. That means a match shows up
exactly like any other held seat, in the customer's "Your reservation" view with a live countdown,
confirmed through the ordinary `/bookings/confirm` endpoint — no special acceptance endpoint or
link exists. The entry's `status` moves to `offered` while those holds are live.

## Releasing a Waitlist Match: Per-Seat, Not All-or-Nothing

A customer can release any one seat from a multi-seat match independently — to swap it for a
seat they pick themselves — without losing the rest of the match or their place in line: the
waitlist entry only moves back to `waiting` (and gets requeued to the end of the FIFO line) once
the *last* remaining held seat from that match is released. Until then it stays `offered` with
whatever seats are still held. (The one exception is once the show has already started, when a
still-outstanding entry is simply expired outright — see below — since there's no future match
worth requeuing for.)

Whichever seat was just released still funnels through the same `tryAssignWaitlist` job — so it
can be picked up by someone else in the queue — but that one triggering release excludes its own
just-requeued entry from the immediate re-match, so a customer who releases a seat isn't
instantly handed the very same seat back before they get a chance to pick something else. That
exclusion only applies to this one triggering release; the entry is fully eligible for any future
match after that.

Both a genuine decline/timeout and this per-seat release path go through the same `releaseHold`
function — the difference is purely how many holds are released, not a separate code path — so
expiry (Redis keyspace notification + a 30s backup sweep, same mechanism as ordinary holds),
manual "leave waitlist," and manual per-seat swaps all converge on identical, well-tested
requeue logic. The one case that behaves differently is an event that has already started: a
still-`offered` entry there is expired outright (not requeued), since there is no future match
worth waiting for.
