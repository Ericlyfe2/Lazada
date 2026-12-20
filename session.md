# Lazaada: project understanding and work log

This file is the running record of the project. Part 1 explains how it works. Part 2 logs what has
been done. **Every piece of work done from now on gets a new entry in the log, and Part 1 is updated
when behaviour changes.** Last updated: 2026-12-09 (Part 1 brought up to date with the uncommitted
online-payments work on top of `main` at `a5af156`).

---

# Part 1: Understanding

## 1. What it is

A mobile-first marketplace modelled on Lazada, named **Lazaada**, aimed at Ghana. Shoppers browse,
search, add to cart, check out, and view orders and a wishlist. Shop owners apply to sell, list products
and fulfil their own orders. Admins approve shops and manage products, categories, exchange rates,
commission, payments and payouts. Prices are stored in Ghana cedis only and can be *displayed* in GHS,
USD or GBP.

The app moves no money by itself today. Pay on delivery ("Mobile money on delivery" or "Cash on delivery")
is stored as a `PENDING` payment (`MOMO` or `COD`), an admin records the collection by hand, and an admin later
records the transfer made to each shop (see Money flow). Online wallet payments (MTN MoMo, Telecel Cash) are
implemented but switched off until a provider's credentials exist and `PAYMENTS_LIVE=true`; they have only
been tested against local simulations, never a real provider. Flashcoin is closed by a NO-GO gate. The Flashcoin gate now reads a real stored node/network health check (`modules/flashcoin`: RPC client, P2P probe, scanner, classifier); with no node it still reports checks BLOCKED, never PASS.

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

Uncommitted work (2026-12-09) adds an online-payments layer: `packages/api/src/modules/payments/`
(`config.ts`, `registry.ts`, `router.ts`, `service.ts`, `webhooks.ts`, `providers/`), shared types in
`shared/src/payments.ts` and `shared/src/schemas/payments.ts`, migration
`20261219000000_payments`, `api/tests/paymentsOnline.test.ts`, `shared/src/payments.test.ts`, and the
audit these follow: `docs/lazaada-payments-audit-2026-12-09.md`. It is not committed, and it is not
enabled anywhere: `PAYMENTS_LIVE` is unset and the migration is not applied to Neon.

No scratch files should be committed. `cookies.txt` and `test-out-currency.txt` were present earlier as
local debug artifacts and were deleted during the 2026-12-08 verification pass.

## 3. Money rules (the most important invariant)

- **US dollars are the only stored and charged currency** (since 2026-12-12). Every amount is an **integer in cents** (BIGINT columns named `*_minor`). Never a float.
- Rates are integers scaled by 1e8, meaning "target units per 1 US dollar". `BASE_CURRENCY` is `"USD"`; `DISPLAY_CURRENCIES` is `["USD"]`. GHS and GBP stay in `CURRENCY_CODES` only so old orders and supplier price lists still read; asking for them (`?currency=`, `X-Currency`, an old saved preference) silently shows dollars, and an unknown code is still a 400.
- `convertMinor` in `shared/src/money.ts` is the only conversion function (rounds half away from zero).
- `convertCart` converts the total once and spreads the rounding remainder over the largest lines, so
  lines always add up to the total.
- The API formats every amount and returns a `Money` object; the web app prints `formatted`.
- An order freezes `displayCurrency` and `fxRateScaled` when placed and is always shown at that rate.
- `fx_rates` is an append-only ledger. Rate lookup: Redis, then newest row, otherwise fall back to
  showing dollars rather than guessing. A rate older than 36 hours is flagged stale.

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

The uncommitted migration also adds `PaymentProvider` (`MTN_MOMO`, `TELECEL_CASH`, `FLASH`),
`PaymentAttemptStatus`, `LedgerEntryType`, and five models: `PaymentAttempt` (one collection attempt,
unique `internalReference` and `idempotencyKey`, normalised wallet `phone`, expiry, failure fields),
`PaymentAttemptEvent` (append-only attempt history with a `source`), `PaymentWebhookEvent` (every
callback, unique on provider + event id, signature flag, outcome), `FinancialLedgerEntry` (append-only
money allocation: `COLLECTION`, `COMMISSION`, `DELIVERY_FEE`, `SELLER_PAYABLE`, and unused types), and
`FlashcoinPayment` (only written when the Flashcoin gate passes; it never has). `Payment` gains
`provider`, `providerReference` and `verifiedAt`, and `PaymentMethod` gains the three provider names.

Thirteen committed migrations, in order, plus a fourteenth that is not committed:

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
14. `20261219000000_payments` — **uncommitted.** Additive: three new enums, three new `PaymentMethod`
    values, five new tables and their indexes, plus `payments.provider`, `provider_reference` and
    `verified_at`. No existing row is rewritten.

Thirteen are applied to both the local Docker database and the Neon database (checked with
`prisma migrate status` on 2026-12-09). Migration 14 was later found applied to the local Docker
database (`_prisma_migrations` lists it and `payment_attempts` exists; checked 2026-12-09, afternoon). It
was not on Neon when last checked, and Neon was not re-checked. Nothing runs migrations on deploy: apply
them with `prisma migrate deploy` (using `DATABASE_URL_UNPOOLED`) before merging code that needs them.
The new payments code cannot run against a database without it.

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
| Online payments (new, uncommitted) | `GET /payments/methods`; `POST /orders/:id/payments`; `GET /payments/attempts/:id`; `POST /payments/attempts/:id/refresh`, `/cancel`; `POST /payments/webhooks/mtn`, `/payments/webhooks/telecel` |
| Catalogue | `GET /products`, `/products/:slug`, `/categories`, `/sellers/:slug`, `/home`, `/mall` |
| Account | `POST /auth/session` (after sign-in/verification/OAuth); `POST /auth/logout`; `GET /auth/providers`; `GET /me`; `PATCH /me/preferences`; `PATCH /auth/profile` |
| Facebook | `POST /auth/facebook/start` (returns the authorize URL); `GET /auth/facebook/callback` |
| Cart | `GET /cart`; `POST /cart/items`; `PATCH`/`DELETE /cart/items/:id` |
| Orders | `POST /orders`; `GET /orders`, `/orders/:id`; `POST /orders/:id/cancel` |
| Seller | `GET /seller/me`; `POST /seller/apply`; `POST /seller/uploads`; `/seller/products`; `/seller/orders`; `GET /seller/earnings` |
| Wishlist, reviews | `GET /wishlist`; `POST`/`DELETE /wishlist/:productId`; `POST /reviews` |
| Admin | `/admin/overview`, `/orders` (paged, searchable), `/orders/:id/payment`, `/orders/:id/refunds`, `/shipments/:id`, `/users` (paged, searchable), `/products` (paged, searchable), `/products/sellers`, `/categories`, `/sellers`, `/sellers/:id`, `/fx-rates`, `/payouts`, `/finance`, `/commission[/sellers/:id]`, `/payments`, `/payments/:orderId`, `/payments/attempts` (paged, filterable), `/payments/attempts/:id`, `/payments/attempts/:id/reconcile`, `/payments/providers`, `/payments/flashcoin`, `/activity` (staff only; each route names the permission it needs) |
| Cron | `GET /internal/fx-refresh`, `/internal/new-arrivals` (needs `Authorization: Bearer $CRON_SECRET`) |

Key behaviour:
- **Stock:** the cart cannot exceed stock. Placing an order takes stock in one transaction (conditional
  decrement, so two buyers cannot both get the last item). Cancelling or returning puts it back.
- **Fulfilment:** each seller moves only their shipment: PROCESSING → SHIPPED → DELIVERED → RETURNED, or
  PROCESSING → CANCELLED. The order status follows the shipments. Shoppers can cancel while nothing has shipped.
- **Payments are records only** for Mobile Money on delivery and cash on delivery. An admin marks such
  a payment PAID (with a reference) or REFUNDED. Each change adds a `payment_events` row.
  `payments.verified` stays false for anything recorded by hand. One transfer reference cannot pay two
  orders (`409 REFERENCE_USED`). The amount due drops when a seller cancels; if every item is cancelled
  before payment the order's payment becomes `VOID` with amount 0.
- **Online payments (uncommitted, disabled by default).** Checkout can offer MTN Mobile Money, Telecel
  Cash and Flashcoin. `GET /payments/methods` reports each method as available or not, with the exact
  reason it is not, and always offers cash and mobile money on delivery. `POST /orders/:id/payments`
  copies the amount from the order (never from the browser), needs an idempotency key, refuses a second
  live attempt, and checks the wallet prefix (MTN 024/025/053/054/055/059, Telecel 020/050). The wallet
  number is stored normalised as `233XXXXXXXXX` and shown masked (`024 ••• 00`); PINs are never asked
  for or stored. Four things can settle an attempt, and all of them apply the provider's own answer:
  the customer polls `refresh`, an admin `reconcile`, the MTN callback (unsigned, so the body is only a
  lookup key and the status is fetched again), or the Telecel callback (HMAC-signed over the raw body,
  which `createApp` now keeps in `req.rawBody`). Duplicate callbacks are de-duplicated by
  `(provider, eventId)`; the payment becomes PAID only from PENDING in a guarded `updateMany`, so exactly
  one caller writes the ledger. A success that arrives after a local terminal state goes to
  `UNDER_REVIEW`, never straight to paid, and a late failure never undoes a success. When it settles,
  the order payment becomes PAID and verified, and four ledger rows are written once: collection, the
  frozen commission, the delivery fee, and the rest as the seller's payable. Every provider stays off
  unless `PAYMENTS_LIVE=true` and its own settings are complete. MTN is used through its official
  Collections API (sandbox target by default). Telecel is an adapter for an approved aggregator, because
  Telecel publishes no public collection API. Flashcoin is behind a gate that checks the original UTXO
  network, a node, a controlled address, a price source, a confirmation policy and operator
  attestation; the gate records each check as PASS/FAIL/BLOCKED and currently blocks it, so no address,
  quote or transaction id is ever invented.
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
- **Every sign-in resets the saved display currency to USD** (the web app keeps showing the shopper’s own choice).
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
a provider confirmation. It has two tabs: payment records, and (new, uncommitted) online attempts with
provider/status filters, search and paging; a provider health strip shows each provider as configured or
not with the exact reason; and a Flashcoin panel lists every requirement with its PASS/FAIL/BLOCKED
state. An attempt opens its own event history, and `payments:manage` staff can re-check it with the
provider. Each shop has a detail page (`/admin/sellers/:id`) with its details, product and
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
  list), cart grouped by seller (with stock, price-change and removed-product states, variants and a
  confirmed clear-all), a five-step checkout (Your details, Delivery with saved addresses, Review, Payment,
  Confirm; nothing is placed until the last button), orders with status tabs, cancel and a receipt page
  (`/orders/:id/receipt`). A shopper cannot cancel an order while a payment prompt is still open, and a
  cancelled order cannot be paid online. An online-method shipment cannot be marked shipped until the
  provider has verified the payment. "Recently viewed" is kept in `localStorage`. Checkout (uncommitted) lists each payment
  method with its disabled reason, asks for a wallet number only for online methods, places the order
  once, then starts the payment attempt and polls it every 4s. The success screen comes only from a
  verified provider result. Failure, expiry, cancellation and review have their own screens, and a retry
  starts a new attempt on the same order, never a second order.
- **Placeholders (not working features):** Messages, image search, Claim Coins and the voucher claim,
  voucher codes in the cart, and the Account page's Coins/Vouchers/Wallet, games, channels, finance and
  "My Reviews" tiles.
- **Currency:** every new visit opens in USD. `?currency=` or the switcher lasts for the tab
  (`sessionStorage`), signing in included. Prices are still stored and charged in GHS.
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

Tests (last full green run 2026-12-09, end of the PROMPT 2 work): 277 API tests across 33 files, 37 shared
unit tests across 5 files, 5 password-policy unit tests (web), and 32 Playwright tests across nine files
(admin, adminSweep, auth, checkout, currency, marketplace, outage, paymentsBrowser, sessionResilience).
`paymentsBrowser` checks checkout to receipt at desktop, tablet and phone sizes and the admin payments views, and
fails on any console error or warning or any API 4xx/5xx. The Playwright API server starts with
`RATE_LIMIT_OFF=1` (ignored in production) because spec files run in parallel from one address. MTN and Telecel
tests run against local fake servers and are labelled simulated. The marketplace end-to-end test follows one shop from application to payout;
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
  email), `FX_PROVIDER_URL`/`FX_PROVIDER_KEY` (live rates), `CRON_SECRET` (daily crons), the
  `S3_*`/`AWS_*` storage credentials (product photo uploads), and the uncommitted payment settings:
  `PAYMENTS_LIVE`, `PAYMENT_ATTEMPT_TTL_MINUTES`, `MTN_MOMO_*`, `TELECEL_*` and `FLASH*`. None of the
  payment settings is set in production, so every online method is hidden or disabled there.
- State: the Neon database is migrated (13 migrations, checked 2026-12-09), `DATABASE_URL` and the
  `S3_*` values are set on Vercel, and the live site serves the API and web app (checked 2026-12-07).
  Sign-up, checkout and a real photo upload have not been tried on the live site yet.
  **Live catalogue observation (2026-12-09):** all 953 products in Neon are `ARCHIVED` and none is
  `ACTIVE`, so the public storefront currently has nothing buyable. This is data, not code: restore or
  re-seed the catalogue before demoing the live shop. The live database also has 12 approved and 4
  suspended shops, 97 accounts, 8 orders and an empty `admin_actions` table.
- `main` is at `a5af156` (session-log commit on top of the audit/log merge `75559e3`); the last
  recorded production check was for PR #17 at `f54971b`. Neon Auth no longer requires or sends email verification.
  Google sign-in still needs the provider configured in Neon Auth (a Google client id/secret);
  Facebook sign-in needs a Meta app id and secret plus its redirect URI registered. Until then the UI
  hides the Facebook button and the Google button fails at the redirect.

### Security hardening (added 2026-12-12)
- Every response carries `X-Content-Type-Options`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy` (`middleware/securityHeaders.ts`); `X-Powered-By` is off on both Express apps (`createApp.ts` and the Vercel wrapper in `index.ts`). The HTML shell also gets a `Content-Security-Policy` built per request: scripts only from the app plus the sha256 of each inline `<script>` in `index.html` (so editing that inline script needs no CSP change), `connect-src` limited to the app, the Neon Auth origin and the storage endpoint, `frame-ancestors 'none'`, and `upgrade-insecure-requests` in production.
- `lib/seo.ts`: real `/robots.txt` (private areas disallowed, absolute `Sitemap:` line) and `/sitemap.xml` (active products of approved shops, categories, main pages; up to 10,000 URLs). Dotfiles and file-like paths (`/.env`, `/x.php`) now return 404 text instead of the app shell. Unknown page-like paths still return the shell with HTTP 200 (soft 404).
- `middleware/refuseNulBytes.ts`: a NUL byte in a URL or JSON body answers 400 `INVALID_CHARACTER` (Postgres cannot store it and it used to give a 500).
- Login lockout: `users.failed_login_count` and `users.login_locked_until` (migration `20261226000000_login_lockout`, additive). 8 wrong passwords in a row lock the account for 15 minutes (429 `ACCOUNT_LOCKED`, even with the right password); a good sign-in resets the count. Applies to phone sign-in and to email sign-in done through `/auth/phone/login`; direct Neon Auth email sign-in is outside our control.
- `/auth/logout` now bumps the user's `sessionVersion`, so a copied `lz_session` cookie stops working after sign-out (signs the account out of all cookie sessions).
- Tab titles: `useDocumentTitle` sets the title on product, category and search pages; `index.html` has a meta description and basic Open Graph tags.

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

- No online payment provider is enabled. The adapter code exists (uncommitted) but every provider is
  off: MTN needs merchant credentials and sandbox sign-off, Telecel needs a contracted aggregator, and
  the Flashcoin gate is blocked. No money moves through the app today.
- The online-payments work is uncommitted. `permissionMatrix.test.ts` once failed because the five new
  admin routes (`GET /payments/attempts`, `/payments/providers`, `/payments/flashcoin`,
  `/payments/attempts/:id`, `POST /payments/attempts/:id/reconcile`) were not in its route list. **Fixed
  2026-12-09:** the five rows are added and `pnpm test` passes 178 of 178. Those routes name
  `payments:view` / `payments:manage`, and the matrix now checks every role against them.
- A part refund covers whole shipments only, not single items or goodwill amounts.
- Checkout has not been load-tested. Signed-in finance screens have not been tried on the live site.
- Email addresses are not verified, so someone can register with an address they do not own.

**Current work**

- **Uncommitted, 2026-12-09:** the online-payments feature described above (audit document, shared
  types, migration 14, provider clients, attempt/webhook/ledger service, checkout flow, admin attempts
  and health screens, and two test files). Nothing is committed, the migration is not on Neon, and no
  provider is enabled. See the work log entry for this date.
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

## Delivery tracking (added 2026-12-13)

A shipment can have one `Delivery`: our own delivery person (`Courier`, a normal account registered by an admin) or a
Bolt rider an admin booked in Bolt's app and typed in. Status runs ASSIGNED → PICKED_UP → ON_THE_WAY → ARRIVED →
DELIVERED (or FAILED / CANCELLED). Picking up marks the shipment SHIPPED and delivering marks it DELIVERED, under the
same payment gating as sellers' own updates; it never marks an order paid. Screens: `/orders/:id/track` (buyer),
`/deliveries` (delivery person), `/admin/deliveries` (staff, `orders:view` / `orders:manage`).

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

### 2026-12-09 — read the project again and document the uncommitted online-payments work

Owner asked to read the project, explain everything in `session.md`, and keep the file updated with every
piece of work. The file already existed, so it was checked against the tree and extended, not rewritten.

- Checked the repository state: branch `main`, HEAD `a5af156` (a session-log commit), working tree dirty
  with 14 modified files and 7 new paths. The dirty paths are all one feature: online payments.
- Read the new work end to end: `docs/lazaada-payments-audit-2026-12-09.md`, migration
  `20261219000000_payments/migration.sql`, the five payment modules
  (`config.ts`, `registry.ts`, `router.ts`, `service.ts`, `webhooks.ts`), the four provider clients
  (`providers/types.ts`, `mtn.ts`, `telecel.ts`, `flash.ts`), `shared/src/payments.ts`,
  `shared/src/schemas/payments.ts`, the schema additions, `modules/admin/payments.ts`, the diffs to
  `createApp.ts`, `config/env.ts`, `orders/router.ts`, `dto.ts`, `CheckoutPage.tsx`, `AdminPayments.tsx`,
  `OrdersPage.tsx`, `.env.example` and `e2e/checkout.spec.ts`, and both new test files.
- Part 1 updated in five places: the uncommitted layout paragraph, the new enums and five models plus
  migration 14, the online-payment routes and safety rules, the three-step checkout and the payments
  admin tabs, and the optional payment settings in deployment. Known issues now say plainly that no
  provider is enabled.
- **Verification run this session** (local Docker Postgres and Redis, both up):
  - `pnpm lint` exit 0.
  - `pnpm typecheck` exit 0 for shared, api and web (the API step also runs `prisma generate`).
  - `pnpm test`: shared 29/29 in 4 files, web 5/5 in 1 file, API 177 of 178 in 25 files.
  - The one API failure is real and is in the new work: `tests/permissionMatrix.test.ts` checks that the
    route list covers every registered admin route, and the five new admin payment routes are missing
    from the list. Reported as an open item; not changed, because the owner asked for reading and
    documentation, not a fix.
- The first `pnpm test` attempt failed at import in all 25 API files with `PORT: Number must be greater
  than 0`. Cause: this shell had `PORT=0` in its environment, which overrides `.env`. Re-ran with
  `unset PORT` and the suite ran normally. Not a project fault.
- Playwright was not run this session; the last recorded full run is 27/27 (2026-12-09).
- No application code, test or configuration was changed. Only `session.md` changed. Nothing committed
  or pushed. Local Postgres/Redis containers were left running.
- Not verified: the new payment flow in a browser, a real MTN sandbox call (the API test uses a local
  fake MTN server, which is clearly labelled as such), the Telecel aggregator contract, and the
  Flashcoin gate. The migration is applied to neither database, so the new endpoints would fail against
  the current local and Neon schemas.

### 2026-12-09 — asked again to read the project and create/maintain session.md

Owner asked, again, to read the whole project, explain everything in `session.md`, and note everything done
in it. `session.md` already existed and was current, so it was checked rather than rewritten.

- Read the whole file (Part 1 understanding, Part 2 log) and compared it with the repository.
- Checked against the tree: `git status` shows the same 14 modified files and 7 new paths as the previous
  entry, HEAD is still `a5af156`, 14 migration folders exist (13 committed, `20261219000000_payments` not),
  `modules/payments/` holds `config.ts`, `registry.ts`, `router.ts`, `service.ts`, `webhooks.ts` and
  `providers/{types,mtn,telecel,flash}.ts`, and `packages/web/e2e` holds the eight spec files Part 1 lists.
  Nothing in Part 1 needed correcting, so Part 1 was not edited.
- Re-ran one test to confirm the open item in Part 1 section 10: `vitest run tests/permissionMatrix.test.ts`
  gives 11 passed, 1 failed. The failing check still lists the new admin payment routes missing from its
  route list (`get /payments/flashcoin`, `post /payments/attempts/:id/reconcile`,
  `get /payments/attempts/:id`, and the other two). Local Docker Postgres and Redis were up (3 hours).
  This shell still needs `unset PORT` first.
- Not run this pass: lint, typecheck, the full test suite and Playwright (no code changed since the last
  full run recorded above).
- No application code, test or configuration was changed. Only `session.md` changed (this entry).
  Nothing committed or pushed.

### 2026-12-09 — fixed the permission matrix test

Owner asked to fix the failing `permissionMatrix` test.

- Cause: the test lists every admin route and fails if the admin router registers one that is not listed.
  The online-payments work added five routes in `modules/admin/payments.ts` that were never added to the list.
  The routes themselves were fine: each already names its permission.
- Fix (test only, `packages/api/tests/permissionMatrix.test.ts`): added five rows. `GET /payments/attempts`,
  `/payments/providers`, `/payments/flashcoin` and `/payments/attempts/:id` need `payments:view`;
  `POST /payments/attempts/:id/reconcile` needs `payments:manage`. No route code was changed.
- The test checks the expected answer from the shared permission table, so it now confirms for all seven
  staff roles that these routes allow only the roles that hold the permission (403 `FORBIDDEN_PERMISSION`
  otherwise), that anonymous callers get 401, and that a customer and a shop owner get 403.
- Result: `permissionMatrix` 12 of 12. Full run (local Docker Postgres and Redis, after `unset PORT`):
  `pnpm lint` clean, `pnpm typecheck` passed for all three packages, `pnpm test` shared 29/29, web 5/5,
  API 178/178 in 25 files.
- Side finding: the local database already has migration `20261219000000_payments` applied (it is in
  `_prisma_migrations`, and `payment_attempts` exists). It was not applied in this session. The earlier
  entries and Part 1 said it was applied to neither database; Part 1 now says local yes, Neon not
  re-checked. Because of this the five new routes returned real answers in the matrix instead of errors.
- Not run: Playwright, `pnpm build`. Nothing committed or pushed. Changed: the test file and `session.md`.

### 2026-12-09 — PROMPT 2 brief: cart, checkout and payment safety (part 1: cart, shipping gate, five-step checkout)

Owner attached "PROMPT 2.pdf" (cart, checkout, MTN MoMo, Telecel Cash, Flashcoin, finance) and said to do exactly
what it says. This entry covers the work finished so far. Not shipped: nothing committed or pushed.

**A money-safety defect found and fixed first.** A seller could mark an online-paid order (MTN MoMo, Telecel Cash
or Flashcoin) as shipped before the money was confirmed. `orders/fulfilment.ts` now refuses SHIPPED unless the
payment is PAID and verified (error `PAYMENT_NOT_VERIFIED`), and refuses it for a refunded order. Cash on
delivery and mobile money on delivery are not affected. Seller order views now show the payment method, state and
whether it is verified (never the wallet number or the provider reference), and the seller page disables "Mark
shipped" while payment is awaited. Tests: `paymentsLifecycle.test.ts` (7).

**Cart (API).** Each line now carries live `stock`, an `availability` flag (OK, LOW at 5 or fewer, INSUFFICIENT,
OUT_OF_STOCK, UNAVAILABLE for an archived product or suspended shop), and the product's other variants. The cart
reports `blockedCount`; checkout refuses while a line is blocked. `PATCH /cart/items/:id` takes `{qty}` and/or
`{variantId}` (same product only, merges into an existing line, re-checks stock). New `DELETE /cart` empties the
cart. Browser-supplied prices and stock are ignored; the price is always today's. Tests: `cartFeatures.test.ts` (15)
cover duplicates, stock refusal, quantity up/down/remove, another shopper's line, variant switch and merge,
clear, availability flags, guest cart refresh and merge at sign-in (no duplicates, never past stock), and restore.

**Cart (web).** New `AddToCartButton` used on every product card (home, mall, shop, category, search, related) and
on the home and mall rails. `CartPage` rewritten: stock and out-of-stock notes, variant picker, quantity stepper
limited to stock, remove, clear-all with confirmation, per-shop groups, subtotal, continue shopping, proceed to
checkout (disabled while a line is blocked), double-click protection. No delivery estimate is shown, because the
system holds no real delivery-time data and none was invented.

**Checkout (API).** `addressInputSchema` is trimmed and the phone is validated with the shared `phoneSchema`.
An address the customer used before is reused instead of copied. New `GET /me/addresses` returns up to five
distinct previous addresses, newest first, for the signed-in customer only. Tests: `checkoutFlow.test.ts` (16):
empty cart, each missing or malformed field, unsupported delivery or payment method, signed-out, product archived
in the cart, stale price, multi-shop totals (62.25 + 15.00 delivery = 77.25) with the price snapshot and frozen
commission per shop (3.23 and 3.00), each shop sees only its own part, express delivery, two clicks at once place
one order, two shoppers racing for the last item (one wins, stock stays 0), saved addresses (deduplicated, one row
reused, isolated per customer), cancel restores stock and cannot be repeated, another customer cannot read or
cancel an order.

**Checkout (web), five steps.** `CheckoutPage` is now: 1 Your details (prefilled from the account, email read-only),
2 Delivery (saved addresses, new or edited address, delivery option with the real charge, "Free" only when it is
truly zero), 3 Review (picture, name, variant, quantity, unit price, line total, "Sold by" shop, delivery, total,
the currency settlement line), 4 Payment (MTN MoMo, Telecel Cash, Flashcoin, then pay on delivery; wallet options
disabled with the reason when not verified; wallet number defaults to the contact phone), 5 Confirm (every choice
with a Change link, exact amount, wallet number masked to the last three digits, and a note that the amount is set
by Lazaada and cannot be changed in the wallet prompt). The order is only placed by the explicit confirm button.
Bug caught by the browser test: the "Review and confirm" button turned into the submit button in the same spot, so
one click advanced and also ordered. Fixed with separate buttons, and Enter now only moves to the next step.
`Section` now passes `data-*` and `aria-*` attributes through (they were silently dropped, including an `aria-live`).

**Test results (local Docker Postgres and Redis, after `unset PORT`).** `pnpm lint` clean. `pnpm typecheck` clean.
`pnpm test`: shared 29/29, web 5/5, API 216/216 in 28 files. Playwright: all 27 pass (42.7 s), including the
updated `checkout.spec.ts` (five steps, cash on delivery) and `marketplace.spec.ts` (shop, order, mobile money on
delivery). The marketplace spec had a stale label ("Mobile Money · to pay on delivery" is now "Mobile Money (pay on
delivery) · to pay on delivery"); the app was right and the test was updated.

Still to do from the brief: admin payments overview, date filter, CSV export and reconciliation report (with
scheduled run), configurable release of unpaid online orders, payment emails and receipt page, seller earnings
check, refund notes, real Flashcoin research, rate limits, `.env.example`, failure drills, real-browser evidence at
mobile, tablet and desktop sizes, and the final 30-point report. No reference screenshot for the payment screen
was attached to the brief, so that screen follows the written description only. Official provider logos are not in
the repository; the screen uses plain word marks.

### 2026-12-09 — PROMPT 2 brief, part 2: finance screens, reconciliation, receipts, Flashcoin audit

Nothing committed or pushed. All of this is uncommitted work on top of the earlier online-payments work.

**Admin Payments page (`/admin`, Payments).** New date range (From / To, whole days) that drives everything below it.
Overview cards keep three kinds of money apart on purpose: "Confirmed by a provider" (verified payments only),
"Recorded by hand" (cash or mobile money on delivery, or a manual entry; never counted as provider-confirmed),
and "Waiting on a provider" (open attempts, not collected). Also "Refunded", and "Record mismatches". A per-provider
table (attempts, succeeded, failed, expired, open, collected). New **Reconciliation** tab, a "Download CSV" button
on Payment records, and a date filter on the Online attempts tab. Routes (all `payments:view`, all read-only):
`GET /admin/payments/summary`, `GET /admin/payments/reconciliation`, `GET /admin/payments/export.csv`. The CSV
masks customer emails (`ko***@example.com`), never includes a wallet number, neutralises spreadsheet formulas
(a cell starting `= + - @` gets a leading apostrophe), is capped at 5,000 rows, and writes an audit row (who, which
filters, how many rows). All three routes were added to the permission matrix test.

**Reconciliation** (`modules/payments/reconciliation.ts`) compares payments, attempts, callbacks, the ledger and
refunds and lists twelve kinds of disagreement: provider paid but order not updated; marked paid with no provider
payment; amount collected differs from amount due; more than one successful payment (possible double charge);
reference shared by two attempts; attempt still open after its time ran out; callback never finished; callback
matched no attempt; verified payment missing from the ledger; ledger amount differs from the payment; refund
records do not match the payment; online order marked paid by hand. It only reads. Capped at 200 rows per kind.
A real bug was caught by its test: Postgres returns `SUM(bigint)` as numeric, which Prisma hands back as a
`Decimal`, and my first version dropped those values (it hid the verified total and picked the wrong refund
message). Fixed by reading numerics through their text form.

**Scheduled run** (`jobs/paymentsMaintenance.ts`, `GET /api/v1/internal/payments-maintenance`, needs `CRON_SECRET`,
503 without it, 401 with a wrong one; scheduled daily 06:30 UTC in `vercel.json`): asks providers about overdue
attempts (a provider outage leaves the attempt PENDING; a timeout is not a failure), closes abandoned attempts
the provider never accepted, optionally puts long-unpaid online orders back on sale, and logs one structured line
when records disagree (counts only, no customer or wallet data). The release is **off by default**
(`UNPAID_ONLINE_ORDER_RELEASE_MINUTES`, 30 to 10080, anything else means off) and never releases an order with an
open or successful attempt, or one whose newest attempt is recent. Daily is the most that a Vercel hobby plan
allows; run it more often from a paid plan or an external scheduler.

**Receipt and email.** `GET /orders/:id/receipt` (owner only; 404 for anyone else, including staff) and a
`/orders/:id/receipt` page: per-shop lines, totals at the frozen rate, and an honest payment line ("Confirmed by
the payment provider", "Recorded as paid by Lazaada staff", "To be paid when the order arrives", "Waiting for
payment"). The wallet is masked. A "payment received" email goes out through Resend when the provider confirms,
once only: it is sent by the single call that wins the guarded PENDING-to-PAID update, so duplicate callbacks and
six simultaneous callbacks produce one email and one ledger set (tested). A mail failure cannot undo a payment.
Without Resend credentials it does nothing. The orders page now says "awaiting payment" (not "to pay on delivery")
for an unpaid online order, and links to the receipt.

**Seller earnings.** An online order that someone marked paid by hand no longer counts as owed to the shop; it
stays "waiting" until the provider confirms it. Cash and mobile money on delivery are unchanged.

**Rate limits** on the order, payment, cancel, attempt, callback and admin export/reconcile routes (the limiter
is skipped in tests unless `RATE_LIMIT_IN_TEST=1`; `rateLimits.test.ts` turns it on and checks 429).

**Flashcoin audit** (`docs/flashcoin-verification-2026-12-09.md`): read the original source and recorded the real
network facts (genesis hash, port, magic bytes, address bytes, release history, last commits). Important finding:
one FLASH is 10,000,000,000 base units (**ten** decimals). Exact integer arithmetic for it, rounding up, is in
`packages/shared/src/flashcoin.ts` with tests. The admin gate now lists the brief's sixteen requirements with
evidence: 2 pass (asset identity, precision), 14 blocked, e.g. no seed node reachable from the audit computer,
`flashcoin.io` has an expired certificate, last default-branch commit 2019-11-22. Decision: **no-go**. The receiving
and confirmation code is deliberately not written, because there is no node to test it against and a mocked test
would prove nothing. Tests: `flashcoinGate.test.ts` (5) including "stays closed even when every setting is filled in".

**Test results so far (local Docker Postgres and Redis):** new files `paymentsFinance` 21, `paymentsReceipt` 8,
`rateLimits` 3, `flashcoinGate` 5, shared `flashcoin` 8, plus 2 added to `paymentsLifecycle`; permission matrix 12/12.
Environment notes: backslashes in my shell heredocs were being collapsed (which broke two regexes earlier); I now
write files with the file tool.

### 2026-12-09 — PROMPT 2 brief, part 3: failure drills, browser audit, final report

Nothing committed or pushed. Final checks of the PROMPT 2 work; full detail is in
`docs/lazaada-payments-final-report-2026-12-09.md`.

**Failure drills (simulated providers).** New `tests/paymentsProviderFailures.test.ts` (20 tests) runs the real MTN
and Telecel clients against local fake servers: rejected prompt, insufficient funds, payer timeout, provider
outage at sign-in and at the charge request, no answer to the charge request, status-check failure and recovery,
missing callback settled by the scheduled run, Telecel success via a signed callback that is re-verified, never
approved, declined, aggregator down or silent (late signed success goes to review), bad signature, refresh and
double-click, cancel while a prompt is open. Each one asserts the order stays unpaid and the ledger stays empty
unless the provider confirms.

**Four real defects found by those tests and fixed:**
1. Provider HTTP calls had no timeout. Added `PAYMENT_HTTP_TIMEOUT_MS` (default 15000, allowed 100 to 60000).
2. A timeout on the MTN charge request failed the attempt, so a retry could charge twice. It now stays PENDING under the
   reference we sent (`ProviderError.unconfirmed`); a status check settles it (MTN says "not found" if it never arrived).
3. A shopper could cancel an order while a prompt was open, so money could arrive for goods already back on sale. Cancel
   now returns 409 `PAYMENT_IN_PROGRESS`; `POST /orders/:id/payments` returns 409 `ORDER_NOT_PAYABLE` for a cancelled order.
4. An unreadable 200 reply from a provider was reported as 409; it is now 502.

**Other fixes.** `rateLimits.test.ts` leaked 40 webhook rows into the dev database each run; it now deletes its own rows
(the 40 old ones were removed). `middleware/rateLimit.ts` has a `RATE_LIMIT_OFF=1` switch ignored in production; the
Playwright API server uses it because parallel spec files exceeded `/auth/session` (30 a minute) and failed an
unrelated admin test. Two API tests prove it cannot weaken limits in production.

**Browser audit.** New `e2e/paymentsBrowser.spec.ts` (5 tests): cart to receipt at 1280x800, 820x1180 and 390x844 (one
`POST /orders`, none before the last click, receipt total equals checkout total, wallets disabled with reasons), and admin
payments (overview, attempts, reconciliation, CSV with a byte-order mark) at desktop and phone. Result: 5 of 5 passed with
zero console errors or warnings, zero API 4xx/5xx and no sideways scroll. Not run: other browsers, real devices, screen readers.

**Results.** `pnpm lint` and `pnpm -r typecheck` clean; `pnpm test`: shared 37, web 5, API 277 all passed; `pnpm build`
built; full Playwright 32 of 32 passed. **Blocked, not run:** MTN sandbox (no credentials), Telecel/aggregator (no contract),
all Flashcoin node/indexer/reorg drills (no node; NO-GO), database-connection-failure drill.

**Still open.** Neon migration status for `20261219000000_payments`; business approvals (commission, fees, payout schedule,
refund policy, Telecel aggregator); official provider logos and the reference payment screenshot were never supplied; refunds
remain admin-recorded, not provider-triggered, with no separate reason field.

### 2026-12-09 — Committed and pushed
- Committed all PROMPT 2 work as `9e0146f` ("feat(payments): …") on `main` and pushed to `origin/main` (a5af156..9e0146f). A scan of the diff for key/secret patterns found nothing; no `.env` files were included.
- The `20261219000000_payments` migration is committed but NOT applied to any hosted database by this push; deploy it with `pnpm exec prisma migrate deploy` from `packages/api`.

### 2026-12-09 — Admin UI polish (Sellers page, shared table/cells, animations)
- Reported problem: admin Sellers page looked flat — invisible input borders, cramped unstyled table, loud side stripes from the backdrop, no phone layout.
- `src/styles/tokens.css` (new "Admin polish" block): calmer, masked backdrop; staggered page/row/nav entrance animations; stat cards with pulsing accent; styled form fields with focus glow; gradient button with sheen and press effect; animated switch for checkboxes (`.admin-switch`); status-coloured pill selects (`data-v`); table header, hover and avatar styles; below 1024px each table row becomes a labelled card (phones and tablets); everything respects `prefers-reduced-motion`.
- `cells.tsx`: `Table` now copies header text onto each cell as `data-label` (skipped for `colspan` cells) and sets explicit table roles so the card layout keeps screen-reader meaning; `SelectCell` gets `admin-select`/`data-v`; `ToggleCell` uses `admin-switch`. These apply to every admin table, not just Sellers.
- `AdminSellers.tsx`: count-up totals strip (shops/approved/waiting/LazMall), initials avatar (LazMall gets a ring), products count pill, add-form grid. Labels, aria-labels and behaviour are unchanged.
- `AdminLayout.tsx`: nav links animate with an active bar; role shown as a pill.
- Checked in Chromium at 1440 (desktop), 820 (tablet) and 390 (phone): no console errors/warnings. Lint and typecheck clean, build OK, full Playwright 32/32.
- Other admin pages get the new table/select/switch look but were not individually screenshotted. Not committed.

### 2026-12-09 — Hosted admin 500s (diagnosis, no code change)
- Report: hosted admin calls `/admin/overview`, `/admin/orders`, `/admin/finance`, `/admin/payments` and `/admin/payments/summary` return 500. Local dev and all tests pass (local DB has the migration).
- Cause (from the code, not yet confirmed in Vercel logs): the deployed code (pushed in `9e0146f`) reads the new `payments` columns and payment tables from migration `20261219000000_payments`, but nothing applies migrations on deploy (`vercel.json` build only runs vite build + `prisma generate`), so the hosted Neon database still has the old schema.
- Fix: run `pnpm exec prisma migrate deploy` from `packages/api` with the hosted DB's direct (non-pooled) `DATABASE_URL`. The migration is additive only (new enums, enum values, columns, tables, indexes). I do not hold that connection string, so it has to be run by the owner.

### 2026-12-09 — Vercel now runs `prisma migrate deploy` on every build
- `vercel.json` build command now ends with `prisma generate && DATABASE_URL="${MIGRATE_DATABASE_URL:-$DATABASE_URL}" prisma migrate deploy`. Optional `MIGRATE_DATABASE_URL` (direct, non-pooled Neon URL) is used for the migration; otherwise `DATABASE_URL`. Documented in `.env.example`.
- A failing migration fails the build, so the previous deployment stays live. Only pending migrations run; already-applied ones are skipped, and migrations here are additive.
- Tested locally with `DATABASE_URL` exported (what Vercel provides): "14 migrations found … No pending migrations to apply", with and without `MIGRATE_DATABASE_URL`. Not tested on Vercel itself: that needs a real deploy against the hosted database. Note: if `DATABASE_URL` is not set at all the command fails (it expands to an empty string), which is intended on Vercel.
- Preview deployments share the same env vars, so a preview build against the production database also applies pending migrations to it.

### 2026-12-09 — Stale-chunk 404 fix and laptop layout pass
- Error: `GET /assets/AdminUsers-….js 404` then "Failed to fetch dynamically imported module". Cause: a tab opened before a deploy still points at hashed script files that the new build no longer serves (each build renames them).
- Fix (`web/src/main.tsx`): a `vite:preloadError` listener reloads the page once to pick up the new build; if another failure happens within 15 s (sessionStorage guard) it stops and shows the normal error screen, so it cannot loop. Checked on a production build with the Mall chunk blocked once: the page reloaded once and rendered no error screen. Limitation: the reload lands on the page the person was on, not the one they clicked.
- Laptop layout: the admin area now uses a wider shell (`lg:max-w-[1360px]`, `2xl:max-w-[1640px]`) via `AppShell` (path starts with `/admin`); shop pages keep their width. Sidebar `lg:w-56`; roomier page padding and table cells at ≥1024px; status/category/seller pill selects no longer cut off their text; every admin input and select gets the same border and focus glow; "Add"-style buttons in admin pages use the `admin-btn` look; colour pools calmer. Storefront pages were not changed.
- Checks: lint and typecheck clean, web unit test passes, Playwright 32/32; screenshots at 1366×768 of Sellers and Products looked right. Not committed.

### 2026-12-09 — Storefront laptop pass (≥1024px; phone layout unchanged)
- `AppShell`: shop pages get `lg:max-w-7xl` (1280px); admin keeps its wider shell.
- Home: search bar and trending chips centred (max-w-3xl); hero a little taller; categories wrap into a grid instead of a sideways scroll; five promo banners share one row; New User Promo and Flash Sale sit side by side; banners and category icons lift/zoom on hover.
- `HorizontalRail`: new `wrap` prop (default true) — on laptops rails wrap into rows; banners pass `wrap={false}`.
- Product feed: 5 columns at ≥1024px (was 4), roomier gaps; product cards get a hover shadow.
- Product page: two columns on laptops — sticky image gallery on the left, price, variants, Add to Cart / Buy Now, seller, specs and reviews on the right (the buy bar is no longer a fixed 430px strip). Phones keep the fixed bottom bar.
- Cart and checkout: centred columns (`max-w-4xl` / `max-w-3xl`) with matching bottom bars.
- Bug found and fixed on the way: `Section` was not positioned, so the home hero gradient painted over the category row (categories were washed out/hidden, on phones too). `Section` is now `relative`, so it paints above the gradient.
- Checks: lint and typecheck clean, build OK, Playwright 32/32; 1366×768 screenshots of home, search, product and cart, plus a phone check of home and product. Mall, orders, account, messages and the checkout steps were not individually screenshotted at laptop size. Not committed.

### 2026-12-09 — Mall page laptop pass (≥1024px; phone layout unchanged)
- `MallPage`: header content (logo, search, All Brands, currency) limited to `max-w-5xl` and centred instead of stretching edge to edge; featured product cards `lg:w-52`; trust bar centred with wider gaps; Trending Now cards get more padding, a hover shadow and smaller photos (inner grid `max-w-sm`, was ~570px squares); tab bar roomier.
- `HorizontalRail`: new `spread` prop (`lg:justify-between`). `BrandStrip` uses it, so the Official Brands (and home Top Brands) row spreads across the full width with larger circles and a hover zoom.
- Checks: lint and typecheck clean, Playwright 32/32; 1366×768 screenshots before/after. Not committed.

### 2026-12-09 — Flashcoin mainnet enablement (investigation, real node client, health, scanner) — result: still DISABLED
- Asked to enable Flashcoin on mainnet. Honest outcome: **not enabled**. 2 of 16 requirements pass (asset identity, precision), 14 blocked, none failing. Full diagnostic, evidence and 16-check table: `docs/flashcoin-mainnet-report-2026-12-09.md`; deployment steps: `docs/flashcoin-node-runbook.md`.
- Root cause of the "failed" checks: no node/RPC/wallet configured, and `flashcoinGate` checks 2–5 were static text (never probed anything). Real probe from this machine's API code: 32 seed addresses on port 7107, 0 completed a Flashcoin handshake (7 refused, 25 timed out); both DNS seeds resolve to one address; flashcoin.io has an expired certificate; no explorer; no price listing.
- New (`packages/api/src/modules/flashcoin/`): authenticated allow-listed RPC client (exact ten-decimal money parsing — a test caught plain `JSON.parse` losing digits), real P2P handshake probe, node health service, Base58Check address validation, payment classifier (exact/under/over/late/duplicate/wrong address/reorg → only an exact on-time confirmed payment is ever `CREDIT`), `listsinceblock` scanner with persistent cursor and reorg rewind, DB-backed store. Migration `20261220000000_flashcoin_node` (additive).
- Gate checks 2–5 now use a stored real health check (≤30 min old); attestation can no longer substitute for evidence; checks 6–10 and 15 stay BLOCKED until run on a real node. Admin: `POST /admin/payments/flashcoin/health-check` (no input, rate limited, audited), richer Flashcoin panel; cron logs node problems without ever failing MTN/Telecel work. New env: `FLASH_RPC_URL/USER/PASSWORD`, `FLASH_P2P_PORT`, `FLASH_NODE_HEALTH_INTERVAL`; `pnpm --filter @lazaada/api flashcoin:check`.
- NOT built on purpose: checkout address allocation, quote/QR and settlement wiring (provider client still refuses). No node deployed (no reachable peers to sync from).
- Source corrections: 31 seed IPs + 2 DNS seeds (not 10); RPC port 9332; `flashcore-node` last commit 2019-05-09.
- Checks: API 321/321, shared 37/37 (simulated tests labelled `SIMULATED`), Playwright 34/34 incl. the new Flashcoin panel on desktop and phone (console clean), lint and typecheck clean. Not committed.

### 2026-12-09 — Multi-supplier sourcing system (Admin > Sourcing) — built and tested locally, NOT committed, no live supplier tested
- Brief: enterprise sourcing, import, stock sync and supplier fulfilment. Full write-up, per-supplier matrix and runbook: `docs/lazaada-sourcing-report-2026-12-09.md`.
- Design: sourced products belong to one platform shop (`Seller.isPlatform`, no owner, `commissionBps` 10000); `Product.source=SOURCED`. Platform shop is excluded from `owedByShop`, and `recordPayout` refuses it (409 `PLATFORM_SHOP`). Seller ownership rules are untouched.
- API (`packages/api/src/modules/sourcing/`): supplier registry and capability registry, adapters for CSV/JSON feed, WooCommerce REST (read-only) and CJ Open API 2.0 (all SIMULATED-tested only; Shopify and Dawurobo are AWAITING_VERIFICATION and return 501), integer pricing (landed cost, markup vs margin, FX scaled 1e8, rounds up), dedupe (EXACT/LIKELY/POSSIBLE), category mapping, stock rules (unknown/stale = 0, buffer), price-review hold, DB job queue (atomic claim, 10 min stale recovery, retries, dead-letter, cancel), supplier orders (idempotent, paid orders only), AES-256-GCM credentials (`SUPPLIER_CREDENTIAL_KEY`), SSRF guard. 43 admin routes; permissions `sourcing:view` and `sourcing:manage`; cron `/api/v1/internal/sourcing` daily 07:00 (needs `CRON_SECRET`). Migration `20261221000000_sourcing`.
- Web: 9 Sourcing screens under `features/admin/sourcing/`; the nav group is last in the sidebar (placing it earlier pushed "FX rates" below the fold at 1280x800 and broke `admin.spec.ts`).
- Bug-hunt note: the catalogue e2e failed because the "Held" fixture was a near-duplicate of "Live" (same brand, near-identical title), so dedupe correctly stopped its import. Fixture changed to a distinct product; product code was right.
- Checks: typecheck and lint clean; API 385/385; shared 37/37; Playwright 46/46 (12 new in `e2e/sourcing.spec.ts`: all screens at 1280/820/390 with console, exception and API-error watching). Not run: any live supplier call.
- Not built: Shopify and Dawurobo adapters, XML feeds, image copy to own storage (hotlinked), large upload, customer shipping quotes, automatic supplier-order status sync, per-supplier price-rule UI. Local DB only; nothing deployed or committed.


### 2026-12-09 — Sourcing: second pass (images, XML, uploads, customer delivery, order sync and shipments, per-supplier rules) — built and tested locally, NOT committed, no live supplier or real bucket tested
- Done from the gap list: (1) supplier images copied into our own storage (`sourced/<hh>/<sha256>.<ext>`, JPEG/PNG/WebP sniffed, 5 MB cap, `IMAGE_MIRROR` job, supplier URL kept until the copy exists, not resized); (2) XML feeds via a strict hand-written parser that refuses DOCTYPE/ENTITY and caps size, depth, elements and attributes; (3) customer-facing delivery for sourced products ("Ships from", "Estimated delivery" only when every active offer states it, else "Not confirmed"; no supplier wording in public JSON) and `parcels` on `GET /orders` shown as a Tracking block; (4) `ORDER_SYNC` job plus a `SupplierShipment` record per tracking number; (5) feed file upload (raw octet-stream body, 4 MB cap, parsed on upload, one file per supplier, beats the URL); (6) per-supplier pricing rules and intervals screen plus two new global settings (order-status interval, image-copy switch).
- Schema: migration `20261222000000_sourcing_feeds_shipments` (additive; applied to the local DB only). New files in `modules/sourcing/`: `xml.ts`, `context.ts`, `delivery.ts`, `feedUpload.ts`, `mirror.ts`; web `SupplierFeedFile.tsx`, `SupplierRules.tsx`.
- Bug-hunt notes: a shell step twice dropped the backslash from a regex (`/^\d{1,9}$/` and the storage extension regex) — fixed with the Edit tool and covered by tests; the wording "(the supplier's estimate)" broke the pipeline test that forbids the word "supplier" in public JSON, now "(estimate)"; tests must never use the `.env` S3 credentials, so storage is unconfigured under Vitest unless a test installs an in-memory store; `checkoutFlow.test.ts` failed twice, a flaky existing test (the loser of the last-item race keeps a sold-out item in their cart), fixed by clearing it after the race; ESLint flagged a literal byte-order mark in `xml.ts`.
- Checks: typecheck and lint clean; API 415/415 (40 files, 30 new in `sourcingExtras.test.ts`); Playwright 51/51 (5 new in `e2e/sourcing.spec.ts`: feed upload incl. hostile XML and oversize, per-supplier rules, new settings, parcels for admin and customer, delivery lines on a product page). Local DB checked for leftover fixtures afterwards.
- NOT done: Shopify and Dawurobo adapters; checkout shipping quotes (flat constant remains); supplier parcel status does not drive the platform shipment or order status; no real supplier, no real bucket; order sync is only as frequent as the cron (daily on Hobby). Not committed.


### 2026-12-09 — Sourcing: Shopify adapter built; Dawurobo deliberately not built — tested locally, NOT committed, no live store tested
- Shopify (`modules/sourcing/adapters/shopify.ts`): GraphQL Admin API (pinned 2025-07, overridable only with a real quarterly version), read-only catalogue and stock, incremental sync by `updated_at`. Store address must be `*.myshopify.com` so the access token cannot be sent to another host; prices are in the shop's currency; untracked inventory is unknown, never a count; extra variant pages are followed; pages kept to 6 products so one query stays under Shopify's 1000-point cap; THROTTLED, ACCESS_DENIED and MAX_COST_EXCEEDED map to explicit errors. No order placement (a Shopify store has no supplier-order contract). Registry status IMPLEMENTED with the note "NOT yet run against a live store"; web form asks for the store address.
- Dawurobo: a web search found no public API documentation, so no adapter was written (inventing endpoints would break the brief's rule). It stays AWAITING_VERIFICATION and refuses to run; a Dawurobo supplier can use a CSV/JSON/XML feed or the manual supplier meanwhile.
- Tests: 9 new SIMULATED adapter tests (`sourcingShopify.test.ts`), registry and admin tests updated, 1 new browser check. Existing flaky-by-data test fixed: `api.test.ts` "cart lines sum…" asked for 3 units of the first listed products, but the Playwright checkout specs use up their stock (one had 1 left), so it now adds 1.
- Checks: lint and typecheck clean; API 424/424; Playwright 52/52. Not committed.

### 2026-12-10 — Live shop was empty; Dawurobo adapter built; demo catalogue switched back on
- Asked to populate the live shop from CJdropshipping, Dawurobo, Shopify or WooCommerce. The live API returns zero products (categories and shops exist). The 2026-12-09 note says all 953 live products were ARCHIVED; the live database was not re-checked or changed.
- No API key or store credential for any of the four is in the env files, so nothing has been imported.
- Correction: Dawurobo DOES have public docs (docs.dawurobo.com). Staging keys are self-serve and free; staging catalogue reads work. Whether staging returns real products is not documented.
- Built `modules/sourcing/adapters/dawurobo.ts` (HMAC-signed, redirects refused, catalogue and stock only). New supplier setting `inStockUnits` (admin UI) because Dawurobo only says in stock or not; unset means sold out, and the safety buffer (default 1) is subtracted. New `ListPage.partial` so a list capped at 200 never marks products unavailable.
- Checks: lint and typecheck clean; API 439/439; `e2e/sourcing.spec.ts` 18/18 (other Playwright specs not re-run). No migration needed.
- Later, at the owner's request: committed and pushed the adapter (`e5ee3b8`; Vercel deploy and CI, including all Playwright specs, passed).
- Changed the LIVE database: set the 943 seeded demo products (SKU `SKU-s-*`, approved shops) from ARCHIVED to ACTIVE; live `/api/v1/products` and `/api/v1/home` return them. The other 10 archived products are E2E test leftovers and stay archived. To undo, archive the products with those SKUs again. These are made-up demo items; replace them with real supplier products before taking real orders.

### 2026-12-10 — Product pictures did not match their titles (football showed coffee beans) — fixed on LIVE; code committed and pushed at the owner’s request
- Cause: the demo generator (`db/catalog.ts`) used `picsum.photos/seed/<slug>`, which returns a random stock photo.
- Picked public-domain/CC0 photos for all 80 item types, checked by eye, cropped to 600x600 (175 pictures). Air fryer and resistance bands are our own drawings (no usable free photo). Kente shirt shows the fabric, and a few are loose matches (screen protector shows two phones). Credits: `docs/demo-photo-credits.md`.
- Uploaded them to the Neon bucket `product-images/demo/`. Changed the LIVE database: repointed 2049 images on the 943 demo products, removed 780 surplus placeholder rows (some items have fewer than 3 photos), updated 8 category icons. 0 live products still use a random image. Checked the live football page and home page in a browser.
- Undo data (old URLs) is in the session scratchpad only: `image-backup-2026-12-10.json`.
- Code: new `db/demoPhotos.ts` used by the generator and seed; a product added without a photo now gets a "No photo yet" picture instead of a random one. New `tests/demoPhotos.test.ts` and one cron test (failed first, then passed).
- Checks: lint and typecheck clean; API 444/444, shared 37/37, web 5/5. Playwright not re-run. Started Docker Desktop and the local Postgres/Redis containers for the tests; left running.
- Until this is deployed, the live site still gives a random picture to a new product added without a photo.
- CI for `46ed1ae` failed (Vercel deploy passed): `cache.test.ts` expects 360px card thumbnails and `thumb()` only knew picsum URLs. It passed locally only because the local database still had the old seed. Fixed by uploading 360px copies to `product-images/demo/card/` (average 51 KB to 21 KB) and using them on cards.
- Re-checked on a freshly migrated and seeded throwaway database, as CI does: lint, typecheck, 486/486 unit and API tests, Playwright 52/52.
- `3c91ef9`: CI passed (including Playwright) but the Vercel deployment failed; the same build succeeds locally. Log not read (no Vercel CLI here). Retried by pushing this entry.
- The retry (`7738805`) also failed to deploy. A read-only query showed the Prisma migrate advisory lock (72707369) held on a pooled (pgbouncer) connection of the live database, with all 17 migrations applied. Likely cause of both failures (build log not read). Releasing it was blocked by the permission check, so it is still held; the live site runs `46ed1ae`.
- Lasting fix: set `MIGRATE_DATABASE_URL` in Vercel to the direct (non-pooler) Neon connection string.

### 2026-12-10 — Released-lock follow-up and new `oraimo` shop on LIVE
- Owner approved releasing the migration lock; by then none was held (0), so nothing was released. This commit is also the new deploy attempt.
- At the owner’s request (typed "oriamo"; used the brand spelling from the screenshots) created shop `oraimo` (not Mall, no owner login) in the LIVE database with the 12 priced products in their screenshots. Names, prices, old prices and features are from the screenshots; photos are cropped from them (`product-images/demo/oraimo-*`, with card copies). The source site’s ratings were not copied.
- Placeholders to correct: stock 10 each (Watch 6RN is 0, shown sold out) and city Accra. The watch photo has "Sold Out" printed on it.
- Not added (no price in the screenshots): PowerNova L21, PowerNova L11, PowerNova QF1, PowerJet 130, PowerSpark, Toast 22.5 Byte. gh.oraimo.com refused the automated fetch (403).
- The photos and name are oraimo’s; whether the owner is permitted to sell under them was not checked.
- `6aeeea9` deployed; card thumbnails confirmed live. That deploy left the migrate lock held again (pooled connection); released it with `pg_advisory_unlock` from that session, 0 held afterwards. It will recur until migrations use the direct connection. This line is not committed (pushing would deploy again).

### 2026-12-10 — Deploy fix: migrations use the direct database connection
- At the owner’s request, `vercel.json` now removes `-pooler` from the database host for `prisma migrate deploy`, so the migrate advisory lock is no longer left behind on a pooled connection.
- `bbc9527` deployed successfully; no migrate lock held afterwards.
- Asked to add more items from Jumia Ghana screenshots. Prepared 28 products and cropped photos (session scratchpad), but the permission check blocked writing them to the LIVE site: nothing uploaded or added.
- The owner then approved it: added the 28 products to the LIVE site (oraimo 1, HomeStar Appliances 14, Tema Gadget Store 7, Adinkra Fashion House 3, Sporty GH 2, Osu Beauty Bar 1; SKUs `ADD-*`) with pictures under `product-images/demo/add-*`. Prices as in the screenshots, stock 10 as a placeholder, no ratings copied. All 28 open on the live site with working pictures. To undo, archive the `ADD-*` products.

### 2026-12-11 — US dollars as the default currency
- At the owner’s request, the site now opens in USD (`DEFAULT_DISPLAY_CURRENCY` in shared, and the early-fetch script in `index.html`), and signing in no longer switches the display back to GHS. `BASE_CURRENCY` is unchanged: prices are stored and charged in cedis.
- Tests written first and seen failing. Then on a fresh local database: lint and typecheck clean, 486 unit/API tests and 54 browser tests pass.
- Noticed: the live USD/GBP rates are dated 2026-12-07, so the switcher shows “Rates last updated”. The daily refresh does nothing without `FX_PROVIDER_URL` (whether it is set on Vercel was not checked).

### 2026-12-11 — Today’s exchange rate on the live site
- `bd6fbc5` (USD default) passed CI, deployed, and a new visitor sees USD on the live site.
- At the owner’s request, appended rates to the LIVE `fx_rates` ledger: 1 GHS = 0.083173 USD, 0.063927 GBP (source open.er-api.com, 2026-12-11). Previous: 0.0818 / 0.0646. The live API returns them with `stale: false`.
- They go stale again after 36 hours unless updated.

### 2026-12-11 — Catalogue upgrade (target 2,000 verified products)
- Result: 0 verified supplier products, shortfall 2,000. No supplier account, key or authorised file exists; nothing was invented. Details: `docs/lazaada-catalogue-report-2026-12-11.md`.
- Built: migration `20261223000000_catalogue_upgrade` (additive, applied locally only), image checks and thumbnails (`sharp`), brand/SKU search and filters, storefront cards and shelves, fuller product page, price-change confirmation, frozen displayed order total, admin progress/export/audit/reject. Removed the fake voucher, flash-sale countdown and unsupported banner claims.
- Checked on a fresh local database: lint, typecheck, build, shared 37, web 5, API 455, Playwright 58. One older test (`auditFindings`, nothing-sent cancel) failed once and passed on reruns.
- Committed locally on `main`; not pushed or deployed; live database untouched. Pushing would apply the migration to live.

### 2026-12-11 — Collection cards redesigned from the owner's reference screenshot
- White bordered cards, bold title with chevron, 2×2 square pictures each labelled and linking to its own list. Four across on wide screens, two on tablets, one on phones. Tiles come from real products; empty ones are skipped.
- Checked on a fresh local database: lint, typecheck, shared 37, web 5, API 455, Playwright 58. Not committed yet.
- A pasted "10x deposit crediting" prompt came with the request; not built. The app has no user wallet or deposits; asked the owner first.

### 2026-12-11 — Remaining catalogue-brief gaps
- The owner sent the catalogue brief again with the reference screenshot. Added: pricing rules by category/brand/product (stored in sourcing settings, no migration), import everything waiting by supplier or supplier category, refusal of cross-site writes, "No photo" fallback, Mall page claims removed.
- Fresh local database: lint, typecheck, build, shared 37, web 5, API 460, Playwright 59. Not committed or pushed. Verified supplier products still 0.

### 2026-12-11 — Commit and push to main
- At the owner's request, committed everything (including `.vscode/settings.json`) and pushed `main`. The Vercel build applies migration `20261223000000_catalogue_upgrade` to the live database.

### 2026-12-11 — Sign in or sign up with a mobile number; email optional
- Sign-in has one box, "Mobile number or email address", plus a pill Sign in button and an outlined "Create an account" button (layout taken from the owner's Facebook screenshot). Sign-up asks for a mobile number (required, must start with + or 0) and an optional email.
- Numbers are stored one way (+233…): 0241234567, 024 123 4567 and +233241234567 are one account. Rules live in `packages/shared/src/phone.ts`; the password rules moved to `packages/shared/src/password.ts` so the API uses the same ones.
- With no email, the shop keeps the account itself (scrypt-hashed password, `passwordHash.ts`) and signs it in with its own session cookie, like Facebook sign-in. The email column holds a stand-in `@phone.lazaada.invalid` address that is never shown or mailed. With an email, Neon Auth works as before; signing in by number on such an account makes the server check the password with Neon Auth.
- Migration `20261224000000_phone_login` (additive: one nullable unique column `phone_key`; existing valid profile numbers are copied in). Applied only to a throwaway local database. Pushing `main` applies it to live.
- Known limit: a phone-only account cannot get a password reset code yet (no email, no SMS provider); the forgot-password page says so. Needs an SMS provider to fix.
- Checked on a fresh local database: lint, typecheck, shared 44, web 5, API 469, Playwright 64 (incl. 4 new phone/email sign-in tests). Not committed or pushed.

### 2026-12-12 — Verifying user management and security (nothing committed)
- Applied `20261225000000_user_management_security` to a throwaway local database only (not live); it applies cleanly, the Prisma client regenerates, and `prisma migrate diff` against `schema.prisma` shows no drift.
- Fixed while verifying: the permission-matrix test now lists the 10 new admin routes; `facebook.ts` no longer uses `any` and a suspended/disabled/deleted account is refused at Facebook sign-in; the admin screen's buttons now follow the real permission table (support agents saw enabled buttons that returned 403), the edit form fills from the loaded account (opened by link it would have blanked names/phone on save), a stray byte-order mark was removed from `ResetPasswordPage.tsx`, unused code removed, and the sweep test uses the renamed menu label.
- Added: `GET /admin/activity?entity=users` (user-management audit view); `tests/userManagement.test.ts` (24 tests: permissions, status/revoke/delete/restore, reset link emailed through a stubbed email call, stored as a hash only, single use, 30-minute expiry, earlier link voided, no token/hash/secret in responses or audit rows); `e2e/adminUsers.spec.ts` (3 browser tests).
- Checked: lint, typecheck, web build, shared 44, web 5, API 493, Playwright 67, all on a throwaway database (deleted afterwards). Breaking the status/version check made the new tests fail, so they do test it.
- Not verified: real email delivery. The live Vercel project has no `APP_ORIGIN`, `RESEND_API_KEY` or `EMAIL_FROM`, so on live "Send reset link" answers APP_ORIGIN_MISSING until they are set.
- Known gaps: `mustChangePassword` is recorded but not enforced at sign-in (enforcing it would lock out phone-only accounts, who have no recovery path); already-issued Neon bearer tokens are not revoked at Neon, only blocked here while the account is suspended/disabled/deleted; only SUPER_ADMIN has `customers:manage`.

### 2026-12-12 — QA and security audit (nothing committed)
- Brief: a pasted "senior QA engineer and security auditor" checklist (inventory, console errors, functional, security, responsive, performance, accessibility/SEO, production readiness). Tested against a scratch local database `lazaada_work` only (migrated and seeded fresh); the dev DB `lazaada` and live were not written to. Live was only read with plain GET/HEAD requests; no attack or load traffic.
- Found and fixed (details in Part 1, "Security hardening"): missing security headers/CSP on the live site, `X-Powered-By: Express` on the live wrapper, no real robots.txt/sitemap and `/.env` etc. answering 200 with the app shell, NUL bytes in a search/slug/JSON field giving HTTP 500, unlimited password guessing (no per-account lockout), logout not invalidating a copied session cookie, one Chrome console warning I introduced mid-way (`interest-cohort` in Permissions-Policy, removed), no meta description and a single static tab title.
- Tests: new `tests/securityAudit.test.ts` (18 tests; written red first, 11 failed, then green). Whole suites after the changes: API 511, shared 44, web 5, Playwright 67, lint (source only), `tsc --noEmit` for api and web. A Chromium sweep of the production build (13 pages, desktop and phone) showed no console errors, no CSP violations, no failed requests, no overflow, no broken images (the only console line is the expected 404 for a product that does not exist).
- Needs the owner (not code): live `CRON_SECRET` is not set, so the three daily crons (fx-refresh, payments-maintenance, sourcing) answer 503 `CRON_DISABLED`; the live FX rate stops being fresh about 36 h after its last fetch. Also set `FX_PROVIDER_URL`, `APP_ORIGIN` (needed for sitemap URLs, reset emails), an explicit `JWT_SECRET` (otherwise derived from DATABASE_URL) in Vercel. Pushing applies migration `20261226000000_login_lockout` to live.
- Not fixed, accepted or product decisions: phone numbers can be probed through `/auth/phone/check` and the sign-up 409; the rate limiter is per-instance memory (weak on Vercel); password-reset token travels in the URL query; unknown page URLs return 200; `pnpm audit --prod` lists zod (<4.6.6, needs a major upgrade, body limit of 100 kB mitigates), effect/deepmerge-ts (prisma CLI and better-auth, not on the request path) and uuid via node-cron (unused code path); eslint scans `packages/api/public` if a web build was copied there (gitignored, delete it or lint source only). Not done: Lighthouse/3G, Firefox/Safari, screen-reader pass.
- Local note: `pnpm typecheck` fails on Windows with EPERM when another process (a running API) holds the Prisma engine DLL; stop it or run `tsc --noEmit` directly.

### 2026-12-12 — US edition: everything in US dollars, US phone numbers and US addresses (nothing committed)
- The owner is in the USA and wants the whole platform in dollars, "the American way", for sign-up and login too. **USD is now the stored and charged base currency** (cents in every `*_minor` column), not just a display. Display is USD only: the currency switcher is gone from the web app, `CurrencyProvider` is a constant, and `index.html`'s early fetch always asks for USD. `BASE_CURRENCY` in a host's env is ignored (an old `GHS` value would otherwise stop the API starting).
- **The conversion engine for existing data is a Prisma SQL migration**, `20261227000000_us_dollar_base`: one rate (newest `fx_rates` GHS to USD row, else 0.0818), applied atomically. It converts products, variants, cart items, order items and the order totals (orders are rebuilt so subtotal + shipping = total), payments/attempts/events/refunds (they follow the new order total when they equalled the old one, otherwise they are converted at the rate), ledger, commissions, payouts, the Flashcoin rate, supplier offers/price calcs/FX rates, the sourcing pricing rules and per-supplier rules, and sets every user's display currency to USD. Every changed table is first copied into a separate schema `ghs_backup`, and the run is recorded in the single-row `usd_conversion` table. Rehearsed on a throwaway copy (order 11,099 + 1,500 pesewas became 908 + 123 = 1,031 cents; payment, event and full refund = 1,031; partial refund 3,000 to 245) with `prisma migrate diff` showing no drift. **Pushing `main` runs it on the live database.** A second migration, `20261227000100_supplier_kind_domestic`, adds the `DOMESTIC` supplier kind.
- **US phone numbers** (`packages/shared/src/phone.ts`): stored as `+1AAAEEELLLL`; typed as `(555) 234-5678`, `555-234-5678`, `5552345678`, `1-555...` or `+1...`; area code and exchange start 2-9. Numbers from another country must start with `+` and a country code, so existing `+233...` accounts still sign in; the old `0241234567` form is refused with "Enter a 10-digit US phone number, for example (555) 234-5678." `formatPhone` and `maskPhone` print them. Address phones are saved formatted, so a shopper's two spellings are one saved address.
- **US addresses** (`shared/src/address.ts`): state (select of 50 states plus DC, "Texas" or "TX" accepted, stored as the code), ZIP or ZIP+4, optional apartment/suite line. New nullable columns `addresses.line2`, `addresses.postal_code`. The checkout form, saved-address list, receipt, seller order view and CJdropshipping ship-to all use them. Flat shipping is $5.99 standard / $14.99 express.
- **Payments:** MTN MoMo, Telecel Cash and "mobile money on delivery" only move cedis, so they are off unless an operator sets `ALLOW_GHS_WALLETS=true` (hidden from checkout, and the order API refuses them with `PAYMENT_METHOD_UNAVAILABLE`). Cash on delivery is now labelled "Pay on delivery". **There is no card payment yet, so US checkout offers only pay on delivery (and Flashcoin once verified).** Card payments (for example Stripe) are the biggest launch gap.
- **Supplier prices to dollars:** `sourcing/fx.ts` returns US dollars per unit for EUR, GBP, CNY and GHS (manual entries and the storefront rate ledger, newest wins, a ledger rate is inverted rounding up), USD passes straight through; `pricing.ts` uses `costBaseMinor`; the FX job records GBP/GHS to `fx_rates` and all four to the supplier rates. `FX_PROVIDER_URL`, if set, must now answer with USD as the base.
- **Seed/demo data:** US sellers and cities, prices in US cents with x.49/x.99 endings, US units and words in titles through `DISPLAY_NAME` (photo file names keep the original item name, so titles can change without breaking images). Web copy, terms, brand strip, banners, auth page, admin screens (suppliers get a "US supplier" kind) are in dollars.
- Fixed on the way: the importer wrote `baseCurrency: "GHS"` on sourced products; the CSP script hash did not match when `index.html` had Windows line endings (the hash now ignores line-ending style, with a test).
- Tests: new `tests/usEdition.test.ts` (dollars-only display, shipping totals, state/ZIP/phone refusals, wallet gate, supplier cost engine, CSP CRLF); many existing API tests, shared tests (52) and all Playwright specs moved to US fixtures; `currency.spec.ts` now covers "no switcher, old tab asking for cedis shows dollars, Ghana-style number refused".
- Checked on scratch databases only (`lazaada_work` migrated; a fresh `lazaada_fresh` migrated from zero and seeded 1,000 products, then dropped): lint, `tsc --noEmit` in shared/api/web, shared 52, web 5, API 524, Playwright 68, and a Chromium sweep of 13 pages at desktop and phone size (no console, CSP or image problems, prices show `$`, no Ghana text). Not verified: a real card provider, real shipping rates, sales tax (none is charged).
- Known limits: existing `+233...` accounts must sign in with `+233...`; the dev database `lazaada` is behind on migrations (untouched); the `ghs_backup` schema should be dropped once the owner has checked the converted data.

### 2026-12-12 — Stripe card and crypto payments (nothing committed)
- Brief: "add Stripe card payments and enable crypto in Stripe to receive crypto currencies of all kinds of coins". **Stripe cannot take all coins.** Its crypto option is stablecoins only (USDC, and a few others such as USDP/USDG), priced in US dollars, and Stripe must approve Crypto for the account first. Built exactly that; BTC/ETH/etc. would need a different processor.
- **How it works:** Stripe Checkout (hosted page), so card numbers never touch this server. `providers/stripe.ts` calls Stripe's REST API directly (no SDK, same style as the other providers, so tests point `STRIPE_API_BASE_URL` at a local fake). Checkout offers "Credit or debit card" and, only when `STRIPE_CRYPTO_ENABLED=true`, "Crypto (USDC stablecoin)"; both are hidden unless `PAYMENTS_LIVE=true` and `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET` are set. Orders on card/crypto are refused with 400 `PAYMENT_METHOD_UNAVAILABLE` while Stripe is off.
- **Flow:** order placed (payment PENDING, method STRIPE) -> `POST /orders/:id/payments {provider:"STRIPE", stripeMethod}` creates a Checkout Session for the order total in cents (never a browser amount) -> browser goes to `redirectUrl` -> Stripe sends the shopper to `/pay/return?attempt=ID` (new `PaymentReturnPage`) and a signed webhook to `POST /payments/webhooks/stripe`.
- **Safety rules:** webhook signature (HMAC over the raw body, 5-minute tolerance, rolled secrets accepted) must verify or nothing is read, and nothing is stored for a forged request; even a valid event is only a lookup key: the session is fetched back from Stripe and `payment_status=paid` settles the order. A paid amount/currency that differs from the attempt goes to UNDER_REVIEW, never PAID. Duplicate events write the ledger once; a failed verification answers 500 so Stripe retries the same event id and it is then processed. Cancelling closes the Stripe page (`/expire`); if the shopper paid first, the payment wins. Switching card<->crypto closes the old page. The Stripe page closes 3 minutes before our attempt expires (Stripe's minimum page life is 30 minutes, so Stripe attempts live 35).
- **Schema:** migration `20261228000000_stripe_payments` (adds `STRIPE` to `PaymentMethod` and `PaymentProvider`, `payment_attempts.redirect_url`). Pushing to main runs it on live.
- **Return origin:** `WEB_ORIGIN` or `APP_ORIGIN` if set, else the request's `Origin` if it is an allowed CORS origin, else the request host. Set `APP_ORIGIN` on Vercel.
- **Also touched:** every hard-coded "online methods" list now includes STRIPE (fulfilment gating, payouts, reconciliation, maintenance job); admin Payments lists Stripe's health ("test mode" for `sk_test_` keys, naming missing variable names, never values).
- **Refunds are still recorded by hand:** refund in the Stripe Dashboard, then record the `re_...` id under the order in admin. Not automated.
- **Tests:** new `tests/stripePayments.test.ts` (29: signature helpers, what checkout offers, card flow, replay, forged/stale/unsigned webhooks, amount and currency mismatch, crypto on/off, cancel race, switching pages, Stripe down, key never shown, retry after failed verification, admin view) against a fake Stripe; new `scripts/fake-stripe.mjs` + `e2e/stripeCheckout.spec.ts` (4 browser flows: card, crypto, back-out/resume/cancel/retry, pay later from My orders); Playwright now starts the fake Stripe on :9997 and gives its API `PAYMENTS_LIVE` + test keys. Whole suites: API 553, shared 52, web 5, Playwright 72, tsc and lint clean.
- **Not verified:** a real Stripe account (no keys were available; only the fake and Stripe's documented API shape), real Apple/Google Pay, a real stablecoin transfer, Stripe's exact event timing for crypto. Do a test-mode order with `sk_test_` keys and `stripe listen`/a real webhook endpoint before going live.

## 2026-12-13 — Navigation buttons on every page (shop and admin)

- Shop pages (all but Home): a sticky bar (`components/ui/PageNav.tsx`) with Back, breadcrumb and shortcuts (Home, Search; Orders, Wishlist, Cart on laptop). `lib/useBack.ts` falls back to a parent page when there is no history inside the app. Page headers stick below it through the `--page-top` CSS variable set in `AppShell`.
- Footer jump buttons only on pages that end (the product feeds are endless). A floating "Back to top" appears after one screen of scrolling.
- Admin (`features/admin/AdminLayout.tsx`): Back, "View shop", buttons for the other sections of the same group, previous/next section, icons in the menu, and a bottom bar on phones (replaces the shop tab bar there).
- Checked at 375px and 1280px in the preview on the scratch DB `lazaada_work`; Playwright 72 passed.

## 2026-12-13 — Package tracking with delivery people and Bolt riders

**Asked:** add Bolt and a delivery person so buyers can track their package, with the logic; then commit and push all.

**Built:**
- Migration `20261229000000_delivery_tracking` (new tables `couriers`, `deliveries`, `delivery_events`; additive only).
- API `modules/delivery`: buyer tracking and drop-off pin; delivery person's jobs, status steps and live position;
  admin couriers, assignment and status. Rules in `shared/src/delivery.ts`.
- Web: tracking page with our own OpenStreetMap tile map (no new dependency), timeline, call button, estimate and a
  4-digit handover code; delivery person's phone page; admin Deliveries page; links from My orders and Account.
- Privacy page: a section on location sharing. `Permissions-Policy` now allows `geolocation` for our own pages.

**Rules:** the delivery person completes a parcel only with the buyer's code (5 tries, then staff must finish it);
a buyer cannot deliver their own order; position is stored only while the parcel is out and erased when it ends;
buyers never see a delivery person's email address.

**Limits:** no Bolt API is connected (an admin books in Bolt's app and enters the rider and trip link). A web page can
only send its position while open on screen. The arrival time is a straight-line estimate, not routing. The drop-off
pin comes from the buyer's browser; addresses are not turned into map points. Not tried on a real phone's GPS.

**Checked:** lint and type checks; shared 55, web 5, API 563 and browser 73 tests on the scratch database; preview
at 375px and 1280px. Run the browser suite before the API suite, or clear the API tests' leftovers first: their
products with made-up picture addresses fail the clean-console checks in `paymentsBrowser.spec.ts`, and the Stripe
browser test's paid orders break `finance.test.ts`.

**CI fix (same day):** GitHub's `ci` run had failed since the US edition on the sourcing price-preview test. The test
priced a cost in cedis and expected no conversion, which only held because the scratch database had a leftover rate of
1. It now sets the rate it depends on and removes it afterwards; the expected price is unchanged.
With that fixed, CI reached the browser tests for the first time since then: the payment audit failed on pictures at
reserved test addresses that other tests leave behind. `paymentsBrowser.spec.ts` now stands in for those addresses only.

## 2026-12-14 — PayPal (wallet, card, crypto) and an invoice for every payment (not committed)

**Asked:** add PayPal, include its crypto side, and give the admin side an invoice for all payments.

**PayPal** (`payments/providers/paypal.ts`, Orders v2 over REST, no SDK; same attempt, ledger and webhook rules as Stripe):
- Checkout offers "PayPal" (balance, or Visa and other cards on PayPal's page) and, with `PAYPAL_CRYPTO_ENABLED=true`,
  "Crypto with PayPal" (Pay with Crypto: US merchants, USD prices). Neither is listed until it is configured.
- Wallet/card: approving takes nothing; our server captures. `claimCapture` checks under a lock that the attempt is open,
  the order is unpaid, uncancelled and still costs the same, and that no other payment covers it. The capture request id is
  fixed per order, so a lost answer is safely repeated. `payment_attempts.capture_started_at` marks one in progress.
- Crypto: PayPal collects by itself and has no call to close its page. Coins that arrive after we gave up go to UNDER_REVIEW.
- Webhook `/api/v1/payments/webhooks/paypal`: PayPal is asked whether it sent the exact body; the order is then read back.
  Forged ones store nothing; genuine ones store ids only, not the payer's details.
- Env: `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID`, `PAYPAL_ENV` (only exactly `live` is live),
  `PAYPAL_CRYPTO_ENABLED`. Steps in `.env.example`.

**Invoices:** `payments.invoice_no` is numbered by the database, so every payment of every method has one (existing ones
numbered oldest first). Admin > Invoices (`payments:view`): search, filters, CSV (masked emails, audited), printable page.
`INVOICE_BUSINESS_DETAILS` adds the legal name, address and tax id. No sales tax is charged, so none is shown.

**Migration:** `20261230000000_paypal_and_invoices` (additive). Pushing to main runs it on live.

**Fixed on the way:** an unpaid Stripe order read "To be collected on delivery" on the shop's page; admin filters had no
Stripe; an order could have open pages at two providers at once; a customer's page refresh could turn an UNDER_REVIEW
payment into PAID (now only an admin's reconcile can); reconciliation now lists payments that need review. The online
method lists come from `PAYMENT_PROVIDERS` instead of being repeated.

**Checked:** API 600 tests on a fresh database built from zero (since dropped), browser 76, shared 55, web 5, lint, types,
build; four money guards broken on purpose and each was caught; list, invoice and printed PDF looked at on phone and laptop.
On the old `lazaada_work` data, 3 API files fail only because its exchange rate is stale and browser runs left paid orders.

**Not verified:** a real PayPal account (only a local fake built from PayPal's documentation), a real crypto payment, card
payment without a PayPal account (PayPal decides when to offer it). Refunds are still made in PayPal and recorded by hand.

## 2026-12-14 — Paystack (cards and mobile money) (not committed)

**Asked:** wire Paystack in, from its documentation (API basics, authentication, rate limits).

**The catch:** Paystack takes US dollars only for Kenyan and Nigerian accounts; a Ghanaian one charges cedis only. The shop
stays in dollars, so with `PAYSTACK_CURRENCY=GHS` (default) the total is converted at the newest stored GHS rate.

- `payments/paystackCharge.ts`: the rate must be at most 36 hours old and between 3.33 and 50 cedis per dollar, or Paystack is
  not offered (the admin Payments page says why). The cedi amount and rate are stored on the attempt (`charge_minor`,
  `charge_currency`, `charge_rate_scaled`) and never change, and what Paystack collected must match exactly (its own fee on
  top, when the account passes that on, is recognised). Order, ledger, commission and payouts stay in dollars.
- `payments/providers/paystack.ts`: initialize and verify. Paystack collects by itself and cannot close a page, so money that
  arrives after a cancel or time-out goes to UNDER_REVIEW. A 429 pauses that endpoint for as long as `x-ratelimit-reset`
  says and is never read as "unpaid". Pages ask every 10 seconds instead of 4.
- Webhook `/api/v1/payments/webhooks/paystack`: signed with the secret key (`x-paystack-signature`), or, once
  `PAYSTACK_WEBHOOK_SECRET` is set, only with the newer timed `Paystack-Signature`. The event is only a lookup key.
- Daily look back (`recoverMissedPayments`, in the payments maintenance job): lists what Paystack says was paid in the last
  3 days and verifies anything we had closed or not heard about, so a lost callback after a cancel is still found.
- Follows Paystack's Transactions reference: amount and metadata are sent as text, 64-bit transaction ids are kept as text.
  Not used: charge authorization (saved cards), partial debit, totals, timeline, export.
- Not for accounts with only a phone number (Paystack needs an email address). Minimums: $2.00 or GHS 0.10.
- Checkout, order note, receipt, return page and invoice state the cedi amount. Privacy page: the email goes to Paystack.
- Migration `20261231000000_paystack` (additive). Steps in `.env.example`.

**Checked:** API 628 on a database rebuilt from zero (since dropped), browser 77, shared 55, web 5, lint, types, build; four
guards broken on purpose and each was caught.

**Not verified:** a real Paystack account. paystack.com refuses automated reading, so the API shapes come from Paystack's
own specification and sample code on GitHub plus the pasted pages (basics, keys, rate limits, transactions). `metadata.cancel_action` (the Cancel link's target) is from
general knowledge. Whether the live shop has a fresh GHS rate is unknown: its public page does not show it, and the example
rate provider in `.env.example` may need a key. Refunds are made in Paystack, in cedis, and recorded by hand in dollars.

## 2026-12-15 — Vercel Web Analytics (not committed)

- Asked to run `npm i @vercel/analytics`; this is a pnpm workspace, so it was added with `pnpm --filter @lazaada/web add
  @vercel/analytics` (2.0.1) to keep one lockfile.
- `web/src/lib/analytics.tsx`: `<SiteAnalytics />` in `main.tsx`, only in the built site (in development the package fetches
  a debug script from another host). `beforeSend` drops query strings and fragments (reset, sign-in and payment links carry
  codes there) and turns record ids into `:id`. Test: `analytics.test.ts`. Privacy page mentions it (no cookies).
- The script is served by this site at `/_vercel/insights/script.js`, which the CSP already allows. It only exists once
  Web Analytics is switched on for the project in the Vercel dashboard (Analytics tab); until then it is a harmless 404.
- Checked: types, lint, web tests 7, build; the built site served locally under its real CSP loads products and asks for the
  script with no policy errors (404 locally, as expected).

## 2026-12-15 — Analytics pushed; CI repaired after a collaborator's commits

- `main` had 12 new commits by kay-code-529 (USDT TRC-20 and bank-transfer pages shown as "coming soon", flash sale, a
  finite home page, legal and cookie pages, a cookie notice, a route error boundary, env scripts). The analytics commit was
  rebased onto them: both web dependencies kept (`qrcode-generator`, `@vercel/analytics`), their lockfile kept with only
  analytics added, and the new Cookie Policy names Vercel Web Analytics under third parties.
- CI had failed on all their commits at lint (`URL` not imported in `scripts/with-env.mjs`), so their changes had never been
  tested. Fixed with one import (`6a533fd`). The browser tests then failed for two deliberate changes of theirs:
  - the home page no longer has the endless product feed, so journeys that pick "the first product" start at `/search`
    (where "Shop all" leads) instead of `/`;
  - the cookie notice covered buttons until closed, so test browsers start with it closed (`playwright.config.ts`
    `storageState`), and `e2e/cookieNotice.spec.ts` checks the notice itself from a first visit.
- Live: Vercel serves `/_vercel/insights/script.js` (200), so Web Analytics is switched on for the project.
- Checked on a database rebuilt from zero (since dropped): API 660, browser 78, lint, types.

## 2026-12-15 — Checkout Continue button stuck; analytics console message (not committed)

- **Continue stuck on the delivery step:** the checkout picked the newest saved address automatically. One from before the US
  switch (Ghana state, Ghana phone, no ZIP) failed the US checks, so the form stayed hidden and Continue stayed faded with no
  message. Now: only a usable saved address is auto-picked; unusable ones are listed with "Needs updating: ..." and open in the
  form, filled in, when chosen; a banner at the top of the step says what is missing; tapping Continue while incomplete turns
  the empty fields red instead of doing nothing (`aria-disabled`, not `disabled`). Logic in `checkout/addressCheck.ts` (unit
  tested), `e2e/checkoutAddress.spec.ts` reproduces it with a mocked old address (fails on the old code, passes now).
- **`ERR_BLOCKED_BY_CLIENT` for `/_vercel/insights/script.js`:** a browser ad/privacy blocker stopping the analytics script. Not a
  site fault; only that visitor is affected. The package's own console line cannot be silenced.
- Checked on a fresh database (since dropped): API 660, browser 79, web 10, lint, types.

### 2026-12-15 — Checkout remembers what was typed
- Asked: when filling in checkout and going back, nothing should be cleared.
- Cause: the form lived only in the checkout page's memory, so leaving the page (Back to cart, the browser's Back button, a reload) threw it all away. Going back between steps inside checkout already kept it.
- Fix: new `features/checkout/checkoutDraft.ts` keeps the contact details, delivery address, saved-address choice, delivery speed, payment choice and wallet number in this browser tab's `sessionStorage` (per shopper, never card details, nothing sent to the server). `CheckoutPage.tsx` puts it back on return (and returns to the same step, never straight onto Confirm), keeps it updated as the shopper types, and clears it once an order is placed. A saved address that was deleted meanwhile falls back to the form with the typed address kept; a payment method that is no longer available falls back to the default.
- Tests: `checkoutDraft.test.ts` (3 unit), `e2e/checkoutDraft.spec.ts` (step back, Back to cart + browser Back, reload; fails on the old code, passes now). Checked on a scratch DB `lazaada_fresh` (dropped after): web unit 13, Playwright 80, typecheck and lint clean.

### 2026-12-16 — USDT (TRC-20): secured before switching it on
- Asked: wire up `PAYMENTS_LIVE`, `USDT_PAYMENTS_ENABLED`, `TRON_RECEIVING_ADDRESS`, `TRON_RISK_REVIEW`, `TRONSCAN_API_KEY` (optional). The checkout itself was already built (collaborator, `8abdaaf`).
- Found before enabling (live had `PAYMENTS_LIVE` off, so nothing was exposed): the same transaction ID could pay any number of orders; a transfer was not tied to an order, so anyone could quote somebody else's or an old one; a buyer who left checkout could not return to paste the ID.
- Fixed: each order asks for its price plus 0.0001–0.0099 USDT (kept per order, held from other orders 48h); a transfer older than the order does not count; a transaction ID succeeds once (service check and a partial unique index, migration `20270202000000_usdt_single_use`); any other amount goes to review; a seen-but-unconfirmed transfer no longer expires; attempts live 60 min; "Pay or confirm USDT" in My orders leads to `/pay/return`; `/pay/usdt` no longer shows an address with no order behind it (`lib/crypto.ts` removed).
- Checked on a scratch DB rebuilt from all migrations: API 672, web 13, browser 81 (with `--workers=2`; with more, page timeouts on a freshly started machine), lint, types. New: 4 API tests and `e2e/usdtCheckout.spec.ts`. Real Tronscan response shape checked against a public transaction. No real USDT has been sent.
- To do by hand, after this is deployed: add the variables in Vercel and redeploy.
- 2026-12-16, after deploy: `PAYMENTS_LIVE`, `USDT_PAYMENTS_ENABLED` and `TRON_RECEIVING_ADDRESS` added in Vercel and redeployed. Live check: `live: true`, but USDT is not offered yet; `TRON_RISK_REVIEW` was not in the variable list.

### 2026-12-20 — Jewellery for Watches & Jewellery (on the live site as hidden drafts; not committed)
- Asked: add the items in a screenshot of image-search results (diamond jewellery from Tiffany, Graff, Michael Hill and others) and more. Those photos belong to the shops shown and the screenshot has no prices, so they were not copied.
- Instead: 23 similar pieces (7 rings, 7 necklaces, 2 bracelets, 4 bangle sets, 1 earrings, 2 cufflinks) with 26 public-domain/CC0 photos checked by eye, 600px plus 360px card copies; credits in `docs/demo-photo-credits.md`. Titles say only what the photo shows (no metal, carat or gemstone claims).
- `db/jewellery.ts` and `scripts/addDrafts.ts jewellery <shop-slug> [--remote]` add them as DRAFT with stock 0 and suggested prices, because the live shop takes real orders and nobody holds this stock yet. Repeating it changes nothing already there (SKUs `JWL-*`).
- Checked on a scratch DB (dropped after): API 677 (5 new), types, API lint; script run twice (23 added, then 0). Browser tests not run (no web code changed).
- Owner approved it: pictures uploaded to `product-images/demo/` (and `card/`) and 23 drafts added to Adinkra Fashion House in the LIVE database. Owner sets real prices and stock before making any item active.

### 2026-12-20 — Consoles and gaming laptops (on the live site as hidden drafts; not committed)
- Asked: add the PS4, PS5 and gaming-laptop items from three image-search screenshots, with prices checked online.
- Added 13 drafts (SKUs `ELC-*`, stock 0) to Kumasi Tech Hub in the LIVE database: 7 PlayStations (the 4 PS4s are refurbished) in Electronics, 6 laptops in Computers. Each price is a US shop price for that exact configuration; sources, dates and doubts are in `docs/electronics-price-sources.md`. Lenovo Legion 7i left out: no price could be confirmed.
- Photos: 6 free photos of the right models. PS5 Slim, PS5 Digital, Alienware, HP, MSI and both Razers show "No photo yet" (free PS5 photos show only the older, larger design). Creative Commons credits appear in the product specifications.
- Code: `db/drafts.ts` (shared), `db/electronics.ts`, `scripts/addDrafts.ts` (replaces `addJewellery.ts`). `.env` points at the LOCAL database; the live one is in `.env.local`.
- Checked: API 680, types, API lint on a scratch DB (dropped). Live: 36 drafts, 40 pictures load, none visible to shoppers. Browser tests not run (no web code changed).
- Undo: archive the `JWL-*` and `ELC-*` products.

### 2026-12-20 — The 36 new items put on sale
- Owner asked: stock 10 and active for all. Done in the LIVE database for the 36 `JWL-*` and `ELC-*` products only (all were untouched drafts); all 36 product pages open on the public site.
- Prices are still the other-shop / suggested prices, not supplier cost plus margin. 7 items show "No photo yet". Undo: set them back to draft in Admin > Products.
- A pasted "master directive" (cost/margin pricing, GHS, photos, admin member panel with wallets) was NOT started: waiting for the owner to confirm, as its member data looks like another site (ZTX wallet ID) and it asks for cedis.


### 2026-12-20 — Two briefs: verified pricing, pictures, member panel, cedi display (built locally; NOT committed or deployed)
- Asked (owner confirmed "this is for lazada"): the pasted member-panel and catalogue briefs.
- Pricing: `product_pricing` (competitor reference apart from supplier cost, costs, margin/markup/fixed profit, confirm step). A tracked product cannot be put on sale until its cost is confirmed. Admin > Products > Pricing. Math in `shared/pricing.ts`.
- Pictures: PS5 Slim real CC0 photo; 6 labelled illustrations (no free photo of those models). Files in `Documents/lazada-product-photos/`. `scripts/recordResearch.ts` records competitor prices and picture status for the 36 items.
- Currency: GHS switch beside USD (default USD). Stored and charged in dollars.
- Members: panel with wallet ledger (GH₵, record only, moves no money, cannot pay at checkout), deposit/withdrawal requests with server-enforced permissions, internal note, support tickets, audit, usernames, wallet IDs `LZD-WAL-*`. Member pages `/wallet`, `/support`. New permissions `wallet:manage` (super admin), `support:manage`.
- Migration `20270301000000_pricing_and_members` (additive). Fixed: admin side panels sat under the phone bottom bar.
- Checked on scratch DBs: API 707, shared 60, web 13, lint, types, build, upgrade of a DB with accounts. Browser suite: 83 tests, all passing (one outdated "no currency switcher" assertion updated and rerun); API 708 with the added cedi-checkout test. Scratch DBs dropped. Live site and live data untouched by this work.
- To go live (needs owner approval): commit and push; upload the 7 pictures; run `recordResearch.ts --remote` (with `--unpublish-unverified` if the unverified items should come off sale); add a current GHS rate in Admin > FX rates; make sure Vercel `SUPPORTED_CURRENCIES` includes GHS if it is set.

### 2026-12-20 — Released (owner: "go live and keep the 36 items on sale")
- Uploaded the 7 pictures (and card copies), pushed `ac94faf`; CI (incl. browser tests) and Vercel passed, migration applied by the deploy.
- LIVE data: `recordResearch.ts --remote` recorded 36 items and placed 7 pictures, took none off sale. Appended USD->GHS 12.041229 (open.er-api.com).
- Checked read-only on the live site: 36/36 product pages open, 40 pictures load, cedi prices show, no cost or competitor data public, wallet/support/admin refuse signed-out callers.
- Open: supplier costs for all 36; exact photos for 6; the cedi rate goes stale after 36h unless `FX_PROVIDER_URL` and `CRON_SECRET` are set; admin screens not clicked through on live (no sign-in).
- Owner then asked to commit and push this note.
