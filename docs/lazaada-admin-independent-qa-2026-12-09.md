# Lazaada admin: independent QA, security and money audit, 2026-12-09

Branch `shop-detail-audit`, on top of the uncommitted shop-page and earlier QA work. Local only: nothing committed,
pushed or deployed. All checks ran against the local Postgres and Redis (`docker compose up -d`).

## Verdict
Ready for **controlled staging acceptance of what is built**, once the open items below are accepted and the
`20261218000000_audit_detail` migration is applied to Neon first. **Not ready to take real money**: there is no payment
provider, so every payment, refund and payout is what an admin typed. Dark mode, charts, date-range controls, a product
moderation queue and shipment tracking are not built, so they could not be tested.

## Bugs found and fixed
| # | Severity | Bug | Evidence | Fix |
|---|----------|-----|----------|-----|
| 1 | High | A signed-in person was signed out whenever `/me` failed for **any** reason: 429, 500, a dropped connection. The limit is 180 a minute per IP, and many Ghanaian mobile users share one carrier address. | Hammered `/me`: 118 × 200 then 142 × 429. Browser test: 3 of 4 cases failed before the fix. | Only a 401 ends the session (`AuthProvider.tsx`). |
| 2 | Medium-High | Refunding a whole order left it "processing": parcels never sent stayed open and their stock stayed reserved. Seen on screen in the Orders list. | New tests fail before the fix (`PROCESSING`, not `CANCELLED`). | The refund now cancels parcels that were never sent and returns their stock. Sent or delivered parcels are untouched. |
| 3 | Medium | A product or shop price of `0.00` was accepted, by admins and by shops, on create and on edit. | Test got 201 before the fix. | A price and a compare-at price must be above zero. |
| 4 | Low-Medium | The "your role cannot open this section" screen replaced the whole admin shell, so a restricted admin had no menu, only one link. | Browser sweep timed out for 4 roles. | The message now sits inside the shell. |
| 5 | Low | The admin log showed the payment's reference as the "before" value of a refund, which has no earlier value. | Test failed before the fix. | A POST (something added) records no "before". |
| 6 | Low | If two FX rows shared a timestamp, which was "current" was undefined. | Test failed before the fix (seen in the seed data). | Ties go to the newest row, for pricing and for the ledger list. |
| 7 | Low | Refund, shipment-change and cancel transactions used the 5 s default, which a remote Postgres can exceed. | Code read; not reproducible locally. | Same 20 s budget the order and payout transactions already use. |

Tests for 1, 2, 3, 5 and 6 were run against the old code and failed; they pass now. 4 is covered by the sweep (it timed out before).
7 has no test.

## Tests
| Suite | Before my changes | After |
|---|---|---|
| Lint, typecheck, production build | pass | pass |
| Shared unit | 20/20 | 20/20 |
| Web unit | 5/5 | 5/5 |
| API integration | 133/133 | **155/155** (+12 permission matrix, +10 audit findings; one older test updated, see below) |
| Browser (Playwright) | 15/15 | **27/27** (+4 session, +8 admin sweep) |

Failed: none in the final run. During the work: my own sweep test failed 3 times for test mistakes (selector, a loading
race, a missing menu) and once for bug 4; one older test (`adminHardening`, refunded order) failed because bug 2's fix
changed its scenario, and was updated to assert the new outcome. Its main check (a refunded order cannot be sent) is unchanged.

New tests: `permissionMatrix.test.ts` (every admin route × 7 roles, a customer, a shop owner and an anonymous caller; it also
fails if a new admin route is added without a row, and was shown to catch a deliberately weakened permission),
`auditFindings.test.ts`, `e2e/adminSweep.spec.ts`, `e2e/sessionResilience.spec.ts`.

## Browser: console and network
- **Before (baseline sweep of Overview, Finance, Payouts, Payments, Orders, Sellers, Activity, FX as super admin):** no console
  errors, no failed requests. One real fault only showed under load (bug 1).
- **After (sweep as all 7 roles; super admin at 1280 and 360 px, others at 360 px):** zero console errors, page errors, failed
  or ≥ 400 API requests, broken images or sideways page scrolls. The only refusals are the ones the tests cause on purpose
  (a bad shop id answers 404).
- Dev only: `/me` is requested twice per load because of React StrictMode. Not in the production build.
- Not tested in a browser: dark mode, charts, date filters (not built); I did not click every button by hand. Add, edit,
  approve, reject, refund and payout actions are covered by API tests and the older browser tests.

## Money checks
Worked by hand, then compared with rows read straight from Postgres (plain SQL, not the app's code):
- Order of 3 × 19.99 + 0.45 = 60.42, delivery 15.00, payment 75.42. Commission 12.5% of 59.97 = 7.50, 10% of 0.45 = 0.05
  (4.5 pesewas rounds up). Shop shares 52.47 and 0.40. Overview and Finance show exactly 60.42, 7.55, 52.87 and 15.00 delivery.
- A 2 × 0.45 order fully refunded: refund 15.90 = its payment; it leaves "still owed" and "to refund" correctly.
- SQL checks over every row: order subtotal = sum of items; total = subtotal + delivery; all 6 shipments' commission =
  round-half-up(items × rate); payment = total where nothing was cancelled; no refund above its payment; no repeated payment,
  payout or refund reference; no payment marked verified; no negative stock; no zero price. **No mismatches.**
- Rate changes: an order keeps its rate and commission when the platform rate or a shop's rate changes later; the next order
  gets the new rate (tests).
- Duplicate events: the same payment recorded twice at once, the same refund twice at once, the same payout twice at once,
  a reused reference, a refund or payout amount typed to the books' disagreement: exactly one succeeds each time.
- A shop's money for a refunded order is zero, whether or not the parcel left.

## Security
- Every admin route gave the answer the permission table says for all 7 roles (29 routes). Customers, shop owners and
  anonymous callers got 401 or 403 everywhere. The database itself refuses an admin with no role (check constraint).
- Roles are read from the database on each request, so a change applies at once.
- A shopper cannot read or cancel another shopper's order (404). A shop cannot move another shop's parcel or edit its product (404).
- Totals, prices and amounts sent from the browser are ignored or checked against the books.
- Not a penetration test: no fuzzing, no infrastructure review.

## Remaining blockers and risks (not changed)
1. No payment provider: nothing is verified; refunds and payouts are typed in.
2. A shop can mark its own parcel delivered, which makes its money due once payment is recorded. No buyer or courier confirmation.
3. An FX rate has no sanity limit. A typo (6.46 for 0.0646) reprices what shoppers see at once, though charges stay in cedis.
4. `/me` is limited to 180 a minute per IP. After fix 1 that no longer signs people out, but a shared address can still be
   bounced to the sign-in page. Consider a per-account limit.
5. Two super admins demoting each other at the same instant could leave none (very unlikely; needs two requests in the same moment).
6. A refund and a payout lock different rows, so a payout read just before a refund commits can include that order; it is
   taken back as a deduction on the next payout.
7. The orders list ignores an unknown `status` value instead of refusing it.
8. Wide tables scroll sideways inside their box on phones.
9. Not built, so untested: dark mode, charts, date-range controls in the screens, product moderation, shipment tracking details.
10. Not tested on Vercel/Neon: audit "Result" may stay "Not confirmed" there; the extended transaction budget is unproven under real latency.
11. `20261218000000_audit_detail` must be applied to live Neon before merging, with approval.

## About the local database
Running `pnpm seed` earlier in this audit wiped the local users and orders first (that is what the script does). A
`prisma migrate reset` was blocked by Prisma's own consent guard and was not overridden. Local test accounts (`qa-*`,
`sweep-*`, `e2e-*`) remain; the local Postgres and Redis containers are still running.
