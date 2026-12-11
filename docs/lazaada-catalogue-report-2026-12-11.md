# Catalogue upgrade: report, 2026-12-11

## Result in short

- **Verified supplier products: 0 of 2,000. Shortfall: 2,000.** No supplier account, API key or authorised product file exists, so nothing could be imported. Nothing was invented to fill the gap.
- The machinery and storefront for a large catalogue are built and tested locally.
- Committed and pushed to `main` at the owner's request; the Vercel build applies the new migration to the live database.

## What already existed and was reused

| Area | Found |
| --- | --- |
| Stack | Express 5, Prisma 6, Postgres, Redis, Neon Auth; React 19, Vite, TanStack Query; shared zod/money package; Vercel serverless with a daily cron |
| Sellers | One user owns one shop (`Seller.ownerId`); applications start PENDING; supplier products sit in the platform shop (`Seller.isPlatform`) with `Product.source = SOURCED` |
| Sourcing engine | Adapters for CSV/JSON/XML feeds, WooCommerce, CJ, Shopify, Dawurobo, manual; importer, normalisation, dedup, category mapping, pricing, stock rules, database job queue, supplier orders, encrypted credentials, SSRF guard, admin screens. Tested only against simulated suppliers |
| Money | Integer pesewas; FX rates stored in `fx_rates` |
| Payments | No card provider for the shop; admins record payments, refunds and payouts |
| Earlier detail | `docs/lazaada-sourcing-report-2026-12-09.md` |

## Suppliers

None is integrated: no supplier has had a successful authorised test. Documentation was read on 2026-12-11.

| Supplier | Official access | Product data and images | Price/stock sync | Orders and tracking | What is needed |
| --- | --- | --- | --- | --- | --- |
| CJdropshipping | REST API with account key; sandbox; points-based daily quota (can be very small without purchase history) | No published image licence found | Yes | Yes | Account and API key; CJ's written answer on image use. Adapter exists |
| Open Icecat | Free registered account | Open Content License: reuse with the required Icecat notice | No: content only, no price or stock | No | Account; useful only to enrich products from another supplier. Adapter not built |
| Amazon | Creators API (PA-API 5 is deprecated) | Affiliate licence only, not for resale | Affiliate display only | No | Associates account with at least 10 qualifying sales in 30 days. Keep separate from products Lazaada sells. Not built |
| Jumia Ghana | Vendor Center API (OAuth2) | A seller's own shop only | Own listings only | Own orders only | Not a sourcing catalogue. Not built |
| Temu | Partner Platform, for sellers' own apps | No consumer catalogue licence | No | No | Nothing usable. Not built |
| Oraimo Ghana | No API or reseller programme found; the site refused automated requests | None | None | None | Ask Care.gh@oraimo.com for a reseller agreement and CSV/XML feed; the feed adapter can read it |
| Ghanaian and other wholesalers | Dawurobo (staging keys are self-serve); Tendo, Wholesale2B, Zalemart are unverified candidates | Per agreement | Per feed | Per feed | A signed feed or API access |

**Realistic route to 2,000:** one or more wholesalers sending an authorised CSV/XML/JSON catalogue with image rights, and/or a CJ account with enough quota.

## Product counts and quality

Local development database (`pnpm catalogue:audit`): 1,000 on sale, all generated demo data with placeholder pictures and no brand; 0 sourced; 0 verified.

Live shop, from `session.md` (not re-queried): 943 made-up demo products with invented ratings, sold counts and discounts; 12 oraimo items and 28 Jumia items copied from the owner's screenshots, with placeholder stock and unchecked image and brand rights. **None is a verified supplier product. The owner should decide whether to keep these on sale.**

## What changed

- **Data:** migration `20261223000000_catalogue_upgrade` (additive): model, specs, image sizes and thumbnails, frozen displayed order total, `REJECTED` listing status, indexes, 8 empty categories.
- **Images:** decode check, 200 px minimum, 40 MP limit, 360 px WebP thumbnails (adds the `sharp` dependency).
- **Search:** brand, model and SKU search; collection, brand, stock and deal filters; best-selling from real orders.
- **Storefront:** discovery cards and shelves built from products on sale; related, similar and recently viewed; 404, share, quantity. Removed the fake "New User" voucher, fake flash-sale countdown and unsupported banner claims.
- **Cart:** price changes are shown and must be accepted.
- **Admin:** X / 2,000 progress, CSV export, quality audit, reject a listing, import everything waiting from a supplier or one of its categories (200 at a time), markup and minimum-margin rules by category, brand or product.
- **Safety:** changes started by another website are refused (`Sec-Fetch-Site`); product pictures that fail to load show "No photo"; the Mall page no longer claims "100% Original", "Free Shipping" or "30-Day Returns".
- **Warranty:** shown with the specifications when a supplier states it; nothing is shown otherwise.
- **Discovery cards:** redesigned from the owner's reference screenshot (four labelled pictures each).

Brief's lifecycle names map to: PENDING_REVIEW = `NEEDS_REVIEW`, PRICE_CHANGED = `PRICE_REVIEW`, UNAVAILABLE = `SUPPLIER_UNAVAILABLE`, REJECTED is new.

## Currency

Prices are stored and charged in GHS pesewas. USD (and GBP) are display only; the site opens in USD. An order keeps its rate, its GHS amounts and now the displayed total (`displayTotalMinor`), so later rate changes do not alter history. Rates go stale after 36 hours; daily refresh needs `FX_PROVIDER_URL` (`https://open.er-api.com/v6/latest/GHS` should fit the parser, not tried through the app) or manual admin rates.

## Tests run (local Docker Postgres/Redis, freshly migrated and seeded throwaway database)

| Check | Result |
| --- | --- |
| Lint, typecheck, build | pass |
| Shared unit tests | 37/37 |
| Web unit tests | 5/5 |
| API tests | 460/460 |
| Browser tests (phone and desktop) | 59/59 |

- One API test (`auditFindings.test.ts`, "marks an order with nothing sent as cancelled") failed once with 404 instead of 409, then passed on reruns. It takes `shipments[0]` without ordering; this predates this work.
- On the old local development database one `cache.test.ts` case fails because its pictures are outdated.
- Supplier behaviour is tested with simulated suppliers only.

## Not built or not covered

- Amazon, Temu, Jumia and Icecat adapters; image-similarity dedup.
- Personalised recommendations (recently viewed is used); guest checkout (sign-in is required).
- Shipping is a flat amount; rating filter (current ratings are demo data).
- The new admin pricing-rule and bulk-import controls are tested through the API; their buttons were not clicked in a browser test.

## Deploying

1. Review the commit.
2. Pushing `main` deploys, and the Vercel build **applies the migration to the live database**. This needs the owner's go-ahead; take a Neon branch or backup first.
3. Check the home page, a product page, search and checkout in GHS and USD.
4. Set `FX_PROVIDER_URL` on Vercel if daily rates are wanted.

## Approvals, credentials and agreements outstanding

- A supplier account or signed feed (see the table), including written image rights.
- Permission to sell under the oraimo name and to use the screenshot photos.
- Decision on the demo products and invented ratings on the live shop.
