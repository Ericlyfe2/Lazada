# Commission and seller payouts

## Intent
Lazaada collects the customer's money. It must know what it owes each shop and record when it paid.

## Goals
- Commission on every shipment.
- Admin sees what each shop is owed and records a payout (amount, MoMo reference).
- A shop sees only its own earnings and payouts.

## Non-goals
Automatic payment checking or transfers (no payment provider yet), per-shop or per-category rates, partial returns, invoices.

## Must not happen
A shipment paid out twice, or one shop seeing another's money.

## Approaches
1. **Payouts table (chosen):** one record per transfer, covering many shipments.
2. Fields on shipment: smaller, but no single transfer record.
3. Full ledger: cleanest for refunds, too much work for now.

## Rules
- Commission: 10% of the shipment's item total, rounded to the nearest pesewa. Rate and amount are saved on the shipment when the order is placed.
- Shop's share: item total minus commission. **Lazaada keeps the whole delivery fee.**
- Due: shipment `DELIVERED`, order payment `PAID`, not yet in a payout.
- Returned or refunded after payout: the share is deducted once from the shop's next payout.
- If deductions are as large as what is due, no payout can be recorded; the balance carries forward.
- Existing orders get 10% too, and all count as not yet paid to shops.
- Amounts are GHS pesewas.

## Data
- New `payouts`: id, seller, amount, reference (required), created at, admin who recorded it.
- `shipments`: commission rate, commission amount, payout id, deduction payout id.

## API
- `GET /admin/payouts`: owed per shop, and past payouts.
- `POST /admin/payouts`: shop id, reference, expected amount. Runs in one transaction with the shop locked. 409 if the amount changed or nothing is due.
- `GET /seller/earnings`: own shop's due, waiting, paid and payout history.

## Screens
- Admin: a Payouts page.
- Seller page: an Earnings section.

## Left to the builder
Layout (follow existing admin and seller screens) and names.
