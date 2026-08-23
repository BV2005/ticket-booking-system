# API Contract

All endpoints under `/api`. Auth via `Authorization: Bearer <JWT>`. Roles: `customer`, `organiser`, `admin`.

## Auth
| Method | Path | Role | Body | Notes |
|---|---|---|---|---|
| POST | /auth/register | public | name, email, password, role | |
| POST | /auth/login | public | email, password | returns JWT |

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
| GET | /events/:id/summary | organiser | — | booking count + revenue |

## Seats
| Method | Path | Role | Notes |
|---|---|---|---|
| GET | /seats/event/:eventId | any | full seat map: status, category, price |
| GET | /seats/event/:eventId/availability | any | per-category available count (drives "Join Waitlist" UI) |

## Bookings
| Method | Path | Role | Body | Notes |
|---|---|---|---|---|
| POST | /bookings/hold | customer | showSeatId | places TTL hold, 409 if unavailable |
| DELETE | /bookings/hold/:holdId | customer | — | explicit release (checkout abandoned) |
| POST | /bookings/confirm | customer | holdIds[] | validates holds, charges (stub), creates booking, triggers QR+email job |
| GET | /bookings/me | customer | — | booking history |
| POST | /bookings/:id/cancel | customer | — | cancels, frees seats, triggers waitlist assignment job |

## Waitlist
| Method | Path | Role | Body | Notes |
|---|---|---|---|---|
| POST | /waitlist | customer | eventId, categoryId | join queue |
| GET | /waitlist/me | customer | — | my waitlist entries + status |
| POST | /waitlist/offer/:id/accept | customer | — | valid only while status='offered' and within TTL |
| DELETE | /waitlist/:id | customer | — | leave queue |

## WebSocket events (Socket.io)
| Event | Payload | Direction |
|---|---|---|
| `join:event` | `{ eventId }` | client → server (subscribe to a show's seat room) |
| `seat:update` | `{ showSeatId, status }` | server → room `event:{eventId}` |

## Error convention
All errors: `{ "error": "message" }` with appropriate HTTP status (400 validation, 401 auth, 403 role, 404 not found, 409 conflict — used specifically for seat race losses).
