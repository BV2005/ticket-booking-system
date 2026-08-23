# Data Model

## Entity-Relationship Overview

```
users ──< venues (created_by)
users ──< events (organiser_id)

venues ──< seat_categories
venues ──< venue_seats >── seat_categories

events >── venues
events ──< event_category_pricing >── seat_categories
events ──< show_seats >── venue_seats, seat_categories   (materialized per-show seat map)

show_seats ──< seat_holds >── users (customer)
show_seats ──< booking_seats >── bookings >── users (customer), events

events ──< waitlist_entries >── seat_categories, users (customer)
waitlist_entries ──< seat_holds (waitlist_entry_id, nullable — a match reuses the hold system)
```

## Tables

### users
| column | type | notes |
|---|---|---|
| id | UUID PK | |
| name | varchar | |
| email | varchar unique | |
| password_hash | varchar | bcrypt |
| role | enum('customer','organiser','admin') | |
| created_at | timestamptz | |

### venues
Admin-owned. `created_by → users.id`.

### seat_categories
Per-venue category labels (Premium, Standard, ...). Unique per `(venue_id, name)`.

### venue_seats
The **physical** seat layout of a venue — independent of any specific show. `(venue_id, row_label, seat_number)` unique. Each seat has one category.

### events
An organiser's listing: title, type (movie/concert), venue, date, time. `organiser_id → users.id`.

### event_category_pricing
Per-event, per-category price. `(event_id, category_id)` unique.

### show_seats  — *the live seat map*
One row per `venue_seat` **per event**, created at event-creation time by copying the venue layout. This is the table the frontend actually reads/writes for seat status.

| column | type | notes |
|---|---|---|
| id | UUID PK | referenced by holds, booking_seats, waitlist offers |
| event_id | FK → events | |
| venue_seat_id | FK → venue_seats | which physical seat |
| category_id | FK → seat_categories | denormalized for fast filtering |
| status | enum('available','held','booked') | the field everything fights over |
| version | int | optimistic-concurrency counter, bumped on every status UPDATE via trigger |

Unique on `(event_id, venue_seat_id)` — a physical seat appears once per show.

### seat_holds
Temporary claim on a `show_seat`, source of truth for "who is holding this seat and until when."
A hold born from a waitlist match (rather than ordinary browsing) is tagged with
`waitlist_entry_id` and uses `OFFER_TTL_SECONDS` instead of `HOLD_TTL_SECONDS` — otherwise it's
an identical row, going through the identical expiry/release code path.

| column | type | notes |
|---|---|---|
| id | UUID PK | |
| show_seat_id | FK → show_seats | |
| customer_id | FK → users | |
| expires_at | timestamptz | |
| released | boolean | false while active |
| waitlist_entry_id | FK → waitlist_entries, nullable | set only if this hold came from a waitlist match |
| created_at | timestamptz | |

**Partial unique index** on `show_seat_id WHERE released = false` — guarantees at most one active hold per seat at the DB level, independent of the app-level Redis lock. This is the real concurrency guard; Redis is an optimization on top.

### bookings / booking_seats
`bookings`: one row per checkout (reference code, customer, event, status, total, QR URL).
`booking_seats`: line items — which `show_seat`s and at what price. Unique on `show_seat_id` so a seat can't be double-booked at the row level either.

### waitlist_entries
Queue per `(event_id, category_id)`. `seats_requested` (1-10) is how many seats this entry needs — matching is best-fit against however many are currently available, not an exact-count match. `queue_position` is a `BIGSERIAL`, giving strict FIFO ordering regardless of `created_at` clock precision; it's re-stamped with a fresh value whenever an entry is requeued (declined/expired match), sending it to the back of the line rather than dropping it. `status` moves `waiting → offered`, then either `→ converted` (booked), back `→ waiting` (declined/one seat swapped out, requeued), or `→ expired`/`→ cancelled`. There's no `offered_show_seat_id`/`offer_expires_at` on this table — a match is represented purely by `seat_holds` rows pointing back via `waitlist_entry_id` (see above), reusing the ordinary hold/expiry machinery instead of a parallel one.

## Key constraints that do the real work

1. `uniq_active_hold_per_seat` (partial unique index) — prevents two simultaneous holds on one seat.
2. `booking_seats.show_seat_id` unique — prevents one seat landing in two bookings.
3. `show_seats.version` + trigger — supports optimistic-locking reads on the frontend/API if needed (detect stale seat-map data on the client).
4. `uniq_active_waitlist_entry` (partial unique index on `(event_id, category_id, customer_id)` `WHERE status IN ('waiting','offered')`) — only one *active* waitlist slot per customer per category at a time; a customer can rejoin after a past entry of theirs cancelled/expired/converted.
