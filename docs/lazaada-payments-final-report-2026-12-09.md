# Lazaada: cart, checkout, payments and finance. Final implementation and QA report (2026-12-09)

Answers the 30 points of section 26 of the brief. Everything here is uncommitted work in the local repository. Nothing was pushed, deployed or run against production. Where something could not be tested, it says **blocked** or **not tested**.

## Bottom line

- Cash and mobile money **on delivery** work end to end and are tested in a real browser.
- **MTN MoMo and Telecel Cash are implemented and tested only against local simulations** of their APIs. No real provider was contacted because no credentials exist in this repository. They stay disabled until credentials are set and `PAYMENTS_LIVE=true`.
- **Flashcoin is NO-GO.** Its gate is closed in code and the checkout shows it disabled with the reason. No receiving code was written because there is no Flashcoin node to test against.
- Money is never marked paid from a browser, a callback body, or a timeout. It is marked paid only after the provider's own status endpoint says so.

## 1. What already existed

Cash and mobile-money-on-delivery checkout; server-side pricing in integer pesewas with the commission frozen per shipment; multi-shop orders split into shipments; manual payment records, references and refund records; admin RBAC with an audit log; seller approval and ownership; a guest/signed-in cart; currency display with a GHS settlement line. Full inventory: `docs/lazaada-payments-audit-2026-12-09.md` section 1.

## 2. What was missing

No payment provider integration, no payment attempts, no ledger, no webhook handling, no reconciliation, no receipt page, no order stock-safe cart states (out of stock, price changed, removed), no saved-address picker, no step-by-step checkout, and an **unpaid online order could be marked shipped** (a real money-safety defect, now blocked). Full list: audit doc section 2.

## 3. What changed (summary)

Provider-agnostic payment layer (MTN, Telecel via an aggregator adapter, Flashcoin gate); payment attempts with idempotency and a guarded state machine; exactly-once settlement and an append-only ledger; secured callbacks; scheduled reconciliation; shipping gate; richer cart; five-step checkout; admin finance overview, reconciliation tab and CSV; seller earnings that count only confirmed money; receipt page and payment email; rate limits on money endpoints.

Fixed in the final pass of this session (found by writing the failure tests):
1. **Provider calls had no timeout.** Added `PAYMENT_HTTP_TIMEOUT_MS` (default 15 s).
2. **A timeout on the MTN charge request marked the attempt failed**, so a retry could charge the customer twice. It now stays pending under the reference we sent; a status check settles it (MTN answers "not found" if it never arrived).
3. **A shopper could cancel an order while a payment prompt was live**, so money could later arrive for goods already back on sale. Cancel now refuses with `PAYMENT_IN_PROGRESS`, and a cancelled order can no longer be paid online.
4. An unreadable 200 reply from a provider was reported as 409 (client conflict); it is now 502 (gateway).
5. `rateLimits.test.ts` leaked 40 webhook rows into the dev database on every run. It now cleans up after itself (the 40 existing rows were removed).

## 4. Files created

API: `src/modules/payments/{config,registry,service,router,webhooks,notify,reconciliation}.ts`, `src/modules/payments/providers/{types,mtn,telecel,flash}.ts`, `src/jobs/paymentsMaintenance.ts`, `src/lib/csv.ts`, migration `20261219000000_payments/`.
Shared: `src/payments.ts`, `src/flashcoin.ts`, `src/schemas/payments.ts` (+ `payments.test.ts`, `flashcoin.test.ts`).
Web: `components/ui/AddToCartButton.tsx`, `features/orders/ReceiptPage.tsx`, `e2e/paymentsBrowser.spec.ts`.
API tests: `cartFeatures`, `checkoutFlow`, `flashcoinGate`, `paymentsFinance`, `paymentsLifecycle`, `paymentsOnline`, `paymentsProviderFailures`, `paymentsReceipt`, `rateLimits`.
Docs: `docs/lazaada-payments-audit-2026-12-09.md`, `docs/flashcoin-verification-2026-12-09.md`, this report.

## 5. Files modified

`.env.example`, `prisma/schema.prisma`, `config/env.ts`, `createApp.ts`, `lib/email.ts`, `middleware/rateLimit.ts`, `modules/{admin/payments, cart/router, cart/service, currency/cronRouter, orders/fulfilment, orders/router, payouts/service, seller/router}.ts`, `tests/permissionMatrix.test.ts`, shared `dto.ts`, `index.ts`, `schemas/{admin,index}.ts`, web `app/routes.tsx`, `ProductCard`, `QuantityStepper`, `States`, `AdminPayments`, `CartPage`, `CheckoutPage`, `HomePage`, `MallPage`, `OrdersPage`, `SellerPage`, `lib/api.ts`, `e2e/{checkout,marketplace}.spec.ts`, `playwright.config.ts`, `vercel.json`, `session.md`. (36 tracked files changed, plus the new files above.)

## 6. Database migration

One additive migration, `20261219000000_payments`: new enums `PaymentProvider`, `PaymentAttemptStatus`, `LedgerEntryType`; three new values on `PaymentMethod`; new nullable columns on `payments`; new tables `payment_attempts`, `payment_attempt_events`, `payment_webhook_events`, `financial_ledger_entries`, `flashcoin_payments`; unique indexes on attempt reference, idempotency key, and (provider, event id); indexes on order, status, provider reference. **Zero `DROP` statements.** Applied to the local Docker database. **Not checked against Neon.** Apply with `prisma migrate deploy`, never `reset`.

## 7. API endpoints

Customer: `GET /payments/methods`, `POST /orders/:id/payments`, `GET /payments/attempts/:id`, `POST /payments/attempts/:id/refresh`, `POST /payments/attempts/:id/cancel`, `GET /orders/:id/receipt`, `GET /me/addresses`, `DELETE /cart` (clear), richer `GET /cart`.
Provider callbacks: `POST /payments/webhooks/mtn` (unsigned, so it only triggers a re-check), `POST /payments/webhooks/telecel` (HMAC signature required).
Admin (`payments:view` unless noted): `GET /admin/payments`, `/summary`, `/reconciliation`, `/export.csv`, `/attempts`, `/attempts/:id`, `/providers`, `/flashcoin`, `/:orderId`; `POST /admin/payments/attempts/:id/reconcile` (`payments:manage`).
Cron: `GET /internal/payments-maintenance` (needs `CRON_SECRET`).
Changed: `POST /orders` (rate limited, online methods), `POST /orders/:id/cancel` (live-payment rule), shipment status (shipping gate), payouts balance.
No duplicate routes (the permission-matrix test enumerates every admin route).

## 8. Frontend routes and components

`/cart` (CartPage), `/checkout` (five steps), `/orders` (payment state, receipt link), `/orders/:id/receipt` (ReceiptPage), `/admin/payments` (records, online attempts, reconciliation tabs; overview cards; date range; CSV), AddToCartButton on home, mall, product and cards.

## 9. How the cart works

Server-validated lines with availability states (in stock, low, out of stock, unavailable, price changed, removed); variants; quantity capped at stock; clear-all behind a confirmation; items grouped by shop; guest cart persists locally and merges into the account cart on sign-in; refresh and sign-out/in restore it. Tested in `cartFeatures` and in the browser.

## 10. How checkout works

Five steps: your details, delivery (saved addresses), order review, payment, confirm. The server recomputes every price; the browser's total is never trusted. One click on the final button creates exactly one order (verified in the browser: one `POST /orders`). Wallet numbers are shown masked. Online-method orders are created PROCESSING with payment PENDING and cannot ship until the provider has verified the payment.

## 11. How MTN MoMo works

`POST /collection/token`, `POST /requesttopay` (our UUID as `X-Reference-Id`), then `GET /requesttopay/{id}`. A success from the status endpoint is the only thing that marks the order paid; the callback body is never trusted, only used to trigger that re-check. Duplicate callbacks are stored once. Failure, timeout-by-MTN and insufficient funds end as FAILED with the provider's reason. No answer to the charge request stays PENDING (see section 3). **Verified only against a local fake of this API.**

## 12. How Telecel Cash works

Telecel publishes no public self-serve collection API. The code is an **aggregator adapter**: it activates only when an aggregator URL, key, secret and webhook secret are all set and `PAYMENTS_LIVE=true`, and is labelled as an aggregator everywhere. The contract it expects (HMAC-signed requests and callbacks) is documented in `providers/telecel.ts` and is **our assumption of an aggregator's shape, not a verified Telecel interface**. Verified only against a local fake.

## 13. Flashcoin asset and network investigated

Flashcoin (FLASH), the Litecoin 0.13.x derivative from `flash-coin/flash-fullnode`: genesis `aa0cf4f5…8972b`, P2P port 7107 (testnet 17107), magic bytes `fbc0b6db`, address version byte 68, 10 decimal places (1 FLASH = 10^10 units), 900 million maximum. It is not an ERC-20/BEP-20 token. Exact figures were read from the source and are encoded and property-tested in `shared/src/flashcoin.ts`.

## 14. Flashcoin verification results

Single release (0.13.3.2, 2019-05-16); last commit on the default branch 2019-11-22. No operated node, indexer, price feed, liquidity venue, or receiving-address policy exists in this repository, and no GitHub security advisories were published at the time of checking. The 16-requirement gate reports each item as PASS, FAIL or BLOCKED with evidence, and is visible to admins at `/admin/payments/flashcoin`. Detail: `docs/flashcoin-verification-2026-12-09.md`.

## 15. Flashcoin live payments

**Disabled.** The gate cannot open without a node, a price source, an attested asset and an explicit review, none of which exist.

## 16. Why each method is disabled or enabled

| Method | State | Reason |
|---|---|---|
| MTN Mobile Money | Disabled until configured | No merchant credentials; `PAYMENTS_LIVE` off |
| Telecel Cash | Disabled until configured | No aggregator contract or credentials |
| Flashcoin | Disabled, gate closed | NO-GO (section 14) |
| Cash on delivery, mobile money on delivery | Enabled | No provider needed |

Each disabled method shows its exact reason to the customer and the admin.

## 17. Admin dashboard

Payments page reads real records only: overview (confirmed by a provider, recorded by hand, waiting on a provider, refunded, mismatches), provider table, filters and search, attempt history, a manual re-check button per attempt, a Reconciliation tab (12 mismatch kinds, read-only), and a CSV export (emails masked, no wallet numbers, spreadsheet-formula safe, audited). Staff without `payments:view` get 403. Flashcoin status is truthful.

## 18. Seller dashboard

Sellers see only their own shipments with the method and payment state, never wallet numbers or other shops. They cannot change a payment or a shipment that is not theirs (tested).

## 19. Commissions and payouts

The commission rate stays configurable (existing default); none was invented. It is frozen per shipment at order time. On a verified payment the ledger gets COLLECTION, COMMISSION, DELIVERY_FEE and SELLER_PAYABLE rows once. An online order marked paid by hand is **not** owed to the shop until the provider confirms it. Payout and refund limits are enforced and tested. Business approval is still needed for fees and the payout schedule (section 30).

## 20 to 23. Tests

Commands run in this session, results as printed:

| Command | Result |
|---|---|
| `pnpm lint` | clean |
| `pnpm -r typecheck` | clean (shared, web, api) |
| `pnpm test` shared | 5 files, **37 passed** |
| `pnpm test` web | 1 file, **5 passed** |
| `pnpm test` api (Vitest + Supertest, real Postgres and Redis) | 33 files, **277 passed** |
| `pnpm build` | built (web bundle) |
| `playwright test` (full suite) | **32 passed** (27 existing + 5 new) |

**Failed:** nothing in the final runs. During the work, failures were fixed (listed in section 3 and in `session.md`). One full Playwright run failed the admin shop-page test with "Too many requests": spec files run in parallel and exceeded the API's `/auth/session` limit of 30 a minute. The limit is correct for production, so the browser suite's own API now starts with `RATE_LIMIT_OFF=1`, which is ignored when `NODE_ENV=production` (proved by test).

New or extended coverage: `cartFeatures` (brief 19.1), `checkoutFlow` 16 tests (19.2), `paymentsOnline` 23 + `paymentsProviderFailures` 20 (19.3, 19.4, section 21), `flashcoinGate` 5 + `flashcoin.test` 8 (19.5), `paymentsLifecycle` 9, `paymentsFinance` 21, `paymentsReceipt` 8, `permissionMatrix`, `rateLimits` 5 (19.6, 19.7).

**Simulated, not live:** every MTN and Telecel test runs against a local fake server that the real client code talks to over HTTP. The file headers say so. These prove our handling of rejection, insufficient funds, payer timeout, outage, unreadable replies, status-check failure, duplicate and late callbacks, bad signatures, missing callbacks, abandoned prompts and double-click. They do **not** prove that the real MTN or an aggregator behaves as faked.

**Blocked (no credentials or infrastructure):**
- MTN sandbox end-to-end (needs a subscription key, API user and key).
- Telecel / aggregator sandbox (needs an approved aggregator contract).
- Everything Flashcoin: node offline, node out of sync, indexer unavailable, duplicate blockchain event, reorganisation. There is no node; the checkout never reaches this code.
- Database connection failure drill, and a real provider slow-response drill beyond the timeout simulation: **not run**.

## 24. Browser console results

Real Chromium via Playwright against the running app (`e2e/paymentsBrowser.spec.ts`), sizes 1280x800, 820x1180 (tablet), 390x844 (phone). Every run fails on any console error **or warning**, uncaught exception, broken image, loading placeholder left on screen, or sideways scroll. Result: **5 of 5 passed, zero console errors, zero warnings, zero exceptions, no horizontal overflow, no broken images** across customer checkout to receipt (3 sizes) and admin payments (desktop and phone). The existing admin sweep (9 roles, every section, phone and desktop) also passes with the same checks. Not run: Safari/Firefox, real devices, screen readers.

## 25. Network error results

The same watcher fails on any API response of 400 or above and on any failed request. Result: **none occurred** in the customer and admin journeys. Exactly one `POST /orders` was sent per checkout, and none before the final click. Auth headers were present (no 401). Intentional 4xx responses exist only in API tests, not in the browser journeys.

## 26. Security issues found and fixed

1. Unpaid online orders could be shipped. Fixed with a shipping gate.
2. Callback bodies were a risk if trusted: MTN callbacks are unsigned, so they only trigger a status re-check; Telecel requires an HMAC signature.
3. Duplicate callbacks and double polls could double-settle: guarded atomic transition plus a unique (provider, event id) index.
4. Charge request timeout could cause a double charge (section 3).
5. Cancelling during a live prompt could collect money for a cancelled order (section 3).
6. Wallet numbers were exposed in the wrong places: masked everywhere; never in the CSV, logs or admin lists.
7. CSV formula injection: neutralised.
8. Missing rate limits on money endpoints: added; flood tests prove them.
9. Seller and customer isolation: tested (404 for other customers, no other-shop data).
10. A test helper leaked rows into the dev database: fixed.
Logs were reviewed: payments code logs only event names, order ids and counts, never tokens, keys or wallet numbers.

## 27. Remaining production requirements

MTN merchant onboarding and production approval; an aggregator contract for Telecel; a verified refund path (see 30); the Flashcoin prerequisites if the owner wants it; applying the migration to Neon; setting `CRON_SECRET`; a scheduler faster than daily; official provider logos (none are in the repository, so the UI uses text labels); the reference screenshot for the payment screen was never supplied, so the layout follows the brief's text; an HTTP error response from the API may include the provider's own message text, so review that wording with each real provider.

## 28. Environment variables

All placeholders only, in `.env.example`: `PAYMENTS_LIVE`, `PAYMENT_ATTEMPT_TTL_MINUTES`, `PAYMENT_HTTP_TIMEOUT_MS`, `UNPAID_ONLINE_ORDER_RELEASE_MINUTES`, `CRON_SECRET`, `MTN_MOMO_{BASE_URL,SUBSCRIPTION_KEY,API_USER,API_KEY,TARGET_ENV,CALLBACK_URL}`, `TELECEL_API_{BASE_URL,KEY,SECRET}`, `TELECEL_WEBHOOK_SECRET`, the `FLASH_*` and `FLASHCOIN_PAYMENTS_ENABLED` set, plus the email provider keys for payment emails (optional). `RATE_LIMIT_OFF` is for the browser test suite only and must not be set in production.

## 29. Deployment instructions

1. Back up the Neon database. 2. From `packages/api`, run `pnpm exec prisma migrate deploy` against the Neon connection string (additive only; never `migrate reset` or `db push`). 3. Set `CRON_SECRET`; leave `PAYMENTS_LIVE=false`. 4. Deploy; confirm `/admin/payments` shows every wallet provider as unavailable with a reason. 5. After merchant onboarding, set the provider variables in the host's secret store, point the provider's callback at `/api/v1/payments/webhooks/mtn` or `/telecel`, run the provider's own sandbox cases, and only then set `PAYMENTS_LIVE=true`. 6. Check `/admin/payments` Reconciliation after the first real payments. Vercel hobby plans allow the maintenance cron once a day only.

## 30. Needs business-owner approval

- Commission rate and any provider fee handling (nothing was hardcoded).
- Delivery charges and exchange-rate policy (existing configuration is unchanged).
- When a shop is paid (payout schedule and holding period).
- Whether long-unpaid online orders are put back on sale, and after how many minutes (currently off).
- **Refund policy.** Refunds today are *recorded* by an admin with a unique reference after the money was sent back outside the system, never triggered or confirmed by a provider. This is deliberate: no provider refund endpoint has been verified here, and a Flashcoin transfer is irreversible. The refund record holds the amount, reference, the admin, the order and the time; it does not yet hold a reason or the original provider reference as separate fields, and it has no pending state.
- Which Telecel aggregator to use, and whether to pursue Flashcoin at all.
