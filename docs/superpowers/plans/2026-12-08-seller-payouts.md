# Seller payouts implementation plan

Spec: `docs/superpowers/specs/2026-12-08-seller-payouts-design.md`. Executed in the same session, test first.

1. API test `packages/api/tests/payouts.test.ts` (fails first).
2. Schema and migration `20261212000000_payouts`: `Payout`; `Shipment.commissionBps`, `commissionMinor`, `payoutId`, `reversalPayoutId`; backfill 10%.
3. `modules/payouts/service.ts`: `commissionOn(minor)`, `balance(db, sellerId)`, `recordPayout(sellerId, amount, reference, adminId)`; routes in admin and seller routers; commission set in `orders/router.ts`.
4. Screens: `AdminPayouts.tsx` (tab `payouts`), Earnings tab in `SellerPage.tsx`.
5. All API tests, lint, typecheck, e2e.

Review focus: double submit of a payout; return after payout; refund before payout; another shop's earnings; rounding of half a pesewa.
