# Ticket Booking System — Architecture

## 1. System Components

| Component        | Responsibility                                                                 | Tech |
|-------------------|----------------------------------------------------------------------------------|------|
| Frontend          | Event browsing, visual seat map, checkout, booking history, dashboards          | React + WebSocket client |
| API server         | Auth, venues, events, seats, bookings, waitlist — REST endpoints                 | Node/Express |
| Realtime layer    | Broadcasts seat status changes to all clients viewing the same show             | Socket.io (rooms keyed by `event:{eventId}`) |
| Primary DB        | Source of truth for all entities and seat status                                | PostgreSQL |
| Cache / TTL engine| Seat hold expiry, waitlist offer expiry, distributed locks                      | Redis |
| Job queue/worker  | Async email + QR generation, hold/offer expiry sweeps                           | BullMQ (Redis-backed) |
| Email delivery    | QR ticket delivery, waitlist match notifications                                | SMTP via Nodemailer (any SMTP relay — Brevo in the deployed instance) |

## 2. Request Flow (high level)

```
Client (React)
   │  REST (auth'd, JWT)              │ WebSocket (seat status push)
   ▼                                   ▼
API Server (Express) ──────────► Socket.io broadcaster
   │
   ├── Postgres (transactional writes: holds, bookings, waitlist)
   ├── Redis (SET NX EX locks for holds, offer TTL keys)
   └── BullMQ producer → Job Queue → Worker process
                                          ├── sends QR ticket / waitlist match emails
                                          ├── matches freed seats against the waitlist
                                          ├── sweeps expired holds (backup for the Redis
                                          │   keyspace-notification fast path)
                                          └── expires waitlist entries for events that started
```

Two long-running processes: the **API server** (handles requests) and a **worker** (handles scheduled/async jobs). They share the same Postgres and Redis.

## 3. Why this split

- **Postgres is the source of truth** for everything, including current seat status — never trust Redis alone for "is this seat free," since Redis is used for locking/expiry mechanics, not durable state.
- **Redis provides two things Postgres can't do cheaply:** (1) atomic short-lived locks for the "who gets the seat first" race, and (2) native key expiry to trigger the hold-release without a tight polling loop.
- **A separate worker process** keeps the API responsive — QR generation and email sending are I/O-bound and shouldn't block a booking request's response time.
- **WebSockets** (not polling) satisfy "real-time seat map" without hammering the API; clients join a room per event and receive only relevant diffs.

## 4. Module boundaries (backend)

- `auth` — register/login, JWT issuance, role middleware (customer/organiser/admin)
- `venues` — admin CRUD for venue + seat layout + categories
- `events` — organiser CRUD for listings, per-category pricing, materializes the per-show seat map on creation
- `seats` — read-only seat map queries (status, category, price) for a given show
- `bookings` — seat hold creation/release, checkout, confirmation, cancellation
- `waitlist` — join queue (multi-seat requests, best-fit FCFS matching), auto-assignment trigger
  on any seat release, requeue-to-back-of-line on decline/expiry
- `notifications` — QR generation (emailed as a real attachment, not inlined), email dispatch
  (consumed by worker, not called inline)
- `jobs` — the BullMQ processor (booking-ticket emails, waitlist-offer emails, hold release,
  try-assign-waitlist), plus two scheduled sweeps: hold-expiry reconciliation (backup for the
  Redis keyspace-notification fast path) and stale-waitlist expiry (for events that started)

Each module: `routes → service → db`. Routes handle validation/auth; services hold business logic and transactions; no ORM — raw SQL via `pg`, so transaction boundaries are explicit (important for the concurrency-critical paths).
