# Lazaada: project understanding and work log

This file is the running record of the project. Part 1 explains how it works. Part 2 logs what has
been done. **Every piece of work done from now on gets a new entry in the log, and Part 1 is updated
when behaviour changes.** Last updated: 2026-12-09 (Part 1 brought up to date with `main` at `75559e3`).

---

# Part 1: Understanding

## 1. What it is

A mobile-first marketplace modelled on Lazada, named **Lazaada**, aimed at Ghana. Shoppers browse,
search, add to cart, check out, and view orders and a wishlist. Shop owners apply to sell, list products
and fulfil their own orders. Admins approve shops and manage products, categories, exchange rates,
commission, payments and payouts. Prices are stored in Ghana cedis only and can be *displayed* in GHS,
USD or GBP.

No money is captured or sent by the app. The chosen method ("Mobile Money" or "Cash on delivery") is
stored as a `PENDING` payment (`MOMO` or `COD`). Lazaada collects from the customer, an admin records
that by hand, and an admin later records the transfer made to each shop (see Money flow).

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

Also at the root: `turbo.json` (only `typecheck` is tagged `ci`, for Vercel CI), `scripts/` (the fake Neon
Auth server and `setup-database.ps1`), and `.agents/skills/setup` with `skills-lock.json` (the installed
Vercel CI setup skill).

No scratch files should be committed. `cookies.txt` and `test-out-currency.txt` were present earlier as
local debug artifacts and were deleted during the 2026-12-08 verification pass.

## 3. Money rules (the most important invariant)

- Every amount is an **integer in pesewas** (BIGINT columns named `*_minor`). Never a float.
- Rates are integers scaled by 1e8, meaning "target units per 1 GHS".
- `convertMinor` in `shared/src/money.ts` is the only conversion function (rounds half away from zero).
- `convertCart` converts the total once and spreads the rounding remainder over the largest lines, so
  lines always add up to the total.
- The API formats every amount and returns a `Money` object; the web app prints `formatted`.
- An order freezes `displayCurrency` and `fxRateScaled` when placed and is always shown at that rate.
- `fx_rates` is an append-only ledger. Rate lookup: Redis, then newest row, otherwise fall back to
  showing GHS rather than guessing. A rate older than 36 hours is flagged stale.

## 4. Data model (`api/prisma/schema.prisma`)

User (`authId` = Neon Auth id; `facebookId` = server-verified Facebook user id; also `firstName`,
`lastName`, `phone`, `lastLoginAt`, and staff access: `isAdmin` plus `adminRole`), RefreshToken (unused since Neon Auth), Seller (`isMall`, `status`
PENDING/APPROVED/SUSPENDED/REJECTED, optional `owner`),
Category (tree), Product (status DRAFT/ACTIVE/ARCHIVED), ProductImage, ProductVariant (price delta,
stock), FxRate, Cart (user or guest session), CartItem, Address, Order, OrderItem, Shipment (one per
seller in an order, with its frozen commission), Payment (one per order, `verified` flag, status
PENDING/PAID/REFUNDED/VOID), PaymentEvent (append-only history), Payout, Refund (append-only record of
money returned), CommissionRate, Review (one per user per product), WishlistItem, AdminAction (append-only
staff change log: actor, role held, action, record type/id, sent data, `before` snapshot, result).
`Seller.commissionBps` is a shop's own rate (empty means the platform rate).

Thirteen migrations, in order:

1. `20261206081701_init` — tables.
2. `20261206081702_search_index` — full-text GIN index on product titles; must run after init.
3. `20261207000000_neon_auth` — adds `authId`, makes the old password nullable.
4. `20261208000000_marketplace` — seller status/owner, shipments, payment records,
   `orderItem.sellerId`/`variantId`, with a backfill.
5. `20261210000000_auth_profile` — adds `users.first_name`, `last_name`, `phone`, `last_login_at`.
6. `20261211000000_facebook_auth` — adds `users.facebook_id` with a unique index.

7. `20261212000000_payouts` — payouts and per-shipment commission.
8. `20261213000000_finance` — shop rates, payment history, `payments.verified`, platform rate history.
9. `20261214000000_admin_actions` — admin activity log.
10. `20261215000000_shop_onboarding` — application details, `REJECTED`, status reason.
11. `20261216000000_refunds` — refund records.
12. `20261217000000_admin_roles` — `AdminRole` enum, `users.admin_role`, backfills existing admins to
    `SUPER_ADMIN`, and a check constraint that access and a role always travel together.
13. `20261218000000_audit_detail` — four nullable columns on `admin_actions` (`actor_role`,
    `entity_type`, `entity_id`, `before`) so an entry records the role held, the record touched and the
    sent fields as they were.

All thirteen are applied to both the local Docker database and the Neon database (checked with
`prisma migrate status` on 2026-12-09). Nothing runs migrations on deploy: apply them with
`prisma migrate deploy` (using `DATABASE_URL_UNPOOLED`) before merging code that needs them.

## 5. API

Entry points: `src/index.ts` (Vercel; adds `/__ping`), `src/local.ts` (dev and start; listens and runs
an hourly FX job). Both use `createApp()`.

If environment variables are invalid: locally the process exits; on Vercel `/api` and `/health`
return `503 CONFIG_MISSING` listing the missing names.

Request pipeline under `/api/v1`: `optionalAuth` (Neon Auth bearer token) then `currencyMiddleware`
(`?currency=`, then `X-Currency` header, then the user's saved preference, then GHS).

`optionalAuth` reads `sub`, `email`, `emailVerified`, `banned` and `name` from the Neon JWT. On the
first request for an account it creates the `users` row; the JWT's single display `name` is split on
the first space into `firstName`/`lastName` (`modules/auth/users.ts`). A verified email is not required.
An older account with the same email (no `authId`) is only linked when Neon reports it as verified;
otherwise `409 ACCOUNT_LINK_REQUIRED`.

| Area | Routes |
|---|---|
| Currency | `GET /currencies`, `GET /fx/rates` |
| Catalogue | `GET /products`, `/products/:slug`, `/categories`, `/sellers/:slug`, `/home`, `/mall` |
| Account | `POST /auth/session` (after sign-in/verification/OAuth); `POST /auth/logout`; `GET /auth/providers`; `GET /me`; `PATCH /me/preferences`; `PATCH /auth/profile` |
| Facebook | `POST /auth/facebook/start` (returns the authorize URL); `GET /auth/facebook/callback` |
| Cart | `GET /cart`; `POST /cart/items`; `PATCH`/`DELETE /cart/items/:id` |
| Orders | `POST /orders`; `GET /orders`, `/orders/:id`; `POST /orders/:id/cancel` |
| Seller | `GET /seller/me`; `POST /seller/apply`; `POST /seller/uploads`; `/seller/products`; `/seller/orders`; `GET /seller/earnings` |
| Wishlist, reviews | `GET /wishlist`; `POST`/`DELETE /wishlist/:productId`; `POST /reviews` |
| Admin | `/admin/overview`, `/orders` (paged, searchable), `/orders/:id/payment`, `/orders/:id/refunds`, `/shipments/:id`, `/users` (paged, searchable), `/products` (paged, searchable), `/products/sellers`, `/categories`, `/sellers`, `/sellers/:id`, `/fx-rates`, `/payouts`, `/finance`, `/commission[/sellers/:id]`, `/payments`, `/payments/:orderId`, `/activity` (staff only; each route names the permission it needs) |
| Cron | `GET /internal/fx-refresh`, `/internal/new-arrivals` (needs `Authorization: Bearer $CRON_SECRET`) |

Key behaviour:
- **Stock:** the cart cannot exceed stock. Placing an order takes stock in one transaction (conditional
  decrement, so two buyers cannot both get the last item). Cancelling or returning puts it back.
- **Fulfilment:** each seller moves only their shipment: PROCESSING → SHIPPED → DELIVERED → RETURNED, or
  PROCESSING → CANCELLED. The order status follows the shipments. Shoppers can cancel while nothing has shipped.
- **Payments are records only** (Mobile Money or cash on delivery). An admin marks a payment PAID (with a
  reference) or REFUNDED. Each change adds a `payment_events` row. `payments.verified` stays false for
  anything recorded by hand; only a payment provider may set it, and none is integrated. One transfer
  reference cannot pay two orders (`409 REFERENCE_USED`). The amount due drops when a seller cancels; if
  every item is cancelled before payment the order's payment becomes `VOID` with amount 0.
- **Money flow:** commission defaults to 10% of a shop's item total (delivery fees stay with Lazaada). An
  admin sets the platform rate or a shop's own rate (0 to 50%), frozen on each shipment when the order is
  placed. A shipment is due to the shop once it is DELIVERED and the order is PAID. The admin sends the
  money outside the app and records it (`POST /admin/payouts`; the amount must equal what is owed, and the
  shop row is locked so nothing is paid twice). A return or refund after payout is deducted from the next
  one, so a balance can be negative. Payouts accept hand-recorded (unverified) payments.
- **Finance:** `GET /admin/finance` totals what was collected, verified, earned, owed, paid and to refund.
- **Refunds:** recording a payment or refund needs a transaction reference. `refunds` rows are only added.
  `POST /admin/orders/:id/refunds` records exactly what is owed back for cancelled or returned shipments
  (paid amount, less what is kept, less earlier refunds); marking an order REFUNDED records the whole rest
  and cancels/restocks any parcel that never shipped, so the order does not stay `PROCESSING`. A refunded
  order's remaining parcels can only be cancelled, not shipped.
- **Admin activity:** every admin change is logged before it runs, with the sender, the data sent and the
  result (`GET /admin/activity`, latest 200). Each entry also keeps the role held, the record touched
  (`entityType`/`entityId`) and the sent fields' `before` values, read as the request arrives. Older
  entries have none of the newer columns. `make-admin` is not logged.
- **Reviews:** only after the product was delivered to that user (`403 NOT_PURCHASED`).
- **Shops:** a signed-in user applies (name, city, contact name, phone, description; optional category,
  address, return policy). An admin approves, rejects (reason required; the owner may apply again) or
  suspends. A status decision applies only to the status it was decided on, so two admins cannot both
  decide from a stale screen (`409 STATUS_NOT_ALLOWED`). A suspended shop can finish open orders and see
  earnings but cannot add or edit products.
  Admin-created shops need an existing account without a shop. Only approved shops' products are
  visible or buyable. Sellers manage only their own products and shipments.
- **Photos:** an approved seller asks `POST /seller/uploads` for a five-minute signed PUT link, then the
  browser uploads straight to Neon Object Storage; the API only stores the resulting public URL. JPG, PNG
  or WebP, up to 5 MB. With no `S3_*`/`AWS_*` credentials the route answers `503 STORAGE_DISABLED`.
- **Sign-in:** two real paths, one account store.
  - **Email/password, Google, verification and password reset** run in Neon's managed Better Auth. The
    web app calls it with `@neon/auth` (`web/src/lib/auth.ts`); the API verifies its 15-minute EdDSA JWT
    against Neon's public keys and creates a `users` row on first use. Accounts and passwords live in
    Neon's `neon_auth` schema.
  - **Facebook** runs in this API (`modules/auth/facebook.ts`), because Managed Better Auth offers only
    Google, GitHub, Vercel, Microsoft, Apple and Discord. `POST /auth/facebook/start` stores a signed,
    httpOnly `lz_fb_state` cookie (state + safe `next`, 10 minutes) on path `/api/v1/auth/facebook` and
    returns the Facebook authorize URL. The callback checks the state, exchanges the code with the app
    secret, validates the token with `debug_token` (valid, issued to this app, same user id), then reads
    `id,name,email` with an `appsecret_proof`. Only then does it match by `facebookId`, then by verified
    email, then create the row. It refuses to join by email an account that has an email/password or Google sign-in. It sets a 30-day HS256 `lz_session` cookie (httpOnly, SameSite=Lax,
    Secure in production, keyed from `JWT_SECRET`) and redirects to the web app's `/auth/callback`.
    No Facebook access token is stored, and nothing from the browser is trusted.
  - `GET /auth/providers` reports `{ google, facebook }` from the environment so the UI never shows a
    button that cannot work. `POST /auth/logout` clears the Facebook cookie.
  - A rejected/cancelled Facebook redirect returns to `/login?oauth=cancelled|failed|unavailable|email`.
  - `users.facebookId` and `users.authId` are separate unique keys, so one person keeps one account
    whichever provider they use.
- **Profile:** `PATCH /auth/profile` saves first name, last name and optional phone from the shop's side
  (`profileSchema`: names required, 1–60 chars; phone optional, `^\+?[0-9 ()-]{6,30}$`). `POST
  /auth/session` stamps `lastLoginAt` and resets the display currency to GHS.
- **Rate limits:** `middleware/rateLimit.ts` (in-memory fixed window, skipped when `NODE_ENV=test`) is now
  mounted on the auth routes: `/auth/session` 30/min, `/me` 180/min, `/me/preferences` 60/min,
  `/auth/profile` 30/min.
- On Vercel the app trusts the forwarded visitor address, so limits apply per visitor, per instance.
- Without `NEON_AUTH_BASE_URL` the shop works but sign-in answers 503.
- **Staff roles:** sign up in the app, then run `pnpm make-admin <email>` against that database. That
  account becomes `SUPER_ADMIN`. A super admin can give another account one of `SHOP_MANAGER`,
  `PRODUCT_MANAGER`, `ORDER_MANAGER`, `FINANCE_MANAGER`, `SUPPORT_AGENT` or `MARKETING_MANAGER`
  (`PATCH /admin/users/:id` with `{ isAdmin: true, role }`, or `{ isAdmin: false }` to remove access).
  `shared/src/permissions.ts` holds the role-permission table; every admin route names the permission it
  needs (`requirePermission`), which is re-read from the database on each request, so a change applies
  at once. `GET /me` reports `adminRole`. The acting admin cannot change their own role (`409
  OWN_ROLE`), and only a super admin can change anyone's. Payment status moves only PENDING → PAID →
  REFUNDED.
- **Guest cart:** signed `sid` cookie; merged into the user's cart at sign-in.
- **Every sign-in resets the saved display currency to GHS.**
- **Feed cache:** Redis `feed:<version>:<sha1(query)>`, 60s. Only base-currency data is cached.
  Admin and review writes bump the version. Redis failures are ignored and Postgres is used. The client
  now disables the offline queue and uses 2s connect/command timeouts, so a missing Redis adds no latency.
- **Pagination:** cursor based; sorts are relevance, sold, price_asc, price_desc, newest.
- **Prices and fees:** the cart is repriced to the current price, and an order placed with an old price is
  refused (`409 PRICE_CHANGED`). Standard shipping is GH₵15 (free if every item ships free), express GH₵35. "Coins" shown on
  eligible items are 2% of the price and are display only.
- **Home and Mall:** the flash sale is the top discounted products with a countdown that rolls every 3
  hours. Trending searches, the GH₵50 voucher, the Mall trust bar and tabs are fixed values.
- **Search:** Postgres full-text OR `ILIKE` on the title, capped at 2000 matching ids. `relevance` sorts
  the same as `sold`.
- **Errors:** `{ error: { code, message, details? } }`.
- **Web serving:** the API also serves the built web app (`lib/web.ts`) with an SPA fallback.

## 6. Web app

Routes: `/`, `/mall`, `/account`, `/messages` (placeholder), `/search`, `/c/:slug`, `/p/:slug`,
`/cart`, `/checkout`, `/orders`, `/wishlist`, `/sell` (seller), `/login`, `/register`,
`/forgot-password`, `/reset-password`, `/verify-email`, `/auth/callback`, `/terms`, `/privacy`,
`/admin/*`. All but Home are lazy loaded.

Admin screens: overview (money and recent activity), orders, payments, users, products, categories,
sellers, payouts, finance, FX rates and activity. Orders, products and accounts are paged and searchable
on the server; payments lists every payment with status/method/verification filters, search, pagination
and an expandable history; it labels a hand-recorded payment as such and reserves "Provider verified" for
a provider confirmation. Each shop has a detail page (`/admin/sellers/:id`) with its details, product and
order counts, and — by permission — commission, money owed and the shop's change history. The admin shell
groups the sections in a sidebar (a drawer on phones), shows the staff role and hides sections the role
cannot open (the API refuses them anyway). The seller screen (Products, Orders and Earnings tabs) edits
its own products inline, moves its own shipments, and can upload a product photo through the signed link.

- **Providers:** Query, then Toast, then Auth, then Currency.
- **Guards (`app/guards.tsx`):** `GuestOnly` wraps the login, register, forgot-password, reset-password
  and verify-email routes and redirects a signed-in user to `?next=` (only safe internal paths) or to
  `homeFor(user)` (`/admin/overview` for admins, else `/account`). `RequireAuth` now wraps `/orders`,
  `/wishlist` and `/sell`, redirecting guests to `/login?next=<path>`; checkout keeps its own redirect.
- **Auth (`providers/AuthProvider.tsx`):** wraps Neon Auth. Supports email/password login (with
  `rememberMe`), registration (first/last name, optional phone), email OTP verification, resend,
  password reset by OTP, Google OAuth redirect with `/auth/callback`, Facebook through the API (which
  navigates to the returned URL), profile save, and logout (Neon sign-out plus `POST /auth/logout`).
  SDK errors are mapped to friendly messages (`authMessage`). `bootstrap()` exchanges either the Neon
  session or the Facebook cookie for a shop profile via `POST /auth/session`, sets `hasSession`, and
  notifies the currency provider.
  A `401` from any API call while signed in clears `hasSession` and fires `lazaada:session-expired`;
  `AuthProvider` then drops the user, so `RequireAuth` sends them to sign-in instead of leaving a
  half-signed-in shell.
  Google sign-ups have only one provider name; `fillProviderName` splits it and saves it to the shop
  profile. `saveProfile` also updates the Neon display name (`updateUser`) but never fails on that.
- **Auth screens:** shared `AuthLayout` (split-screen, mobile-first), `parts.tsx` (`SubmitButton`,
  `FormAlert`, `FormDivider`, `GoogleButton`, `FacebookButton`), plus `TextField` and `PasswordField`
  (visibility toggle, strength meter with `data-testid="password-strength"`). Login has "Remember me" and "Forgot
  password?"; registration requires first/last name, confirms the password, and requires accepting the
  Terms and Privacy Policy. `/terms` and `/privacy` are static legal pages. The sign-in and register
  pages ask `GET /auth/providers` and only render the Google/Facebook buttons the deployment can
  complete (Google is assumed while the answer loads; Facebook appears once confirmed). Facebook
  redirect failures show one of `/login?oauth=cancelled|failed|unavailable|email`.
- **Password policy (`lib/password.ts`):** at least 10 characters, upper and lower case, at least one
  digit, and not in a small common-password list. `passwordProblem` returns a user-facing message;
  `passwordStrength` scores 0–4. Covered by `lib/password.test.ts` (5 tests).
- **Auth helpers (`lib/authFlow.ts`):** `safeNext` (rejects `//evil.com` and absolute URLs), `homeFor`,
  `fullName`, `splitName`.
- **Account:** shows the full name plus email, a `ProfileSection` (view/edit first name, last name,
  phone; email is read-only), and the existing quick links and orders rails.
- **Toasts:** a small `ToastProvider`/`useToast` in `components/ui/Toast.tsx` (no third-party
  dependency); used by the profile save.
- **Shopper screens:** product page (image carousel, variants, add to cart, buy now, wishlist, reviews
  list), cart grouped by seller, one-page checkout, orders with status tabs and cancel. "Recently viewed"
  is kept in `localStorage`.
- **Placeholders (not working features):** Messages, image search, Claim Coins and the voucher claim,
  voucher codes in the cart, and the Account page's Coins/Vouchers/Wallet, games, channels, finance and
  "My Reviews" tiles.
- **Currency:** every new visit opens in GHS. `?currency=` or the switcher lasts for the tab
  (`sessionStorage`). Signing in switches back to GHS.
- **Early fetch:** a script in `index.html` starts the Home requests before the JS bundle loads.
- **Visuals:** `HeroFx` animated backdrops, `ScrollReveal` (below-the-fold fade-in), both respect
  reduced motion. `PromoBanners` and `BrandStrip` on Home and Mall are hard-coded content.
- **MoreProducts:** product grid at the foot of Cart, Account, Wishlist, Orders and Product pages.
- **API failures** show an error; there is no demo catalogue.

## 7. Seed and daily products

- `db/catalog.ts` generates deterministic dummy products (8 categories, 12 sellers, picsum images).
- Every generated product gets two variants (`Default` and `Premium`; the second costs 10% more).
- `pnpm db:seed` **wipes the database**, then creates 1000 products, 31 days of FX history plus two
  fresh rates. It makes no accounts (so it also removes any admins already made with `make-admin`).
- `/internal/new-arrivals` adds 48 demo products; it is no longer scheduled.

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

Tests: 155 API tests across 24 files, 20 shared unit tests (10 money, 5 permission matrix, 5 admin
schemas), 5 password-policy unit tests (web), and 27 Playwright tests across eight files (admin,
adminSweep, auth, checkout, currency, marketplace, outage, sessionResilience). Last full run:
2026-12-09, all green. The marketplace end-to-end test follows one shop from application to payout;
`adminSweep` opens every admin section as every staff role at phone and desktop widths and fails on
console errors, failed requests, broken images or sideways scrolling. Run tests against the Docker
database only (`docker compose up -d`): `.env.local` points at the live database.
Tests and CI use `scripts/fake-neon-auth.mjs`, an in-memory stand-in, never the real Neon Auth. It now
also supports verification OTP, password-reset OTP and `update-user`. Addresses ending
`@unverified.test` require verification; the stand-in accepts the code `123456` for both verify and
reset. Stop any running dev servers before the end-to-end tests, or they are reused with the real
Auth URL. Playwright's expect timeout is 15s.

`pnpm build` passes for all three packages. The API build now runs `prisma generate && tsc --noEmit`;
the old script that pointed at a missing `tsconfig.build.json` is gone.

## 9. Deployment

- GitHub: https://github.com/Ericlyfe2/Lazada (branch `main`). Vercel redeploys on push.
- `vercel.json`: one service, `app`, rooted at `packages/api` (Express). The build puts the web app in
  `packages/api/public` and runs `prisma generate`. One daily cron at 06:00 (rates).
- Vercel Hobby only allows daily crons.
- Required variable: `DATABASE_URL`. Needed to sign in: `NEON_AUTH_BASE_URL` (also read at build time),
  and `VITE_NEON_AUTH_URL` for the web build. Facebook Login needs `FACEBOOK_APP_ID` and
  `FACEBOOK_APP_SECRET`, plus `WEB_ORIGIN` and (usually) no `FACEBOOK_REDIRECT_URI` because it is
  derived from the request. Optional: `REDIS_URL` (cache), `JWT_SECRET` (cart cookie and the Facebook
  session cookie; derived from the database URL if unset), `RESEND_API_KEY`/`EMAIL_FROM` (welcome
  email), `FX_PROVIDER_URL`/`FX_PROVIDER_KEY` (live rates), `CRON_SECRET` (daily crons), and the
  `S3_*`/`AWS_*` storage credentials (product photo uploads).
- State: the Neon database is migrated (13 migrations, checked 2026-12-09), `DATABASE_URL` and the
  `S3_*` values are set on Vercel, and the live site serves the API and web app (checked 2026-12-07).
  Sign-up, checkout and a real photo upload have not been tried on the live site yet.
  **Live catalogue observation (2026-12-09):** all 953 products in Neon are `ARCHIVED` and none is
  `ACTIVE`, so the public storefront currently has nothing buyable. This is data, not code: restore or
  re-seed the catalogue before demoing the live shop. The live database also has 12 approved and 4
  suspended shops, 97 accounts, 8 orders and an empty `admin_actions` table.
- `main` is at `75559e3` (audit/log merge); the last recorded production check was for PR #17 at
  `f54971b`. Neon Auth no longer requires or sends email verification.
  Google sign-in still needs the provider configured in Neon Auth (a Google client id/secret);
  Facebook sign-in needs a Meta app id and secret plus its redirect URI registered. Until then the UI
  hides the Facebook button and the Google button fails at the redirect.

## 10. Known issues (found while reading the code)

**Serious**

1. **Migration order: fixed and verified 2026-12-07.** The search index migration ran before the
   tables existed, so fresh databases could not be set up. It has been renamed to run after init.
2. **CI: fixed 2026-12-07.** `6e60a09` is the first fully green run (migrate, seed, lint, typecheck,
   tests, end-to-end).
3. **Stock: fixed 2026-12-07** (see Stock and Fulfilment above).

**Open, found by reading the code on 2026-12-08 (not reproduced or tested)**

4. **Facebook account linking: fixed.** Facebook does not join an account that has its own sign-in.
5. **Rate limits shared by everyone on Vercel: fixed.** Counts are still held in memory in each instance.
6. **Reviews without a purchase: fixed.**
7. **Old cart prices honoured: fixed.**
8. Guest cart stock check and split stock edit: **fixed.** Still open: search results beyond 2000 matches
   are dropped before filtering and sorting.

**Open on the marketplace side**

- No payment provider, so no payment is ever verified and no money moves through the app.
- A part refund covers whole shipments only, not single items or goodwill amounts.
- Checkout has not been load-tested. Signed-in finance screens have not been tried on the live site.
- Email addresses are not verified, so someone can register with an address they do not own.

**Current work**

- The admin audit work is merged on `main` at `75559e3` (2026-12-09): permission-matrix enforcement,
  audit `before` snapshots, shop detail page, admin list paging/search, grouped sidebar, whole-order
  refund restocking, stale shop-decision protection and `/me` session resilience. Migration
  `20261218000000_audit_detail` is applied to Neon.
- The auth/profile overhaul and Facebook Login are committed and pushed on `main` (`0986b2b` and
  later verification commits), and the `auth_profile`/`facebook_auth` migrations are applied to Neon.
- `packages/web/e2e/debug-flow.spec.ts` was a leftover debugging test that only logged navigation and
  read `main` text; it asserted nothing and made a real account on every run. It was deleted during the
  2026-12-08 verification pass.
- Google sign-in is implemented through Neon Auth, but nothing in the repo configures the provider.
  Until a Google client id/secret is added in the Neon console (and the callback URI registered),
  the button will fail at the redirect. The API reports Google as available whenever
  `NEON_AUTH_BASE_URL` is set, so it cannot detect a missing provider configuration.
- Facebook sign-in is implemented end to end in the API, but has never been exercised against the
  real Facebook Graph API here: it needs a Meta app with `FACEBOOK_APP_ID`/`FACEBOOK_APP_SECRET` and
  the callback URI allow-listed. The flow is covered by API tests against a stand-in Graph server.
- Facebook introduces a second session mechanism (`lz_session` JWT cookie) next to Neon's session.
  It exists only because Managed Better Auth has no Facebook provider; both middlewares converge on
  `req.userId`. Logout clears both, and a Facebook-only user has no Neon session to end.
- Welcome email only; there is no password-changed or suspicious-login notice, and verification/reset
  mail is Neon Auth's own template, so its branding and deliverability depend on custom SMTP being
  configured in the Neon console.
- `cookies.txt` and `test-out-currency.txt` were stray scratch files; both were deleted in the
  2026-12-08 pass (`cookies.txt` could contain a live session cookie).

**Smaller**

- Neon Auth: the browser flow has not been tried on screen against real Neon with this new UI. Its
  session cookie is third-party, so some browsers may block it. Production needs the site added as a
  trusted domain and custom email (SMTP) for verification and reset codes to be delivered.
- Locally the API reads `packages/api/.env` in preference to the root `.env`; both need the Auth URL.
- No online payment capture or email notices. The admin and seller forms only handle
  one variant per product; there is no per-variant stock editor. A suspended shop's open orders must be
  handled by an admin.
- A comment in `jobs/fetchRates.ts` says rates go stale after 24h; the real window is 36h
  (`modules/currency/service.ts`). The README now documents the auth screens and the 1000-product seed.
- `esbuild` is still a dev dependency of the API although the bundle step was removed.
- The banners and extra product grids pass CI, but have not been looked at in a browser.
- The `.npmrc` (`node-linker=hoisted`) fix for Vercel's missing `@prisma/client` is confirmed by the
  green CI run and the working live deploy.
- A stale `packages/api/dist/server.cjs` is left over from the removed esbuild bundle step and is not
  produced by any current script. `pnpm build` itself passes (fixed; see section 8).
- **Seeded products cannot have their stock edited in the UI.** The seed gives every product two
  variants, while `updateProduct` only accepts a stock change on a single-variant product and otherwise
  answers `409 HAS_VARIANTS`. There is no screen to edit each variant separately.
- The CI seed step comment says "demo accounts"; the seed creates no accounts.
- `recordRate` has a redundant `rateScaled === RATE_SCALE * 0n` clause (always `0n`); the `<= 0n`
  check already covers it.
- Password reset uses 6-digit OTP codes delivered by Neon Auth email. Without SMTP
  configured in Neon, these screens will submit codes that never arrive.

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

## 2026-12-07 (auth and account overhaul — uncommitted work documented)

This work was already present in the working tree when this session started; it is recorded here so
the file matches the code. It is **not committed**.

- Account model: new migration `20261210000000_auth_profile` adds `users.first_name`, `last_name`,
  `phone`, `last_login_at`; `MePayload` gains `firstName`/`lastName`/`phone`; `profileSchema`/`phoneSchema`
  added to `@lazaada/shared`.
- API: `PATCH /auth/profile`; `POST /auth/session` now also records `lastLoginAt`; the JWT display name is
  split into first/last when a user row is created; the in-memory rate limiter is now mounted on auth
  routes.
- Redis client: offline queue disabled and 2s connect/command timeouts so an absent Redis never slows a
  request.
- Web auth: rebuilt login/register with `AuthLayout`, `TextField`, `PasswordField`, toasts, a shared
  password policy, remember-me, terms acceptance, and friendly error mapping. Added forgot-password,
  reset-password, verify-email and OAuth callback pages, plus `/terms` and `/privacy`. Login, register
  and recovery are wrapped in a `GuestOnly` guard that honours a safe `?next=` and sends admins to
  `/admin/overview`. The account page gained an editable `ProfileSection`.
- Tests: added `lib/password.test.ts` (5 tests) and `e2e/auth.spec.ts` (8 tests). The fake Neon Auth
  server gained verification, reset and `update-user` endpoints and now reports verified state. The
  existing e2e specs were updated for the new registration fields; Playwright expect timeout raised to
  15s.
- `packages/web/e2e/debug-flow.spec.ts` was left behind as a non-asserting debugging test.

## 2026-12-07 (Facebook Login, session cookies, route protection)

Requested a production-grade authentication system. Reused the existing Neon Auth for
email/password, Google, verification and password reset instead of adding a second system. Found that
Managed Better Auth does not support Facebook, so Facebook was built in this API.

- Added migration `20261211000000_facebook_auth` (`users.facebook_id`, unique index) and the
  `facebookId` field in `prisma/schema.prisma`. **Not applied to any database yet.**
- New `modules/auth/session.ts`: 30-day HS256 `lz_session` JWT in an httpOnly, SameSite=Lax cookie
  (Secure in production), keyed from `JWT_SECRET`; `optionalAuth` now accepts it when there is no
  Bearer token. Verified by a throwaway script: round-trip returns the user id, a tampered token and
  an appended character both return `undefined`.
- New `modules/auth/facebook.ts`: `POST /auth/facebook/start` (signed 10-minute state cookie with a
  safe `next`, returns the authorize URL) and `GET /auth/facebook/callback` (state check, code
  exchange with the app secret, `debug_token` validation of validity/app id/user id, profile read with
  `appsecret_proof`, link by Facebook id then email, create otherwise, issue the session, 303 to
  `/auth/callback`). Failures redirect to `/login?oauth=…`; Facebook error text is never shown.
- `GET /auth/providers` and `POST /auth/logout` in the auth router. Optional welcome email through
  Resend (`lib/email.ts`, `RESEND_API_KEY` + `EMAIL_FROM`, no-op without them, failures only logged),
  sent when this API creates a user row.
- Web: `FacebookButton`, provider-gated social buttons, per-provider busy state, OAuth failure
  messages, generic callback copy, logout now also clears the shop session cookie.
- `RequireAuth` is now used: `/orders`, `/wishlist` and `/sell` require a session and keep a safe
  `?next=`.
- Env: `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`, `FACEBOOK_GRAPH_URL`, `FACEBOOK_API_VERSION`,
  `FACEBOOK_REDIRECT_URI`, `WEB_ORIGIN`, `RESEND_API_KEY`, `EMAIL_FROM`. `.env.example` and the README
  now document Google (Neon console), Facebook (Meta app + redirect URIs), SMTP for auth mail and the
  welcome email.
- `prisma generate` regenerated the client types but could not replace the locked Windows query-engine
  DLL (`EPERM`); the types are current and the existing engine binary is unchanged.
- Verification: `pnpm typecheck` passed (shared, api, web); `pnpm lint` passed; web tests 5/5 and shared
  tests 10/10 passed. **Not run:** `pnpm test` for the API and the Playwright suite, because this
  machine has no Postgres/Docker (Docker Desktop is not installed, nothing listens on 5432). The new
  Facebook tests and the new migration are therefore unverified against a database.

## 2026-12-07 (verification and session.md update)

- Read the project end to end again, including the uncommitted auth work: git status/diff (19 modified,
  17 untracked paths), all new auth screens and components, `guards.tsx`, `authFlow.ts`, `password.ts`
  and its test, `ProfileSection`, the legal pages, the `auth_profile` migration, the extended fake auth
  server, `rateLimit.ts`, the e2e auth spec and the updated Playwright config.
- Rewrote this file so Part 1 describes the current code: five migrations, the profile API and rate
  limits, the new routes/guards/auth screens/password policy/profile section/toasts, the expanded test
  list, and the Redis timeout change. Added the "current work (uncommitted)" known-issues section and
  the stray root files (`cookies.txt`, `test-out-currency.txt`).
- **No application code was changed in this session; only this file.**
- Verification run locally on the unchanged tree:
  - `pnpm typecheck` — passed for shared, api and web.
  - `pnpm lint` — passed (eslint, exit 0).
  - `pnpm --filter @lazaada/web test` — 5 tests passed (password policy).
  - `pnpm --filter @lazaada/shared test` — 10 tests passed (money).
  - Not run: `pnpm test` for the API (needs a migrated Postgres/Redis) and the Playwright e2e suite.
    The API suite and e2e were therefore not re-verified in this session.

## 2026-12-08 (verification pass, targeted E2E against Neon)

- Resumed from the interrupted auth hardening work (no code rework repeated). Confirmed the intended fixes are already in the tree: GuestOnly/RequireAuth redirects (`web/src/app/guards.tsx`), Neon SDK thrown/returned error handling (`web/src/providers/AuthProvider.tsx`), Redis fail-fast/no offline queue/timeouts (`api/src/db/redis.ts`), and order-create transaction timeout `{ maxWait: 10_000, timeout: 20_000 }` (`api/src/modules/orders/router.ts`).
- Deleted leftover scratch/debug artifacts: `packages/web/e2e/debug-flow.spec.ts`, root `cookies.txt`, root `test-out-currency.txt`.
- Confirmed DB state against Neon (.env.local DATABASE_URL): prisma migrate status reports the 6 migrations up to date (including 20261210000000_auth_profile and 20261211000000_facebook_auth).
- Investigated failing e2e/admin.spec.ts ("admin adds a product...") against the real Neon DB. Root cause: the admin "Add product" form submitted before the category/seller selects finished loading, so the request sent empty categoryId/sellerId and the API returned 400 VALIDATION_ERROR (row never created). Fixed in web/src/features/admin/AdminProducts.tsx by preselecting loaded options and disabling submit until required IDs are present.
- Hardened the E2E around remote-Neon latency: raised Playwright global timeout to 60s (kept expect.timeout 15s) in `web/playwright.config.ts`; updated `e2e/admin.spec.ts` to assert the archived status is persisted before the storefront "not found" check.
- Verification evidence (this session): `pnpm --filter @lazaada/api typecheck` passed; `pnpm --filter @lazaada/web typecheck` passed; `pnpm lint` passed. Playwright (real Neon DB, fake Neon Auth, `--workers=1`): `e2e/admin.spec.ts` passed 2/2 after the fix; targeted suite `e2e/checkout.spec.ts e2e/admin.spec.ts e2e/marketplace.spec.ts` passed 4/4 (2.4m); the **full Playwright suite passed 13/13 (3.2m)** (admin, auth ×8, checkout, currency, marketplace).
- Docs pass: `.env.example` and `README.md` already documented the Neon Auth/Google/Facebook/SMTP setup from the previous session; re-checked them against the code. README mentions `VITE_NEON_AUTH_URL` for the web build in the deployment section; locally the Vite config derives it from `NEON_AUTH_BASE_URL`. Added that note to `.env.example`.
- Browser sweep (temporary Playwright spec, deleted after the run): `/login`, `/register`, `/forgot-password`, `/reset-password`, `/verify-email`, `/terms` and `/privacy` at 1280×900, 1024×768, 768×1024, 360×800 and 390×844 — **5/5 passed**, no console/page errors and no horizontal overflow at any viewport.
- Updated this file: Part 1 no longer claims the auth work is uncommitted or the migrations unapplied, and the work log records the full-suite and sweep results.
- Not run in this session: full API Vitest suite against real Neon (`pnpm test` for the API). The API changes are covered by the committed API tests plus the E2E run; a real-provider check (Google/Facebook against live credentials) remains blocked on owner credentials.

## 2026-12-08 (gap audit: session expiry, Facebook dialog version)

- Audited the committed auth flow for the master-prompt checklist. No missing pages or fake auth found; the remaining simulation risk is external provider configuration, not code.
- Added mid-session expiry handling: `web/src/lib/api.ts` now detects a `401` while signed in, clears the `hasSession` marker and dispatches `lazaada:session-expired`; `web/src/providers/AuthProvider.tsx` listens and drops the user so `RequireAuth` redirects to `/login` instead of leaving a half-signed-in shell. This covers the "session expiration handling" requirement.
- Fixed a small inconsistency in `api/src/modules/auth/facebook.ts`: the dialog URL hardcoded `v21.0` while the Graph calls used `FACEBOOK_API_VERSION`. Both now use `env.FACEBOOK_API_VERSION`.
- Documented `FACEBOOK_GRAPH_URL` in `.env.example` (optional; points API tests at the stand-in Graph server) and added the session-expiry note to Part 1.
- Verification: `pnpm typecheck` passed for shared/api/web; `pnpm lint` passed; full Playwright suite re-ran after the `api.ts` change: **13/13 passed (3.1m)** against Neon with the fake Neon Auth.
- Still blocked on owner credentials: live Google provider in Neon Auth, Meta app id/secret + registered redirect URI, and custom SMTP for real code delivery. OTP codes (not links) remain the working verification/reset path because Neon's shared sender supports codes.

## 2026-12-08 (full project re-read and session.md refresh)

- Re-read the repository end to end: root scripts/configs (`package.json`, `pnpm-workspace.yaml`, `vercel.json`, `docker-compose.yml`, `neon.ts`, `.gitignore`, `eslint.config.js`), CI, all six Prisma migrations, the whole `packages/api/src` and `packages/api/tests` trees, `packages/shared/src`, and the `packages/web/src` app/routes/guards/providers/features plus `scripts/`.
- Verified counts against the code: 6 migrations, 65 API test cases across 9 spec files (plus `globalSetup.ts`/`signUp.ts` helpers), 10 shared money tests, 5 web password tests, and 13 Playwright tests across 5 specs.
- Corrected stale statements in this file: test counts, the "README is out of date / does not mention auth" note (it now documents auth and the 1000-product seed), the stray scratch-file note (both deleted), the `.npmrc` uncertainty (confirmed by green CI and the live deploy), and the deployment note that implied later fixes were committed (they are still uncommitted).
- Re-confirmed still-current issues from the code: `jobs/fetchRates.ts` says 24h while `service.ts` uses 36h; `pnpm build` still points at a missing `packages/api/tsconfig.build.json`; seeded products have two variants so a stock patch returns `409 HAS_VARIANTS` (`modules/catalog/products.ts`); the CI seed comment still says "demo accounts"; `recordRate` still has the redundant `rateScale * 0n` clause.
- No application code changed this session; only `session.md`. Existing verification stands: `pnpm typecheck` and `pnpm lint` pass, and the full Playwright suite passed 13/13 after the session-expiry change.

## 2026-12-08 (commit and push)

- Owner asked to commit and push all pending work.
- Committed the accumulated uncommitted diff: session-expiry handling (`web/src/lib/api.ts`, `web/src/providers/AuthProvider.tsx`), Facebook dialog version fix (`api/src/modules/auth/facebook.ts`), `.env.example` docs (`FACEBOOK_GRAPH_URL`), admin add-product fix (`web/src/features/admin/AdminProducts.tsx`), Playwright hardening (`web/e2e/admin.spec.ts`, `web/playwright.config.ts`), and this log.
- Pushed to `origin/main`.

## 2026-12-08 (installed Vercel CI setup skill)

- Ran `npx skills add vercel/ci --skill setup -y`. The CLI reported the `opencode` agent and installed one skill.
- Installed to `.agents/skills/setup` (SKILL.md + `references/`), recorded in `skills-lock.json` at the repo root. Both are new untracked paths.
- Purpose: sets up Vercel CI for a GitHub repository (may add/upgrade Turborepo via `vercel/turborepo@add`). Not run yet; installed only.
- Security scan shown by the CLI: Gen Safe, Socket 0 alerts, Snyk MEDIUM (2 issues) — flagged for review before use.

## 2026-12-08 (Vercel CI setup — in progress)

- Ran the installed `setup` skill (`vercel/ci@setup`) to set up Vercel CI for this GitHub repo.
- Eligibility confirmed: the `lazada` Vercel project (`prj_aoS1ttidJGcvbntaQQvP63tBhOWT`) is linked to GitHub `Ericlyfe2/Lazada` on team `erics-projects-a23dc8bd` (`team_tIoqbXYDZKerSWbdbh9hVrgb`, Hobby).
- Repo did not use Turborepo. Added it minimally on branch `vercel-ci-setup`: root devDependency `turbo@^2.11.14` (Vercel CI needs >= 2.11.7), `turbo.json` tagging only `typecheck` with `"tags": ["ci"]`, and `.turbo` in `.gitignore`.
- Task selection: only `typecheck` (safe in all three packages). Left out `test` (API tests need Postgres/Redis services), `build` (not run by GitHub Actions and `packages/api` points at a missing `tsconfig.build.json`), and `lint` (root-only script, not a per-package task).
- Validated locally: `pnpm exec turbo run typecheck` → 3/3 packages successful.
- Blocker: the Vercel CLI is not logged in in this environment, and enabling Vercel CI requires it (`vercel ci enable`). Started the device login (`https://vercel.com/oauth/device?user_code=FTZQ-DMPZ`); waiting for owner approval. Nothing pushed and no PR opened yet.

- Vercel CI enabled for `Ericlyfe2/Lazada` (`ciEnabled: true`); pushed branch `vercel-ci-setup` and opened PR #1 "Set up Vercel CI".
- First run (`QCLkuRlniX3pzrfWnNTJbuKJ`) failed: `@lazaada/shared#typecheck` and `@lazaada/web#typecheck` passed, but `@lazaada/api#typecheck` failed with `TS7006` implicit-`any` errors in Prisma callbacks. Cause: Vercel CI does not run `prisma generate` (GitHub Actions does), so `@prisma/client` types were absent.
- Fix: made the API typecheck self-contained — `packages/api/package.json` `typecheck` is now `prisma generate && tsc --noEmit`. Re-validated locally: `pnpm exec turbo run typecheck` → 3/3 pass. Pushed and re-running CI.

- Second run `8ag7nj6cShtfkVK9aDQ0HToR` on `58867be` **succeeded**: `@lazaada/api#typecheck` passed (6.9s); `@lazaada/shared#typecheck` and `@lazaada/web#typecheck` were cache hits from the first run. PR #1 is open and left unmerged for the owner.

## 2026-12-08 (cache cold-start fix)

- After PR #1 merged, `main`'s GitHub Actions `test` job still failed: `tests/cache.test.ts` expected the second feed request to be a cache HIT but got MISS. The same failure appeared on the two runs before the merge.
- Root cause: `packages/api/src/db/redis.ts` creates a lazy client with `enableOfflineQueue: false`, so the first commands run before the socket is ready and reject. The first request's cache write was silently dropped, so the next request missed.
- Fix: cache operations wait (max 500 ms) for the client to be ready via a memoised `connect()` promise before issuing commands; `startRedis()` still starts the connection at boot, and an unreachable Redis still falls back fast.
- Verified: a delayed-proxy probe showed the old code's `cacheSet` then `cacheGet` returned `null`, while the new code returned the stored value. `tests/cache.test.ts` passed 4/4 against Neon + local Redis. `turbo run typecheck` 3/3 and `pnpm lint` passed.
- Note: the full API suite against the remote Neon DB hit two unrelated 30 s timeouts (`cron.test.ts`, `marketplace.test.ts`) from network latency; CI runs those against a local Postgres.
- Pushed the fix to `main` as `e8b9654`; GitHub Actions run `48041641563` passed (lint, typecheck, test, e2e) and Vercel CI run `7rhlO6JKDqLyesS6bOGlGj5I` succeeded on the same commit.

## 2026-12-08 (project read and code review pass)

- Owner asked to read and understand the project and keep it all in `session.md`. The file already
  existed, so it was checked against the code and updated rather than rewritten.
- Read: root config, CI, README, Prisma schema, the API source, shared money/currency/request schemas, and
  the web routing, providers, main libraries and shopper and seller screens.
- Not re-read this time: admin and auth screens, shared UI components, `demo.ts`, shared DTO types, tests,
  scripts and migration SQL. Those parts of Part 1 rest on earlier reads.
- Added known issues 4 to 8, behaviour notes for pricing, Home/Mall, search and shopper screens, and the
  list of placeholder features. Fixed the migration count (six) and the stale "still uncommitted" note.
- Only `session.md` changed. No tests were run. Committed later with the linking fix.

## 2026-12-08 (Facebook account-linking risk: checked and fixed)

- Checked the live Neon Auth settings (read only): email verification is required on sign-up and sign-in,
  so known issue 4 could not be exploited as configured. It depended entirely on that setting.
- Fix: `modules/auth/users.ts` no longer creates a shop account for an unverified email
  (`403 EMAIL_NOT_VERIFIED`). Accounts already linked by `authId` are unaffected. No migration.
- Test added in `api.test.ts` (failed before the fix, passes after). The fake Neon Auth now marks sessions
  as verified like the real project; `@open.test` addresses act as if verification were off.
- Local Docker Postgres and Redis: 66/66 API tests, lint and typecheck passed. Playwright 12/13:
  `e2e/admin.spec.ts` first test fails in the full run (new product missing from search) but passes alone.
  It fails the same way without this change; cause not investigated.
- One live shop account has an unverified Neon email: the owner's admin account. It keeps working in the
  API; Neon will ask for verification at its next email sign-in.
- Committed on branch `fix-facebook-account-linking`; not pushed or merged.

## 2026-12-08 (PR #2 and its Vercel check)

- Pushed `fix-facebook-account-linking` and opened https://github.com/Ericlyfe2/Lazada/pull/2.
- A failing Vercel check came from a first preview deployment marked "Canceled from the Vercel Dashboard",
  not from a build error. A second deployment of the same commit (`1cdc3bf`) succeeded.
- Vercel CI and both GitHub Actions runs (including end-to-end tests) passed. No code changed.
- This entry is not committed yet.

## 2026-12-08 (PR #2 merged)

- Merged PR #2 into `main` as `138ee3c` at the owner's request; local `main` updated.
- On `138ee3c`: GitHub Actions, Vercel CI and the Vercel deployment succeeded; the live `/health` returns 200.
  Sign-in itself was not tried on the live site.
- These last two entries were committed with the rate limit fix.

## 2026-12-08 (rate limit fix)

- Cause: the limiter keys on `req.ip`, which on Vercel was the platform proxy, so all visitors shared one
  count. `createApp.ts` now sets `trust proxy` when running on Vercel only.
- New `tests/rateLimit.test.ts` (2 tests; the Vercel one failed before the fix).
- Local Postgres and Redis: 68/68 API tests, lint and typecheck passed. End-to-end tests not run, and not
  verified on a live deployment.
- Committed on branch `fix-rate-limit-client-ip`; not pushed or merged.

### 2026-12-08 — PR for the rate limit fix
- Pushed `fix-rate-limit-client-ip` and opened https://github.com/Ericlyfe2/Lazada/pull/3. Not merged.

### 2026-12-08 — PR #3 merged
- Merged into `main` as 7c808c9. One GitHub Actions `test` run on bd1ff10 had passed, a second was still pending; Vercel CI and the preview had passed.
- Right after the merge the production deployment and checks on 7c808c9 were still running; `/health` returned 200 (possibly from the previous deployment). The per-visitor limit is not verified on the live site.
- These notes were committed with the review rule fix.

### 2026-12-08 — review rule fix (known issue #6)
- `POST /api/v1/reviews` now requires the product to have been delivered to the reviewer (a DELIVERED shipment from its seller in their order), else 403 `NOT_PURCHASED`. A product id that doesn't exist now gives 404 instead of 500.
- Three tests added in `marketplace.test.ts` (two failed first). 71/71 API tests, lint and typecheck pass on local Docker; e2e not run.
- Not changed: existing reviews stay as they are; a returned item no longer counts for a new review; the web app still has no review form.
- Committed on branch `reviews-require-purchase`; not pushed or merged.

### 2026-12-08 — PR for the review rule fix
- Pushed `reviews-require-purchase` and opened https://github.com/Ericlyfe2/Lazada/pull/4. Not merged.

### 2026-12-08 — PR #4 merged
- Merged into `main` as dcc855c. Vercel CI and the preview had passed; both GitHub Actions `test` runs were still pending at merge time, so their result (including e2e) is unchecked.
- The production deployment and the live review rule are not verified.

### 2026-12-08 — marketplace questions (shops, commission, payouts)
- Already built: shop ownership (`Seller.ownerId`), owner sign-in with a normal account, seller product add/edit, admin approval (`PATCH /api/v1/admin/sellers/:id`), per-shop order isolation.
- Partly built: customer payment is only recorded by an admin by hand (`PATCH /api/v1/admin/orders/:id/payment`); no gateway.
- Missing: commission and seller payouts.
- Waiting on the user: who receives the customer's money. No code changed.
- Decided by the user: Lazaada collects the customer's money and pays shops. Next: choose how to record payouts (recommended: a `payouts` table with commission frozen per shipment).
- Chosen: payouts table. Design written to `docs/superpowers/specs/2026-12-08-seller-payouts-design.md` on branch `seller-payouts`.

### 2026-12-08 — commission and seller payouts built
- Design approved; plan in `docs/superpowers/plans/2026-12-08-seller-payouts.md`.
- 10% commission saved per shipment; `payouts` table; `GET/POST /api/v1/admin/payouts`, `GET /api/v1/seller/earnings`; admin Payouts tab and seller Earnings tab. Logic in `packages/api/src/modules/payouts/service.ts`.
- 77/77 API tests, lint, typecheck pass on local Docker. E2E: 12 passed including the extended payout flow; 1 failed (`admin.spec.ts` first test, the known search failure).
- **Before merging:** migration `20261212000000_payouts` must be applied to the live Neon database (`prisma migrate deploy`); no deploy step found that does it, and new code needs the new columns.
- Committed on branch `seller-payouts`; not pushed or merged.

### 2026-12-08 — PR for commission and payouts
- Pushed `seller-payouts` and opened a pull request against `main`. Not merged: the live database needs migration `20261212000000_payouts` first. This note is not committed yet.

### 2026-12-08 — payouts migration applied to the live database
- At the user's request, ran `prisma migrate deploy` on live Neon (`neondb`): only `20261212000000_payouts` was pending. Schema matches; 8 shipments all have commission; `/health` 200.
- Follow-up: until PR #5 is deployed, new orders get `commission_minor = 0`. After deploy, rerun the migration's backfill UPDATE for shipments with `commission_minor = 0 AND payout_id IS NULL`.

### 2026-12-08 — PR #5 merged and deployed
- Merged as a0ae71b with all checks passing; Vercel production deployment succeeded.
- Live: `/health` 200, `/api/v1/seller/earnings` 401 when signed out. No signed-in or order test on the live site.
- Zero-commission follow-up: none to fix (8 shipments, 0 with zero commission).
-

### 2026-12-08 — investigated 403 on email sign-in
- Neon Auth answers 403 in two cases here: `EMAIL_NOT_VERIFIED` (the owner's admin account is unverified and sign-in requires verification) or `INVALID_ORIGIN` (site address not in Neon's trusted origins, e.g. a branch preview URL; reproduced).
- Live site and localhost origins are accepted. No code or auth settings changed; waiting for the on-screen message to tell which case it is.

### 2026-12-08 — sign-in gave no way to enter the verification code
- Cause: the live Neon Auth says "Email verification required"; the web app only recognised "not verified", so no code link appeared.
- Fix: that wording is recognised, a code is sent and the user goes straight to `/verify-email`. Fake auth server now refuses unverified sign-in the same way; new test in `auth.spec.ts` failed first.
- Lint, typecheck pass; e2e 13 passed, 1 failed (known `admin.spec.ts` search failure). Branch `fix-verify-email-prompt`.
- The user asked to remove email verification, then chose to keep it and ship this fix.

### 2026-12-08 — verification fix merged and deployed
- PR #6 merged as dbd6d84; Vercel deployment succeeded, `/login` 200. GitHub `test` runs were still pending at last read. Not tried with a real unverified account on the live site. These notes are not committed yet.

### 2026-12-08 — removing email verification (user's request): code ready, not shipped
- Branch `remove-email-verification` (the user then said to ship it): unverified sign-ups get a shop account; Facebook no longer joins an email/password account by email.
- 78/78 API tests and typecheck pass; marketplace and auth e2e pass; `admin.spec.ts` first test fails locally (known).
- The permission check first blocked a combined commit/push/merge command.
- Order when approved: merge and deploy the code first, then set Neon `require_email_verification` and the verification emails to false.

### 2026-12-08 — email verification switched off
- PR #7 merged as 6660652 (GitHub checks still pending at merge); Vercel deployment succeeded, `/health` 200.
- Neon Auth: `require_email_verification` and verification emails on sign-up/sign-in set to false. To undo, set them true and revert 6660652.
- Not tested with a real sign-up or sign-in on the live site. These notes are not committed yet.

### 2026-12-08 — roadmap: order safety, commission rates, payment records, finance dashboard
Branch `finance-and-order-safety`.
- Safety: orders refuse an out-of-date price (`PRICE_CHANGED`, cart shows the new one); merging a guest cart is capped at stock; product stock and detail edits are one transaction.
- Commission: admin sets the platform rate and per-shop rates (0 to 50%), frozen on each shipment. `PUT /api/v1/admin/commission[/sellers/:id]`.
- Payments: append-only `payment_events`; `payments.verified` is false for anything recorded by hand and only a provider may set it (none integrated). One transfer reference cannot pay two orders.
- Payouts still use hand-recorded payments, shown as unverified.
- Finance tab and `GET /api/v1/admin/finance`: collected, verified, commission earned, delivery fees, seller share, paid, owed, to refund, per shop and per sale.
- 85/85 API tests, lint, typecheck pass; no schema drift; e2e 13 passed, 1 failed (known `admin.spec.ts` search failure).
- Before merging: apply migration `20261213000000_finance` to live Neon.
- Open: payment provider integration; partial refunds (only whole-order refund can be recorded); checkout not load-tested.

### 2026-12-08 — roadmap work shipped
- PR #8 merged as b0dff30; migration `20261213000000_finance` applied to live Neon first (schema matches). Vercel production deployment succeeded; `/health` 200, `/api/v1/admin/finance` 401 signed out. No settled payments existed to backfill.
- GitHub `test` runs were still pending at merge and just after. Signed-in screens not tried on the live site. These notes are not committed yet.

### 2026-12-08 — fix 400 when saving a commission rate
Branch `fix-commission-input`.
- Cause: the Finance tab sent `Number(input)`. Input such as "10%", "10,5" or an empty platform box became `null`; a rate above 50 was also refused. The cell only showed "Invalid request".
- Fix (`AdminFinance.tsx`): accepts "12.5", "12,5" and "12.5%"; other input is refused before the request with "Enter a rate between 0 and 50, with up to two decimals."
- Browser check added to `e2e/marketplace.spec.ts`; it failed before the fix and passes after. Lint and typecheck pass. Other tests were not rerun.
- Not committed or shipped.

### 2026-12-08 — commission input fix shipped
- PR #9 merged as 3b9e409; Vercel production deployment succeeded, `/health` 200. No migration needed.
- GitHub checks were still pending at merge. The signed-in Finance tab was not tried on the live site. These notes are not committed yet.

### 2026-12-08 — project re-read, explanation brought up to date
- The user asked again for this file. Part 1 described the project before payouts, finance, the review
  and price rules and the removal of email verification; those parts are corrected.
- Checked against the file list, the payout, finance and admin operation code, the two newest
  migrations and the test counts. Other sections were reread but not rechecked line by line against code.
- No code changed. Not committed.

### 2026-12-08 — code audit against the owner's roadmap
- Report: `docs/lazaada-audit-2026-12-08.md` (what works, what is missing, suggested order).
- Local: lint, typecheck, 100 unit/API tests pass; 13/14 browser tests (known `admin.spec.ts` failure).
- Live database, read only: 16 test admin accounts, 944 buyable demo products with no owner, daily cron
  adds more demo products.
- No product code or live data changed; the temporary probe test was deleted. Not committed.

### 2026-12-08 — live cleanup plan prepared
- Added to the audit report. Read-only counts; nothing run. Waiting for the owner's approval.

### 2026-12-08 — live cleanup run (approved by the owner)
- Removed admin rights from 16 test accounts (1 admin remains), archived all 948 active products,
  suspended 4 test shops. Nothing deleted. The live product list now returns empty.
- No Neon restore branch: the project is at its branch limit. The affected ids are in
  `docs/lazaada-cleanup-undo-2026-12-08.json`, kept locally and not committed (public repository).
- Branch `remove-demo-products`: removed the demo-product cron and the demo catalogue fallback. New
  outage test failed before and passes after; lint and typecheck pass; 14/15 browser tests (known
  `admin.spec.ts` failure).

### 2026-12-08 — demo product removal shipped
- PR #10 merged as f7ac858; Vercel deployment succeeded, `/health` 200, live product list empty.
- GitHub checks were not waited for. These notes are not committed yet.

### 2026-12-08 — admin activity log built (not shipped)
- Branch `admin-audit-log`: `admin_actions` table, `middleware/audit.ts`, `GET /admin/activity`, Activity tab.
- New API test failed before the change and passes after. Lint, typecheck, no schema drift, 102 unit/API
  tests pass; 14/15 browser tests (known `admin.spec.ts` failure).
- Migration `20261214000000_admin_actions` applied to live Neon, then shipped.

### 2026-12-08 — admin activity log shipped
- PR #11 merged as 0b7093a; Vercel deployment succeeded, `/health` 200, `/api/v1/admin/activity` 401 signed out.
- GitHub checks were not waited for. The Activity tab was not tried signed in on the live site. These notes
  are not committed yet.

### 2026-12-08 — shop onboarding built (not shipped)
- Branch `shop-onboarding`: application details, rejection with reason, fixed status moves, suspension keeps
  orders and earnings, no new ownerless shops.
- Six new API tests failed before and pass after. Lint, typecheck, no schema drift, 108 unit/API tests pass;
  14/15 browser tests (known `admin.spec.ts` failure), including reject and re-apply.
- Not built: logo and banner, verification documents, seller notifications. The 12 old ownerless shops remain.
- Migration `20261215000000_shop_onboarding` applied to live Neon, then shipped.

### 2026-12-08 — shop onboarding shipped
- PR #12 merged as 9446ef6; Vercel deployment succeeded, `/health` 200, `/api/v1/seller/me` 401 signed out.
- GitHub checks were not waited for. Not tried signed in on the live site. These notes are not committed yet.

### 2026-12-08 — payment references and refund records built and shipped
- Branch `refund-records`: reference required for payments and refunds, `refunds` table, part refunds per
  dropped shipment, "Refunded to customers" on Finance.
- Fixed on the way: Finance counted a shipment cancelled before payment as money to refund.
- New tests failed before and pass after. Lint, typecheck, no schema drift, 113 unit/API tests pass;
  14/15 browser tests (known `admin.spec.ts` failure).
- Owner approved shipping; migration `20261216000000_refunds` applied to live Neon before merging.
- Shipped as [PR #13](https://github.com/Ericlyfe2/Lazada/pull/13) (merge `4441295`). Vercel deploy succeeded,
  live `/health` returns 200. The refund screens were not exercised on the live site (needs an admin sign-in).
  Merged without waiting for GitHub checks.

### 2026-12-08 — staff roles and permissions built (not shipped)

Branch `refund-records`, continuing from the refund work. The audit's "Roles such as finance manager:
not built" gap is closed.

- Shared: `permissions.ts` defines seven roles, seventeen named permissions and the role → permission
  table; `can()` is the single check. Exported from `@lazaada/shared` so API and web share it.
- Database: migration `20261217000000_admin_roles` adds the `AdminRole` enum and `users.admin_role`,
  backfills existing admins to `SUPER_ADMIN`, and adds `users_admin_role_check` so access and a role
  always travel together. `make-admin` now grants `SUPER_ADMIN`.
- API: `requireAdmin` still gates `/admin`; a new `requirePermission(permission)` is attached to every
  admin route and re-reads the role from the database per request. `PATCH /admin/users/:id` now takes
  `{ isAdmin, role }` and is restricted to super admins; a role is required when granting access, own
  role changes stay refused (`409 OWN_ROLE`), and every change is still written to `admin_actions`.
  `GET /me` and the accounts list report `adminRole`.
- Web: the admin shell shows the role and hides sections it cannot open; Accounts replaces the admin
  checkbox with a role picker (disabled for non-super-admins and for your own row).
- Tests: new `packages/shared/src/permissions.test.ts` (5 tests, passing) and
  `packages/api/tests/rbac.test.ts` (8 cases: per-role allow/deny, immediate effect of a grant and its
  removal, role required when granting, own-role lockout). Existing admin fixtures now set
  `adminRole: "SUPER_ADMIN"` so they satisfy the new constraint.
- Verification: `pnpm --filter @lazaada/shared typecheck`, `@lazaada/api typecheck` and
  `@lazaada/web typecheck` pass; `pnpm lint` passes; `prisma validate` passes; shared tests 15/15 pass.
  **Not run:** the API suite and Playwright. This machine has no Postgres, Docker or WSL distro, and
  `.env.local` points at the production Neon database, so the new migration and `rbac.test.ts` are
  unverified against a database.
- **Before merging:** apply `20261217000000_admin_roles` to live Neon (`prisma migrate deploy`); the new
  code needs `admin_role`, and the check constraint will reject the old `make-admin`.

### 2026-12-08 — admin payments operations built (not shipped)

Continuing on `refund-records`. Closes the audit's "no payment list" gap. No schema change or migration.

- API: `GET /admin/payments` (permission `payments:view`) with server-side filters — status, method,
  verification (`verified` / `manual` / `unverified`), free text over reference, order id and customer
  email, an updated-at date range, and page/take pagination (max 100). `GET /admin/payments/:orderId`
  returns the payment plus its append-only `payment_events` history with the recording admin's email.
  `manual` means paid but not provider-confirmed; a hand-recorded payment is never reported as verified.
- Validation: `adminPaymentQuerySchema` rejects unknown status/method/verification values, caps page
  size and refuses a backwards date range (400 `VALIDATION_ERROR`).
- Web: new Payments tab with filters, result count, previous/next paging, loading skeleton, error retry,
  empty state and an expandable per-payment history. Verification column reads "Provider verified",
  "Recorded by hand" or "Not confirmed".
- Tests: `tests/paymentsAdmin.test.ts` (8 cases: listing, manual vs verified filters, status/method/
  email search, pagination, history attribution, finance allowed / support refused, invalid filter,
  missing payment). `packages/shared/src/schemas/admin.test.ts` (4 cases) covers the query schema.
- Verification: all three package typechecks pass, `pnpm lint` passes, shared tests 19/19 and web tests
  5/5 pass. **Not run:** the API suite and Playwright (no Postgres/Docker on this machine; `.env.local`
  is production), so the new endpoint is type-checked but not exercised against a database.
- Still unapplied: migration `20261217000000_admin_roles` from the previous entry.

### 2026-12-08 — roles and payments verified, overview figures built (not shipped)

Branch `overview-figures`, on top of the three unpushed commits on `refund-records`.

- First database run of the roles and payments work: 4 API tests failed.
  - Bug, fixed: staff access could not be removed (the old role was carried over and refused with 400).
  - Test error, fixed: `paymentsAdmin.test.ts` expected Mobile Money and GH₵ 40.00; that order is cash on
    delivery, GH₵ 55.00 with delivery.
- Overview: sales, payments recorded, provider verified, commission, owed to shops, to refund, refunded,
  approved shops and the five latest admin changes. Money needs `finance:view` and changes need
  `activity:view`; before this, every staff role saw the payment total. Figures come from `finance()`.
- New tests failed before and pass after. Lint, typecheck, 140 unit/API tests pass (116 API, 19 shared,
  5 web); 14/15 browser tests (known `admin.spec.ts` failure). The new screens were not viewed in a browser.
- Before merging: apply `20261217000000_admin_roles` to live Neon.
- Owner approved shipping without the audit report, which stays on the local machine only.

### 2026-12-08 — enterprise admin document: audit and first fix (not shipped)
- [PR #14](https://github.com/Ericlyfe2/Lazada/pull/14) is open and not merged: the owner stopped the check
  watch. Its migration is already on live Neon.
- Gap report and staged plan: `docs/lazaada-admin-gap-report-2026-12-08.md` (local only).
- Branch `shop-decision-race` (on top of PR #14): two admins deciding on one shop at once could both
  succeed. A status change now applies only to the status it was decided on (409 otherwise).
- New test failed before and passes after. Lint, typecheck, 141 unit/API tests pass. Browser tests not rerun.
  Not committed.
- Owner approved: PR #14 merged (`0ffb6d7`). Production deploy succeeded, `/health` returns 200, and the one
  live admin is `SUPER_ADMIN`. The new admin screens were not opened on the live site.

### 2026-12-08 — shop fix shipped; admin sidebar built (not shipped)
- [PR #15](https://github.com/Ericlyfe2/Lazada/pull/15) merged (`0b9ee06`); production deploy succeeded, `/health` 200.
- Branch `admin-sidebar`: sections grouped in a sidebar on wide screens and in a drawer on phones (native
  `<dialog>`, closes on Escape, on choosing a section and when the window widens); header names the section.
  The slide animation is off for reduced motion. Seen in screenshots at phone and desktop size.
- Lint and typecheck pass. Browser tests: 14/15; `admin.spec.ts` still fails at its known GBP search step,
  after the new sidebar steps pass.
- Not in this change: server pagination, search and sorting for the shop, product, order and account lists.

### 2026-12-08 — admin look and moving background (not shipped)
- Branch `admin-sidebar`, admin area only; the storefront is unchanged.
- New `AdminBackdrop.tsx`: a woven kente-like pattern and pink, gold and green colour pools that move slowly.
  All of it stops for people who ask for reduced motion.
- Overview rebuilt: one money panel, "Needs your attention", marketplace totals, recent changes in plain
  English. Order statuses are colour-coded as well as named. Cards, tables and inputs restyled.
- Screenshots reviewed at phone and desktop size; no console errors or sideways page scroll.
- Lint, typecheck and 141 unit/API tests pass (117 API, 19 shared, 5 web). Browser tests 14/15:
  `admin.spec.ts` still fails at its known GBP storefront step.
- Owner approved shipping. Still missing from the enterprise document: charts and date ranges, dark mode,
  global search, notifications, product moderation, customer management, returns, marketing, delivery zones,
  a payment provider, and server paging for most lists. Wide tables still scroll sideways on phones.

### 2026-12-08 — new admin look shipped
- [PR #16](https://github.com/Ericlyfe2/Lazada/pull/16) merged (`e5f67fc`); production deploy succeeded, `/health` 200. Merged with the
  Vercel preview status still pending; the test checks had passed. No migration.
- The signed-in admin screens were not opened on the live site.

### 2026-12-08 — paging and search for admin lists (not shipped)
- Branch `admin-list-paging`: orders, products and accounts are paged by the server with a total (25, 50 and
  25 a page; 200 at most). Orders can now be searched by customer email or order id. Before this, the
  screens silently stopped at 100 orders, 200 products and 100 accounts.
- Shops are not paged: the product form needs the whole list for its seller menu.
- New tests failed before and pass after. Lint, typecheck, 146 unit/API tests pass; browser tests 14/15
  (known `admin.spec.ts` failure). Paging was also checked in a browser at phone size.
- No migration. Owner approved shipping.

### 2026-12-08 — admin list paging shipped
- [PR #17](https://github.com/Ericlyfe2/Lazada/pull/17) merged (`f54971b`); production deploy succeeded, `/health` 200. The signed-in
  screens were not opened on the live site.

### 2026-12-08 — shop page and fuller audit log (not shipped)
- Branch `shop-detail-audit`. New page per shop (`/admin/sellers/:id`): details, product and order counts, and,
  by permission, commission, money owed and the shop's change history.
- Admin log entries now keep the role held, the record changed and the sent fields as they were before. The
  "before" values are read as the request arrives, not inside the change's transaction. Older entries have none.
- Migration `20261218000000_audit_detail` (four nullable columns). It must be applied to live Neon BEFORE
  merging, with the owner's approval. Applied to the local database only.
- Lint, typecheck, 151 unit/API tests pass; browser tests 14/15 (known `admin.spec.ts` failure). The shop
  page was viewed at phone size.
- Not on the page: approve and suspend buttons (still on the list), documents, logo, banner, seller notices.
- One API test (cart totals) failed on the worn local database, where repeated runs had sold products out.
  All 127 pass on a freshly migrated and seeded local database.

### 2026-12-08 — admin QA audit (not shipped)
- Branch `shop-detail-audit`. Fixed: refunded orders could still be sent; payout references could be reused;
  Marketing could not add products; blank number boxes saved 0; view-only roles saw edit controls; stale
  figures; `pnpm build` failed; smaller API and UI faults.
- Lint, typecheck, build, 158 unit/API tests and 15/15 browser tests pass on a clean local database. The
  earlier "known" `admin.spec.ts` failure was worn local data.
- Full report and open items: `docs/lazaada-admin-qa-report-2026-12-08.md` (local only).

### 2026-12-09 — independent admin audit (not shipped)
- Branch `shop-detail-audit`. Full report: `docs/lazaada-admin-independent-qa-2026-12-09.md` (local only).
- Fixed: a signed-in person was signed out whenever `/me` failed for any reason (429, 500, offline), now only a 401 does;
  a whole-order refund left the order "processing" with its stock reserved, now unsent parcels are cancelled and restocked;
  a price of 0.00 was accepted; the "role cannot open this section" screen had no menu; the admin log showed a wrong
  "before" for refunds; the current FX rate was undefined when two rows shared a moment; refund/shipment transactions got
  the 20 s budget.
- New tests: permission matrix (29 routes × 7 roles + customer, shop owner, anonymous), audit findings, admin sweep (all
  sections, all roles, phone and desktop), session resilience. Lint, typecheck, build, shared 20, web 5, API 155, browser 27/27.
- Money recomputed by hand and by plain SQL against the stored rows: no mismatches.
- Open: no payment provider; shop confirms its own delivery; no FX sanity limit; `/me` limited per IP; dark mode, charts,
  date filters, product moderation not built. Migration `20261218000000_audit_detail` still to be applied to Neon before merge.
- Running `pnpm seed` wipes local users and orders. Local Postgres/Redis containers left running.

### 2026-12-09 — verify the whole project against the code and update Part 1
- Re-read the code to check Part 1 against `main` at `75559e3`: Prisma schema and all 13 migrations,
  `createApp`/env, every API module touched by the admin work (admin router/operations/payments,
  orders router/fulfilment, payouts service/finance/refunds, seller, auth, products/cart/currency,
  middleware and Redis), shared permissions, web routes/guards/`AuthProvider`/`lib/api`, the admin
  shell/overview/seller detail, the CI/Vercel/docker config and the seed.
- Corrected Part 1: 13 migrations (added `20261218000000_audit_detail`) and their application status;
  `AdminAction`/`Refund` and `VOID` payments in the data model; the newer admin routes (`/activity`,
  `/sellers/:id`, `/products/sellers`, refunds, paging/search); audit `before` snapshots; stale
  shop-decision rejection; whole-order refund restocking; the shop detail page and grouped sidebar;
  current test counts and spec files; `pnpm build` now passes; `main`/deployment state.
- Verification run this session against the local Docker Postgres/Redis:
  - `pnpm lint` passed (no output).
  - `pnpm typecheck` passed for shared, api and web.
  - `pnpm test` passed: shared 20 (3 files), web 5 (1 file), API 155 (24 files).
  - `pnpm build` exit 0 for all three packages.
  - `prisma migrate status`: local `lazaada` and Neon `neondb` both report 13 migrations, "Database
    schema is up to date".
  - Local data: 1008 products (1005 ACTIVE), 17 approved shops, 177 accounts, 9 orders, 2008 variants.
  - Playwright was **not** rerun this session; `playwright test --list` confirms 27 tests in 8 files,
    and the last recorded full run (2026-12-09) is 27/27.
- New live-data finding (read-only queries, no writes): the Neon database has 953 products and **all are
  ARCHIVED** (0 ACTIVE), so the public storefront has nothing buyable; it also has 12 approved and 4
  suspended shops, 97 accounts, 8 orders and 0 admin actions. Recorded in Part 1 section 9. This is data,
  not a code fault, and needs the owner's decision (restore/re-seed) before a live demo.
- No application code changed in this session; only `session.md`. Temporary read-only probe script was
  deleted. Nothing committed or pushed.
- Local Postgres/Redis containers were already running and were left running.
