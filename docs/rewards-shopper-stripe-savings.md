# Shopper payment history and net benefit

Local implementation for the monthly and yearly Stripe test memberships. The work uses existing tables and requires no migration, signup change, new service or merchant subscription. All checks use synthetic data.

## What shoppers see

Tap **Total Saved** or **My savings** in Rewards. The header counts recorded coupon savings. The detailed page shows subscription fees after refunds, net benefit, and dated payments and refunds for the current membership. It shows the five most recent transactions first. Expand **Earlier transactions** for the rest. **Refresh savings** requests a new statement.

The calculation uses integer minor units. Each billing currency has its own total. Reversed redemptions, saved cards and unused coupons contribute nothing. A redemption with no recorded value leaves net benefit unknown in that currency. Payments are counted once per paid invoice, with successful refunds subtracted once. Fees never come from the price list alone.

| Example | Coupon savings | Payments | Refunds | Fees after refunds | Net benefit |
| --- | ---: | ---: | ---: | ---: | ---: |
| Monthly | €25 | €15 | €0 | €15 | +€10 |
| Two monthly payments | €25 | €30 | €5 | €25 | €0 |
| Yearly | €25 | €150 | €0 | €150 | −€125 |
| Full refund and reversed voucher | €0 | €15 | €15 | €0 | €0 |

When several currencies are present, the billing currency appears first. Leaving the page or hiding the tab clears the statement and cancels any refresh. Select **Refresh savings** when you return to verify your account again.

## Scope and safeguards

- The shopper page and `GET /api/rewards/savings` share authentication, throttling and private, uncached responses. No client-supplied shopper, account, period, amount or currency is accepted. Explore and Wallet request the coupon summary with `X-Ruvanas-Savings-View: coupons` to skip provider work.
- The server checks the current session, shopper, membership, completed test Checkout, customer binding and saved monthly or yearly plan. It compares all paid invoices against the activation and renewal decisions for that membership. Repeat notifications cannot add payments. Manual pilot access has no inferred fees.
- The read-only test client enumerates the customer's single subscription, invoices, payment allocations, card charges and refunds. It repeats material reads to detect drift and rechecks local authority. Dated payments use matching invoice and allocation payment times. Successful refunds use their creation dates. This describes the observed test subscription. It makes no claim about the date a refund settled or provider-wide lifetime coverage.
- The page compares all recorded coupon savings with fees for the current test subscription, in the same currency. Other currencies keep their separate coupon amounts. There is no conversion. The response omits provider identifiers, card information, emails and raw errors.
- Incomplete or ambiguous evidence, pending refunds, disputes, expired budgets, unsupported histories and provider failures suppress fees and net benefit. Verified coupon totals remain available if shopper access is still valid. Loss of access suppresses the entire response.
- The statement has a 12-second budget within the savings service's 20-second limit. Each shopper and client address pair can request up to three statements per minute. Bounded history reads reject excess records instead of showing a partial total.

## Limits for the sandbox pilot

The checker supports a single subscription with contiguous paid periods at one price. Failed retry charges, unrelated charges, open invoices, multiple subscriptions and unverified refunds can leave fees unavailable. The current reader makes 18 read requests for a single paid invoice without refunds. The 160-request ceiling permits 20 such invoices across paginated results, with fewer possible when refunds or network delays consume the budget. The 21-invoice regression test verifies that the page still shows coupons without showing an incomplete fee total. Before a wider rollout, move recurring history reads to a reconciled statement store and test longer histories and payment retries.

## Integration boundary

The statement uses the existing default-off Rewards, shopper, shopper authentication, payment ledger, Stripe test billing and Stripe test membership policies. It also requires both `RUVANAS_RETAIL_REWARDS_STRIPE_TEST_ENABLED` and `RUVANAS_RETAIL_REWARDS_STRIPE_HISTORY_TEST_ENABLED` plus a matching sandbox catalogue and test key. No flag values are set by this change. The webhook does no work on a page read. The page never creates a Checkout session, writes a ledger entry, issues a refund or modifies membership access.

The dashboard uses `STRIPE_TEST_SUBSCRIPTION`. The [isolated history rehearsal](rewards-shopper-stripe-history-test.md) retains its own evidence rules. The dashboard cannot mint reconciliation evidence or promote the statement to `VERIFIED_COMPLETE`. A hosted monthly and yearly Checkout rehearsal is separate work.

The existing Stripe test billing policy also gates the inbound webhook route. A future hosted test must account for both the website policy and the Stripe destination. Local fixture policies have no effect on either setting.

## Local checks

Use Node 20 with existing dependencies. The following focused suites use in-memory fixtures, with no Stripe credentials required.

```sh
node --test tests/retail-rewards-shopper-stripe-savings.test.mjs tests/retail-rewards-savings-ui.test.mjs tests/retail-rewards-shopper-savings-http.test.mjs tests/retail-rewards-shopper-savings-service.test.mjs
```

The isolated PostgreSQL 16 membership suite additionally exercises activation, duplicate delivery, scoped fee totals, mismatched charges and cancellation with a synthetic shop and receipt. Its existing disposable-database guards apply.
