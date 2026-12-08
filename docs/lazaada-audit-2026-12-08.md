# Lazaada audit, 2026-12-08

Audit of `main` at `3b9e409` against the roadmap the owner supplied. No product code and no live data
were changed.

## How it was checked

- Read the Prisma schema, admin, seller, order, fulfilment, product and payout code.
- Local Docker database: lint and typecheck pass; 100 unit and API tests pass (85 API, 10 money, 5
  password); 13 of 14 browser tests pass. The failure is the known one in `admin.spec.ts` (a newly added
  product does not appear in search); its cause is not known.
- A temporary probe test (deleted afterwards) for launch cases that had no test.
- Read-only counts on the live Neon database.
- Not done: signing in to the live site, opening the live admin pages, or reading Vercel's environment
  variables.

## Fix first (live site)

1. **17 administrator accounts, 16 of them test accounts** (`@lazaada.test`, created 7 to 8 December, none
   present in Neon Auth). Tests were run against the live database. A sign-up with one of those addresses
   is refused because the address is unverified, so no takeover path was found, but they should be removed.
2. **944 of 948 active products belong to shops with no owner.** They are generated demo goods that can be
   ordered, and nobody can fulfil them.
3. **The daily `new-arrivals` cron in `vercel.json` adds 48 more demo products** whenever `CRON_SECRET` is set.
4. **The storefront shows made-up products when the API fails** (`web/src/lib/demo.ts`).
5. **No separate staging database in use for testing.** Neon has preview branches, but `.env.local` points at
   production. `pnpm db:seed` has no guard and wipes whatever it points at.

Live counts: 97 users, 16 shops (12 without an owner), 8 orders, 0 payments recorded as paid, 0 payouts.

## Launch checklist results

| Check | Result |
|---|---|
| Apply for a shop; pending shop cannot sell; admin approves and suspends | Works (tests) |
| Suspended seller cannot list products | Works (probe) |
| Seller cannot reach another seller's products or shipments | Works (tests) |
| No second shop per user | Works (probe) |
| Two buyers, one last item | One order succeeds, one is refused (probe) |
| Buying from three shops | Three shipments; a seller sees only their items (probe) |
| Stock limit, cancel restores stock, price change before checkout | Works (tests) |
| Commission calculated and frozen on the order | Works (tests) |
| Unpaid order not payable; no double payout; no overpayment; return after payout deducted | Works (tests) |
| One reference cannot pay two orders | Works (tests) |
| Manual payment never shown as verified | Works (tests) |
| Customer or seller cannot call admin endpoints | Works (tests and probe) |
| Every financial action records who did it | **Fails**: see below |
| Roles such as finance manager | **Not built**: one `isAdmin` flag |

## Gaps to build

**Admin accountability**
- Payments, payouts and platform commission record the admin. Shop commission, shop approval and
  suspension, admin role changes, product, category and exchange rate edits do not. There is no audit log.
- No staff roles.

**Shops**
- The application holds only name and city. No description, logo, banner, category, contact details,
  location, return policy or documents.
- No `REJECTED` status or reason, and no notification to the seller. Any status can be set to any other.
- Admin "create shop" makes an approved shop with no owner (probe).
- A suspended seller also loses sight of open orders and earnings. Their money is still listed for payout.

**Money**
- A payment can be marked paid with no reference (probe).
- Only a whole order can be refunded. There are no refund or adjustment records.
- Payouts have no method, destination, status or currency; they record a transfer already sent.
- No payment provider, so nothing is ever verified.

**Admin dashboard**
- Overview lacks sales, verified payments, commission, seller balances, refunds, approved shops and recent
  activity. Some of these are on the Finance tab.
- No payment list, settings page (delivery fees are fixed in code) or account restriction.

**Products and customers**
- No moderation, per-variant stock editor or stock history.
- No notifications, support, returns requests or review form. Placeholder screens remain.

**Operations**
- No error monitoring, load test or tested backup restore. Rate limits cover sign-in routes only.

## Suggested order

1. Clean the live data and stop demo products (items 1 to 4). Needs the owner's approval: it deletes live rows.
2. Audit log for admin actions, and remove ownerless shop creation.
3. Shop onboarding: details, rejection with a reason, suspension that keeps fulfilment and earnings visible.
4. Require a payment reference; refund and adjustment records.
5. Overview figures and a payments page.
6. Payment provider, after the owner chooses one and has the collection and settlement model reviewed.

## Proposed live cleanup (not run)

Counts read on 2026-12-08. All 948 active products are demo or test items: 944 in ownerless shops and 4 in
shops owned by test accounts. After the cleanup the storefront has no products. All 8 orders were placed
by test accounts.

1. Create a Neon branch of production as a restore point.
2. Remove admin rights from the 16 `@lazaada.test` accounts. The accounts and their records stay.
3. Archive the 948 active products (`status = 'ARCHIVED'`), keeping the list of ids so it can be undone.
4. Suspend the 4 shops owned by test accounts.
5. Code change, shipped by pull request: remove the `new-arrivals` cron from `vercel.json`, and show an
   error instead of demo products when the API fails.

Nothing is deleted. Left alone: the 90 test accounts (without admin rights), the 8 test orders, and the 12
ownerless shops (empty once their products are archived).
