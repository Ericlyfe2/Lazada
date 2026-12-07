# Lazaada: project understanding and work log

This file is the running record of the project. Part 1 explains how it works. Part 2 logs what has
been done. **Every piece of work done from now on gets a new entry in the log, and Part 1 is updated
when behaviour changes.** Last updated: 2026-12-07.

---

# Part 1: Understanding

## 1. What it is

A mobile-first marketplace modelled on Lazada, named **Lazaada**, aimed at Ghana. Shoppers browse,
search, add to cart, check out, and view orders and a wishlist. Admins manage products, categories,
sellers and exchange rates. Prices are stored in Ghana cedis only and can be *displayed* in GHS, USD or GBP.

No online payment is taken. "Mobile Money" and "Cash on delivery" are both pay-on-delivery, and the
chosen option is not even sent to the API.

## 2. Layout

pnpm monorepo (`pnpm@12.26.0`, Node 22+), three packages:

| Package | What it holds |
|---|---|
| `packages/shared` | Money maths, currency constants, DTO types, Zod request schemas |
| `packages/api` | Express 5 + Prisma + PostgreSQL 16 + Redis 7 (ioredis), argon2, JWT |
| `packages/web` | React 19 + Vite 6 + React Router 7 + TanStack Query v5 + Tailwind v4 |

Root: `vercel.json`, `docker-compose.yml`, `.env.example`, `.npmrc` (`node-linker=hoisted`),
`.github/workflows/ci.yml`, `eslint.config.js`.

## 3. Money rules (the most important invariant)

- Every amount is an **integer in pesewas** (BIGINT columns named `*_minor`). Never a float.
- Rates are integers scaled by 1e8, meaning "target units per 1 GHS".
- `convertMinor` in `shared/src/money.ts` is the only conversion function (rounds half away from zero).
- `convertCart` converts the total once and spreads the rounding remainder over the largest lines, so
  lines always add up to the total.
- The API formats every amount and returns a `Money` object; the web app prints `formatted`.
  (Exception: the demo catalogue formats its own GHS strings.)
- An order freezes `displayCurrency` and `fxRateScaled` when placed and is always shown at that rate.
- `fx_rates` is an append-only ledger. Rate lookup: Redis, then newest row, otherwise fall back to
  showing GHS rather than guessing. A rate older than 36 hours is flagged stale.

## 4. Data model (`api/prisma/schema.prisma`)

User, RefreshToken, Seller (`isMall`), Category (tree), Product (status DRAFT/ACTIVE/ARCHIVED),
ProductImage, ProductVariant (price delta, stock), FxRate, Cart (user or guest session), CartItem,
Address, Order, OrderItem, Review (one per user per product), WishlistItem.

A second migration, `20261206081702_search_index`, adds a full-text GIN index on product titles.
It must sort after the init migration.

## 5. API

Entry points: `src/index.ts` (Vercel; adds `/__ping`), `src/local.ts` (dev and start; listens and runs
an hourly FX job). Both use `createApp()`.

If environment variables are invalid: locally the process exits; on Vercel `/api` and `/health`
return `503 CONFIG_MISSING` listing the missing names.

Request pipeline under `/api/v1`: `optionalAuth` (bearer token) then `currencyMiddleware`
(`?currency=`, then `X-Currency` header, then the user's saved preference, then GHS).

| Area | Routes |
|---|---|
| Currency | `GET /currencies`, `GET /fx/rates` |
| Catalogue | `GET /products`, `/products/:slug`, `/categories`, `/sellers/:slug`, `/home`, `/mall` |
| Auth | `POST /auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`; `GET /me`; `PATCH /me/preferences` |
| Cart | `GET /cart`; `POST /cart/items`; `PATCH`/`DELETE /cart/items/:id` |
| Orders | `POST /orders`; `GET /orders`, `/orders/:id` |
| Wishlist, reviews | `GET /wishlist`; `POST`/`DELETE /wishlist/:productId`; `POST /reviews` |
| Admin | `/admin/products`, `/categories`, `/sellers`, `/fx-rates` (admin only) |
| Cron | `GET /internal/fx-refresh`, `/internal/new-arrivals` (needs `Authorization: Bearer $CRON_SECRET`) |

Key behaviour:
- **Sessions:** 15-minute access token (JWT) plus a 30-day httpOnly refresh cookie. Refresh tokens are
  random, stored hashed and rotated; reusing an old one revokes all of that user's sessions.
- **Guest cart:** signed `sid` cookie; merged into the user's cart at sign-in.
- **Every sign-in resets the saved display currency to GHS.**
- **Feed cache:** Redis `feed:<version>:<sha1(query)>`, 60s. Only base-currency data is cached.
  Admin and review writes bump the version. Redis failures are ignored and Postgres is used.
- **Pagination:** cursor based; sorts are sold, price_asc, price_desc, newest.
- **Auth rate limit:** 20 per minute per IP, in memory.
- **Errors:** `{ error: { code, message, details? } }`.
- **Web serving:** the API also serves the built web app (`lib/web.ts`) with an SPA fallback.

## 6. Web app

Routes: `/`, `/mall`, `/account`, `/messages` (placeholder), `/search`, `/c/:slug`, `/p/:slug`,
`/cart`, `/checkout`, `/orders`, `/wishlist`, `/login`, `/register`, `/admin/*`. All but Home are lazy loaded.

- **Providers:** Query, then Auth, then Currency.
- **Currency:** every new visit opens in GHS. `?currency=` or the switcher lasts for the tab
  (`sessionStorage`). Signing in switches back to GHS.
- **Early fetch:** a script in `index.html` starts the Home requests before the JS bundle loads.
- **Visuals:** `HeroFx` animated backdrops, `ScrollReveal` (below-the-fold fade-in), both respect
  reduced motion. `PromoBanners` and `BrandStrip` on Home and Mall are hard-coded content.
- **MoreProducts:** product grid at the foot of Cart, Account, Wishlist, Orders and Product pages.
- **Demo fallback (`lib/demo.ts`):** when the API fails, Home and product feeds (not text searches)
  show made-up GHS products instead of an error.

## 7. Seed and daily products

- `db/catalog.ts` generates deterministic dummy products (8 categories, 12 sellers, picsum images).
- `pnpm db:seed` **wipes the database**, then creates 1000 products, 30 days of rates, and a demo
  shopper and admin (logins are in `db/seed.ts`).
- The `new-arrivals` cron adds 48 products a day and does nothing if run twice.

## 8. Run and verify locally

```powershell
pnpm install
docker compose up -d
pnpm --filter @lazaada/api prisma migrate deploy
pnpm db:seed
pnpm --filter @lazaada/api dev
pnpm --filter @lazaada/web dev
```

```powershell
pnpm lint; pnpm typecheck; pnpm test
pnpm --filter @lazaada/web test:e2e
```

Tests: money unit tests (shared), API tests for storefront, auth and orders, admin, feed cache, cron
and web serving, and 4 Playwright end-to-end tests.

## 9. Deployment

- GitHub: https://github.com/Ericlyfe2/Lazada (branch `main`). Vercel redeploys on push.
- `vercel.json`: one service, `app`, rooted at `packages/api` (Express). The build puts the web app in
  `packages/api/public` and runs `prisma generate`. Daily crons at 06:00 (rates) and 07:00 (new products).
- Vercel Hobby only allows daily crons.
- Required variables: `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, `JWT_REFRESH_SECRET`,
  `FX_PROVIDER_URL`, `FX_PROVIDER_KEY`, `BASE_CURRENCY=GHS`, `SUPPORTED_CURRENCIES=GHS,USD,GBP`,
  plus `CRON_SECRET` for the crons.
- State at last check (2026-12-06): the web app loaded on a Vercel URL but had no working database.
  The owner still needs a hosted Postgres and Redis and the variables above.

## 10. Known issues (found while reading the code, 2026-12-07)

**Serious**
1. **Migration order: fixed and verified 2026-12-07.** The search index migration ran before the
   tables existed, so fresh databases could not be set up. It has been renamed to run after init.
2. **CI: fixed 2026-12-07.** `6e60a09` is the first fully green run (migrate, seed, lint, typecheck,
   tests, end-to-end).
3. **Stock is never reduced** when an order is placed, and quantity is not checked against stock.

**Smaller**
- The demo fallback hides real API failures, ignores the selected currency and category, and its
  products cannot be opened or added to the cart.
- Mall, Product, Cart and Orders have no demo fallback of their own and still show errors without an API.
- `JWT_REFRESH_SECRET` is required but not used.
- Checkout's payment choice is not saved.
- README is out of date (says the seed makes 120 products); a comment in `jobs/fetchRates.ts` says
  rates go stale after 24h (it is 36h).
- `esbuild` is still a dev dependency of the API although the bundle step was removed.
- The demo fallback, banners and extra product grids pass CI, but have not been looked at in a browser.
- The `.npmrc` fix for Vercel's missing `@prisma/client` has not been confirmed against a log.

---

# Part 2: Work log

## 2026-12-06 (from git history and the build sessions)

| Commit | Work |
|---|---|
| `59cbe98` | Built the marketplace: API, web app, admin, feed cache, performance work, cedi defaults, animations |
| `d42b944` | Vercel multi-service configuration |
| `0264c06`, `966c366` | FX cron, then made daily for Vercel Hobby |
| `1aa7061` | Merged API and web into one deployable |
| `17c5299` | Bigger catalogue, daily new products, scroll animation, readable missing-variable errors |
| `fe8cea7` to `862ff0f` | Series of fixes for Vercel startup crashes; ended with a plain Express entry |
| `bafd424` | Flat `node_modules` for Vercel; also look for the web build in `packages/api/public` |
| `e3e536c` | Seed makes 1000 products and now fails loudly |
| `075f81d` | Demo products when the API is unreachable |
| `3253543` | Promo banners and brand strip on Home and Mall |
| `7f85af4` | Product grids on Cart, Account, Wishlist, Orders and Product pages |

## 2026-12-07

- Read through the project and created this `session.md`. Checked GitHub Actions history and found
  the migration-order bug (known issue 1). No code changed. This file is not committed yet.
- Fixed the migration order: renamed `20261206000001_search_index` to `20261206081702_search_index` and
  made it `CREATE INDEX IF NOT EXISTS`, so databases that applied the old name are not broken. Not tested
  against a database (Docker Desktop was not running).
- Committed and pushed the migration fix and this file.
- GitHub Actions run for `669d6a7`: migrate and lint passed (migration fix confirmed), typecheck failed.
- Added `prisma generate` and `pnpm db:seed` steps to `.github/workflows/ci.yml` to fix CI. Not yet run on
  GitHub (needs a push).
- Committed and pushed `6e60a09`. Every CI step passed.
- Added the Playwright MCP server for this project (`claude mcp add playwright npx @playwright/mcp@latest`,
  local config, outside the repo).
- Added the same Playwright MCP server to VS Code (`code --add-mcp`, user profile, outside the repo).
- Decision: the hosted Postgres will be **Supabase** (not Neon). No code change needed. Use the session
  pooler (port 5432) for migrate and seed, and the transaction pooler (port 6543, with
  `?pgbouncer=true&connection_limit=1`) as `DATABASE_URL` on Vercel. Turn off Supabase's Data API,
  because the Prisma tables have no row-level security.
- Switched back to **Neon** (replaces the Supabase decision above). Created Neon project `lazaada`
  (`twilight-moon-99846120`, organisation Eric, Postgres 16, aws-us-east-1). Added
  `scripts/setup-database.ps1`, which asks for the connection string, migrates and seeds. The database
  is still empty until the owner runs it. Vercel variables are not set. Not committed.
