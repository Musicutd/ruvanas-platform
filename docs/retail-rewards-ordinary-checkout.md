# Ordinary voucher checkout and corrections

Ordinary checkout can spend a voucher. Use isolated synthetic data for this walkthrough. Leave hosted access, billing, registration and streaming settings alone. The separate [review-only flow](retail-rewards-checkout-review-only.md) prevents purchases and corrections.

## What the shopper and shop should see

Use one saved offer for 10% off a qualifying purchase of at least €50. Give the shopper one use, the cashier permission at one shop, and a separate owner permission to correct receipts. The shop needs room in its monthly allowance for a replacement claim.

| Action | Remaining uses | Savings from this purchase | Original receipts | Corrections |
|---|---:|---:|---:|---:|
| Issue and review the coupon | 1 | €0 | 0 | 0 |
| Confirm €60 once, then lose the reply | 0 | €6 | 1 | 0 |
| Retry the identical sale | 0 | €6 | 1 | 0 |
| Owner reverses the mistaken use | 1 | €0 | 1 | 1 |
| Retry the identical correction | 1 | €0 | 1 | 1 |
| Obtain a fresh coupon without redeeming it | 1 | €0 | 1 | 1 |

- If a reply is missing or incomplete, keep the same screen open. Use **Retry the same redemption** or **Retry the same correction**. The browser keeps the request ID in memory. After leaving the screen, check the shop report before starting another transaction.
- While a result is uncertain, the shop and transaction details stay locked. If a retry cannot recover the receipt, ask the owner to check the shop report before choosing **Clear after checking report**. Clearing the screen leaves recorded sales and corrections unchanged.
- The owner uses **Review receipt** with the original confirmation ID and chooses a reason. The server requires correction permission at that shop and a receipt within the 24-hour window. A cashier grant alone cannot reverse a sale.
- A reversal keeps the receipt, removes its saving and restores capacity under the offer limits. Gross monthly service use stays at one. The old coupon stays used. A fresh coupon is subject to current terms, expiry and limits. A reversal does not refund a payment.
- After checkout closes or the wallet refreshes, the shop card and saved card should agree. With no other savings the shopper sees **No savings yet** after correction. The bookmark stays in place.

## Local checks

Use the repository dependencies on Node 20. The following tests need no database or hosted accounts.

```sh
node --test tests/retail-rewards-cashier-session-ui.test.mjs tests/retail-rewards-reversal-ui.test.mjs tests/retail-rewards-connected-dashboard.test.mjs tests/retail-rewards-pilot-navigation-ui.test.mjs
```

The [database test](../tests/retail-rewards-checkout-database.test.mjs) named **RR-03c ordinary checkout reconciles a lost response, retry and owner correction across one free shop and wallet** requires the existing guarded disposable PostgreSQL 16 runner. It checks the shop report, stored receipts, shopper savings, issued coupon, saved card and replacement eligibility together. A skipped database test provides no evidence for these checks.

The isolated results do not establish device camera behaviour, live membership billing or merchant acceptance.
