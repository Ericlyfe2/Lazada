# Lazaada — cart, checkout, payments & finance audit (2026-12-09)

This is the pre-implementation audit required before changing the marketplace. It records what
exists, what is missing, what is unsafe, and the dependency-aware plan that the implementation
follows. Provider facts are recorded with the evidence gathered; nothing here is a claim that a
live provider is enabled.

## 1. What already exists (reuse, do not rebuild)

| Area | State | Where |
|---|---|---|
| Multi-vendor cart | Working | `packages/api/src/modules/cart/*`, `packages/web/src/features/cart/CartPage.tsx` |
| Guest cart + merge on sign-in | Working | `cart/service.ts` (`getOrCreateCart`, `mergeGuestCart`) |
| Server-side stock check on add/update | Working | `cart/service.ts` (`assertStock`) |
| Cart grouping by real seller | Working | `buildCartPayload` groups on `product.sellerId` |
| Checkout | Working, simple | `packages/web/src/features/checkout/CheckoutPage.tsx` |
| Order creation, one order / many shipments | Working | `packages/api/src/modules/orders/router.ts` |
| Conditional stock decrement (no oversell) | Working | order transaction (`updateMany … stock >= qty`) |
| Per-seller shipment + frozen commission | Working | `Shipment`, `payouts/service.ts` |
| Seller isolation | Working | `seller/router.ts` scopes every query to the owner's shop |
| Admin auth, 7 roles, 17 permissions | Working | `shared/permissions.ts`, `middleware/admin.ts` |
| Admin audit trail | Working | `AdminAction`, `middleware/audit.ts` |
| Payments recorded manually, provider flag | Working | `Payment`, `PaymentEvent`, `admin/operations.ts` |
| Refunds + whole-order restock | Working | `payouts/refunds.ts`, `orders/fulfilment.ts` |
| Payouts / seller earnings / finance | Working | `payouts/*`, `admin/AdminFinance`, `AdminPayouts` |
| FX ledger and frozen order rate | Working | `FxRate`, `orders/router.ts`, `money.ts` |
| Money in integer minor units | Working | `shared/money.ts` (no float arithmetic) |
| Rate limiting, signed guest cookie | Working | `middleware/rateLimit.ts`, `cart/service.ts` |
| API tests (Vitest + Supertest) | Working | `packages/api/tests/*` |
| Playwright suite | Working | `packages/web/e2e/*` |

## 2. Gaps against the brief

- Checkout offers only “Mobile Money (pay on delivery)” and “Cash on delivery”. There is no real
  provider selection, no wallet number, no payment attempt, no provider callback, no status polling.
- No payment abstraction layer, no provider clients, no idempotency keys, no webhook records, no
  reconciliation.
- `PaymentMethod` has only `MOMO`/`COD`; `PaymentStatus` has only `PENDING/PAID/REFUNDED/VOID`.
- No ledger entry for collection / commission / seller liability.
- No Flashcoin work of any kind.
- The checkout page is a single form with no review step, no per-shop grouping in the review, and
  no payment-result screen.
- Admin payments only lists `payments`; there is no attempt feed, provider health, or Flashcoin panel.

## 3. Security findings to fix while building

1. **Frontend never decides payment success.** The new flow only marks an order paid from a verified
   provider result (`PaymentEvent.source = PROVIDER`), never from the browser.
2. **Re-verify callbacks.** MTN callbacks are unauthenticated. The webhook handler will treat the
   body only as a lookup key and re-query the provider status endpoint before changing anything.
3. **Idempotency.** Order creation already deletes cart rows inside the transaction (a duplicate
   submit loses the race and gets `CART_CHANGED`). Payment attempts get a unique idempotency key,
   a unique internal reference and terminal-state guards; duplicate webhooks are de-duplicated by
   `(provider, eventId)`.
4. **Provider credentials stay server-side.** New variables are optional; nothing is committed.
5. **Sensitive data.** Wallet numbers are normalised, stored only as needed, masked in every API
   response and never logged. PINs are never requested or stored.
6. **Rate limiting.** Initiation and status endpoints are subject to the existing per-IP limiter.

## 4. Provider research (actual findings)

### MTN Mobile Money (Ghana)
- Sandbox and production are the same host with `X-Target-Environment: sandbox|mtnghana`.
- Auth: `POST /collection/token/` with Basic `apiUser:apiKey` and `Ocp-Apim-Subscription-Key`.
- Request to pay: `POST /collection/v1_0/requesttopay` with `X-Reference-Id` (UUID we generate),
  `X-Target-Environment`, bearer token, subscription key, optional `X-Callback-Url`; body has
  `amount`, `currency` (`GHS`), `externalId`, `payer.partyIdType=MSISDN`, `payer.partyId`, messages.
- Status: `GET /collection/v1_0/requesttopay/{referenceId}` → `PENDING | SUCCESSFUL | FAILED`,
  with `financialTransactionId` on success.
- Callback: provider POSTs a notification; it is **not** signed. Treat as a hint only and re-check.
- Merchant onboarding (subscription key, API user/key, production approval) is required. None is
  present in this repository, so MTN starts disabled.

### Telecel Cash (Ghana)
- Telecel publishes merchant registration and interoperability pages, **not** a public collection
  API. There is no documented direct API to integrate without a contract.
- Therefore the implementation is an **approved-aggregator adapter**: it activates only when a
  verified aggregator URL, key, secret and webhook secret are configured *and* `PAYMENTS_LIVE=true`.
  Until then it is shown as unavailable with the exact missing requirements. No endpoint is invented
  or claimed to be Telecel's own.

### Flashcoin (FLASH)
- The original project is `flash-coin/flash-fullnode` (Flashcoin Core, a UTXO Bitcoin derivative),
  with `flash-coin/insight-flash-api` as the explorer API and `flash-coin/flashcore-node`.
- It is **not** an ERC-20/BEP-20 token; any EVM “FLASH” is a different asset.
- The repositories are low-activity; no currently operated public node, no verified genesis/network
  parameters in this environment, no price feed and no liquidity venue are configured.
- Verification gate therefore **fails**: live FLASH payments stay disabled. The report is exposed
  in the admin panel item by item; no address, quote, transaction id or confirmation count is faked.

## 5. Schema plan (additive only)

- Extend `PaymentMethod` with `MTN_MOMO`, `TELECEL_CASH`, `FLASH` (existing `MOMO`/`COD` untouched).
- New enums: `PaymentProvider`, `PaymentAttemptStatus`, `LedgerEntryType`.
- New models: `PaymentAttempt`, `PaymentAttemptEvent`, `PaymentWebhookEvent`,
  `FinancialLedgerEntry`, `FlashcoinPayment`.
- Additive columns on `Payment`: `provider`, `providerReference`, `verifiedAt`.
- No destructive change; no existing row is rewritten. Migration is additive.

## 6. Implementation phases

1. **Shared contract** — provider/attempt types, state machine, request schemas, DTO fields.
2. **Data** — additive Prisma migration; regenerated client.
3. **Provider layer** — `PaymentProviderClient` interface, MTN client (real HTTP), Telecel
   aggregator adapter (gated), Flashcoin stub (always refuses), registry/config with reasons.
4. **Domain services** — initiate (idempotent, server amount), apply provider result atomically,
   settle payment, ledger, cancel, expire, reconcile, webhook de-duplication.
5. **API** — methods list, initiate, status, cancel, webhooks, admin attempts/health/reconcile/
   Flashcoin report.
6. **Checkout UI** — three methods, per-method inputs, disabled reasons, review, sticky confirm,
   loading/error/success states, status polling; only a verified result shows success.
7. **Admin UI** — provider health cards, attempt feed with filters, reconciliation action,
   Flashcoin verification panel.
8. **Tests** — unit + API integration with mocked provider HTTP (clearly labelled as simulated),
   security/idempotency/state tests; run lint, typecheck, tests, build.

## 7. Business decisions that remain with the owner

- Enable MTN in production only after merchant onboarding and sandbox sign-off.
- Choose and contract a Telecel aggregator (or direct access) before enabling Telecel.
- Commission rate stays configurable (existing default 10%); no new rate is hardcoded.
- Whether online orders should hold stock until payment (reservation expiry) or release immediately.
  This build records attempt expiry but does not auto-restock, because the existing cancel/return
  flow already owns restocking and double-restocking is worse than a delayed release.
