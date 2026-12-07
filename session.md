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

No money is captured online. The chosen method ("Mobile Money" or "Cash on delivery") is sent to the
API and stored as a `PENDING` payment (`MOMO` or `COD`); an admin later marks it `PAID` or `REFUNDED`.

## 2. Layout

pnpm monorepo (`pnpm@12.26.0`, Node 22+), three packages:

| Package | What it holds |
|---|---|
| `packages/shared` | Money maths, currency constants, DTO types, Zod request schemas |
| `packages/api` | Express 5 + Prisma + PostgreSQL 16 + Redis 7 (ioredis), Neon Auth (JWT checked with `jose`) |
| `packages/web` | React 19 + Vite 6 + React Router 7 + TanStack Query v5 + Tailwind v4 |

Root: `vercel.json`, `docker-compose.yml`, `.env.example`, `.npmrc` (`node-linker=hoisted`),
`.github/workflows/ci.yml`, `eslint.config.js`, `neon.ts`. `neon.ts` declares the Neon services the
app uses: Neon Auth and the public-read `product-images` bucket. The root `@neon/config` and
`@neon/env` dependencies exist only for that file.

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

User (`authId` = Neon Auth id), RefreshToken (unused since Neon Auth), Seller (`isMall`, `status` PENDING/APPROVED/SUSPENDED, optional `owner`), Category (tree), Product (status DRAFT/ACTIVE/ARCHIVED),
ProductImage, ProductVariant (price delta, stock), FxRate, Cart (user or guest session), CartItem,
Address, Order, OrderItem, Shipment (one per seller in an order), Payment (one per order), Review (one per user per product), WishlistItem.

Four migrations, in order: `20261206081701_init` (tables), `20261206081702_search_index` (full-text GIN
index on product titles; must run after init), `20261207000000_neon_auth` (adds `authId`, makes the old
password nullable), and `20261208000000_marketplace` (seller status/owner, shipments, payment records,
`orderItem.sellerId`/`variantId`, with a backfill).

## 5. API

Entry points: `src/index.ts` (Vercel; adds `/__ping`), `src/local.ts` (dev and start; listens and runs
an hourly FX job). Both use `createApp()`.

If environment variables are invalid: locally the process exits; on Vercel `/api` and `/health`
return `503 CONFIG_MISSING` listing the missing names.

Request pipeline under `/api/v1`: `optionalAuth` (Neon Auth bearer token) then `currencyMiddleware`
(`?currency=`, then `X-Currency` header, then the user's saved preference, then GHS).

| Area | Routes |
|---|---|
| Currency | `GET /currencies`, `GET /fx/rates` |
| Catalogue | `GET /products`, `/products/:slug`, `/categories`, `/sellers/:slug`, `/home`, `/mall` |
| Account | `POST /auth/session` (after sign-in); `GET /me`; `PATCH /me/preferences` |
| Cart | `GET /cart`; `POST /cart/items`; `PATCH`/`DELETE /cart/items/:id` |
| Orders | `POST /orders`; `GET /orders`, `/orders/:id`; `POST /orders/:id/cancel` |
| Seller | `GET /seller/me`; `POST /seller/apply`; `POST /seller/uploads`; `/seller/products`; `/seller/orders` |
| Wishlist, reviews | `GET /wishlist`; `POST`/`DELETE /wishlist/:productId`; `POST /reviews` |
| Admin | `/admin/overview`, `/orders`, `/orders/:id/payment`, `/shipments/:id`, `/users`, `/products`, `/categories`, `/sellers`, `/fx-rates` (admin only) |
| Cron | `GET /internal/fx-refresh`, `/internal/new-arrivals` (needs `Authorization: Bearer $CRON_SECRET`) |

Key behaviour:
- **Stock:** the cart cannot exceed stock. Placing an order takes stock in one transaction (conditional
  decrement, so two buyers cannot both get the last item). Cancelling or returning puts it back.
- **Fulfilment:** each seller moves only their shipment: PROCESSING → SHIPPED → DELIVERED → RETURNED, or
  PROCESSING → CANCELLED. The order status follows the shipments. Shoppers can cancel while nothing has shipped.
- **Payments are records only** (Mobile Money or cash on delivery). No money is captured online; an admin
  marks a payment PAID (with a reference) or REFUNDED. The amount due drops when a seller cancels.
- **Shops:** a signed-in user applies; an admin approves or suspends. Only approved shops' products are
  visible or buyable. Sellers manage only their own products and shipments.
- **Photos:** an approved seller asks `POST /seller/uploads` for a five-minute signed PUT link, then the
  browser uploads straight to Neon Object Storage; the API only stores the resulting public URL. JPG, PNG
  or WebP, up to 5 MB. With no `S3_*`/`AWS_*` credentials the route answers `503 STORAGE_DISABLED`.
- **Sign-in:** Neon's managed Better Auth (email and password). The web app calls it with `@neon/auth`
  (`web/src/lib/auth.ts`); the API verifies its 15-minute EdDSA JWT against Neon's public keys and
  creates a `users` row on first use. Accounts and passwords live in Neon's `neon_auth` schema.
- An older account with the same email is only linked if Neon reports the email as verified.
- Without `NEON_AUTH_BASE_URL` the shop works but sign-in answers 503.
- **Admins:** sign up in the app, then run `pnpm make-admin <email>` against that database. An admin
  cannot change their own role (`409 OWN_ROLE`); payment status moves only PENDING → PAID → REFUNDED.
- **Guest cart:** signed `sid` cookie; merged into the user's cart at sign-in.
- **Every sign-in resets the saved display currency to GHS.**
- **Feed cache:** Redis `feed:<version>:<sha1(query)>`, 60s. Only base-currency data is cached.
  Admin and review writes bump the version. Redis failures are ignored and Postgres is used.
- **Pagination:** cursor based; sorts are relevance, sold, price_asc, price_desc, newest.
- **Errors:** `{ error: { code, message, details? } }`.
- **Web serving:** the API also serves the built web app (`lib/web.ts`) with an SPA fallback.

## 6. Web app

Routes: `/`, `/mall`, `/account`, `/messages` (placeholder), `/search`, `/c/:slug`, `/p/:slug`,
`/cart`, `/checkout`, `/orders`, `/wishlist`, `/sell` (seller), `/login`, `/register`, `/admin/*`. All but Home are lazy loaded.

Admin screens: overview, orders, users, products, categories, sellers and FX rates. The seller screen
(Products and Orders tabs) edits its own products inline, moves its own shipments, and can upload a
product photo through the signed link.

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
- Every generated product gets two variants (`Default` and `Premium`; the second costs 10% more).
- `pnpm db:seed` **wipes the database**, then creates 1000 products, 31 days of FX history plus two
  fresh rates. It makes no accounts (so it also removes any admins already made with `make-admin`).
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

Tests: money unit tests (shared), API tests for storefront, auth and orders, admin, marketplace, uploads,
feed cache, cron, environment config and web serving, and 5 Playwright end-to-end tests (two admin,
checkout, currency, marketplace).
Tests and CI use `scripts/fake-neon-auth.mjs`, an in-memory stand-in, never the real Neon Auth. Stop any
running dev servers before the end-to-end tests, or they are reused with the real Auth URL.

`pnpm build` (the root workspace build) currently fails for the API: `packages/api/package.json` runs
`tsc -p tsconfig.build.json`, but that file does not exist. Neither CI nor Vercel runs this script
(Vercel builds the web app and runs `prisma generate` directly), so production is unaffected.

## 9. Deployment

- GitHub: https://github.com/Ericlyfe2/Lazada (branch `main`). Vercel redeploys on push.
- `vercel.json`: one service, `app`, rooted at `packages/api` (Express). The build puts the web app in
  `packages/api/public` and runs `prisma generate`. Daily crons at 06:00 (rates) and 07:00 (new products).
- Vercel Hobby only allows daily crons.
- Required variable: `DATABASE_URL`. Needed to sign in: `NEON_AUTH_BASE_URL` (also read at build time).
  Optional: `REDIS_URL` (cache), `JWT_SECRET` (cart cookie; derived from the database URL if unset),
  `FX_PROVIDER_URL`/`FX_PROVIDER_KEY` (live rates), `CRON_SECRET` (daily crons), and the `S3_*`/`AWS_*`
  storage credentials (product photo uploads).
- State: the Neon database is migrated and loaded, `DATABASE_URL` and the `S3_*` values are set on
  Vercel, and the live site serves the API and web app (checked 2026-12-07). Sign-up, checkout and a
  real photo upload have not been tried on the live site yet.

## 10. Known issues (found while reading the code, 2026-12-07)

**Serious**
1. **Migration order: fixed and verified 2026-12-07.** The search index migration ran before the
   tables existed, so fresh databases could not be set up. It has been renamed to run after init.
2. **CI: fixed 2026-12-07.** `6e60a09` is the first fully green run (migrate, seed, lint, typecheck,
   tests, end-to-end).
3. **Stock: fixed 2026-12-07** (see Stock and Fulfilment above).

**Smaller**
- The demo fallback hides real API failures, ignores the selected currency and category, and its
  products cannot be opened or added to the cart.
- Mall, Product, Cart and Orders have no demo fallback of their own and still show errors without an API.
- Neon Auth: the browser flow has not been tried on screen against real Neon. Its session cookie is
  third-party, so some browsers may block it. Production needs the site added as a trusted domain and
  custom email (SMTP). There is no password reset screen.
- Locally the API reads `packages/api/.env` in preference to the root `.env`; both need the Auth URL.
- No online payment capture, seller payouts, or email notices. The admin and seller forms only handle
  one variant per product; there is no per-variant stock editor. A suspended shop's open orders must be
  handled by an admin.
- README is out of date (says the seed makes 120 products); a comment in `jobs/fetchRates.ts` says
  rates go stale after 24h (it is 36h).
- `esbuild` is still a dev dependency of the API although the bundle step was removed.
- The demo fallback, banners and extra product grids pass CI, but have not been looked at in a browser.
- The `.npmrc` fix for Vercel's missing `@prisma/client` has not been confirmed against a log.
- **`pnpm build` is broken for the API** (confirmed 2026-12-07): the script points at a missing
  `tsconfig.build.json` (`error TS5058`). A stale `packages/api/dist/server.cjs` is left over from the
  removed esbuild bundle step and is not produced by any current script.
- **Seeded products cannot have their stock edited in the UI.** The seed gives every product two
  variants, while `updateProduct` only accepts a stock change on a single-variant product and otherwise
  answers `409 HAS_VARIANTS`. There is no screen to edit each variant separately.
- `middleware/rateLimit.ts` exists but is never mounted. Sign-in rate limiting is Neon Auth's job.
- The CI seed step comment says "demo accounts"; the seed creates no accounts.
- `recordRate` has a redundant `rateScaled === RATE_SCALE * 0n` clause (always `0n`); the `<= 0n`
  check already covers it.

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
- Preference recorded: use the relevant skills on each task from now on.
- Replaced the app's own login with **Neon Auth** (owner's choice). Enabled it on Neon branch `main`
  (`neon.ts`, `neon deploy`). Migration `20261207000000_neon_auth` only adds `auth_id` and makes
  `password_hash` optional. Old passwords cannot be moved, so old accounts cannot sign in. Removed
  `argon2`, `jsonwebtoken` and the seeded demo and admin logins.
- Proved it against real Neon with a temporary script: sign up with the SDK, read the user from the SDK
  and from the local API, sign out. This found that the SDK's `token()` returns no token; the app uses
  `getSession().data.session.token`. Throwaway users (`probe-`, `debug-`, `shopper-test-` at
  example.com) remain in Neon Auth.
- Lint, typecheck, 45 unit and API tests and 4 end-to-end tests passed locally, using a temporary
  Postgres and a minimal Redis stand-in (Docker would not start). Committed, not pushed; CI not run.
- Checked Neon agent tooling against the official `neon` skill. Already installed: Neon CLI 9.15.0, the
  `neon-postgres@neon` Claude Code plugin (7 skills and the MCP server), and up-to-date user-level Neon
  skills. Installed nothing. The plugin's MCP server still needs signing in through `/mcp`.
- Set `NEON_AUTH_BASE_URL` on the Vercel project `lazada` (production and preview). It had no variables
  before, so the live site still lacks the database, Redis and secret settings. The JWKS URL needs no
  variable (the API derives it). Added `https://lazada-gules.vercel.app` as a trusted domain in Neon Auth and
  pushed the Neon Auth commit `bc41e31`.
- CI passed for `af7952e` and Vercel deployed it. The live pages load; `/health` returns 503 listing the
  seven missing variables.
- Fixed console errors on the live site. Stale CSS/JS after a redeploy: the page ETag was only file size
  and date, which Vercel keeps the same between builds, so browsers got 304 and kept the old page. The page
  is now sent with a content-based ETag (`lib/web.ts`, with a test). Added `hydrateFallbackElement` to
  silence the React Router warning. A `playwright-cli` sweep (31 page visits, guest and signed in, local
  production build) showed no errors or warnings; lint, typecheck, 46 tests and 4 end-to-end tests passed.
  The live 503s remain until the Vercel variables are set. Installed `@playwright/cli` globally.
- Neon database set up: migrations applied and seeded. The seed stopped at 940 of 1000 products when the
  connection dropped, before writing exchange rates; the two current rates (USD, GBP) were added by hand.
  There is no 30-day rate history.
- Built the roadmap items (admin operations, seller shops, stock and order integrity, fewer required
  settings), API tests written first. Migration `20261208000000_marketplace` (additive, backfills existing
  orders) is applied locally and on Neon. Lint, typecheck, 61 unit and API tests and 5 end-to-end tests
  pass locally (temporary Postgres and Redis stand-in); a sweep of the new screens showed no errors.
  Committed and pushed at the owner's request.
- Added product photo uploads (Neon Object Storage): `POST /seller/uploads` returns a 5-minute signed link
  (JPG, PNG or WebP, up to 5 MB) and the seller screen uploads straight to the `product-images` bucket,
  declared in `neon.ts`. Installed `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` and `dotenv`
  (which now loads `.env`). Variables: `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`,
  `S3_REGION` (or the `AWS_*` names). Lint, typecheck, 64 tests and 5 end-to-end tests passed. The bucket
  and storage key were set up afterwards (below).
- The owner pasted the Neon connection string, password included, into chat; it was not written to any
  file. Rotating that password is recommended.
- Created the `product-images` bucket (public read) on Neon branch `main` with the CLI, at the owner's
  request. No storage key has been created yet.
- Storage wired locally: the four `S3_*` values were copied from `.env.local` into `packages/api/.env`.
  A real upload through the app's signing code worked (200, public read matched), a bigger file than
  signed for was refused (403), and the test object was removed. The key pasted into chat
  (`lazaada-uploads`) is not used anywhere and should be revoked. Vercel variables were still to be set
  at that point (done later; see the live site check below).

## 2026-12-07 (live site check)

- Live site working: the owner added `DATABASE_URL` and the `S3_*` settings in Vercel and redeployed.
  `/health`, products, categories, rates and home return 200; a guest browser sweep showed no console
  errors and add-to-cart worked. Sign-up, ordering and photo upload have not been tried on the live site.
- Made the owner's live account (the only one) an admin in the Neon database.

## 2026-12-07 (full re-read and file update)

- Re-read the project end to end: root scripts and configs, `prisma/schema.prisma` and all four
  migrations, every API module/middleware/job, the shared money/DTO/schema package, the web app shell,
  providers, routes, library code and seller/admin screens, the seed and catalogue generator, the test
  suites, CI, Vercel, Docker and `neon.ts`.
- Checked git: the tree was clean on `main` at `0fea503` ("Add product photo uploads to Neon Object
  Storage") before this file was edited. This file was already current through that commit.
- Found and documented two new issues without changing code:
  - `pnpm --filter @lazaada/api build` fails with `error TS5058` because `tsconfig.build.json` is missing.
    Vercel and CI never run it, so the live build is unaffected.
  - Seeded products have two variants, but the admin/seller stock editor only works on single-variant
    products, so editing stock on a seeded product returns `409 HAS_VARIANTS`.
- Updated Part 1 with the Neon services declaration, the photo-upload route and flow, the admin/seller
  screens, the seed's two variants and 31-day rate history, the build warning, and the new known issues.
- Corrected stale statements found in the re-read: payment method is sent and stored (`MOMO`/`COD`),
  all four migrations are now listed, the `relevance` sort is included, the suite has 5 end-to-end
  tests, and deployment state now reflects `DATABASE_URL`/`S3_*` being set on Vercel with a working
  live site.
- No application code was changed in this session; only this file.
- Verified `pnpm typecheck` passes for all three packages after the re-read (no code was changed).
- Fixed admin tabs being cut off (Accounts, FX rates could not be reached with a mouse): they now wrap.
