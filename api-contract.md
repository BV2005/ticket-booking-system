# API Contract

All endpoints under `/api`. Auth via `Authorization: Bearer <JWT>`. Roles: `customer`, `organiser`, `admin`.

## Auth
| Method | Path | Role | Body | Notes |
|---|---|---|---|---|
| POST | /auth/register | public | name, email, password, role | admin accounts are not self-registrable — created via a CLI script |
| POST | /auth/login | public | email, password | returns `{ user, token }` |
| GET | /auth/me | any | — | current user from the JWT |

## Venues (admin)
| Method | Path | Role | Body | Notes |
|---|---|---|---|---|
| POST | /venues | admin | name, address, categories[], seats[] | creates venue + layout + categories atomically |
| GET | /venues | any | — | list |
| GET | /venues/:id/layout | any | — | physical seat layout |

## Events (organiser)
| Method | Path | Role | Body | Notes |
|---|---|---|---|---|
| POST | /events | organiser | venueId, title, type, showDate, showTime, pricing[] | materializes show_seats |
| GET | /events | any | ?type&date&search | browse/filter |
| GET | /events/:id | any | — | detail + pricing |
| GET | /events/:id/summary | organiser | — | booking count + revenue for one event (must be its own) |
| GET | /events/mine/revenue | organiser | — | booking count, revenue, seats booked/total per event, across all of the caller's events |

## Seats
| Method | Path | Role | Notes |
|---|---|---|---|
| GET | /seats/event/:eventId | any | full seat map: status, category, price |
| GET | /seats/event/:eventId/availability | any | per-category available count (drives "Join Waitlist" UI) |

## Bookings
| Method | Path | Role | Body | Notes |
|---|---|---|---|---|
| POST | /bookings/hold | customer | showSeatId | places TTL hold, 409 if unavailable |
| DELETE | /bookings/hold/:holdId | customer | — | release your own hold — checkout abandonment, or releasing one seat from a waitlist match to pick a different one yourself; see waitlist notes below |
| POST | /bookings/confirm | customer | holdIds[] | validates holds, charges (stub), creates booking, triggers QR+email job. Also used to confirm a waitlist match — those holds work exactly like any other |
| GET | /bookings/me | customer | — | booking history |
| GET | /bookings/holds | customer | — | your currently active holds, including any a waitlist match just created — this is what "Your reservation" restores on login/reload |
| POST | /bookings/:id/cancel | customer | — | cancels, frees seats, triggers waitlist assignment job |

## Waitlist
| Method | Path | Role | Body | Notes |
|---|---|---|---|---|
| POST | /waitlist | customer | eventId, categoryId, seatsRequested (1-10, default 1) | join the queue; allowed any time the category exists, not only when sold out — rejected only if seatsRequested exceeds the category's total seats or the event has started |
| GET | /waitlist/me | customer | — | my waitlist entries: status, seatsRequested, queue position |
| DELETE | /waitlist/:id | customer | — | leave the queue, or decline a match still awaiting confirmation. There's no separate accept endpoint — a match is confirmed like any other hold, via `POST /bookings/confirm`. Declining/losing a match requeues the entry to the *back* of the line rather than dropping it (except once the event has started, when it's dropped outright) |

There's no `/waitlist/offer/:id/accept` (or equivalent) endpoint — a match becomes ordinary
`seat_holds` rows (see `data-model.md`), so accepting one is just confirming those holds through
the normal booking-confirmation endpoint above.

## WebSocket events (Socket.io)
| Event | Payload | Direction |
|---|---|---|
| `join:event` | `{ eventId }` | client → server (subscribe to a show's seat room) |
| `join:customer` | `{ customerId }` | client → server (subscribe to this customer's own room, for waitlist/booking pushes not tied to one seat) |
| `seat:update` | `{ showSeatId, status }` | server → room `event:{eventId}` |
| `booking:update` | `{ eventId }` | server → rooms `event:{eventId}` and `customer:{customerId}` (a booking was confirmed or cancelled — refresh revenue/history) |
| `waitlist:update` | `{ eventId }` | server → rooms `event:{eventId}` and `customer:{customerId}` (a waitlist entry changed — new match, requeue, expiry) |

## Error convention
All errors: `{ "error": "message" }` with appropriate HTTP status (400 validation, 401 auth, 403 role, 404 not found, 409 conflict — used specifically for seat race losses).
