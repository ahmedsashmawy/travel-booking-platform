# Backend — Itinera API

NestJS 11 + Mongoose 8 + MongoDB Atlas. The contract is `docs/PLAN.md` §6–8, `docs/api-conventions.md` and `docs/api/openapi.json`; this file covers setup, architecture and the rules every module follows.

## Run

```bash
cp ../.env.example .env      # then fill MONGODB_URI, JWT secrets, SEED_ADMIN_*
npm install
npm run seed                 # reference collections + admin, idempotent
npm run seed -- --reset-admin # also update existing admin password from .env
npm run start:dev            # http://localhost:3000/api, Swagger at /api/docs
```

`npm run seed` upserts by the CSV key and leaves an existing admin untouched unless `--reset-admin` is passed (or `SEED_RESET_ADMIN=true`). Each domain adds its demo rows in `src/seed/`.

### Evaluation dataset

```bash
npm run seed:eval -- --date 2026-12-14    # date defaults to 2026-12-14 / EVAL_DATE
npm run seed:reset -- --date 2026-12-14   # full reset; --reapply-only refreshes U4, HOLD-F5, FB7, HB3, S1
```

`PLATFORM_CURRENCY=EGP` is required for the evaluation dataset.

## Environment

28 variables, grouped; full comments in [`.env.example`](../.env.example).

| Group | Variables |
|---|---|
| Runtime | `NODE_ENV`, `PORT`, `APP_BASE_URL`, `CORS_ORIGIN` |
| Database | `MONGODB_URI`, `MONGODB_DB` |
| Auth | `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` |
| Stripe | `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY`, `STRIPE_WEBHOOK_SECRET`, `PLATFORM_CURRENCY` |
| FX | `FX_API_KEY`, `FX_API_BASE` |
| Mail | `MAIL_HOST`, `MAIL_PORT`, `MAIL_USER`, `MAIL_PASS`, `MAIL_FROM` |
| Features | `EMAIL_VERIFICATION_REQUIRED`, `ENABLE_SCHEDULER`, `ENABLE_PAYMENT_RECONCILE` |
| Uploads | `UPLOAD_DIR`, `MAX_UPLOAD_MB` |
| Seed | `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_RESET_ADMIN` |
| Test | `E2E_MONGODB_URI` |

## Architecture

| Module | Owns |
|---|---|
| `admin` | accounts, providers, bookings, reports, audit logs |
| `airlines` | airline profiles, logos, policies |
| `audit` | audit-log writer |
| `auth` | register/login/refresh/logout, verification, password reset, cookies |
| `blog` | posts, comments, likes, tags, authors, post images |
| `favourites` | hotel and itinerary favourites |
| `flights` | airports, flights, cabins, seat maps, flight policies, passenger CSV |
| `fx` | exchange-rate cache and daily refresh |
| `health` | `GET /api/health` |
| `hotels` | hotels, rooms, availability, policies, reviews |
| `mail` | SMTP transport, outbox fallback, retry |
| `media` | uploads, stored media, image handling |
| `notifications` | six notification types and the retry job |
| `payments` | PaymentIntents, webhook, refunds, reconciliation |
| `reference` | countries, cities, currencies, airports, currency math |
| `reports` | content reports |
| `users` | profile and admin user management |

### Shared primitives

| Area | Where |
|---|---|
| Config, setup, env validation | `src/config/env.ts`, `src/app.setup.ts`, `src/database/mongoose.config.ts` |
| Error envelope and codes | `src/common/errors/`, `src/common/filters/error.filter.ts` |
| Validation policy | `src/common/validation/` |
| Pagination | `src/common/pagination/pagination.ts` |
| Timezone | `src/common/timezone/timezone.service.ts` |
| TransactionRunner | `src/common/transactions/transaction-runner.service.ts` |
| Job lease | `src/common/leases/job-lease.service.ts` |
| Booking lifecycle enum | `src/common/enums/booking-status.ts` |
| Schemas | `src/database/schemas/` |
| Seed | `src/seed/` |

`CommonModule` is global: inject `TransactionRunner`, `TimezoneService`, `JobLeaseService` or `SessionTokensService` without importing anything. `NotificationsModule` and `AuditModule` export their writers.

## Rules a new module must follow

- No controller builds an error body: throw `AppError(code, message, details)` (or any typed failure with a canonical `code` and a `details` array); `ErrorFilter` selects the HTTP status and builds the envelope.
- Lists go through `paginate` (or `pageQuery` + `buildPage` for aggregations) and return `{ data, meta }`; page size is 10.
- Request bodies reject unknown fields; query DTOs ignore them.
- A route is protected unless marked `@Public()`. Roles use `@Roles('admin')`.
- Inventory writes run inside `TransactionRunner.run(session => ...)` and pass the session to every adapter as a required argument.
- Mutating a booking status uses `BOOKING_TRANSITIONS`, never a hand-written pair of strings.
- Money amounts are integer minor units using `CurrencyService` / `currency.math.ts`; never multiply or divide by a literal `100`.
- Swagger: one tag per module and the requirement ID in every summary.

## Tests

```bash
npm run build
npm run lint
npm test             # 37 suites / 330 tests, no database
npm run test:e2e     # 35 HTTP suites, in-memory single-node replica set
npm run e2e:vertical # 11 specs against travel_e2e
```

The HTTP suites boot the real app via `configureApp` and default to an in-memory single-node replica set, so `withTransaction` works and the shared Atlas database is never a test target. Set `E2E_MONGODB_URI` for a disposable cluster; the harness refuses any database whose name does not end in `_e2e` and clears collections with `deleteMany`.

## Troubleshooting

- **Transactions fail locally** — MongoDB must be a replica set. Atlas M0 qualifies; a standalone `mongod` does not.
- **Mail** — blank `MAIL_HOST` writes to `backend/tmp/outbox/`; set SMTP in production or verification/reset links never leave the container.
- **Stripe webhook** — `stripe listen --forward-to localhost:3000/api/payments/webhook`, then put the printed `whsec_...` in `STRIPE_WEBHOOK_SECRET`.
- **Uploads after restart** — local disk is ephemeral; files are mirrored in `media_blobs` and served from Mongo when the file is missing.

## Deployment (optional)

The project was **not deployed**; these steps describe how to use the included [`render.yaml`](../render.yaml) and [`frontend/vercel.json`](../frontend/vercel.json).

1. **Backend on Render:** create a Web Service from the root [`render.yaml`](../render.yaml) Blueprint (or set Root Directory `backend`, Build Command `npm ci --include=dev && npm run build`, Start Command `npm run start:prod`, Health Check Path `/api/health`).
2. **Database & Atlas:** allow Render egress IPs in Atlas Network Access (or `0.0.0.0/0` for dynamic egress). Set `MONGODB_URI`, `MONGODB_DB`, `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD` in the Render dashboard.
3. **Production SMTP (`ACC-02`, `ACC-07`, `GEN-01-B`):** set `MAIL_HOST`, `MAIL_PORT`, `MAIL_USER`, `MAIL_PASS`, `MAIL_FROM` so links and notifications send instead of writing to ephemeral disk.
4. **Frontend & CORS:** deploy `frontend/` on Vercel and set `APP_BASE_URL` and `CORS_ORIGIN` to the Vercel origin; Next.js proxies `/api/*` and `/uploads/*` so cookies stay same-origin.
5. **Uploads & sleep:** media is mirrored in MongoDB (`media_blobs`) and served via `/uploads/:ownerType/:ownerId/:filename` when local files are absent. On the free plan, point UptimeRobot (14-minute interval) at `GET /api/health`.
