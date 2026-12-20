# Catalogue and member-panel briefs: delivery report (2026-12-20)

Built and tested on this computer, then released at the owner's request (the 36 items stay on sale). The steps under "To go live" are recorded as done in `session.md`.

## Inspected
Product, image and order models; the sourcing module's pricing and exchange rates; currency conversion; admin users,
products and permissions; sign-in, password reset and audit logging; the live catalogue and rates (read only).

## Built

### Pricing and verification (Admin > Products > Pricing)
- Competitor price, name, page, page date and date checked, kept apart from supplier, supplier page, cost and currency,
  shipping, duties, taxes, local delivery and other expenses.
- Landed cost = supplier cost (converted) + those five. Margin: price = landed / (1 - margin). Markup:
  landed x (1 + markup). Fixed profit: landed + profit. Cents only, rounded up.
- Shoppers' price changes only on "Confirm cost and set price". Changing a cost withdraws the confirmation.
- A product with a pricing record cannot be put on sale until its cost is confirmed. Products with no record
  (the older catalogue and sellers' own) behave as before. Products already on sale are not taken off automatically.
- Picture upload or address, source, credit, and "this exact model" or "illustration or similar item".
- Badges: Verified, Price pending, Image pending, Needs review.

### Currency
USD stays the default; a USD/GHS switch is back. Amounts are stored and charged in dollars. An order keeps the rate it
was placed at.

### Members (Admin > User Management > View)
Balance, deposits, withdrawals and promo cards; adjust wallet (review, then confirm); suspend and reactivate; edit
profile including username; deposit and withdrawal permissions; internal note with an unsaved-change guard; Profile,
Money, Adjustments, Tickets and Audit tabs; password reset. Member pages: `/wallet` and `/support`.

The wallet is a **record in cedis**. It moves no money and cannot pay at checkout. A member's request changes nothing
until staff approve it. Wallet IDs are `LZD-WAL-...` (the `ZTX-` sample belongs to another site).

## Database
`20270301000000_pricing_and_members`: adds `username`, `wallet_code`, `can_deposit`, `can_withdraw` to users and the
tables `product_pricing`, `wallet_transactions`, `wallet_requests`, `user_admin_notes`, `support_tickets`,
`support_messages`. Nothing is removed. Tried on a database that already had accounts.

## API
- Admin: `GET|PUT /products/:id/pricing`, `POST .../pricing/verify`, `PUT /products/:id/image`, `POST .../uploads`;
  `PATCH /users/:id/permissions`, `GET|PUT /users/:id/note`, `GET /users/:id/wallet`,
  `POST /users/:id/wallet/adjustments`, `POST .../wallet/requests/:id/decision`, `GET /users/:id/tickets`,
  `POST .../tickets/:id/messages`, `PATCH .../tickets/:id`.
- Member: `GET /wallet`, `POST /wallet/requests`, `GET|POST /support/tickets`, `POST /support/tickets/:id/messages`.
- Changed: account detail and profile patch; password reset now asks Neon Auth to email its code for accounts whose
  password it holds; `/currencies` offers GHS.
- New staff permissions: `wallet:manage` (super admin), `support:manage` (super admin, support agent).

## Pictures for the seven
| Item | Picture |
| --- | --- |
| PS5 Slim (disc) | Real photo, CC0, Wikimedia Commons. Small and rough: replace with a supplier photo |
| PS5 Digital, Alienware 16 Aurora, HP OMEN 15, MSI Katana 15 HX, both Razer Blade 16 | Labelled illustration drawn here, one per model. **Exact photo still needed** |

Searched Wikimedia Commons; Openverse's daily limit ran out part way. Manufacturer photos were not used: no permission
to reuse them. The PS4 Slim, PS5 Pro and ROG Strix credit lines are untouched. Files: `Documents/lazada-product-photos/`.

## Prices
- **No supplier cost is known for any of the 36 items.** The shop has no supplier records.
- HP is recorded with $2,389 as the competitor reference. It still sells at $1,499.99 until a cost is confirmed.
- Back Market: page dated 2026-11-01, checked 2026-12-20; both are recorded.
- Lenovo Legion 7i, special editions and bundles: none are on the live shop.

## Tests
| Check | Result |
| --- | --- |
| API | 708 passed |
| Shared / web unit | 60 / 13 passed |
| Browser | 83 passed |
| Types, lint, production web build | clean |
| Upgrade of a database holding accounts | each got a unique wallet ID |

Found and fixed: the admin side panels sat under the phone's bottom bar (lower buttons could not be tapped); the
permission boxes jumped back while saving. Tests that pinned "dollars only" or "no currency switcher" were updated to
the new behaviour, and the admin-user browser test to the new panel.

## Not verified
- Password reset through the real Neon Auth (tested against the local stand-in only).
- Uploading a photo from the admin screen to real storage.
- Emails actually arriving.

## To go live
1. Commit and push (Vercel applies the migration).
2. Upload the seven pictures to storage.
3. `recordResearch.ts --remote` records competitor prices and pictures; `--unpublish-unverified` also takes
   unconfirmed items off sale.
4. Add today's GHS rate under Admin > FX rates (the newest is from 2026-12-12).
5. If `SUPPORTED_CURRENCIES` is set in Vercel, it must include `GHS`.

## Files created
- `packages/api/prisma/migrations/20270301000000_pricing_and_members/migration.sql`
- `packages/api/src/db/research.ts`
- `packages/api/src/modules/admin/members.ts`
- `packages/api/src/modules/catalog/pricing.ts`
- `packages/api/src/modules/members/support.ts`
- `packages/api/src/modules/members/wallet.ts`
- `packages/api/src/scripts/recordResearch.ts`
- `packages/api/tests/members.test.ts`
- `packages/api/tests/productPricing.test.ts`
- `packages/api/tests/research.test.ts`
- `packages/shared/src/members.ts`
- `packages/shared/src/pricing.test.ts`
- `packages/shared/src/pricing.ts`
- `packages/shared/src/schemas/members.ts`
- `packages/web/e2e/members.spec.ts`
- `packages/web/src/components/ui/CurrencySwitcher.tsx`
- `packages/web/src/features/account/SupportPage.tsx`
- `packages/web/src/features/account/WalletPage.tsx`
- `packages/web/src/features/admin/MemberPanel.tsx`
- `packages/web/src/features/admin/ProductPricingPanel.tsx`
- `packages/web/src/lib/cedis.ts`

## Files changed
- `.env.example`
- `docs/demo-photo-credits.md`
- `docs/electronics-price-sources.md`
- `packages/api/prisma/schema.prisma`
- `packages/api/src/config/env.ts`
- `packages/api/src/createApp.ts`
- `packages/api/src/db/demoPhotos.ts`
- `packages/api/src/db/drafts.ts`
- `packages/api/src/db/electronics.ts`
- `packages/api/src/db/seed.ts`
- `packages/api/src/middleware/audit.ts`
- `packages/api/src/modules/admin/router.ts`
- `packages/api/src/modules/admin/userManagement.ts`
- `packages/api/src/modules/auth/router.ts`
- `packages/api/src/modules/catalog/products.ts`
- `packages/api/src/modules/products/service.ts`
- `packages/api/tests/api.test.ts`
- `packages/api/tests/cache.test.ts`
- `packages/api/tests/env.test.ts`
- `packages/api/tests/permissionMatrix.test.ts`
- `packages/api/tests/usEdition.test.ts`
- `packages/api/tests/userManagement.test.ts`
- `packages/shared/src/currency.ts`
- `packages/shared/src/dto.ts`
- `packages/shared/src/index.ts`
- `packages/shared/src/money.test.ts`
- `packages/shared/src/permissions.ts`
- `packages/shared/src/schemas/admin.ts`
- `packages/web/e2e/adminUsers.spec.ts`
- `packages/web/e2e/checkout.spec.ts`
- `packages/web/e2e/currency.spec.ts`
- `packages/web/src/app/AppShell.tsx`
- `packages/web/src/app/routes.tsx`
- `packages/web/src/components/ui/Icon.tsx`
- `packages/web/src/components/ui/PageNav.tsx`
- `packages/web/src/features/account/AccountPage.tsx`
- `packages/web/src/features/admin/AdminProducts.tsx`
- `packages/web/src/features/admin/AdminUsers.tsx`
- `packages/web/src/features/home/HomePage.tsx`
- `packages/web/src/features/product/ProductPage.tsx`
- `packages/web/src/providers/CurrencyProvider.tsx`
- `session.md`
