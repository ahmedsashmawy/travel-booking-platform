# Frontend — Itinera

Next.js 16 App Router + React 19 + TypeScript + Tailwind CSS v4 client for Itinera. Visual system: [`DESIGN.md`](DESIGN.md) (Meridian, Light + Obsidian Atlas dark, WCAG 2.2 AA).

## Local setup

Requires Node 26 and the backend running on `http://localhost:3000`.

```bash
cp .env.example .env.local
npm install
npm run gen:api   # src/lib/api/schema.d.ts from ../docs/api/openapi.json
npm run dev       # http://localhost:3001, proxies /api/* and /uploads/* to :3000
```

| Variable | Purpose |
|---|---|
| `BACKEND_INTERNAL_URL` | Server-only origin for SSR and rewrites |
| `NEXT_PUBLIC_APP_URL` | Public URL of this app |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Stripe test-mode publishable key |
| `NEXT_PUBLIC_PLATFORM_CURRENCY` | Client-side money formatting; keep in sync with backend `PLATFORM_CURRENCY` |
| `PLAYWRIGHT_BASE_URL` | Optional E2E base URL; defaults to `NEXT_PUBLIC_APP_URL` |

## Scripts

| Command | Does |
|---|---|
| `npm run dev` | Next dev server on `:3001` |
| `npm run build` | Production build |
| `npm run start` | Serve the production build on `:3001` |
| `npm run lint` | ESLint (Next 16 + React Compiler rules) |
| `npm run typecheck` | `next typegen && tsc --noEmit` |
| `npm test` | Vitest |
| `npm run test:e2e` | Playwright |
| `npm run gen:api` | Regenerate OpenAPI types |

## Architecture

- **Routes** live in `src/app`; 50 routes across public, auth/account, flights, hotels, bookings, itineraries, blog, admin and moderator consoles. [`../docs/frontend/routes.csv`](../docs/frontend/routes.csv) is the route contract.
- **Features** live in `src/features/<domain>` as client islands; shared components in `src/components/{ui,kibo,shared}`; API/auth/format helpers in `src/lib`.
- **Rendering matrix ([ADR-0009](../docs/adr/0009-rendering-strategy-matrix.md)):** ISR for `/`, `/blog/[id]`, `/authors/[id]`, `/itineraries/public/[id]`; SSR/SSR+Client for everything authenticated. ISR pages use cookie-free `publicIsrFetch()` and never call `cookies()`/`headers()`.
- **API access ([ADR-0008](../docs/adr/0008-nextjs-bff-cookie-forwarding.md)):** browser code uses relative `/api/...` through `apiFetch`/`apiClient`; Server Components forward cookies with `serverApiFetch()`. No tokens in `localStorage` or `sessionStorage`.
- **Generated types:** `src/lib/api/schema.d.ts` is generated from `docs/api/openapi.json` and committed. Re-run `npm run gen:api` when the contract changes; never hand-edit it.
- **Design:** use semantic tokens (`bg-background`, `text-muted-foreground`, …), never hardcoded hex; follow `DESIGN.md` for motion, icons and the banned-pattern checklist.

## Testing

```bash
npm test           # Vitest (93 files), jsdom
npm run test:e2e   # Playwright: tests/auth.spec.ts, tests/gate-b.spec.ts, tests/theme-a11y.spec.ts
```

Playwright needs the backend on `:3000` with seeded data and a running frontend on `:3001` (or set `PLAYWRIGHT_BASE_URL`); install browsers once with `npx playwright install chromium`. CI runs typecheck, lint, Vitest and build only — E2E is local.

## Deployment (Vercel, optional)

The project was **not deployed**. To deploy `frontend/`, set Root Directory `frontend` and configure:

- `BACKEND_INTERNAL_URL` — Render API URL
- `NEXT_PUBLIC_APP_URL` — Vercel URL
- `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` — Stripe test-mode `pk_test_...`
- `NEXT_PUBLIC_PLATFORM_CURRENCY` — `EGP`

`next.config.ts` rewrites `/api/*` and `/uploads/*` to the backend, so cookies stay same-origin; `vercel.json` adds `nosniff`, `strict-origin-when-cross-origin` and `DENY` frame headers.
