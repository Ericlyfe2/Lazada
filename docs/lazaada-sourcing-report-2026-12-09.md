# Lazaada multi-supplier sourcing: audit, implementation report and runbook (2026-12-09)

Status: built, tested locally, **not committed, not deployed**. No supplier integration has been run against a real
supplier account. Everything marked "simulated" below was tested against fixtures written for the tests, which proves
the code handles the documented response shapes. It does not prove a vendor's live API behaves that way.

## 1. Existing architecture (Phase 1 audit)

- pnpm monorepo: `shared` (permissions, money helpers), `api` (Express 5, Prisma 6.19, Postgres, Redis, Vitest), `web` (React 19, Vite, Playwright).
- Money is BigInt minor units; FX is an integer scaled 1e8. The storefront `fx_rates` table stores foreign units per GHS.
- One user owns one shop (`Seller.ownerId`). New shops are PENDING until an admin approves them. Seller routes are limited to the caller's own shop.
- `Product.sellerId` was mandatory, there was no supplier concept, no product source, and payouts and commission were computed per shop.
- Hosting is Vercel serverless with Vercel Cron (Hobby plan = daily). So there is no long-running worker: jobs must be small, bounded and resumable.
- Admin permissions are in `shared/src/permissions.ts` and a test requires a permission row for every admin route.

Gaps the brief needed closed: no supplier registry, no provider abstraction, no normalised supplier catalogue, no dedupe,
no import policy, no landed-cost pricing, no stock sync, no supplier-order flow, no job queue.

## 2. Supplier integrations implemented

| Adapter | What it does | Tested how |
|---|---|---|
| CSV / JSON / XML feed (URL or uploaded file) | Discovery from a supplier-published feed or a file an admin uploads (up to 4 MB), RFC 4180 CSV, blank stock = unknown. XML is read by a strict in-house parser that refuses any DOCTYPE or ENTITY declaration (XXE and entity-expansion attacks) and caps size, depth, element and attribute counts | simulated and unit tests, including hostile XML |
| WooCommerce REST v3 | Read-only catalogue and stock with consumer key and secret | simulated |
| CJ Dropshipping (official Open API 2.0) | Token, catalogue, stock, `createOrderV2`, order status | simulated, never run against a live CJ account |
| Shopify store (GraphQL Admin API) | Read-only catalogue and stock, incremental by `updated_at`. Store address must be `name.myshopify.com` (the token is never sent elsewhere); prices are read in the store's own currency; untracked inventory is "unknown", never a number. Products with many variants are followed across pages. No order placement | simulated, NOT run against a live store |
| Manual supplier | Admin-entered products and orders, no API | real (browser and API tests) |

**Dawurobo (added 2026-12-10).** Its docs are at docs.dawurobo.com (an earlier search missed them). A read-only adapter for its syndicated catalogue is built and tested against simulated responses only: signed requests, products, in-stock status. Dawurobo gives no stock count, so an admin sets how many units to offer for in-stock items; until then they show as sold out. The list call returns at most 200 products with no paging, so the adapter walks vendor by vendor and never marks products unavailable from a capped list. Order placement is not built.
Nothing is scraped. Every adapter uses a documented API or a feed the supplier publishes.

## 3 and 4 and 5. Ghanaian and international support

Suppliers have `kind` GHANAIAN or INTERNATIONAL, with country and city, currencies, and a per-supplier verification state
(UNVERIFIED, VERIFIED, SUSPENDED). Ghanaian suppliers normally price in GHS (no FX), international ones in USD, CNY, EUR, GBP.
A supplier's products are never published automatically unless the supplier is VERIFIED.

## Per-supplier matrix

| Supplier / channel | Official API? | Credentials configured? | Discovery | Import | Stock sync | Order placement | Ships to Ghana | Tracking | Remaining |
|---|---|---|---|---|---|---|---|---|---|
| CJ Dropshipping | Yes (Open API 2.0) | No | Simulated only | Simulated only | Simulated only | Simulated only (code paths exist) | Not confirmed; never invent, show "not confirmed" | Simulated only | Real account, one live test per call, confirm Ghana lines and costs |
| WooCommerce store | Yes (REST v3) | No | Simulated only | Simulated only | Simulated only | Not built (read-only) | Supplier-defined, not confirmed | No | Supplier keys, a live test, an order path if the supplier offers one |
| JSON / CSV feed | Supplier-published feed | No | Simulated only | Simulated only | Simulated only | No | Supplier-defined | No | A real feed URL from a real supplier |
| Manual supplier | n/a | n/a | n/a (admin enters) | Works | Admin-set | Manual order, status steps, tracking required to ship | Admin-recorded | Admin-recorded | Process, not code |
| Shopify | Yes (Admin GraphQL) | No | Simulated only | Simulated only | Simulated only | Not built (read-only) | Supplier-defined, not confirmed | No | Adapter now built (read-only); needs a live store and token test |
| Dawurobo | Official docs, read 2026-12-10 | Yes, simulated tests only | API key + signing secret | Built (read-only) | In stock yes/no | Not built | n/a | n/a | Get a staging key from Partner Hub and run it for real |

## 6 and 7. Database changes and models

Migration `20261221000000_sourcing` (applied to the local database only; Vercel runs `migrate deploy` on deploy).
New models: `Supplier`, `SupplierProduct`, `SupplierVariant`, `SupplierOffer`, `SupplierPriceCalc`, `SupplierFxRate`,
`SupplierCategoryMap`, `SupplierDuplicate`, `SupplierSyncJob`, `SupplierSyncEvent`, `SupplierOrder`, `SourcingSetting`, with enums.
Changed: `Seller.isPlatform`, `Product.source` (SELLER or SOURCED), `Product.brand`.
Sourced products belong to one platform shop (`isPlatform`, no owner, slug `lazaada-marketplace`), not to a fake user or random seller.

## 8. API endpoints

43 admin routes under `/api/v1/admin/sourcing/*` (suppliers and credentials, products and import, categories, duplicates, pricing and FX,
stock, jobs and events, supplier orders, settings), plus `GET /api/v1/internal/sourcing` (cron, bearer `CRON_SECRET`).
Permissions: `sourcing:view` and `sourcing:manage`. Non-GET admin calls are audited automatically.

## Added after the first build (2026-12-09, second pass)

- **Images (section 13).** Approved supplier pictures are copied into our own object storage under `sourced/` (content-addressed, JPEG, PNG or WebP only, found by their first bytes, 5 MB cap, fetched through the SSRF guard). The product keeps the supplier URL until the copy exists, so a failed copy never leaves a product without a picture. Controlled by the "Copy supplier pictures" setting, and the `IMAGE_MIRROR` job refuses to run when storage is not configured. Pictures are **not resized or re-encoded**.
- **XML feeds (section 4)** and **uploaded feed files (section 4)**: see the adapter table. An upload is parsed when it is received, so a bad file is refused with a reason; one file is kept per supplier and it takes precedence over the feed address until removed. Transport is a raw `application/octet-stream` body with a 4 MB limit (Vercel's request cap is about 4.5 MB); larger feeds must be hosted at a URL.
- **Customer-facing delivery (sections 17 and 23).** A sourced product's page shows "Ships from" and "Estimated delivery" only when **every** active offer states them; otherwise "Not confirmed" / "Not confirmed yet". Nothing is averaged or invented, and the words and ids of the supplier never reach the public JSON. Checkout shipping is still the flat `SHIPPING_MINOR` constant.
- **Supplier shipments (section 10) and order status sync (section 16).** `SupplierShipment` holds one row per tracking number (a corrected number replaces the old one). The new `ORDER_SYNC` job asks API suppliers about orders in flight, records carrier, tracking and estimate, and moves the supplier order to SHIPPED or DELIVERED; it runs for any connected supplier with open API orders even when catalogue auto-sync is off. Customers see parcels (state, carrier, number, an https-only tracking link and an estimate) on their orders; admins see them on Supplier orders with the time of the last check. Nothing here is linked to the customer's platform `Shipment` status (see open work).
- **Per-supplier rules (section 20).** Each supplier card has "Pricing and sync for this supplier": the twelve price-rule fields and three sync intervals can be overridden per supplier; a blank box means the global value (shown as the placeholder). Unknown keys are refused by the API.

## 9. Background jobs

`SupplierSyncJob` table, kinds DISCOVER, STOCK_SYNC, ORDER_SYNC, IMAGE_MIRROR, IMPORT and others. Atomic claim, 10 minute stale-lock recovery, bounded steps,
retry with backoff, FAILED acts as the dead-letter state, cancel and retry from the admin, no overlapping DISCOVER, STOCK_SYNC, ORDER_SYNC or IMAGE_MIRROR
per supplier. The daily cron schedules due jobs and works the queue for up to 45 seconds. Admins can also press "run now".
Hobby cron is daily, so sync freshness is bounded by how often the cron or an admin runs it. A faster cadence needs a paid Vercel plan or an external scheduler.

## 10 to 15. Pipeline behaviour

- **Import:** ingest into the supplier tables, validate (no usable image or priced variant means IMPORT_FAILED with a reason), map category, dedupe, price, then create the product. Publishing is by policy: only a VERIFIED supplier, no review flags, no POSSIBLE duplicate.
- **Dedupe:** barcode = EXACT; title, brand and options give LIKELY or POSSIBLE. EXACT and LIKELY stop the import and go to Duplicate Review (merge as another offer, or keep separate). The storefront price is the highest retail among a variant's active offers.
- **Category mapping:** per supplier path to a Lazaada category. Unmapped paths block import and appear in a review list.
- **Pricing:** integer maths, rounds up. Cost + shipping + duty + fees give landed cost; markup is on landed cost, margin is on price, and the minimum margin is enforced. Missing or stale FX blocks the price (no guess). A move of at least `priceReviewBps` holds the product in PRICE_REVIEW and leaves the live price unchanged until an admin approves. Every calculation is stored (`SupplierPriceCalc`). Old orders keep their snapshot prices.
- **Stock:** unknown or older than `stockFreshHours` counts as zero; `stockBuffer` is subtracted. Stock is never invented.
- **Fulfilment:** supplier orders are created only for paid orders and only once (idempotent). Placement runs only through a VERIFIED supplier with an adapter that supports it; manual suppliers go through admin status steps and tracking is required before "shipped".

## 16. Admin dashboard

New "Sourcing" nav group (last in the sidebar so existing links keep their place on laptops): Overview, Suppliers, Catalogue and imports,
Mapping and duplicates, Pricing and rates, Stock sync, Supplier orders, Jobs and logs, Settings (including an emergency stop that pauses all imports and syncs).

## 17 and 18. Storefront and seller impact

Sourced products appear in the existing storefront as products of the platform shop. Seller-owned products and the seller dashboard are unchanged.
Supplier-private data (cost, supplier name, supplier ids, raw payloads) is never returned by seller or public endpoints; the admin detail route strips the raw payload.
The platform shop is excluded from "owed to shops" and cannot be paid out (409 `PLATFORM_SHOP`).
Delivery estimates and parcel tracking are shown to customers from supplier-confirmed values only (see the second-pass notes).
**Not built:** shipping quotes shown to customers at checkout for sourced items (checkout uses the flat constant).

## 19. Security

- Supplier credentials encrypted with AES-256-GCM (`SUPPLIER_CREDENTIAL_KEY`); never returned, redacted in audit and event logs. Without the key, saving credentials returns 503.
- SSRF guard on every outbound fetch: https only, public IPs only, redirects re-validated, size cap.
- HTML and image URLs sanitised on import. Body validation runs before lookups. Admin routes need `sourcing:*` permissions and are audited.
- Cron route refuses when `CRON_SECRET` is unset.

## 20 to 23. Tests

| Command | Result |
|---|---|
| `pnpm typecheck` | clean |
| `pnpm lint` | clean |
| `cd packages/api && unset PORT && npx vitest run` | 41 files, 424 tests passed (103 sourcing tests plus the permission-matrix rows; adapter tests are labelled SIMULATED; storage and image tests use an in-memory stand-in, never the real bucket) |
| `cd packages/shared && npx vitest run` | 5 files, 37 passed |
| `cd packages/web && npx playwright test` | 52 passed, 0 failed (18 in `e2e/sourcing.spec.ts`) |

Failures found and fixed during the work: the catalogue e2e fixture used a near-duplicate title, so the system correctly held it as a likely duplicate and never produced a price hold (fixture corrected, the product code was right);
the new nav group pushed "FX rates" below the fold at 1280x800 (group moved to the end).
Second pass: `checkoutFlow.test.ts` had a flaky pre-existing test (in the last-item race the loser keeps the sold-out item in their cart, so later orders from that shopper failed whenever they lost); it now clears that cart item. An ESLint irregular-whitespace error from a literal byte-order mark in `xml.ts` was replaced by a code-point check. The e2e fixtures for the product page and the parcel order use their own distinct products because a similar title or brand is (correctly) held for duplicate review and never imported.
**Blocked by external credentials:** every live supplier call (CJ, WooCommerce, feeds). None was run.

## 24 and 25. Browser and network results

`e2e/sourcing.spec.ts` opens all nine Sourcing screens at 1280, 820 and 390 px and fails on any console error, uncaught exception, failed or 4xx/5xx API request, or broken image.
All passed. Functional browser tests cover supplier registration, credential save (secret never shown back), catalogue filters and import,
a held price change, failed-listing handling, category mapping and duplicate merge, the pricing simulator, the emergency stop, job retry, and a manual supplier order with tracking. Second pass adds: feed-file upload (JSON accepted and counted, XML with an entity declaration refused, a file over 4 MB stopped in the browser, removal), per-supplier rules (bad input refused, save survives a reload, back to global values), the new settings, parcels on the admin list and in the customer's order (including that the word "supplier" never appears), and the delivery lines on a sourced product page.
Fixtures are created by `src/scripts/sourcingE2eSeed.ts`, which refuses to run unless the database is localhost.
No pre-existing console errors appeared in these screens.

## 26. Remaining commercial approvals and open work

- Real supplier accounts, API approval and contracts (CJ at minimum); a live test per adapter before any is marked VERIFIED in production.
- Ghana shipping lines, costs and delivery times per supplier, confirmed with the supplier. The system stores supplier-stated values and shows "not confirmed" otherwise.
- Business decisions: markup and minimum margin, duty and fee assumptions, price-review threshold, stock buffer, auto-publish policy.
- Not built: Dawurobo order placement (needs a production key and spends from the partner wallet); a Shopify order-placement path (the Shopify adapter is read-only and has no order placement); customer shipping quotes at checkout; linking a supplier parcel's status to the customer's platform shipment and order status (parcels are shown beside it, they do not drive it); resizing or re-encoding copied images; feed uploads above 4 MB (host those at a URL).
- Not tested: any real supplier, and the real storage bucket (tests use an in-memory stand-in, so the S3 calls are exercised only by the code path shared with product photo uploads). The order-status job runs when the daily cron or an admin triggers the queue, so on Vercel Hobby it is at best daily; faster needs a paid plan or an external scheduler.

## 27. Environment variables

- `SUPPLIER_CREDENTIAL_KEY`: required to store supplier credentials; 16 or more random characters; losing it makes saved credentials unreadable (re-enter them).
- `CRON_SECRET`: already required by the other cron routes; also guards `/api/v1/internal/sourcing`.
- Existing `DATABASE_URL`, `REDIS_URL` and others are unchanged.

## 28. Deployment

1. Set `SUPPLIER_CREDENTIAL_KEY` and confirm `CRON_SECRET` in Vercel. 2. Deploy; the build runs `prisma migrate deploy` which applies `20261221000000_sourcing`. 3. `vercel.json` adds the daily cron `/api/v1/internal/sourcing` at 07:00 UTC.
3b. The second pass adds migration `20261222000000_sourcing_feeds_shipments` (new enum values, tables `supplier_shipments` and `supplier_feed_uploads`, new columns on `supplier_products` and `supplier_orders`); it is additive. Image copying needs the Neon Object Storage variables already used for product photos.
4. As super admin open Admin > Sourcing > Settings and review the global defaults (price rule, stock buffer, price-review threshold, auto-publish); unverified suppliers are never auto-published regardless.
5. Register a supplier, save credentials, "Test connection", run a small discovery, review mapping and duplicates, import a few products as drafts, check prices and the landed-cost breakdown, then verify the supplier. Do not mark a supplier VERIFIED before a live test passes.
6. Roll back: use the emergency stop (pauses imports and syncs); products can be archived or taken off sale per item. The migration only adds tables and columns.
