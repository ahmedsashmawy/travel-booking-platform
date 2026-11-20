# Travel Planning & Booking Platform — Backend

Milestone 1 of Software Project I (Winter 2026): a NestJS + MongoDB backend for flight and hotel search, transactional holds and bookings, Stripe test-mode payments, itineraries and budgets, and a blog. The Next.js frontend is Milestone 2.

| | |
|---|---|
| Team | 8 members, Sayed (P1) leads |
| M1 — backend | Friday 20/11/2026 |
| M2 — frontend | Friday 11/12/2026 |
| Scope | 104 mandatory requirements (169 points), 11 bonus (21 points), 141 routes |

**State:** Milestone 1 backend implementation is complete on `main`, covering auth & accounts, reference & FX, airlines & flight catalog, flight search/bookings/e-tickets, hotels/rooms & bookings/reviews, Stripe payments/policies/refunds, blog, itineraries/budgets, media, notifications, moderation/reports, admin analytics, idempotent demo seeding, and exported OpenAPI documentation (`docs/api/openapi.json`).

## Where the truth lives

| Question | File |
|---|---|
| What must be built | `docs/requirements/Requirements.xlsx` — authoritative under section 14 of the brief |
| Which endpoint exists and who owns it | `docs/api/endpoints.csv`, 141 rows |
| Shapes, errors, auth | `docs/api-conventions.md` |
| Schedule, gates, cut order | `docs/PLAN.md` |
| Who builds what | `docs/plan/P1.md` … `P8.md`, mapped in `docs/plan/README.md` |
| Module interfaces | `docs/design/modules.md` |
| Vocabulary and decisions | `GLOSSARY.md`, `docs/adr/` |

`docs/requirements/Project Description.md` is a conversion of the PDF, not the authority: five details it dropped are restored inline and marked *from the workbook*.

## Setup

Node 20+, a free **Atlas M0** cluster, Stripe in **test mode** with the CLI, and git. Mail and FX need no account to start.

```bash
git clone <repository-url> && cd Project
cp .env.example backend/.env       # PowerShell: Copy-Item .env.example backend/.env
cd backend
npm install
npm run seed
npm run start:dev
```

Run everything from `backend/`: the env file, `UPLOAD_DIR` and the mail outbox resolve from the working directory. `package.json` is the authority on script names; `seed` and `e2e:vertical` are the two the plan fixes.

**Atlas.** One user with read/write on the application database, never an Atlas admin. Allowlist your IP, or `0.0.0.0/0` for the build week. `MONGODB_URI` is the SRV string with the database name in the path; Sayed shares it privately. An M0 is a three-node replica set, which is what makes `withTransaction` available — `Transaction numbers are only allowed on a replica set member or mongos` means the URI points at a standalone server, not a code fault.

**Stripe.** `winget install Stripe.StripeCLI`, `stripe login`, then `stripe listen --forward-to localhost:3000/api/payments/webhook`. The `whsec_...` it prints is `STRIPE_WEBHOOK_SECRET` — per device, not the dashboard value. One member runs it at a time, or every event is processed twice. Test card `4242 4242 4242 4242`, any future expiry and CVC.

**Mail.** Blank `MAIL_HOST` writes to `backend/tmp/outbox/`. Sending never fails a request; delivery status sits on the notification row and is retried every five minutes.

**FX.** `curl "https://api.fxratesapi.com/latest?base=USD"` returns `{success, date, base, rates}` and needed no key as of 11/11 (not re-checked). Only the codes in `Countries.csv` are supported; the rate is cached daily with a lease-based refresh after 24 hours, falling back to the last cached value.

### Environment variables

All 26 live in `.env.example`. Fill the blanks before the first run.

| Variable | Req. | Meaning |
|---|---|---|
| `NODE_ENV` | yes | `development` locally |
| `PORT` | yes | `3000` |
| `APP_BASE_URL` | yes | base for links in email, e.g. `http://localhost:3000` |
| `CORS_ORIGIN` | yes | the one origin allowed to send cookies; the Next.js origin in M2 |
| `MONGODB_URI` | yes | Atlas SRV string, password included; never committed |
| `MONGODB_DB` | yes | `travel`; tests create `travel_e2e` |
| `JWT_ACCESS_SECRET` | yes | 32+ random bytes: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` |
| `JWT_REFRESH_SECRET` | yes | random, different from the access secret |
| `STRIPE_SECRET_KEY` | yes | `sk_test_...` |
| `STRIPE_PUBLISHABLE_KEY` | yes | `pk_test_...` |
| `STRIPE_WEBHOOK_SECRET` | yes | `whsec_...` from `stripe listen`, not the dashboard |
| `PLATFORM_CURRENCY` | yes | one currency for every price, payment and refund (PAY-04); a code from `Countries.csv` |
| `FX_API_KEY` | no | blank; the provider needs none |
| `FX_API_BASE` | yes | `https://api.fxratesapi.com` |
| `MAIL_HOST` | no | blank falls back to the file outbox |
| `MAIL_PORT` | no | usually `587` |
| `MAIL_USER` | no | SMTP user |
| `MAIL_PASS` | no | SMTP password or app password |
| `MAIL_FROM` | no | sender, e.g. `Travel Platform <no-reply@example.com>` |
| `EMAIL_VERIFICATION_REQUIRED` | yes | `false` for the demo; `true` makes booking return 403 `EMAIL_NOT_VERIFIED` until verified (ACC-02, bonus) |
| `ENABLE_SCHEDULER` | yes | `true` on exactly one machine, or every job runs twice |
| `ENABLE_PAYMENT_RECONCILE` | yes | `false`; enables the dev-only reconcile route |
| `UPLOAD_DIR` | yes | `./uploads`, relative to `backend/` |
| `MAX_UPLOAD_MB` | yes | `5`; 5 images per post, activity or hotel, 1 logo per airline |
| `SEED_ADMIN_EMAIL` | yes | the seeded admin; there is no admin self-registration (ACC-18) |
| `SEED_ADMIN_PASSWORD` | yes | the admin's password: 8+ characters, at least one letter and one digit (`PLAN.md` §6) |

## Run and verify

| What | Where |
|---|---|
| API | `http://localhost:3000/api` |
| Swagger | `http://localhost:3000/api/docs` |
| Seed images | `http://localhost:3000/uploads/seed` |
| Stripe webhook | `http://localhost:3000/api/payments/webhook` (public, signature-authenticated) |

`npm run seed` is idempotent: it upserts the four reference collections (8 data rows each from `backend/seed/data/`), ensures the admin from `SEED_ADMIN_*`, seeds the demo airline (`EgyptAir`, `MS`) and upcoming flights (`MS801`, `MS802` `CAI -> JFK`), the demo hotel (`Nile View Hotel`) and moderator (`hotel.moderator@travel.local`), and two demo hotel bookings for `hotel.guest@travel.local` (`HB-DEM00001` confirmed with its payment record and `HB-DEM00002` completed with a review). Generated demo passwords for the hotel moderator and demo guest are printed once when first created; pass `npm run seed -- --reset-admin` to reset the admin password from `backend/.env`.

Smoke test in Swagger: log in as the admin (two httpOnly cookies), `GET /api/auth/me` returns the role, `/api/airports` carries the IANA zone, `/api/reference/currencies` matches `Countries.csv`, `/api/flights/search` returns priced cabins. A 401 on the second call means the cookie is not being sent: same host and port, and check `CORS_ORIGIN`.

## Tests

```bash
cd backend
npm run lint        # ESLint across src and test
npm test            # unit: env, error filter, pipe, password, lockout, timezone, pagination, currency, FX, CSV
npm run test:e2e    # auth, users, reference, platform primitives and Swagger audit over HTTP
npm run e2e:vertical
```

The e2e suites boot the real application (`configureApp`: guard, cookies, indexes, error filter, Swagger) and default to an **in-memory single-node replica set**, so transactions work and the shared Atlas database is never touched. Set `E2E_MONGODB_URI` to a disposable cluster if you prefer a network database; the harness refuses any database whose name does not end in `_e2e` and clears collections with `deleteMany` so `readWrite` permissions suffice.

`npm run e2e:vertical` is the vertical integration suite running against a fresh `travel_e2e` database with `ENABLE_SCHEDULER=false` and locally signed Stripe webhooks (no `stripe listen` required): auth cookies → flight search → hold seats → concurrent holds race → hold/completion/PaymentIntent → webhook confirmation → seat counter invariant (`available + booked + held = capacity`) → policy-acceptance gate → tiered cancellation refunds → full flight booking lifecycle.

## Working on it

- Read your lane file first: `docs/plan/P<n>.md` — your requirements, routes, days and dependencies.
- `feature/<ID>-<description>` from the latest `develop`; PR into `develop`; Sayed reviews (Mohannad from P5 reviews Sayed's own PRs). Never commit to `develop` or `main`; `main` takes one merge commit at release.
- Conventional Commits, and every member commits on each of the four build days.
- `AI_PROMPTS.txt`: one appended entry per change, template at the top of the file, earlier entries never rewritten (`merge=union` in `.gitattributes`). No secrets in a prompt.
- `PLAN.md` §7 is the shared contract — minor units, UTC instants with zones, one error envelope, page size 10, one auth matrix.

```bash
git checkout develop && git pull
git checkout -b feature/FLT-22-hold-seats
git add -A && git commit -m "feat(flights): hold seats in one transaction"
git push -u origin feature/FLT-22-hold-seats
```

Open the PR with `.github/PULL_REQUEST_TEMPLATE.md`: requirement IDs, the commands you ran and their output, the AI log entry. Delete the branch after merge.

## Gates

| When | What |
|---|---|
| 17/11 22:00 | **Gate A** — repo, Atlas, contracts, seed, auth core, primitives, schemas |
| 18/11 18:00 | **Gate B** — `npm run e2e:vertical` exits 0 on `develop` |
| 19/11 12:00 | Mandatory cut-off, then the ladder in `PLAN.md` §4.2 |
| 19/11 18:00 | Bonus cut-off |
| 19/11 22:00 | Release candidate tagged |
| 20/11 | Fixes only, merge to `main`, submit |

## When it breaks

| Symptom | Cause and fix |
|---|---|
| `Transaction numbers are only allowed…` | URI points at a standalone server; use the Atlas SRV string |
| `MongooseServerSelectionError` | the IP is not allowlisted in Atlas |
| Webhook 400, `No signatures found…` | wrong `STRIPE_WEBHOOK_SECRET`, or a JSON parser consumed the raw body |
| Webhook 200, nothing confirmed | the booking already expired, or the event was replayed — both ignored by design |
| 401 on every route in Swagger | cookies not sent; same host and port, check `CORS_ORIGIN` |
| Uploaded image 404 | `UPLOAD_DIR` resolved outside `backend/`; run from `backend/` |
| Background jobs run twice | `ENABLE_SCHEDULER=true` on more than one machine |
| Currency conversion unavailable | the code is not in `Countries.csv`, or no rate is cached |
| Payment succeeds without policy acceptance | a bug: `POLICY_NOT_ACCEPTED` is enforced before any PaymentIntent |
| `E11000` while seeding | a non-idempotent write; no script may target `travel` destructively |

`POST /api/payments/:id/reconcile` fetches the intent from Stripe when the CLI is not running. It is disabled unless `ENABLE_PAYMENT_RECONCILE=true`, and the caller must own the booking or be an admin.

## Layout

```
backend/              NestJS application (code lands at Gate A)
  seed/data/          Countries, Cities, Airports, Attractions (8 rows each)
  seed/images/        committed seed images, served from /uploads/seed
frontend/             Milestone 2 placeholder
docs/
  api/                endpoints.csv and exported openapi.json
  plan/               one file per member, derived from PLAN.md
  adr/                seven decisions
  design/             module interfaces
  requirements/       workbook, PDF, renders (the PNG renders are gitignored)
  PLAN.md
GLOSSARY.md  AI_PROMPTS.txt  .env.example
```

## Handoff to M2

The frontend inherits GEN-14 to GEN-17 and the UI halves of ACC-10, GEN-02, GEN-03, GEN-04 and FLT-23. Three backend facts it depends on: per-currency minor-unit exponents (JPY has none), the completed-booking trigger, and payments and refunds storing their own currency while bookings do not. Cookie auth means `credentials: include` plus the `CORS_ORIGIN` allowlist, so set that variable now rather than at integration.
