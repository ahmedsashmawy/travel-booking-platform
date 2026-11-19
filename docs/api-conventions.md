# API Conventions

Every endpoint in this milestone follows this document. An endpoint that deviates is a bug even if it works.

**Changing this file** means: a PR that touches only this file, all eight owners acknowledge it in that PR, and the team works from the updated version. Schemas, services and internals evolve freely.

Section 7 of the plan is the shared contract across all lanes, and paraphrasing or extending it is a bug. A PR that changes an endpoint shape, an error code or the envelope does not merge until Sayed (or Mohannad from P5 on Sayed's own PRs) has said so in that PR.

## 1. Base

- Everything lives under `/api`. JSON in, JSON out, UTF-8.
- Three routes answer with a file, and are the only exceptions to JSON out: `GET /api/flight-bookings/:id/e-ticket` (PDF, FLT-23), `GET /api/itineraries/:id/pdf` (PDF, ITN-28, bonus), `GET /api/flights/:id/passengers/export` (CSV, FLT-29). They set `Content-Type` and `Content-Disposition`, carry no `{data, meta}` envelope, and still return the standard error body when they fail.
- No API versioning in this milestone. One deployment, one contract.
- Swagger at `/api/docs`, same origin, cookie auth scheme, one tag per module, requirement ID in every operation summary.

## 2. Money

- Integer **minor units** only. No floats, no strings, no decimals anywhere.
- The exponent is **per currency**: most supported codes use 2 decimals, JPY uses 0. A fixed ×100 is wrong and must not appear in the code. One table, keyed by the supported currency list, converts between minor units and display amounts.
- Money fields end in `Minor`: `priceMinor`, `totalMinor`, `feeMinor`, `amountMinor`, `subtotalMinor`, `pricePerNightMinor`.
- Bookings are priced in the platform currency and carry no currency field (PAY-04). The platform currency is USD, chosen because Stripe settles it; that is a team decision, not a requirement.
- Payment and refund records **do** carry `currency`, because PAY-01 requires the stored payment to record it.
- Itinerary budgets and transport costs carry their own `currency` code, which must be one of the supported list.
- The client never sends a price or a total. It sends ids and quantities; the server computes from stored snapshots.

## 3. Identifiers

- ObjectId as a 24-character hex string. Reference fields end in `Id`: `hotelId`, `bookingId`, `flightId`.
- Reference data uses the CSV natural key as its `_id`: `EG`, `cairo`, `CAI`, `att-1`.
- A user-facing booking reference is a separate field, `reference`: uppercase, unique, issued at confirmation.

## 4. Field names

- **camelCase** for every field. No snake_case, no kebab-case in JSON.
- Instants end in `Utc`: `departureUtc`, `createdAt`, `holdExpiresAt`.
- Calendar dates are `YYYY-MM-DD` strings with no suffix: `checkIn`, `checkOut`, `date`.
- Booleans read as predicates: `isActive`, `isHidden`, `mustChangePassword`.
- Enum values are **snake_case** on the wire (`pending_payment`), even though this project's prose writes them with spaces. Display labels are the frontend's job, not the API's.
- No abbreviations except `Id`, `Utc`, `Minor`.

## 5. Lists

- `?page=1` starts at 1. Page size is fixed at **10** on every list; a client-supplied limit is ignored (GEN-05).
- Every list returns the same envelope:

```json
{ "data": [], "meta": { "page": 1, "limit": 10, "total": 0, "totalPages": 0 } }
```

- Empty results return `data: []` with `meta`, never a 404.
- Requirement-mandated list metadata extends `meta` without breaking `{ data, meta }`:
  - `GET /api/notifications` (`GEN-01`): `meta` includes `unreadCount` (integer >= 0).
  - `GET /api/flights/:id/bookings` (`FLT-29`): `meta` includes `seatsRemaining: [{ cabinId, cabinClass, capacity, available, held, booked }]`.
  - `GET /api/hotels/:id/reviews` (`HTL-24`): `meta` includes `ratingAvg` and `ratingCount`.
  - `GET /api/flights/search` (`FLT-12`): when `returnDate` is provided (round-trip), the response includes `returnData` and `returnMeta` alongside `data` and `meta`; search accepts `passengers` or `adults`/`children`/`infants` (required seats = `adults + children`, infant fare = 10%).
- Filters and sorts are query parameters documented per endpoint. An unknown query parameter is ignored (`whitelist: true` on query DTOs); an invalid value is a 400. Request bodies reject unknown fields (`forbidNonWhitelisted: true`, section 11).

## 6. Errors

One exception filter, one body:

```json
{ "statusCode": 409, "error": "INSUFFICIENT_SEATS", "message": "Only 3 seats remain in Economy.",
  "details": [], "timestamp": "2026-11-15T18:00:00.000Z", "path": "/api/flight-bookings/hold" }
```

`error` is the machine code from the list below. `message` is a human sentence. `details` carries `[{ "field": "email", "issue": "must be an email" }]` for validation, or `[{ "currentStatus": "expired" }]` for a failed transition.

| Code | Status | When |
|---|---|---|
| `AUTH_REQUIRED` | 401 | no or invalid session; `details` carries the requested path |
| `INVALID_CREDENTIALS` | 401 | wrong email or password, or deactivated account (generic on purpose) |
| `ACCOUNT_SUSPENDED` | 403 | suspended account, checked before the password |
| `ACCOUNT_LOCKED` | 403 | 5 failed logins, 15 minutes |
| `EMAIL_NOT_VERIFIED` | 403 | booking attempted before verification |
| `REVIEW_NOT_ELIGIBLE` | 403 | review attempted without a Completed reservation (HTL-23) |
| `FORBIDDEN` | 403 | authenticated but not the owner, moderator or admin |
| `NOT_FOUND` | 404 | absent, or present but not yours |
| `VALIDATION_FAILED` | 400 | DTO rejection, including unknown fields |
| `DUPLICATE` | 409 | unique key: email, flight number per date, room number |
| `ACCOUNT_HAS_ACTIVE_BOOKINGS` | 409 | deactivation refused while upcoming Confirmed bookings exist (ACC-12) |
| `INVALID_CURRENCY` | 400 | code absent from the supported list |
| `INSUFFICIENT_SEATS` | 409 | hold cannot be satisfied |
| `CAPACITY_BELOW_BOOKED` | 409 | seat count reduced below seats already booked or held (FLT-05) |
| `FLIGHT_NOT_BOOKABLE` | 409 | not Scheduled, or not found |
| `FLIGHT_DEPARTING` | 409 | departure within the cron's lag window |
| `NO_HOLD` | 409 | booking completion without a live hold |
| `HOLD_EXPIRED` | 409 | the hold lapsed before payment |
| `ROOM_UNAVAILABLE` | 409 | a requested room-night is taken |
| `PROVIDER_DEACTIVATED` | 409 | airline or hotel is inactive |
| `POLICY_NOT_ACCEPTED` | 409 | payment attempted before acceptance |
| `VERSION_CONFLICT` | 409 | reorder or edit against a stale version |
| `UPLOAD_REJECTED` | 400 | wrong type by magic bytes, or over 5 MB |

Unhandled failures return 500 with `error: "INTERNAL"` and no stack trace.

## 7. Auth

- Two cookies, both `httpOnly`, `SameSite=Lax`, `Secure` outside local development: `access` (15 minutes) and `refresh` (7 days).
- No token in a response body and no `Authorization` header required. Cookies are the only mechanism (ACC-19).
- The access token carries `sid`; the guard loads the session on every request and rejects revoked or idle sessions.
- A missing session on a protected route returns 401 `AUTH_REQUIRED` with the requested path in `details`, so the client can return the user there after login (ACC-10).
- **Public, cookie-free:** hotel and flight search, hotel and flight detail, hotel reviews, published posts, public itineraries, tags, author pages, reference lists, airports.
- **Public, session-free routes:** `POST /api/auth/register` and `POST /api/auth/login` require no session and set cookies on success; `POST /api/auth/forgot-password`, `POST /api/auth/reset-password` (which revokes all sessions), `GET /api/auth/verify-email` (which marks the email verified), and (bonus) `POST /api/auth/resend-verification` require no session and set no cookies.
- **Refresh:** `POST /api/auth/refresh` authenticates with the `refresh` cookie, rotates `jti`, and issues a new `access` cookie.
- **Signature only:** `POST /api/payments/webhook`. Never behind the session guard, because a guard in front of it rejects every Stripe event. Authenticity is the verified signature against the raw body.
- **Admin only:** everything under `/api/admin/*`.
- **Moderator only:** writes to their own provider and its subresources.
- **Owner only:** bookings, itineraries, drafts, favourites, notifications, and `/api/users/me` (ACC-11), which sits beside `GET /api/auth/me`.

## 8. Dates and time

- Every stored instant is UTC, ISO-8601 with `Z`.
- A flight search date is a calendar date interpreted in the **departure airport's** IANA zone.
- Hotel `checkIn` and `checkOut` are calendar dates in the **hotel's** zone.
- **A hotel's zone is derived, never supplied.** `hotels.timeZone` is the zone of an airport in the same city, otherwise of any airport in the same country, otherwise `UTC`. Within each step the airport with the lowest IATA code wins, so the answer is stable across re-seeds. The known limit: in a country that spans several zones, a hotel in a city with no airport takes the zone of that country's lowest-coded airport, which can be hours off. The booking lane reads the zone from the hotel record.
- Room availability windows and blocked ranges are `[from, to)` calendar dates: `from` inclusive, `to` exclusive, the same convention as a stay's `[checkIn, checkOut)` nights. Windows that merely touch (`to` of one equals `from` of the next) do not overlap.
- Itinerary days are calendar dates with no zone at all.
- Any response that shows a time also returns its zone as `timeZone` (IANA string). One utility does the conversion; no module does its own.

## 9. Statuses

| Concept | Values |
|---|---|
| Booking | `pending_payment`, `confirmed`, `completed`, `expired`, `cancelled` |
| Flight status | `scheduled`, `departed`, `cancelled` |
| Room (HTL-08) | `available`, `booked`, `blocked` |
| Payment | `pending`, `succeeded`, `failed` |
| Refund | `pending`, `refunded`, `failed` |
| Report | `open`, `dismissed`, `hidden`, `deleted` |
| Post | `draft`, `published` |

Only these transitions exist: `pending_payment → confirmed`, `pending_payment → expired`, `confirmed → completed`, `confirmed → cancelled`. Anything else is a 409 with the current status in `details`.

`completed` has a trigger. A hotel booking completes once its check-out has passed in the hotel's zone (HTL-23). No requirement defines the flight trigger; this project uses departure passed, consistent with FLT-30, and records the choice as an ADR.

## 10. Money movement

- One PaymentIntent per booking. `POST /api/payments/:id/retry` reuses it; it never creates a second.
- A failed payment does **not** release inventory. The user retries until the hold expires, and only expiry releases seats or room-nights (PAY-01).
- When a hold expires, its PaymentIntent is cancelled. Without that call Stripe keeps an intent alive against a booking that no longer exists (PAY-01).
- The webhook is idempotent on `event.id` and verifies the signature against the **raw** request body.
- Every transition is conditional on the current status. Zero modified rows means the state moved, and the response says which state it moved to.

## 11. Requests

- The client sends ids, quantities and choices. Never prices, totals, statuses or timestamps it should not control.
- Unknown fields are rejected with `VALIDATION_FAILED`, not silently dropped.
- Uploads are `multipart/form-data` with the field named `file`; JPEG and PNG only, by magic bytes, 5 MB maximum; the response is `{ url, mime, sizeBytes }`.

## 12. Paths

- Plural nouns, kebab-case: `/api/hotel-bookings`, `/api/flight-bookings`, `/api/transport-costs`.
- Verbs appear only where the action is the resource: `hold`, `cancel`, `clone`, `reorder`, `reply`, `change-flight`, `accept-policies`, `deactivate`, `reactivate`, `suspend`, `read-all`, `reconcile`.
- One level of nesting for subresources. A child with its own id is addressed flat: `PATCH /api/activities/:id`, `DELETE /api/reviews/:id`.
- Literal segments are registered before parameterised ones, across the whole order-sensitive set: `/flights/search` before `/flights/:id`, `/hotels/search` before `/hotels/:id`, `/posts/mine` before `/posts/:id`, `/itineraries/public/search` and `/itineraries/public/:id` before `/itineraries/:id`, `/days/reorder` before `/days/:dayId`. NestJS matches in declaration order, so a `:id` route declared first swallows the literal one and hands it to `ParseObjectIdPipe`.
