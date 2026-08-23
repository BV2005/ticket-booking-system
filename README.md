# Ticket Booking System

This repository implements the supplied ticket-booking architecture: Express/TypeScript with raw PostgreSQL queries, Redis hold/offer TTLs, BullMQ jobs, Socket.io seat updates, and a React/Vite/Tailwind client.

## Prerequisites

- Node.js 20+
- PostgreSQL 14+
- Redis 6+
- An SMTP server (MailHog is convenient for development)

## Setup

1. Create a database named `ticket_booking`.
2. Copy `.env.example` to `.env` and fill in the database, Redis, JWT and SMTP settings.
3. Install dependencies from the repository root. With a normal Node.js installation:

   ```bash
   npm install
   ```

   If `npm` is not available, install Node.js LTS (which includes npm), or use pnpm:

   ```bash
   corepack enable
   pnpm install
   ```

4. Apply the initial schema:

   ```bash
   npm run migrate
   ```

5. Start the API and Vite frontend:

   ```bash
   npm run dev
   ```

6. In a second terminal, start the BullMQ worker:

   ```bash
   npm run worker
   ```

The API is available at `http://localhost:3000/api`, Socket.io shares port 3000, and the frontend runs at `http://localhost:5173`.

To create the first admin account (admin accounts cannot self-register), run:

```bash
npm run create-admin --workspace backend -- --name "Admin Name" --email admin@example.com --password "at-least-8-chars"
```

## Database schema

The DDL lives in [`backend/src/db/migrations`](backend/src/db/migrations), applied in order by `npm run migrate`. Summary of the schema:

| Table | Purpose |
| --- | --- |
| `users` | Customers, organisers, and admins; one `role` enum column drives authorization. |
| `venues` | Physical venues, created by an admin. |
| `seat_categories` | Named pricing/seating tiers per venue (Premium, Standard, ...). |
| `venue_seats` | The physical seat layout of a venue (row, seat number, category) — venue-level, reused across every event held there. |
| `events` | A movie or concert listing: venue, type, date/time, organiser. |
| `event_category_pricing` | Per-event, per-category ticket price. |
| `show_seats` | The **live seat map** for one event — one row per physical seat per event, with `status` (`available` / `held` / `booked`) and a `version` counter bumped on every status change. This is the table the frontend renders and the table all concurrency control revolves around. |
| `seat_holds` | Durable record of an active/expired hold: which seat, which customer, when it expires. A partial unique index allows only one *active* (`released = false`) hold per seat. |
| `bookings` / `booking_seats` | A confirmed (or cancelled) purchase and the seats it covers, with the price paid per seat and the QR code data URL. |
| `waitlist_entries` | One row per customer per `(event, category)` they're waiting on: how many seats they want (`seats_requested`), FIFO ordering via a `BIGSERIAL queue_position`, and status. A match is recorded as ordinary `seat_holds` rows linked back via `seat_holds.waitlist_entry_id`, not a separate offer mechanism. |

Entity relationships, top to bottom: `venues → seat_categories/venue_seats → events → event_category_pricing/show_seats → seat_holds/bookings/booking_seats`, with `waitlist_entries` hanging off `events` + `seat_categories`.

## API reference

All routes are prefixed with `/api` and (except `/auth/*` and `GET /health`) require `Authorization: Bearer <token>`. Role restrictions are noted where they apply.

| Method & path | Role | Description |
| --- | --- | --- |
| `POST /auth/register` | — | Register as `customer` or `organiser` (admin accounts are created via the `create-admin` script, not self-registration). |
| `POST /auth/login` | — | Log in, returns `{ user, token }`. |
| `POST /venues` | admin | Create a venue with its seat categories and physical seat layout. |
| `GET /venues` | any | List venues. |
| `GET /venues/:id/layout` | any | Physical seat layout of a venue. |
| `POST /events` | organiser | Create a movie/concert listing with venue, date, time, and a price for every seat category; materializes one `show_seats` row per physical seat. |
| `GET /events` | any | List events, filterable by `?type=`, `?date=`, `?search=`. |
| `GET /events/:id` | any | Event detail plus per-category pricing. |
| `GET /events/:id/summary` | organiser (own event) | Confirmed booking count and revenue for one event. |
| `GET /seats/event/:eventId` | any | Live seat map: every seat's row/number, category, price, and status. |
| `GET /seats/event/:eventId/availability` | any | Available seat count per category (used to detect sold-out categories). |
| `POST /bookings/hold` | customer | Place a TTL'd hold on one seat: `{ showSeatId }` → `{ holdId, expiresAt }`. |
| `DELETE /bookings/hold/:holdId` | customer | Release your own hold early (checkout abandonment / seat swap). |
| `POST /bookings/confirm` | customer | Confirm one or more active holds into a single booking: `{ holdIds: string[] }`. Generates the booking reference and queues the QR/email job. |
| `GET /bookings/me` | customer | Booking history with seats. |
| `POST /bookings/:id/cancel` | customer | Cancel a confirmed booking; frees the seats and triggers waitlist auto-assignment for each one. |
| `POST /waitlist` | customer | Join the waitlist for `{ eventId, categoryId, seatsRequested }` (1-10). Only accepted once that category has zero available seats. |
| `GET /waitlist/me` | customer | Your waitlist entries and their status/queue position. |
| `DELETE /waitlist/:id` | customer | Leave the waitlist, or decline a match still awaiting confirmation (releases the held seats back to the pool). |
| `GET /bookings/holds` | customer | Your currently active holds — including any the waitlist just matched you to — with real expiry times. This is what "Your reservation" restores on login/reload. |
| `GET /health` | — | Liveness check for Postgres and Redis. |

Errors are returned as `{ "error": "message" }` with an appropriate HTTP status (400/401/403/404/409/503).

## Seat hold, concurrency, and waitlist logic

*(Condensed here; the full design rationale is in [`system-design-writeup.md`](system-design-writeup.md).)*

- **Hold + TTL**: selecting a seat does an atomic `SET hold:{showSeatId} {customerId} NX EX <ttl>` in Redis first (instant rejection if already held), then a Postgres transaction re-checks the seat with `SELECT ... FOR UPDATE`, flips it to `held`, and inserts a `seat_holds` row with `expires_at`. `HOLD_TTL_SECONDS` in `.env` controls the TTL (default 300s).
- **Auto-release**: Redis keyspace notifications (`notify-keyspace-events Ex`) fire the instant a `hold:*` key expires, enqueuing a BullMQ job that releases the seat; a 30-second Postgres sweep in the worker independently releases any `seat_holds` row past its expiry that the notification missed (e.g. after a Redis restart). Both paths flip the seat back to `available` and broadcast the change over Socket.io to everyone viewing that event's seat map.
- **Concurrency protection**: three independent layers guarantee two customers can never hold or book the same seat — Redis `SET NX` (cheap, fast rejection), the `SELECT ... FOR UPDATE` row lock at write time, and a partial unique index (`uniq_active_hold_per_seat`) plus a unique constraint on `booking_seats.show_seat_id` as the final backstop in Postgres.
- **Waitlist**: customers join a waitlist per `(event, seat category)` with a seat count they want (1-10) — only once that category has zero available seats — and get a FIFO position via a `BIGSERIAL`. Whenever seats free up together (a cancellation, or a declined/expired match) in a category, an assignment job uses `SELECT ... FOR UPDATE SKIP LOCKED` to find the FCFS-earliest waiting entry whose requested seat count exactly matches how many just freed, and reserves that many for them.
- **Matches reuse the hold system**: a match is created as ordinary `seat_holds` rows (tagged with `waitlist_entry_id`), using `OFFER_TTL_SECONDS` (default 600s) instead of the browsing `HOLD_TTL_SECONDS`. That means a match shows up exactly like any other held seat — in "Your reservation", with a live countdown, confirmed via the normal `/bookings/confirm` endpoint — and expires or can be declined through the identical Redis-notification + sweep mechanism used for holds, which automatically re-triggers the assignment job so the queue drains itself with no bespoke retry logic. Declining or letting one seat of a multi-seat match lapse releases the whole match together.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run migrate` | Apply every `.sql` file in `backend/src/db/migrations`, in order, that hasn't already run |
| `npm run dev` | Run API and frontend together |
| `npm run worker` | Run BullMQ processor, expiry listeners, and sweeps |
| `npm run create-admin --workspace backend -- --name ... --email ... --password ...` | Create/promote an admin account |
| `npm run build --workspace backend` | Type-check backend |
| `npm run build --workspace frontend` | Type-check/build frontend |
