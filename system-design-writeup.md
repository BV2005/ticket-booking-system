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
seats aren't known to be free yet. Entries carry a `queue_position` from a `BIGSERIAL`, giving
strict FIFO ordering that isn't vulnerable to clock-precision ties.

When a booking is cancelled, the cancellation transaction flips the freed seats back to
`available` and, after committing, enqueues an assignment job per freed seat. The worker
processing that job selects the oldest `waiting` entry for the matching event and category using
`SELECT ... FOR UPDATE SKIP LOCKED`, which prevents two cancellations processed at the same
moment from both grabbing the same waitlist entry. If a match is found, the seat is moved to
`held` (reusing the same status the browsing UI already understands), the waitlist entry is
marked `offered` with an `offer_expires_at`, and an email is sent with a time-limited
acceptance link. If no one is waiting, the seat simply becomes visible as `available` to normal
browsing.

## Time-Limited Offer Handling

An accepted offer runs through the same booking-confirmation transaction as a normal purchase,
just seeded with the already-held `show_seat_id` — no special-cased booking path is needed. An
unaccepted offer expires through the identical mechanism used for ordinary seat holds: a Redis
TTL key mirrors `offer_expires_at`, keyspace notifications and a backup sweep both watch for
expiry, and on expiry the entry is marked `expired`, the seat reverts to `available`, and the
exact same assignment job that produced the original offer is re-enqueued for that seat. This
means the queue drains itself recursively — each decline or timeout automatically triggers an
offer to the next person in line — without a bespoke retry loop, since expiry and cancellation
both funnel through the one `tryAssignWaitlist` job.

*(≈640 words)*
