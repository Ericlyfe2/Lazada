# Lazaada: project understanding and work log

This file is the running record of the project. Part 1 explains how it works today. Part 2 logs what has
been done. **Every piece of work gets a new entry in the log, and Part 1 is updated when behaviour
changes.** Part 1 last checked against the code: 2026-12-21, `main` at `ec13912`.

---

# Part 1: Understanding

## 1. What it is

**Lazaada** is a Lazada-style marketplace: shoppers browse, search, buy and track parcels; shop owners apply, list
products and fulfil their own orders; staff run everything from an admin area. Live at
https://lazada-gules.vercel.app, code at https://github.com/Ericlyfe2/Lazada (`main`; Vercel deploys every push).
It began as a Ghana shop and became a **US-dollar shop on 2026-12-12**: prices are stored and charged in US dollars,
US phone numbers and addresses are the default, and shoppers can switch the display to Ghana cedis.

Two people commit to `main`: the owner (Asante Eric, plus Claude sessions) and the collaborator `kay-code-529`.
Always fetch and rebase before pushing.

## 2. Layout

pnpm monorepo (`pnpm@12.26.0`, Node 22+):

| Package | What it holds |
|---|---|
| `packages/shared` | Money and pricing maths, currencies, phone and address rules, permissions, DTO types, Zod schemas |
| `packages/api` | Express 5 + Prisma 6 + PostgreSQL 16 + Redis 7 (optional). Also serves the built web app |
| `packages/web` | React 19 + Vite 6 + React Router 7 + TanStack Query 5 + Tailwind 4 |

Root: `vercel.json`, `docker-compose.yml` (local Postgres and Redis), `.env.example` (every variable, documented),
`turbo.json`, `eslint.config.js`, `neon.ts` (Neon Auth and the public `product-images` bucket), `scripts/` (fake
Neon Auth, Stripe, PayPal, Paystack, Tronscan and ZazaPay servers for tests; `with-env.mjs`; database setup), `docs/` (audits,
reports, photo credits, price sources). `member-profile-panel.html` at the root is an untracked design mock-up.

## 3. Money rules (the most important invariant)

- Every stored and charged amount is **US cents** in a BIGINT `*_minor` column. Never a float.
- Exchange rates are integers scaled by 1e8 ("units per 1 US dollar"). `fx_rates` is an append-only ledger; lookup is
  Redis, then the newest row; a rate older than 36 hours is flagged stale.
- `convertMinor` (`shared/money.ts`) is the only display conversion. Shoppers can see **USD or GHS**
  (`DISPLAY_CURRENCIES`); a cedi price is a view of the dollar price. GBP is accepted in old data only.
- An order freezes its display currency and rate when placed and is always shown at that rate; the charge stays in dollars.
- **Vouchers** take a fixed dollar amount off an order (`orders.discount_minor`), never a percentage. Lazaada pays it: the shops' share
  and the commission are worked out on full prices, and the ledger balances as COLLECTION + VOUCHER = COMMISSION +
  DELIVERY_FEE + TAX + SELLER_PAYABLE. `orders/due.ts` is the one place that says what is still owed on an order after a part
  of it is cancelled or returned; the discount is spread over the items by price.
- The **member wallet** (section 6) is a separate ledger in Ghana pesewas. Staff record what they confirm; crypto deposits
  are credited once ZazaPay confirms them. It cannot pay at checkout.
- Paystack (a Ghanaian account) charges cedis: the dollar total is converted once with a fresh, sane rate and that
  exact cedi amount is stored on the attempt and checked against what Paystack collected.

## 4. Data model (`packages/api/prisma/schema.prisma`, 41 migrations)

- **People:** User (Neon Auth `authId`, `facebookId`, phone sign-in `phoneKey`/`passwordHash`, staff `isAdmin`+`adminRole`,
  status ACTIVE/SUSPENDED/DISABLED, soft delete, `sessionVersion`, login lockout, `username`, `walletCode` `LZD-WAL-…`,
  `canDeposit`/`canWithdraw`), LoginEvent, PasswordResetToken, UserAdminNote.
- **Support:** SupportTicket (reference `LZD-SUP-000001` from sequence `support_ref_seq`, account or guest or WhatsApp
  number, category, status, priority, channel, assignee, receipts/typing timestamps, rating), SupportMessage (MESSAGE,
  NOTE staff-only, AUTO, SYSTEM; unique per `clientId`), SupportAttachment (bytes in the database), SupportEvent,
  SupportSavedReply, SupportSetting, SupportCall, WhatsAppEvent, Notification, NotificationDelivery, PushSubscription.
- **Communications:** on/off state per outside channel, WhatsApp outbound ledger, retry-run history.
- **Shops and catalogue:** Seller (status, commission, `isPlatform` for sourced goods), Category, Product
  (DRAFT/ACTIVE/ARCHIVED, `source`, brand, model, `specs` JSON incl. "Photo credit"), ProductImage, ProductVariant,
  ProductPricing (competitor reference, supplier cost and extras, margin method, cost confirmation, picture status).
- **Buying:** Cart/CartItem (user or signed guest cookie), Address (US: state, ZIP, line 2), Order, OrderItem,
  Shipment (one per shop, frozen commission), Delivery/Courier/DeliveryEvent (tracking), Review, WishlistItem,
  RecentlyViewed (what a signed-in customer opened, newest 50), PhotoVector (what each product photo looks like, for
  search by photo; one row per photo address), Voucher and VoucherClaim (who has claimed one; a unique index allows one
  order per customer and voucher, cancelled orders aside, and a check keeps what is claimed within the budget).
- **Money:** Payment (one per order, `invoiceNo`), PaymentEvent, PaymentAttempt (one try at a provider), its events,
  PaymentWebhookEvent, FinancialLedgerEntry (append-only), Refund, Payout, CommissionRate, FxRate,
  WalletTransaction, WalletRequest, WalletDeposit and WalletDepositEvent (member wallet), Flashcoin tables.
- **Sourcing:** Supplier, SupplierProduct/Variant/Offer, price calcs, FX, category map, duplicates, sync jobs and
  events, supplier orders and shipments, feed uploads, settings.
- **Audit:** AdminAction (every staff change: who, role, what was sent, the values before, result).

Migrations run on every Vercel build (`prisma migrate deploy` over the direct, non-pooled connection). They are
additive; `20261227000000_us_dollar_base` converted the old cedi data and kept a copy in schema `ghs_backup`.

## 5. API (`/api/v1`, entry `createApp.ts`)

Pipeline: security headers, CORS, refusal of cross-site writes, JSON with the raw body kept (webhook signatures),
NUL-byte refusal, `optionalAuth` (Neon bearer token or our `lz_session` cookie, then account-state check), currency
(`?currency=`, `X-Currency`, saved preference, else USD). Errors are `{ error: { code, message, details? } }`.

| Area | Routes |
|---|---|
| Catalogue | `/products`, `/products/:slug`, `/categories`, `/sellers/:slug`, `/home`, `/mall`, `/currencies`, `/fx/rates` |
| Account | `/auth/session`, `/auth/logout`, `/auth/providers`, `/auth/phone/*`, `/auth/facebook/*`, `/auth/password-reset/confirm`, `/me`, `/me/preferences`, `/auth/profile`, `/me/addresses`, `/me/account-summary`, `/me/recently-viewed`, `/me/reviews`, `/me/returns`, `/me/rewards` |
| Shopping | `/cart` (`?voucherId=` prices it with a voucher), `/cart/items`, `/vouchers`, `/vouchers/:id/claim`, `/orders` (`?view=to_pay\|processing\|shipped\|delivered\|cancelled`, pages by `cursor`), `/orders/:id`, `/orders/:id/cancel`, `/orders/:id/receipt`, `/orders/:id/return-request`, `/wishlist`, `/wishlist/ids`, `/reviews`, `/search/image` (a photo as the raw body) |
| Payments | `/payments/methods`, `/orders/:id/payments`, `/payments/attempts/:id` (+ refresh, cancel, USDT txid), webhooks for MTN, Telecel, Stripe, PayPal, Paystack, ZazaPay |
| Members | `/wallet`, `/wallet/requests`, `/wallet/deposits` (+ `:id`, refresh, cancel) |
| Support | `/support/config`, `/support/conversations` (+ `:id`, messages, attachments, read, typing, close, reopen, rating), `/support/recover` (guests), `/support/whatsapp/webhook`, `/support/voice/*`, `/notifications` (+ read, push keys and subscriptions); staff `/admin/support/*` (overview, conversations, notes, context, agents, settings, replies, channels, deliveries) |
| Sellers, delivery | `/seller/*` (apply, products, uploads, orders, earnings), tracking, courier jobs |
| Admin | `/admin/*`: overview, orders, shipments, deliveries, couriers, payments (records, attempts, providers, summary, reconciliation, CSV), invoices, finance, commission, payouts, vouchers, users (detail, profile, status, sessions, reset, role, permissions, note, wallet, conversations read-only), products (+ pricing, verify, image, uploads), categories, sellers, FX, activity, sourcing (~45 routes) |
| Cron | `/internal/fx-refresh` 06:00, `/internal/payments-maintenance` 06:30 (also retries notification deliveries and raises waiting support chats), `/internal/sourcing` 07:00, `/internal/communications` 07:15 and from GitHub Actions, `/internal/image-index` 07:45 (need `CRON_SECRET`) |

**Staff roles** (`shared/permissions.ts`): SUPER_ADMIN, SHOP_MANAGER, PRODUCT_MANAGER, ORDER_MANAGER, FINANCE_MANAGER,
SUPPORT_AGENT, MARKETING_MANAGER. Every admin route names one permission and the role is re-read from the database
per request. `wallet:manage` and `vouchers:manage` are super-admin only (finance and marketing managers can view vouchers); `support:manage` is also given to support agents. Make the first
admin with `pnpm make-admin <email>` after signing up.

## 6. How the main flows work

- **Sign-in:** email/password and Google through Neon Auth (managed Better Auth; email verification is off); phone
  number and password kept by the shop itself (US numbers stored `+1…`); Facebook through this API. Eight wrong
  passwords lock an account for 15 minutes; logout and suspension end cookie sessions.
- **Cart and checkout:** stock-checked cart, guest cart merged at sign-in, five steps (details, delivery, review,
  payment, confirm) remembered in the tab if the shopper goes back. Placing an order takes stock atomically and
  refuses a changed price. Flat US shipping $5.99 / $14.99 express.
- **Vouchers:** a super admin makes one in Admin > Vouchers: name, discount, minimum order, total budget, start and end. A
  shopper claims it on `/vouchers` and picks it on the Review step. The budget is set aside when it is claimed (budget divided
  by discount is how many can be claimed), so a claimed voucher does not run out at checkout. One per shopper, once, one per
  order. A cancelled order gives it back. After it is made, only the budget, the end date and pause can change.
- **Payments:** pay on delivery only with `PAY_ON_DELIVERY=true` (off by default); online methods only when `PAYMENTS_LIVE=true` and each provider is fully set:
  Stripe (card, USDC), PayPal (wallet, card, crypto), Paystack (cedis), ZazaPay (USDT or USDC on several networks, orders of $50 or more), USDT TRC-20 (exact per-order amount, checked on
  chain via Tronscan, one transaction pays one order), MTN/Telecel (off for the US shop), Flashcoin (blocked by a gate).
  A provider's answer is always re-fetched, an order is marked paid once, wrong amounts go to review, and a ledger
  records collection, commission, delivery fee and the shop's share. Refunds are made at the provider and recorded by hand.
- **Shops and money:** 10% default commission (per-shop rates allowed), frozen on each shipment. A shipment is owed
  to its shop once delivered and paid; staff record payouts made outside the app. Finance, invoices and a daily
  reconciliation report sit in admin.
- **Delivery tracking:** our own couriers or a Bolt rider typed in by staff; live map, timeline and a 4-digit
  handover code.
- **Pricing:** Admin > Products > Pricing records a competitor price as a reference only, the supplier cost and
  extras, and a margin, markup or fixed profit. The selling price changes only when staff confirm the cost, and a
  tracked product cannot be put on sale before that (products without a pricing record behave as before).
- **Members:** Admin > User Management opens a member panel: balance, deposits, withdrawals and promo cards; adjust
  wallet (reviewed, recorded once); suspend, edit, permissions; private note; Profile, Money, Adjustments, Tickets and
  Audit tabs (Tickets lists the member's support conversations, opened in the Support Centre); password reset by email
  (ours, or Neon Auth's for its accounts). Members use `/wallet`.
- **Customer support:** one number, +1 (571) 504-1126 (`shared/support.ts`), for WhatsApp and calls. `/support` (open to
  guests) and a floating button (not on checkout, payment, admin or sign-in pages) offer chat, WhatsApp and call. Chat is
  stored in the database and refreshed by polling (3 s visible, 15 s in the background), since Vercel functions cannot
  hold sockets. Guests get an httpOnly cookie and a reference + 8-character code to come back. Staff work in Admin >
  Customer Support Centre (`support:manage`): inbox, filters, reply or internal note, assign, status, priority, saved
  replies, read-only customer context, settings (hours, messages, escalation), channel status and delivery log. Support
  cannot move money, mark orders paid or change totals. Push (VAPID), email (Resend), WhatsApp Cloud API and Twilio
  browser calling switch on only when their server variables are set (`.env.example`, "Customer support").
- **Search by photo:** `/image-search` sends a smaller copy of the photo; the API compares it with every product photo
  using a model that runs in the API itself (`packages/api/models`, DINOv2 small, no key, no bill). The photo is never
  stored. Product photos are read by the daily job, by up to three at each search, or all at once with
  `pnpm --filter @lazaada/api photos:index` (`--remote` for live). "No photo yet" pictures are left out.
- **Whose data is on screen:** every private query key in the web app carries the user id, and `lib/privateCache.ts` drops
  everything that is not on its short public list when somebody signs in or out. A new public query has to be added there.
- **Returns:** a return request is a support conversation (category REFUNDS) about a delivered order. It changes no order,
  stock or money; staff do that through the existing checks.
- **Sourcing:** supplier feeds and APIs (CSV/JSON/XML, WooCommerce, Shopify, CJ, Dawurobo) priced into a platform
  shop. No supplier is connected yet.

## 7. Web app

Shop pages: `/`, `/mall`, `/search`, `/c/:slug`, `/p/:slug`, `/cart`, `/checkout`, `/pay/return`, `/orders`,
`/categories`, `/image-search`, `/orders/:id/receipt`, `/orders/:id/track`, `/wishlist`, `/account`, `/wallet`, `/rewards`, `/vouchers`, `/payment-methods`, `/support`, `/sell`, `/deliveries`,
sign-in pages and legal pages. Admin pages sit under `/admin` with a grouped sidebar (a bottom bar on phones).
A USD/GHS switch sits in the page bar when the server offers both (`SUPPORTED_CURRENCIES`; live is set to `USD`, so live has no switch); a note says cedi prices are converted and charged in dollars. Vercel Web
Analytics loads in production builds only. A Categories tab (bottom bar on phones, `/categories`) lists categories with something on sale and how many; it replaced the Messages placeholder, and `/messages` now goes to `/support`. Not built, and each page says so: `/coins`, `/live`, `/affiliates`, `/games` (all in `NotOpenPage.tsx`).

## 8. Run and test locally

```powershell
pnpm install
docker compose up -d
pnpm --filter @lazaada/api prisma migrate deploy
pnpm db:seed            # wipes the database it points at
pnpm --filter @lazaada/api dev
pnpm --filter @lazaada/web dev
pnpm lint; pnpm -r exec tsc --noEmit; pnpm test; pnpm --filter @lazaada/web test:e2e
```

- **`.env` points at the local database; `.env.local` holds the live one.** Never run the seed or tests against live.
- Run tests on a throwaway database (`lazaada_fresh`, migrated and seeded, dropped afterwards). Leave the dev
  database `lazaada` alone. Browser tests are steadier with `--workers=2`.
- Last full results (2026-12-26, `fix/chat-button-invoice-email-commission`): API 913, shared 63, web 31, lint, types and web build clean; browser 123, though not all in one run (see the 2026-12-26 entry). The browser
  tests need a fresh database each time: `communications.spec.ts` leaves a channel checked. CI runs the
  same on every push.

## 9. Live state (2026-12-26)

- Healthy; latest `main` (`0c954da`, vouchers) is deployed. Payments are live (`PAYMENTS_LIVE=true`). On 2026-12-26 `/payments/methods`
  offered **USDT and ZazaPay** (from $50) and nothing else: no pay on delivery, Stripe, PayPal or Paystack.
- No voucher exists on live until the owner makes one in Admin > Vouchers.
- Catalogue: ~940 made-up demo products, 12 oraimo and 28 `ADD-*` items from screenshots, and the 36 `JWL-*`/`ELC-*`
  items, all on sale at reference or suggested prices. **No product has a confirmed supplier cost.**
- `CRON_SECRET` is now set in Vercel and, with `SITE_URL`, in GitHub, so the daily jobs can run. The 5-minute retry
  workflow works (HTTP 200) but GitHub had started it only once by the evening of 2026-12-21.
- GHS rate 12.041229 recorded 2026-12-20 13:42 UTC; it goes stale after 36 hours. The daily refresh changes nothing
  unless `FX_PROVIDER_URL` is also set (not confirmed).
- Not set or not tried on live: email sending (`RESEND_API_KEY`, `EMAIL_FROM`, `APP_ORIGIN`), Google and Facebook
  sign-in providers, real card or crypto payments, the admin screens signed in. Google is offered on live, Facebook is not.

## 10. Known gaps

- No real supplier: every price is a reference or a guess, and six of the new items show drawn illustrations.
- Refunds are not automated at any provider. Sales tax is not charged. Shipping is a flat rate.
- Phone-only accounts cannot reset a password (no SMS provider).
- The rate limiter keeps counts in memory per server instance. Search results past 2000 matches are dropped.
- Seeded products have two variants, and stock can only be edited on single-variant products.
- Placeholders visible on live: `/pay/bank` (reached from "Preview" at checkout) tells people to send money to account
  `0000000000`; the footer shows `support@lazaada.example`, "«City, Country»" and social links to bare home pages.
- An online order left unpaid keeps its stock unless `UNPAID_ONLINE_ORDER_RELEASE_MINUTES` is set (off by default).
- `ghs_backup` schema can be dropped once the dollar conversion has been checked.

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
- Preview deployments share the same env vars, so a preview build against the production database also applies pending migrations to it. (Checked 2026-12-25: not so. The live `DATABASE_URL` is set for Production only; see that day's CI entry.)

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

### 2026-12-20 — Read the project; Part 1 rewritten
- Asked to read the project and understand everything. Part 1 still described the cedi-based shop with uncommitted payments; rewritten from the code at `6cc219d` (31 migrations, all payment providers, members, pricing, live state). Part 2 unchanged.
- Found: `6cc219d` (owner's member-panel restyle) passed CI; untracked `member-profile-panel.html` (a mock-up) left alone; live still offers only pay on delivery.

### 2026-12-21 — Customer support, live chat, WhatsApp and calling (built locally; NOT committed or deployed)
- Brief: support system with the official number +1 (571) 504-1126 everywhere. Report: `docs/lazaada-support-report-2026-12-21.md`.
- Built: shared `support.ts` + schemas; migrations `20270401000000_support_centre` and `20270401000100_support_status_backfill`
  (additive only); API `modules/support` (customer/guest routes, admin Support Centre, WhatsApp Cloud API webhook and
  replies, Twilio browser voice, attachments) and `modules/notifications` (bell, Web Push, email, delivery queue with
  retries); the old `members/support.ts` ticket routes removed (member panel now lists conversations read-only and
  links to `/admin/support?c=`). Web: `/support` open to guests, floating Help button, bell, Admin > Customer Support
  Centre and Support settings, help links on cart, checkout, orders, wallet and product pages, footer number.
- Fixed while testing: retrying a note re-sent it as a reply; a failed upload could retry as text; minimising the widget
  lost the open conversation; outside hours the greeting was replaced by the away message; duplicate `/support` label.
- Checks on scratch `lazaada_fresh` (dropped afterwards): lint and type-check clean, shared 62, web unit 13, API 730
  (22 new support), Playwright 87 (4 new support), production build.
- Waiting for the owner's keys in Vercel: VAPID (push), WhatsApp Cloud API, Twilio, and `CRON_SECRET`. Not built: SMS,
  socket-based instant delivery (chat polls every 3 s), automatic WhatsApp-to-account merging, call recording.
- Second pass (same brief pasted again): help links added to order receipt, order tracking and profile; sign-out now
  renders signed-out before refetching (`AuthProvider.tsx`, `flushSync`), which stops the 401s it caused (bell and the
  existing `/me/courier`); browser test now covers the agent's alert, sign out/in restore and a second customer refused.
  Rechecked on a recreated `lazaada_fresh` (dropped after): web unit 13, build, Playwright 87.

### 2026-12-21 — Support released (owner: "commit and push all")
- Pushed `9178e59` (support system) and `ac149fb` (CI lint: the service worker's globals). CI green; Vercel deployed
  and applied the two support migrations.
- `member-profile-panel.html` left uncommitted: it is a mock-up naming a real member account; it stays local until
  the owner says otherwise.
- Read-only live check: `/support/config` gives the official number and links and says calling and push are not set
  up; `/support`, `/admin/support`, `/sw.js` open; staff and notification APIs refuse signed-out callers (401).


### 2026-12-21 — Communications: WhatsApp Business, website calling, browser push, scheduled retries (built locally; NOT committed or deployed)
- Every outside channel is now off until three things hold: its server settings exist, a check against the real provider
  passed in the last 15 minutes, and staff with `settings:manage` switch it on (`communication_channels` table,
  `modules/communications/channels.ts`). Checks: Meta Graph (phone number, WABA name, matches +1 571-504-1126), Twilio
  (account and TwiML app with the API key; the app's Voice URL must be this site's), VAPID (public key must belong to the
  private key), CRON_SECRET present. A failed check switches the channel off.
- WhatsApp sends go through `whatsapp_outbound`: atomic claim, retry only when Meta clearly did not send (unreachable,
  429, 5xx, transient codes), Retry-After honoured; a time-out or a send cut off half-way is marked "may have been sent"
  and never repeated by itself. Tests use the approved template (`hello_world` when none is set). Webhook statuses update
  the ledger. Receiving keeps working while sending is off.
- Notification retries: waits come from Support settings (default 1, 5, 15, 30, 60 minutes; the number of waits is the
  most retries), Retry-After honoured, stuck PROCESSING marked failed (not resent), new CANCELLED status.
- Scheduled run `/api/v1/internal/communications` (CRON_SECRET): one at a time via a lease, every run recorded in
  `communication_runs`; daily Vercel cron (Hobby limit), a GitHub Actions workflow every 5 minutes
  (`communications-retries.yml`, needs repo secrets SITE_URL and CRON_SECRET, does nothing without them), and while staff
  have the support inbox open.
- Calling: 10-minute tokens, 20 calls per person per day, calls end after 30 minutes (`timeLimit`), `answerOnBridge` so
  "Connected" and the timer start when support answers, "No one answered" when nobody does, no recording.
- New notifications: wallet request approved/rejected, payment confirmed by the provider, password changed.
- Admin > Communications (`/admin/communications`): four cards, checks, switches, WhatsApp and push tests, the retry
  queue (send again, cancel) and run history. Support settings now link there and edit the retry waits.
- Vercel (names only): added VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (production, preview, development) and
  APP_ORIGIN (production). Generated values kept in the scratchpad, never printed. NOT added yet: CRON_SECRET (waits for
  the owner: it also starts the dormant fx, payments-maintenance and sourcing crons; read-only check found nothing for
  them to act on today except the daily FX refresh). WhatsApp and Twilio keys: none exist; the owner adds them.
- Checks on scratch `lazaada_fresh` (dropped after): lint clean, types clean, shared 62, web unit 13, API 739 (9 new),
  Playwright 88 (1 new), build.
- `.gitignore`: `.vercel` and `.env*` from `vercel link`, plus `!.env.example`.

### 2026-12-21 — Read the project again; Part 1 brought up to date
- Asked to read the project and understand everything. Checked Part 1 against the code at `ec13912`, CI and public pages
  of the live site (read-only). No code changed; tests not run.
- Corrected: the communications release above IS committed (`ec13912`), CI passed and it is live; `CRON_SECRET` is set.
- Newly noted: live placeholders (bank page, footer), the stock held by unpaid online orders, and how rarely GitHub runs
  the 5-minute workflow.

### 2026-12-21 — ZazaPay: pay with USDT or USDC (pushed to `main` at the owner's request; off until the keys are set)
- Asked: build ZazaPay from its integration guide (PDF), as a separate crypto option on orders of $50 or more, off until the
  owner's keys are set. ZazaPay gives an address per payment and sends the money on, less 1% and 4 USDT, to the owner's Tron wallet.
- Turned on by `ZAZAPAY_API_KEY` and `ZAZAPAY_WEBHOOK_SECRET` with `PAYMENTS_LIVE=true`. **No test mode: once both are set, real
  money moves.** Steps in `.env.example`. Webhook: `/api/v1/payments/webhooks/zazapay`.
- `payments/providers/zazapay.ts`: always sends `amount_currency: USD` (without it ZazaPay reads cedis), repeats a lost request
  with the same key, and shows an address only if coin, network and price are what was asked. Webhook signature and 5-minute
  age are checked; the payment is then read back from ZazaPay, never taken from the message.
- Rules: attempts last 24 hours. Part payments show the rest, keep the address and cannot be cancelled. ZazaPay's 0.005
  tolerance is accepted. A wrong amount or currency, and any money (even part) reaching a closed payment, goes to review. Extra
  money and payouts are noted in the attempt's history. The daily job looks back 30 days for payments no callback reported.
- Ten coin and network pairs (`ZAZAPAY_COINS`). TON and Stellar are left out: exchanges need a memo there and ZazaPay gives none.
- Screens: coin picker at checkout (never preselected, hidden under $50), address page at `/pay/return`, "Pay with crypto" in My
  orders. Legal pages mention ZazaPay and that crypto refunds are sent by hand.
- Migration `20270403000000_zazapay` (additive enum values). Tests: 26 API, 2 browser, `scripts/fake-zazapay.mjs`.
- Checks on scratch `lazaada_fresh` (Docker): types and source lint clean, shared 62, web unit 13, Playwright 90, build. API: 764 of
  765 in the full run; `finance.test.ts` failed only because earlier browser runs had left paid orders, and passed on a recreated database.
- **Not verified:** the real ZazaPay service. In particular the guide does not say which coin and network pairs it refuses, or
  its request limits (an open payment page asks every 15 seconds).
- Still for the owner: ZazaPay account and approval, Tron payout address (24 hours to take effect), key and secret in Vercel,
  webhook URL in ZazaPay, then one real payment of at least $50.

### 2026-12-21 — ZazaPay: crypto deposits to the member wallet
- Asked (pasted brief): finish ZazaPay end to end, including automatic wallet credits. Orders were already done; this adds
  deposits. CI passed on the earlier release, `2ed72c4`.
- `modules/members/deposits.ts`, tables `wallet_deposits` and `wallet_deposit_events` (migration `20270404000000_wallet_deposits`,
  additive). Status: PENDING, PROCESSING (part arrived), SUCCESSFUL; FAILED, CANCELLED, EXPIRED, REVIEW, REJECTED. ZazaPay has no
  reversal, so there is no such status: staff use Adjust wallet.
- **No conversion rule of ours:** ZazaPay prices the deposit in cedis (`amount_currency: GHS`) and the wallet gains exactly those
  cedis. Credited once: member row locked, ledger key `deposit:<id>` unique. `canDeposit` applies. Smallest: 50 coins, about $50.
- Only ZazaPay's own answer to our server credits. Late (24 hours), cancelled, short, or another price, currency or coin goes to
  REVIEW: super admins are notified and decide in the member panel, Money tab. A partly paid one cannot be approved.
- The daily payments job checks open deposits and looks back 30 days. `wallet.deposits_checked` in the log with `unreadable` above
  0 means ZazaPay's answer was not understood: look at once, somebody may have paid.
- ZazaPay takes 1% plus 4 USDT of a deposit, but the member is credited in full, and may ask to withdraw it: the shop bears that.
- Account: sign-up needs the owner's email code, password, two-factor app and ZazaPay's approval. Not started. No keys, no
  payout address, no webhook setting, no real payment. Vercel variables are not set.
- **Not verified:** the cedi price in a real ZazaPay answer. The PDF guide documents it, the public docs show an older shape.
- Checks on scratch `lazaada_fresh`: API 792 (27 new), Playwright 91 (1 new), shared 62, web unit 13, types, source lint and build, all clean.

### 2026-12-22 — ZazaPay: matched to its dashboard docs (pushed to `main` at the owner's request)
- `32b443e` (wallet deposits) was pushed on 2026-12-21, CI passed and it is live. Checked today: still no ZazaPay keys on live.
- Asked: "wire this all up", with the text of the dashboard docs. The code samples were missing from the paste; they are in the
  public script of developer.onzazapay.com/dashboard. Most was already built. New here:
- **Payments ZazaPay itself ends (`failed`, `expired`).** The PDF guide says neither exists. They now close the attempt or deposit
  and hide the address; with any money in it, it goes to review. Any `tenant.payment.*` event is looked up, and the daily look back
  includes ended payments that received money.
- 429 from ZazaPay tells the customer to wait a minute.
- **Admin > Payments, "ZazaPay account":** balances and the newest 25 payouts, with failed and held ones marked
  (`GET /admin/payments/zazapay`, `payments:view`, reads only). Balances need `wallets:read` on the key.
- Left out: Bitcoin Lightning (ZazaPay does not allow it with automatic payouts) and price quotes (no sample in the docs).
- No migration. Checks on scratch `lazaada_fresh`: API 802 (10 new), Playwright 91, shared 62, web unit 13, types, source lint and build, all clean.

### 2026-12-22 — ZazaPay switched on
- The owner set the webhook in ZazaPay, added the keys in Vercel and redeployed. Live now offers `zazapay` (orders $50 and up) and `cod`;
  unsigned webhook 401, health 200. No real payment yet, so the key and signing secret are not proven.
- The first API key was pasted into a chat; the owner was told to revoke it (not confirmed).
- CI for `23c40be` failed once on a random USDT test (`usdtPayments.test.ts`, "never lets one transfer pay for two orders", about 1 in 99)
  and passed on re-run. Not fixed.

### 2026-12-22 — ZazaPay: first live order refused by its firewall (pushed to `main` at the owner's request)
- Live log: `zazapay_refused`, 403, `message: null`. ZazaPay answers a bad key with 401 and a JSON message (tried with a made-up key from
  this computer), so this most likely came from Cloudflare in front of it, blocking Vercel. Not proven: the log had no ray ID.
- Now a 403 that is not JSON is logged with `blocked`, `ray` and `mitigated`, and Admin > Payments says so with the ray ID.
- This explains the block; it does not lift it. ZazaPay support has to allow the server. Vercel's addresses change.
- Checks: API 803 (1 new), shared 62, web unit 13, ZazaPay browser tests 3, types and lint pass. Full browser suite not rerun.

### 2026-12-22 — $6 tax on every order, pay on delivery off (pushed to `main` at the owner's request)
- Asked: remove pay on delivery from checkout; add $6 to every checkout "as tax".
- Flat `CHECKOUT_TAX_MINOR` (600) in `packages/shared/src/currency.ts`, once per order, stored in `orders.tax_minor` (migration
  `20270405000000_order_tax`, additive; older orders stay at 0). Shown in cart, checkout, order, receipt and invoice; in refunds, Finance
  ("Tax collected") and a `TAX` ledger line. The shop keeps it: sellers and commission are unchanged.
- Pay on delivery is off unless `PAY_ON_DELIVERY=true`; refused by the API too. Tests turn it on. Old pay-on-delivery orders still work.
- A method with a minimum is now shown greyed out with the reason. With no usable method, checkout says so.
- Site text, FAQ and terms updated to match. The owner was told a flat fee called "tax" may not be lawful and that online payment is not working yet.
- Checks on scratch `lazaada_fresh`: API 808, Playwright 92, shared 62, web unit 13, types, lint and build pass.
- Direct USDT (TRC-20) switched on live by the owner the same day (`TRON_RISK_REVIEW=completed`); they confirmed the receiving address
  matches their wallet. No real USDT payment has been made yet.

### 2026-12-22: the cart keeps its items until payment; "Tax" is now "Service fee" (pushed to `main` at the owner's request)
- **The bug:** `POST /orders` emptied the cart when the order was created, before any payment. A shopper who stopped at the payment page and went back found an empty cart.
- **Now:** an order paid online points at its cart (`orders.cart_id`, migration `20270406000000_order_cart`, additive) and the items leave only when the payment is confirmed by the provider or recorded by staff. Only the bought quantity goes. Pay on delivery still empties the cart at once. Code: `cart/unpaidOrders.ts`.
- **Checking out again:** the same cart, address and delivery reopens the same order (200, not 201). A changed one cancels the earlier unpaid order and puts its stock back, unless a payment on it is still open: that one stays in My orders. Two clicks at once make one order.
- **Stock:** what a shopper's own unpaid order holds counts as theirs in their cart, so the last unit does not read "sold out". If it is held by an order that cannot be replaced yet: 409 `UNPAID_ORDER_HOLDS_STOCK`.
- **Taking items out** of the cart leaves the unpaid order in My orders, on its own.
- **USDT:** starting it again returns the same payment and amount. Choosing another way to pay closes it if no transaction ID was given.
- **Fee:** customers and staff see "Service fee" ($6.00, unchanged). The code and database still say `tax`.
- Tests: new `cartKept.test.ts` (14), USDT browser test extended. Ten older test files now empty the cart before each separate purchase; no expected amounts changed. API 822, browser 92, shared 62, web 13, types, lint and build pass.

### 2026-12-22: Flash Sale shows different products on every visit (pushed to `main` at the owner's request)
- Before: always the same three (places 3 to 5 of the best-selling discounted products).
- Now: `home/flashSale.ts` picks three from every discounted, in-stock product. A browser cookie `flash` (random seed + position,
  180 days) means nothing repeats for that browser until all have been shown (392 in the seed data), then a new shuffle starts.
- A reload, a new visit or signing in picks again (switching currency does too). Moving around the shop keeps the same three
  (`staleTime: Infinity` on the home query). Cookie Policy mentions the cookie.
- Tests: new `flashSale.test.ts` (5) and `e2e/flashSale.spec.ts`. API 827, browser 93, shared 62, web 13, types, lint, build pass.

### 2026-12-22: typecheck and lint check
- `pnpm typecheck` passes with nothing to fix.
- `pnpm lint` reported 1952 errors, all in `packages/api/public` (web build output, gitignored). Added it to the ESLint ignores in `eslint.config.js`. Lint now passes. Not committed.
- Tests: shared 62, web unit 13, API 827 of 827 on scratch `lazaada_fresh` (dropped after). Against `.env`'s `lazaada` the API run fails (51 files): that dev database stops at migration `20261223000000_catalogue_upgrade` and has an extra `20261206000001_search_index` not in the repo. Left untouched. Playwright not run.

### 2026-12-23: Watch video skill installed (outside the repo)
- Installed the `watch@claude-video` Claude Code plugin (v0.3.2, user scope) from `bradautomates/claude-video`, and with winget installed yt-dlp 2026.12.12 and Deno 2.9.10. FFmpeg 9.0.2 and Python 3.12 were already installed. Its `setup.py --json` check reports `status: ready` (local engine). No Gemini key and no speech-to-text option set yet. No project files changed.
- Later the same day: set up WhisperX for Watch (`setup.py --install-whisperx --backend whisperx --detail balanced`). It installed WhisperX 3.8.6 in `~/.cache/watch/whisperx-venv` and downloaded the small model and the Silero model; a warm-up test on silent audio ran. Speech-to-text fallback is now local WhisperX, with balanced detail.

### 2026-12-23 — Paystack restricted keys (not committed)
- Asked to "wire up" Paystack from its Transaction and Authentication pages. Already wired (2026-12-14): initialize, verify, list (daily look back), webhook. Charge authorization, partial debit, timeline, totals and export are still not used (no saved cards or Paystack reporting in the shop).
- Gap from the Authentication page, fixed in `payments/config.ts`: restricted keys (`rk_`). `rk_test_` now counts as test mode (it was treated as live), and an `rk_` key without `PAYSTACK_WEBHOOK_SECRET` keeps Paystack off with that reason, because the older callback signature uses the secret key and every callback would be refused. `.env.example`: scope `transactions:write`.
- Checked: `paystackPayments.test.ts` 29/29 (1 new) on a throwaway `lazaada_fresh` (dropped), API `tsc` and eslint on the changed files. Not tried with a real Paystack key.

### 2026-12-23 — Cedi switch hidden on live (owner: no GHS on live)
- Owner: do not add a GHS rate on live, then hide the cedi switch there. No rate was added.
- Web: `CurrencyProvider` reads `/currencies` (which already follows `SUPPORTED_CURRENCIES`); the switch shows only when two are offered, and a tab left on cedis falls back to dollars and refetches. New browser test in `currency.spec.ts`.
- Vercel production: `SUPPORTED_CURRENCIES=USD` added (preview and development keep both).
- Checked on a throwaway `lazaada_fresh` (dropped): `currency.spec.ts` 5/5, web `tsc`, eslint on changed files.

### 2026-12-23 — Phone layout fixes (owner: "jammed together" on phones)
- Live sweep at phone size (9 pages): no console errors, no sideways page scroll. Two visible faults fixed:
  the floating Help button covered the cookie notice's "Got it" (notice now `z-[60]`, above it); on Search, "Filter" ran into
  the sideways-scrolling sort words ("NewFilter"); Filter now stays put with a divider and the sort row scrolls under it.
- The owner's screenshot did not arrive, so pages behind sign-in (account, admin) were not checked.
- Checked on a throwaway `lazaada_fresh` (dropped): cookieNotice, storefront, marketplace specs 7/7, web `tsc`, eslint; phone screenshots looked at.
### 2026-12-23 — Admin pages checked on a phone
- Signed in as a super admin on a throwaway local copy and screenshotted all 25 admin pages at 375px: no console errors, failed requests or sideways scroll.
- Fixed: in the phone card layout of admin tables, a cell with several lines (Users: name, email, "No phone · id") spilled its later lines into the label column and overlapped. Every line now stays in the value column and long emails wrap (`tokens.css`, applies to all admin tables).
- Seen but left: Products lists 50 products per page as tall cards (long scroll); Payments has a long provider list before the records tabs.
- Checked: adminSweep, adminUsers, members specs 13/13; scratch DB dropped.

### 2026-12-23 — Admin Products and Payments compact on phones
- Products (below 48rem): 12 per page (was 50; the API already took `take`), each a one-line card (title, price, status, stock: out / low at 5 or less / count). Tap opens the same editors as the table, one card at a time; a search that finds exactly one product opens it by itself. The add form sits behind "New product" and closes after a save ("Product added."). The title filter moved outside the disabled form, so view-only roles can now search (desktop too).
- Payments (phone): providers fold into one line ("5 available · 3 not set up"), opening by itself while a set-up provider is off and listing those first; the per-provider table shows only providers with attempts in the period, else one line. Overview figures two across.
- Logic in `features/admin/compact.ts` (9 unit tests); `lib/useMediaQuery.ts`. Desktop and tablet layouts unchanged.
- Checked on a throwaway `lazaada_fresh` (dropped): admin, paymentsBrowser (3 sizes), members, adminSweep, adminUsers, marketplace, zazapayCheckout 27/27; web unit 22; tsc, eslint, build; phone screenshots looked at.
- Slip, no harm: one test run started from the wrong folder with no database set; checked afterwards that the dev database `lazaada` got no new users, products or orders.

### 2026-12-23 — Categories tab; rest of admin compact on phones
- Owner: wants a categories tab instead of everything on the home page; rest of admin compact on phones.
- `/categories` page: tiles with item counts, linking to `/c/:slug`; empty categories hidden (live today: Shoes, Furniture & Decor, Baby & Children, Automotive, Other). It replaces the Messages tab, which was a placeholder; `/messages` goes to `/support` and the old links point there.
- API: `categoryTree()` in products service gives each category `productCount` (on sale: active product, approved shop; subcategories included). `/categories` uses it (cache 5 min, was 1 h), and the home page top categories reuse it instead of their own copy of the rule. Test: `categoryCounts.test.ts` (counts match the product list).
- Admin on phones (below 768px): table cards put fields two per line; stat tiles three across on Users and Support; read-only history lists (FX ledger 10, Activity 15, past payouts 10) show the newest rows with "Show all". Lists people edit (Sellers, Categories) are not cut, so a row being changed never vanishes. FX page went from 10,489px to 1,961px tall on a phone.
- Catalogue gap, not done: Electronics is 7 PlayStations, Computers 6 gaming laptops; no gamepads, flash drives or SSDs and no Gaming category. Adding products to live needs the owner's say and real prices.
- Checked on a throwaway `lazaada_fresh` (dropped): full browser suite 96/96, API 829/829, shared 62, web unit 24, tsc, lint.

### 2026-12-23 — Gaming category and 36 gaming, flash drive and hard drive items (LIVE database changed at the owner's request)
- Owner: "go ahead, add a lot plenty gaming items" (after the shop had no gamepads, pen drives or hard drives).
- LIVE: new **Gaming** category (icon: white DualSense); the 7 PlayStations (`ELC-*`, already on sale) moved into it from Electronics, so the Gaming tab shows them now. Added 36 drafts to Kumasi Tech Hub (SKUs `GAM-*`, stock 0, hidden until someone enters a supplier cost, sets stock and makes them active): 27 under Gaming (DualSense x3, DualSense Edge, charging station, PlayStation Portal, PULSE 3D, Xbox Series X / X Digital / S, 2 Xbox controllers, Elite Series 2, Xbox 1TB expansion card, Switch 2, Switch OLED, 2 Switch Lite, Joy-Con 2, Switch 2 Pro Controller, Joy-Con 2 grip, Switch microSD, 2 Steam Deck OLED, Logitech F310, HyperX Cloud II, WD_BLACK SN850X) and 9 under Electronics (5 SanDisk pen drives, WD Elements and Seagate 2TB hard drives, Samsung T7 1TB/2TB SSDs). Electronics shows 0 on sale until those drives go active.
- Prices: US shop prices looked up today, regular price where a short sale was on; sources and doubts in `docs/gaming-price-sources.md` (Logitech F310 figure is from 2025; the SN850X price looks too high).
- Pictures: 18 Wikimedia Commons photos (3 CC0, the rest CC BY / BY-SA with the credit in each product's "Photo credit"), cropped/resized to 600px and 360px cards, uploaded to `product-images/demo/`; listed in `docs/demo-photo-credits.md`. 13 items have no free photo and show "No photo yet".
- Code: `db/gaming.ts` (list + `setUpGaming`), `addDrafts.ts gaming|electronics` makes the category first, seed has Gaming, home page has a Gaming shelf (shows once 2+ items are on sale). Test `gaming.test.ts`.
- Owner then asked: make them all active. Done in LIVE for the 36 `GAM-*` products only (all were untouched drafts): stock 10, ACTIVE. No supplier cost entered yet.
- Undo: archive the `GAM-*` products; move the 7 PlayStation `ELC-*` products back to Electronics.
- Checked on a throwaway `lazaada_fresh` (dropped): API 833/833, tsc, eslint; script run twice (second run adds nothing). Live API: `/categories` shows Gaming 7.

### 2026-12-23 — Ghana names removed from the live shop (LIVE database changed at the owner's request)
- Owner: "Anything about Ghana, Africa remove it and make it US" (screenshot: a product sold by "Adinkra Fashion House, Kumasi").
- Cause: the code went US in `9f158dc`, but the live rows were made by the older Ghana seed and never renamed.
- LIVE, via `scripts/renameToUs.ts --remote` (new `db/usNames.ts`): the 12 old shops renamed to the seed's US shops (name, link, city, logo; e.g. Adinkra Fashion House → Heritage Fashion House, Atlanta, GA; Kumasi Tech Hub → Brooklyn Tech Hub), 5 other shops' Ghana cities changed (Accra → Austin, TX, etc.), 357 product titles and links renamed by the seed's `DISPLAY_NAME` list (Gari → Tapioca Flour, Kente Print Shirt → Patterned Shirt, ...), 943 generated descriptions rewritten. Descriptions a person typed and people's own addresses and phone numbers were not touched. Rerunning changes nothing; `--dry-run` reports without keeping anything.
- Pictures: kente cloth, an Ankara dress, palm oil and gari photos replaced by CC0 photos of a check shirt, a printed dress, coconut oil and flour (`docs/demo-photo-credits.md`); 53 live products repointed. Some photo file names still contain old words (e.g. `ghana-honey-…jpg`); shoppers do not see them.
- Old shop links (`/s/kumasi-tech-hub` etc.) now 404. Checkout on live only offers crypto, so the Ghana payment code (Paystack cedis, MoMo) stays off and unseen.
- Checked: API 837/837 on a throwaway DB (dropped), lint, tsc. Live API: products show US shops and cities; home page text has no Ghana words.

### 2026-12-24 — Photos for gaming items that showed "No photo yet" (LIVE database changed at the owner's request)
- Owner: "add photos for the items with no photo". 14 live products (all `GAM-*`) used the no-photo picture.
- Added 2 photos of the exact item: Xbox Controller Carbon Black (uKER, CC BY-SA 4.0) and Logitech F310 (FreeMediaKid!, CC BY 4.0). Both were cropped to a square, uploaded to `demo/` and `demo/card/`, and registered in `DEMO_PHOTOS`, with credits in specs and in `docs/demo-photo-credits.md`.
- 12 still have no photo. Commons has no free photo of these exact items: Xbox Series X Digital (white), Series S 1TB (Carbon Black; Commons only has the white one), Xbox expansion card, DualSense charging station, PULSE 3D, HyperX Cloud II, Joy-Con 2 *Charging* Grip (Commons only has the plain grip), Switch microSD (SDSQXAO), SN850X heatsink, Samsung T7 1TB/2TB, Seagate Expansion 2TB (STKM). A lookalike was not used. Openverse anonymous search allows only 10 searches a day.
- Code: `addDrafts` now gives an existing item its list photo, but only when its only picture is the no-photo placeholder. A shop's own uploaded picture is never replaced, and price, stock, status and text stay as they are. The run prints `photoed` and bumps the feed version. Test added in `gaming.test.ts`.
- Fix: `addDrafts.ts` and `renameToUs.ts` now close the Redis connection when they finish. Before this they kept running after their work was done, which is why the earlier live rename run seemed to hang. Note: `.env.local` has no `REDIS_URL`, so the feed bump goes to the local Redis, and the live cache clears on its own when its time limit runs out.
- LIVE run: `addDrafts.ts gaming brooklyn-tech-hub --remote` gave 2 items photos and added 0 drafts. A second run changed nothing and took 7s. Live API serves the new pictures. Both products are still ACTIVE with stock 10.
- Checked on a throwaway `lazaada_fresh` (dropped): API 838/838, lint, tsc.

### 2026-12-24 — One more gaming photo, and 7 new items with photos (LIVE database changed at the owner's request)
- Owner: "find photos for the other 12 items and add more items".
- Photo found for 1 of the 12: Seagate Expansion 2TB (STKM2000400), CC0 by "Retired electrician". It is CC0, so no credit line is shown, the same as the other CC0 items. Live run gave it the photo, and it is still ACTIVE.
- 11 still have no photo, because no free photo of the exact item exists on Commons or Openverse: Xbox Series X Digital, Series S 1TB Carbon Black, Xbox expansion card, DualSense charging station, PULSE 3D, HyperX Cloud II, Joy-Con 2 Charging Grip, Switch microSD (SDSQXAO), SN850X 1TB heatsink, Samsung T7 1TB/2TB. The close matches are a different model (T7 Shield, an SN850X without heatsink, the Switch 1 grip, a white Series S), so I added them as their own items instead.
- New items (7 on Brooklyn Tech Hub). Each has an exact free photo. Owner then asked to make them active: done in LIVE, stock 10, ACTIVE (only untouched drafts were changed):
  - Gaming: DualSense Chroma Pearl $79.99, Switch Pro Controller $79.99, Joy-Con Charging Grip (Switch 1) $29.99, SanDisk 256GB microSD Express for Switch 2 $59.99.
  - Electronics: Samsung T7 Shield 4TB $404.99, WD_BLACK SN850X 8TB $849.99, SanDisk Ultra 32GB microSDHC $18.50.
  - Prices and how sure they are are in `docs/gaming-price-sources.md`. The 8TB SSD and T7 Shield prices are flagged.
  - SanDisk Extreme 32GB was left out because no US price was found.
- Photos: squared without cutting the product, either by stretching a plain background or by laying the photo over a blurred copy of itself (T7 Shield). They are in `demo/` and `demo/card/`, with credits in specs and in `docs/demo-photo-credits.md`.
- Openverse lets anonymous users search only 10 times a day, and it does not support OR searches.
- Checked on a throwaway `lazaada_fresh` (dropped): API 838/838, tsc, lint. Live: 7 drafts with photos, no-photo count 11.
- Owner asked to commit and push it all.
- Undo: archive the 7 new `GAM-*` drafts.

### 2026-12-24 — 11 phones and 4 more gaming items, all with photos (LIVE database changed at the owner's request)
- Owner: "add more gaming items with photos and more phone items".
- New list `packages/api/src/db/phones.ts` (`PHN-*`, Phones & Tablets, unlocked). Script: `addDrafts.ts phones <shop>`. Test: `tests/phones.test.ts`.
  - iPhone 17 Lavender $929, iPhone 17 Pro Silver and Cosmic Orange $1,099, iPhone Air Cloud White $1,099, iPhone 16 Ultramarine $829.
  - Galaxy S26 $999.99, Galaxy S25 $799.99, Galaxy S25 Ultra $1,299.99.
  - Pixel 9a Peony $499, Pixel 10 Pro Moonstone $1,099, OnePlus 13 Black Eclipse $899.99.
  - Sources are in `docs/phone-price-sources.md`. Six of these are launch prices, flagged **Check**.
- Gaming (added to `GAMING`): Meta Quest 3S $296.99, PlayStation VR2 $399.99, Logitech G29 $299.99, Xbox Adaptive Controller $99.99. Sources are in `docs/gaming-price-sources.md`.
- Photos: Commons, exact model. Many phone photos are shop demo units held in a hand, with the security tether visible. The Pixel 9a shot was cropped to remove a price tag. Each photo was squared over a blurred copy of itself. Credits are in specs (none for CC0) and in `docs/demo-photo-credits.md`.
- Not used: the iPhone 16e (its screen shows Chinese text), the PS5 Pro (already listed with a photo), the original Steam Controller and the yellow Analogue Pocket (not sold now).
- Uploaded but unused: `demo/xbox-series-x-1tb-a072d5b8.jpg` and its card copy, because the Series X already has a photo. It is harmless.
- LIVE: 15 products on Brooklyn Tech Hub (11 phones, 4 gaming), all with photos. The owner then asked to make them active: done, ACTIVE with stock 10 (only untouched drafts were changed). All 15 product pages open on the live site.
- Checked on a throwaway `lazaada_fresh` (dropped): API 840/840, tsc, lint.
- Undo: archive the `PHN-*` products and the 4 new `GAM-*` products.

### 2026-12-24 — 14 gadgets and 2 more phones, all with photos (LIVE database changed at the owner's request)
- Owner: "add more items with photos and do not stop add more and more items with photos and make no mistake".
- New list `packages/api/src/db/gadgets.ts` (`GDG-*`), run with `addDrafts.ts gadgets <shop>`. `tests/phones.test.ts` became `tests/catalogueLists.test.ts`, which checks both lists. `commonsCredit` moved to `drafts.ts` so the two lists share it.
  - Earbuds and tablets: AirPods 4 ANC $179, AirPods Pro 3 $249, iPad Pro 11 M5 $1,199, iPad Pro 13 M5 $1,499.
  - Headphones: AirPods Max 2 Midnight $549, Shokz OpenRun Grey $129.95, Soundcore Space Q45 $139.99.
  - Watch: Casio F-91W $29.95 (Watches & Jewellery). Headset: Vision Pro M5 $3,699.
  - Cameras: Osmo Pocket 3 $499, X100VI $1,799.95, X-M5 kit $999, X-T50 kit $1,599, PowerShot V1 $979.
- Phones (added to `PHONES`): Galaxy S26+ $1,199.99 and S26 Ultra $1,399.99, Samsung's prices after the October 2026 rise.
- Sources are in `docs/gadget-price-sources.md` and `docs/phone-price-sources.md`. Vision Pro, Osmo Pocket 3, PowerShot V1 and Casio are flagged **Check**.
- Dropped because a newer model came out in autumn 2026: iPad mini A17 Pro, MacBook Pro M5, Apple TV 4K (3rd gen) and HomePod mini. Their 4 drafts were already on live and were deleted from it (guarded: DRAFT, stock 0, exactly 4). Their uploaded photos stay unused in storage, which is harmless.
- Also found: Apple stopped selling the iPhone 17 Pro on 2026-09-09 (the iPhone 18 Pro is $1,199). Google's Pixel 11 Pro ($1,099) replaced the Pixel 10 Pro. OnePlus left the US in 2026. All three are already live listings; it is the owner's call whether to keep them.
- Not used: the Ray-Ban photo (an optical frame) and the Bialetti photo (taken apart); the Joy-Con 2 photo (it may not show the Charging Grip); the 990 EVO Plus photo (back label only); Kindle Colorsoft (unclear which generation).
- Checked on a throwaway `lazaada_fresh` (dropped): API 843/843, tsc, lint.
- LIVE: 14 `GDG-*` and 2 new `PHN-*` products on Brooklyn Tech Hub. The owner then asked to make them active: done, ACTIVE with stock 10 (only untouched drafts were changed). All 16 product pages open on the live site. Owner asked to commit and push it all.
- Undo: archive the `GDG-*` drafts and `PHN-galaxy-s26-plus` / `PHN-galaxy-s26-ultra`.

### 2026-12-24 — 9 more phones, watches and cameras, all with photos (LIVE database changed at the owner's request)
- Owner: "add more items with photos".
- Phones (`PHONES`): iPhone 18 Pro Glacier $1,199, iPhone 18 Pro Max Burgundy $1,299, Galaxy Z Flip8 $1,199.99, Z Fold8 $1,899.99, Z Fold8 Ultra $2,099.99 (all 256GB, unlocked).
- Gadgets (`GADGETS`): Galaxy Watch9 40mm Bluetooth $379.99 and Watch Ultra2 47mm LTE $699.99 (Watches & Jewellery); Sony RX10 V $2,298; Fujifilm instax mini Evo Cinema $409.95.
- Photos: Kyu3a on Commons (CC BY-SA 4.0), shop demo units. The model name is on the screen or display card. Each was cropped and placed on a blurred copy of itself. Credits are in specs and in `docs/demo-photo-credits.md`. Prices are in `docs/phone-price-sources.md` and `docs/gadget-price-sources.md`.
- Not used: Lumix ZS99 (the only US price found did not match), Powerbeats Pro 2, Studio Buds+, AeroFit 2 Pro and Fitbit Air (the photos show only the case, a hand or a wrist).
- Checked on a throwaway `lazaada_fresh` (dropped): API 843/843, tsc, lint.
- LIVE: 9 products on Brooklyn Tech Hub. The owner then asked to make them active: done, ACTIVE with stock 10 (only untouched drafts were changed). All 9 product pages open on the live site. Owner asked to commit and push it all.
- Undo: archive those 9 drafts.

### 2026-12-24 — Phone fixes: notifications panel, tabs, wishlist heart, asking about an item
- Owner sent a phone screenshot of the support page. In it the notifications panel ran off the left edge, the header was cramped ("Customer sup…"), and the tabs included Mall and Messages. The owner asked to drop Mall, make the wishlist easy to use, put message/call under the product instead of a full tab, and fix the phone layout.
- The screenshot was of an older build. Live already had Categories in place of Messages, and USD only (no GHS button).
- Fixes (web only, no API change):
  - Notifications panel (`NotificationBell.tsx`): on phones it is pinned to the screen (`fixed inset-x-3`), so it can no longer run off the left. It stays anchored under the bell from `md` up.
  - Header (`PageNav.tsx`): Back is arrow-only below `sm` (still labelled "Go back"), which gives the page title more room.
  - Tabs (`AppShell.tsx`): Home, Categories, Wishlist, Cart, Account. Mall is gone from the tabs; `/mall` and its Home and footer links stay.
  - Wishlist heart (`ProductPage.tsx`): reads the saved list, so it is filled when the item is already saved. A tap saves or removes it, with `aria-pressed`. Before, it only filled after a tap and could not unsave.
  - Under the seller on a product: "View shop", plus Chat and Call. Chat opens `/support?about=<title>`, with the topic set to Product enquiries and the subject "Question about <title>" (`SupportChat`/`SupportPage` take `about`). Call uses the support number. Sellers have no inbox of their own, so these reach Lazaada support, and the page says so.
- Proof: new `e2e/phoneShell.spec.ts` (Pixel 7, 4 tests: the tab order; save, reload, wishlist, unsave; Chat prefills; the panel stays inside the screen with no sideways scroll). Also re-ran support, storefront and checkoutDraft (12). Web unit 24/24, tsc and lint clean. The browser tests ran on a throwaway `lazaada_fresh`, now dropped.
- Committed and pushed to main.

## 2026-12-24: same photo on many phones (demo catalogue)

- Cause: 943 of the 1,102 live items were made by the demo generator (src/db/catalog.ts), not by suppliers: an adjective plus an item type plus a number for the title, a random price, and one stock photo per item type. Every "Smartphone 128GB #n" shares one photo. The seed made 940 of them; the daily new-arrivals route added more. No supplier products are on live (0 rows), so supplier import duplicates are not the cause.
- The 159 real items: no missing photos, no zero prices, no repeated titles. The 11 gaming items that share a picture all use the no-photo placeholder.
- Removed the new-arrivals route (cronRouter.ts, createApp.ts, its tests).
- The seed now refuses any database that is not localhost.
- Duplicate check (sourcing/dedupe.ts): a different size (512GB vs 1TB) or colour (White vs Black) now means different products. Before, the 159 real items gave 10 false LIKELY matches; now 0. Tests added in sourcingCore.test.ts.
- The catalogue health check (sourcing/audit.ts) shares the DEMO_PRODUCT rule and counts no-photo placeholders.
- New src/scripts/archiveDemoProducts.ts: a dry run by default, local databases only unless --remote is given. It archives demo items and keeps their rows, orders and reviews; it writes a backup of the IDs and one AdminAction entry. Running it twice changes nothing.
- Applied to live 2026-12-24: 943 archived, 159 real items left on sale. Backup of the IDs: C:/Users/Ericl/Documents/lazaada-backups/demo-archive-2026-12-24.json (outside the repo).
- Checks: lint 0, api tsc 0, api vitest 72 files / 841 tests passed.
- Committed and pushed to main.

## 2026-12-24: real items, batch 1 (free exact photos only)

- The user chose free exact photos only (Wikimedia Commons). Commons search was rate limited, so photos came from Kyu3a's shop photos (kyu_u.txt in the scratchpad).
- Added 11 items to `gadgets.ts`: Powerbeats Pro 2, Beats Fit Pro, Studio Buds +, Solo Buds, Shokz OpenFit 2, OpenFit Pro, OpenDots ONE, OpenRun Pro 2, Sony LinkBuds Clip, Soundcore Space One, Galaxy Watch9 44mm. Prices and their sources are in docs/gadget-price-sources.md; credits are in docs/demo-photo-credits.md.
- Left out, with reasons in the price doc: ATH-M20xBT (photo is the wired model), Kindles (photos show the old models), iPhone 17e and 17 Pro Max (no current unlocked price), LUMIX ZS99 (price unclear), DJI.
- Live: photos uploaded; addDrafts.ts gadgets brooklyn-tech-hub --remote added 11; all 11 are ACTIVE with stock 10 and every page returns 200. Live now has 170 real items on sale.
- Checks: api tsc 0, catalogueLists 5/5.

## 2026-12-25: real items, batch 2

- Added 5 to `gadgets.ts`: iPhone Duo 256GB ($1,999), iPad mini (A20 Pro) 128GB Wi-Fi ($699), Shokz OpenFit Air 2 ($129.95), Beats 360 ($349.99), Fitbit Air ($99.99). Photos are Kyu3a shop photos; prices and sources are in docs/gadget-price-sources.md.
- Checked against all live titles first: none of these was already listed.
- Live: all 5 ACTIVE with stock 10, pages return the right title and price. 175 real items are on sale.

## 2026-12-25: real items, batch 3

- Kyu3a has 9,584 Commons uploads, not the 406 checked before; the full list is kyu_full.txt in the scratchpad (filtered product names in kyu_products.txt).
- Added 10 to `gadgets.ts`: MacBook Neo Indigo ($599), MacBook Air 13 M5 Sky Blue ($1,299, **check**), MacBook Pro 14 and 16 PROLED XDR ($2,899 / $3,399), ROG Xbox Ally ($599.99) and Ally X ($999.99), Meta Quest 3 512GB ($599.99), Kobo Clara Colour ($179.99) and Libra Colour ($259.99), JBL Clip 5 ($79.95). The gadgets list may now use the computers and gaming categories.
- New test in catalogueLists.test.ts: the duplicate checker finds no EXACT or LIKELY pair across the phones, gadgets, gaming and electronics lists. The draft test now creates the gaming category, which the seed does not make.
- Live: all 10 ACTIVE with stock 10; pages show the right title and price. 185 real items are on sale.

## 2026-12-25: real items, batch 4

- Added 5 to `gadgets.ts`: 8BitDo Pro 2 Gray ($49.99), eufy SmartTrack Card ($29.99), Oura Ring 4 Silver ($349), Shokz OpenRun Air 2 ($129.95), PENTAX WG-1000 ($279.95).
- The Oura listing has no size option, so its description says Oura sends a sizing kit first. It was updated on live too.
- Left out: Corsair K65 (the photo is the Japanese layout), Mac mini (the photo is the M4), Surface Pro 11 and WG-8 (no clear price).
- Live: all 5 ACTIVE with stock 10; titles and prices are right. 190 real items are on sale.

## 2026-12-25: real items, batch 5

- Added 6 fixed-lens cameras to `gadgets.ts`: Fujifilm GFX100RF Black ($4,899.95), Ricoh GR IV ($1,599.95), Panasonic LUMIX L10 Silver ($1,499), Nikon COOLPIX P1100 ($1,099.95), instax WIDE Evo ($349.95), instax Pal 2 ($169.95).
- Photos: five are CC0 photos by 昼落ち on Commons; the GR IV photo is by Strubbl (CC BY-SA 4.0). The Pal 2 photo was cropped to remove a Japanese price sign.
- Live: all 6 ACTIVE with stock 10; titles and prices are right. 196 real items are on sale.

## 2026-12-25: real items, batch 6

- Added 3 to `gadgets.ts`: Canon EOS R50 with RF-S 18-45mm, Black ($899.99), Fujifilm X-T30 III with XC13-33mm, Black ($1,149.95), Panasonic LUMIX ZS300, Black ($899.99). All photos are CC0 by 昼落ち; the ZS300 photo is the same camera under its Japanese name, TX3.
- Kits are listed only where the photo shows the exact kit lens.
- Left out: X100VI black and X-M5 kit (silver versions already listed), Z50II, Z5II, ZR and OM-5 Mark II (Japanese shop signs overlap the camera), Z fc (store tag over the camera), R8 Mark II and X-E5 kits (no clear US price).
- Live: all 3 ACTIVE with stock 10; titles and prices are right. 199 real items are on sale.

## 2026-12-25: the Account page and everything behind it (branch `feat/account-page-and-image-search`, pull request 18)

Asked for: every control on the Account page working, image search, wishlist, and no product shown as somebody's own when it is not.

**What was wrong**

- Recently Viewed was one list in the browser (`localStorage["recent"]`), so two accounts on one browser shared it.
- "Picked for you", "Buy it again" and "More to love" all showed the same best-seller feed. It now has one title, "Best sellers in the shop", and says it is suggested to every shopper.
- Signing in or out left the last person's cached data in place, and other tabs kept showing the last account.
- The wishlist showed products that are no longer sold as if they were on sale. Two saves at once gave a 500.
- Made-up claims: +40 coins to claim, first-order benefits, a $50 voucher in the `/home` answer, a COINS badge. All removed.
- Sign-out ignored failures. It now ends both sessions at once, outlives the page, and says "You are still signed in" when it did not work.

**What was built**

- API: module `account` (summary, recently viewed, reviews to write and written, returns, rewards), `orders/views.ts` (the order lists and their counts use the same conditions), `/wishlist/ids`, `POST /orders/:id/return-request`, module `imageSearch`, cron `/internal/image-index`, script `photos:index`.
- Migrations, both only add an empty table: `20270407000000_recently_viewed`, `20270408000000_photo_vectors`.
- Web: new Account page, order tabs with To review and Returns, order details, wishlist page and hearts with a count, `/image-search`, `/rewards`, `/vouchers`, `/payment-methods`, and honest "not open yet" pages for coins, live, affiliates and games.
- The privacy page has a section on viewed products and search photos.

**Image search**

- DINOv2 small (24 MB, Apache-2.0, in `packages/api/models`) run by `onnxruntime-web` inside the API. No key, no bill. JPG, PNG or WebP up to 4 MB, 20 searches a minute per visitor, photo never stored.
- Measured on 44 demo product photos pasted into busy scenes, through the real API: the right product came first in 42, median 0.47 s.
- Vercel deploys only files its tracer can see. The first version hid the model behind a list of paths and would have been off on live. The paths in `model.ts` are plain strings for that reason: keep them so. Checked with the tracer itself (`@vercel/nft`) and by running the model from a folder holding only the traced files. Tried on the Vercel preview later the same day: it works, see below.
- The live index starts empty. It fills by the daily job (about 90 photos a run), by up to three photos at each search, or at once with `pnpm --filter @lazaada/api photos:index --remote` and the live `DATABASE_URL`.
- 11 live products have the "No photo yet" picture and cannot be found by photo.

**Decisions left to the owner:** coins, vouchers, live shopping, affiliates and games have no rules, money or partner behind them, so nothing was invented.

**Tests on the finished code:** API 879, shared 62, web 31, browser 115 (phone and desktop, a check for console errors and failed calls on every Account link), all on throwaway databases that are now dropped. Three older browser tests were changed because the page changed: the guest page has more links that end in "Sign in", the empty cart has new words, and "Buy it again" repeats a product's name.

**Still open on this computer:** the local database `lazaada` did not have the new migrations yet (applied later the same day, see below). `pnpm build` stops at `prisma generate` while `renameToUs.ts --remote` (started 2026-12-23, not by this work) still runs, because it holds the Prisma engine file.

`member-profile-panel.html` in the repo root was left out of the commit: it holds a member's real email address and phone number, and this repository is public.

**CI fix (same day):** both GitHub `test` runs and the Vercel build stopped at `pnpm install` with `ERR_PNPM_IGNORED_BUILDS`. `onnxruntime-web` brings in `protobufjs`, which has an install script, and pnpm 12 refuses to install until the repo says whether such a script may run. It only prints a version warning, so `pnpm-workspace.yaml` now has `protobufjs: false`. Missed locally because the packages were already installed. Reproduced in a clean clone (exit 1), then fixed (exit 0); lint, type checks, shared 62, web 31 and the web build pass there.

**Vercel previews have no database.** `DATABASE_URL` is set for Production, Development and six old preview branches, not for new ones, so a preview build stops at `prisma migrate deploy` with P1012 (seen on `feat/login-history-and-flash-sale` and `fix/clear-checkout-draft-on-logout` too). Preview builds therefore never touch the live database. Likely cause: the Neon project has 10 branches, the Free plan's limit, six of them `preview/*` from merged pull requests. At the owner's request those six were deleted (`remove-email-verification`, `fix-verify-email-prompt`, `seller-payouts`, `reviews-require-purchase`, `fix-rate-limit-client-ip`, `vercel-ci-setup`); `main`, `vercel-dev`, `verify-auth` and `usdt-dev` remain and the live shop answers.

**Flaky USDT test fixed.** On the same commit one GitHub `test` run passed in full and the other failed in `usdtPayments.test.ts`, "never lets one transfer pay for two orders". The test said a second order always gets a different amount. The code does not promise that once the first order is paid: its amount is freed, and there are 99 per price, so the test failed about 1 time in 95. No order was at risk: a transaction ID pays once (checked at submit, again when marking paid, and by a unique index). The test now gives both orders the same amount every time, and a second test checks that two unpaid orders differ. Payment code unchanged.

**Photo search tried on the Vercel preview (same day).** With room in Neon again, the preview got its own database (`preview/feat/account-page-and-image-search`), both migrations ran there, and a read-only look at live showed neither table. A picture of the LUMIX ZS300 taken from its product page found that camera first in all 10 searches, also mirrored, turned and darkened, while the index grew from 3 to 24 photos. A plain colour picture found nothing and a file that is not a picture got 415. First search 3.7 s, later ones about 2.5 s; each also indexed up to three photos, so the speed with a full index is not measured. The only console errors were Vercel's own preview toolbar, blocked by our content policy; it is not on the live site.

**Merged and finished on live (same day).** The owner said to merge once green: all five checks passed on e936092 and pull request 18 went into `main` as 80246af. The production build applied `20270407000000_recently_viewed` and `20270408000000_photo_vectors`. Then, at the owner's request to finish the open list:

- LIVE: `indexPhotos.ts --remote` read all 187 product photos (0 failed, 2 min 26 s). Only `photo_vectors` was written. The daily job now only has new photos to read.
- Photo search on live: 11 different products, each turned, darkened and put on another background, all came first. About 1.5 s a search, 3.9 s for the first. The page itself was tried with a camera picture.
- Every link on the live Account page opens a working page or sign-in that returns to it, with no failed calls (checked signed out).
- Local database `lazaada`: 21 waiting migrations applied, schema up to date, 17 users and 1,000 products kept.
- The 11 products with "No photo yet": looked again on Commons (it limited the requests) and by web search. Nothing usable of the exact items; Sony's own Flickr photo of the PULSE 3D is all rights reserved. They need the owner's own photos, added in Admin > Products. A new photo is indexed by itself.
- Coins, vouchers, live shopping, affiliates and games still wait for the owner's rules.

## 2026-12-25 (vouchers, branch `feat/vouchers`)

The owner asked for vouchers whose amount, minimum order, budget and dates they set themselves. No voucher was created anywhere: the shop has none until the owner makes one.

**How it works**

- Admin > Vouchers (create and change: super admin; view: also finance and marketing managers). The form uses the server's own rules, and reads the terms back as a sentence before anything is created. Discount, minimum and name are fixed afterwards; budget, end date and pause can change. Every change is in the activity log.
- Shoppers claim on `/vouchers` (open to visitors, claiming asks for sign-in), see their count on the Account page, and pick one on the Review step. Nothing is applied for them. A voucher that stopped working is said on the page, and the order cannot be placed until they go on without it.
- The discount is on the order, receipt, invoice and Finance.

**Choices made while building (the owner did not specify them)**

- The budget is set aside at the claim, not at checkout, so nobody claims a voucher that then runs out. Unused claims therefore hold budget until the end date.
- One per shopper, used once, one per order. A cancelled order gives it back; a returned one does not.
- Lazaada pays the discount, not the shops: their share and the commission stay on full prices.
- If part of an order is cancelled or returned, the refund is what was paid for that part after its share of the voucher.
- The minimum order can never be lower than the discount.

**Built:** migration `20270409000000_vouchers` (two tables, `orders.voucher_id` and `orders.discount_minor` with default 0, ledger type VOUCHER; old orders unchanged), API module `vouchers`, `orders/due.ts` (what is owed on an order was worked out in two places, now in one), web `VouchersPage`, `AdminVouchers`, `VoucherPicker`.

**Older bug found and fixed:** switching to cedis and straight back to dollars could leave cedi prices on screen, checkout included, when the cedi answer came late. The page asked for all prices again before it had moved to the new currency, so cedi prices were stored as the dollar ones. What was charged was always right. `CurrencyProvider` now asks after the move; `currency.spec.ts` has a test that failed before.

**Checked:** API 899, shared 63, web 31, browser 119, lint, types and web build, all on throwaway databases that are now dropped. Six people claiming at once a voucher whose budget covers three: three got it, three were told it was gone. One browser run failed in `imageSearch.spec.ts` because the photo store answered too slowly; it passed on every later run.

**Merged and live (2026-12-26):** at the owner's request pull request 19 went into `main` as 0c954da, after both GitHub test runs passed in full on 1f6fa7b. The production build finished and live answers `/api/v1/vouchers` with an empty list, so the migration ran. Checked on live signed out and read-only: the Vouchers, Account and Cart pages open, and Admin > Vouchers needs a sign-in. Making, claiming and using a voucher was tested on throwaway databases, not on live. Left as it was: an order partly cancelled before it is paid online books the commission of the cancelled shop as well (`postLedger`).

## 2026-12-26: three older problems fixed (branch `fix/chat-button-invoice-email-commission`)

The owner asked for the three problems found while building vouchers to be fixed. No migration, nothing to configure.

- **Chat button over Checkout.** The floating support button sat on the cart's Checkout button on phones and on laptops about 1024 px wide. The same mistake covered "Log in now" on Home (phones, signed out), and "Back to top" sat under the support button on product pages. `components/ui/floating.ts` now decides where both buttons go on each page. The browser test in `support.spec.ts` measures four window sizes; it failed with the old places.
- **Made-up email on invoices.** An account made with a phone number holds a stand-in `@phone.lazaada.invalid` address that must never be shown. The invoice, the invoice list and its export showed it, and so did Orders, Payments, payment attempts and (for an order without an address) Deliveries. Staff now see the phone number there, exports hide all but its last digits, and searching for the number as shown finds the order. `billTo.email` is now `billTo.contact`. Tests: `phoneOnlyCustomer.test.ts`, 12, all failing on the old code.
- **Commission on a cancelled shop.** When a shop's part was cancelled before an online payment, the ledger still booked its commission, and booked that much too little as owed to the shops that were left. `postLedger` now counts only parcels that were not cancelled or returned (`keptShipments` in `orders/due.ts`). Example: $30.00 kept of $50.00 books $3.00 and $27.00, not $5.00 and $25.00. The Finance page, payouts and what customers pay were never wrong: they do not read these entries. Entries already in the ledger are not rewritten, and live was not checked for any.

**Checked:** API 913, shared 63, web 31, lint, types, web build. All 123 browser tests passed on this code, but no single run had all of them pass. The failures were in tests this change does not touch:

- `imageSearch.spec.ts`: starts with an empty photo index and gives the first photo 1.2 s; the photo store took about 1 s from here, so it fails now and then.
- `auth.spec.ts`, email account signing in by number: the Account page opens before the number is saved, and the test signs out within milliseconds. Shown by delaying that save. A person would have to leave the page that quickly to lose the number.
- `accountHub.spec.ts`: takes the newest product, which can be one that `members.spec.ts` archives at the end of its own test.
- `support.spec.ts`: signing out while a background check is under way logs a 401.
