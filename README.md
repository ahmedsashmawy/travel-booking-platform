# Itinera — Travel Planning & Booking Platform

Full-stack travel platform built for **Software Project I (Winter 2026)**: a **NestJS 11 + MongoDB Atlas** API and a **Next.js 16 App Router + TypeScript + Tailwind CSS v4** client.

| | |
|---|---|
| Team | 8 members (`P1`–`P8`), Sayed (`P1`) leads |
| Backend | NestJS 11 + Mongoose 8, 17 modules, 121 OpenAPI paths |
| Frontend | Next.js 16 App Router, 50 routes, Meridian design system |
| Milestones | M1 backend complete; M2 frontend complete — final submission 11/12/2026 |

## What's built

- **Accounts & access** — register, login, refresh, logout; email verification, password reset/change, profile, account deactivation; admin-created moderators bound to one provider; suspension and reactivation.
- **Flights** — search, detail, 10-minute inventory holds, passenger completion, seat maps, payment, cancellation with tiered refunds, flight change, e-ticket PDF, CSV passenger export.
- **Hotels** — search, detail, multi-room availability and booking, stay reviews, reservation management, cancellation policies.
- **Payments** — Stripe PaymentIntents, signed webhook confirmation, tiered refunds, payment retry and reconciliation.
- **Itineraries** — day-by-day editor, activities, transport costs, multi-currency budgets with FX, drag-and-drop ordering, public explore/clone, PDF export.
- **Content** — blog posts, comments, likes, tags, author pages, media uploads, content reports and moderation.
- **Backoffice** — admin console (accounts, moderators, providers, bookings, reports, audit logs), airline and hotel moderator consoles.
- **Cross-cutting** — notifications inbox, audit log, WCAG 2.2 AA light/dark themes, per-route ISR/SSR rendering matrix.

## Where the truth lives

| Question | File |
|---|---|
| Product intent, users, invariants | [`PRODUCT.md`](PRODUCT.md) |
| What must be built | [`docs/requirements/Requirements.xlsx`](docs/requirements/Requirements.xlsx) — authoritative under §14 |
| Brief (markdown conversion) | [`docs/requirements/Project Description Markdown/Project_Description.md`](docs/requirements/Project%20Description%20Markdown/Project_Description.md) |
| Backend contract & routes | [`docs/PLAN.md`](docs/PLAN.md), [`docs/api/endpoints.csv`](docs/api/endpoints.csv), [`docs/api/openapi.json`](docs/api/openapi.json), [`docs/api-conventions.md`](docs/api-conventions.md) |
| Frontend plan & routes | [`docs/PLAN_M2.md`](docs/PLAN_M2.md), [`docs/frontend/routes.csv`](docs/frontend/routes.csv), [`docs/frontend-conventions.md`](docs/frontend-conventions.md), [`frontend/DESIGN.md`](frontend/DESIGN.md) |
| Team lane briefs | [`docs/plan-m2/README.md`](docs/plan-m2/README.md), [`docs/plan/README.md`](docs/plan/README.md) |
| Architecture decisions & glossary | [`GLOSSARY.md`](GLOSSARY.md), [`docs/adr/README.md`](docs/adr/README.md) (ADRs `0001`–`0009`), [`docs/design/modules.md`](docs/design/modules.md) |
| Audits | [`docs/audit/`](docs/audit/) — requirements, evaluation compliance, UI |
| Brand assets | [`docs/brand/README.md`](docs/brand/README.md) |

## Local setup

Requires Node **26 LTS** (`.nvmrc`), a free **Atlas M0** replica-set cluster, and Stripe in **test mode**. Mail falls back to `backend/tmp/outbox/` when `MAIL_HOST` is blank.

### 1. Backend — `http://localhost:3000`

```bash
git clone <repository-url> && cd Project
cp .env.example backend/.env       # PowerShell: Copy-Item .env.example backend/.env
cd backend
npm install
npm run seed                       # idempotent reference data + admin + demo catalog
npm run start:dev                  # API at http://localhost:3000/api, Swagger at /api/docs
```

For evaluation runs, `npm run seed:eval -- --date 2026-12-14` seeds the date-driven dataset (`PLATFORM_CURRENCY=EGP`; the date is the default); `npm run seed:reset -- --date 2026-12-14` resets and re-applies it. All **28** backend variables are documented in [`.env.example`](.env.example); `CORS_ORIGIN=http://localhost:3001,http://localhost:3000` covers Swagger and the local Next.js origin.

### 2. Frontend — `http://localhost:3001`

```bash
cd frontend
cp .env.example .env.local         # PowerShell: Copy-Item .env.example .env.local
npm install
npm run gen:api                    # generates src/lib/api/schema.d.ts from ../docs/api/openapi.json
npm run dev                        # proxies /api/* and /uploads/* to :3000
```

Detailed env vars, Stripe CLI, seeding and troubleshooting: [`backend/README.md`](backend/README.md), [`frontend/README.md`](frontend/README.md).

## Verification

### Backend (`cd backend`)

```bash
npm run lint
npm run build
npm test                           # 37 unit suites / 330 tests, no database
npm run e2e:vertical               # 11 vertical specs against travel_e2e
npm run test:e2e                   # 35 HTTP E2E suites (in-memory replica set)
npm run export:openapi             # regenerates docs/api/openapi.json
```

### Frontend (`cd frontend`)

```bash
npm run typecheck
npm run lint
npm test                           # Vitest
npm run build
npm run test:e2e                   # Playwright; backend + seeded data required
```

CI runs backend lint/build/unit and frontend typecheck/lint/unit/build. E2E and Playwright are local-only.

## Deployment configuration

The repository includes Render and Vercel configuration, but the project was **not deployed** to a live environment.

- **API — Render:** [`render.yaml`](render.yaml) defines the Web Service (`rootDir: backend`, health check `/api/health`). Required dashboard variables are listed in [`backend/README.md`](backend/README.md).
- **Web — Vercel:** deploy `frontend/` with `BACKEND_INTERNAL_URL` pointing at the API origin. Next.js rewrites `/api/*` and `/uploads/*`, so `httpOnly` `SameSite=Lax` cookies stay same-origin ([ADR-0008](docs/adr/0008-nextjs-bff-cookie-forwarding.md)); [`frontend/vercel.json`](frontend/vercel.json) adds security headers.
- Uploads are mirrored in MongoDB (`media_blobs`) and served through `/uploads/...` when local disk files are absent. On Render's free plan, point UptimeRobot at `/api/health` every 14 minutes to avoid cold starts.

## Milestone history

<details>
<summary>M1/M2 gates and cut-offs (Nov–Dec 2026)</summary>

| When | Milestone / Gate |
|---|---|
| Fri 20/11/2026 | M1 submission — backend |
| Mon 07/12 22:00 | M2 Gate A — scaffold, design system, auth, shared UX |
| Tue 08/12 18:00 | M2 Gate B — Playwright vertical slice green |
| Thu 10/12 12:00 | Mandatory cut-off across 50 routes |
| Thu 10/12 18:00 | Bonus cut-off |
| Fri 11/12/2026 | M2 final submission (`develop -> main`) |

</details>

## Repository conventions

- Branch `feature/M2-<ID>-<description>` or `fix/...` from `develop`; PRs target `develop`, never push directly to `main` or `develop`.
- Use [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md); Sayed reviews all PRs, Mohannad (`P5`) reviews Sayed's.
- Log every AI-assisted change in [`AI_PROMPTS.txt`](AI_PROMPTS.txt) (§11.1), with no secrets.

## Layout

```text
backend/              NestJS 11 + Mongoose 8 API, seed data, unit/E2E suites
frontend/             Next.js 16 App Router (Meridian UI), OpenAPI types, Vitest/Playwright
docs/
  api/                148 endpoints and exported openapi.json (121 paths)
  frontend/           routes.csv (50 App Router routes)
  adr/                Architecture Decision Records 0001..0009
  audit/              Requirements, evaluation and UI audits
  brand/              Logo sources, SVGs and regeneration scripts
  design/             data-model.md, modules.md, itineraries.md, gap-report.md
  plan/, plan-m2/     M1/M2 per-member lane briefs (P1..P8)
  research/           Airline UX studies
  requirements/       Requirements.xlsx, Project Description PDF & Markdown
scripts/              open-issues.ps1 (M1), open-m2-issues.ps1 (M2)
.github/              CI workflow & PR template
render.yaml           Render Blueprint for the API service
PRODUCT.md  GLOSSARY.md  AI_PROMPTS.txt  .env.example
```
