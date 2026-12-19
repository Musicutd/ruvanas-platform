# Private QR replacement test

Use this check to prove that a new QR replaces an earlier one on the same voucher. The cashier can validate codes without entering a purchase amount. Neither a scan nor a successful test redeems the voucher.

## Two-device walkthrough

Keep both pages open. Use the same cashier session and shop throughout the check. Finish before the first QR expires, within five minutes or sooner if the voucher or pilot ends.

| Step | Shopper | Cashier |
| --- | --- | --- |
| 1 | Open the voucher, choose **Test QR**, then **Get test coupon** if needed. | Choose **Open QR test**. Confirm the page says **Test only · Redemption disabled**. Select the authorised shop if needed. |
| 2 | Tap **Show first QR** and leave it visible. | Tap **Scan first QR**. Wait for **First QR accepted**. |
| 3 | Tap **Get a fresh code** once. Wait for **Replacement QR ready**. | Keep the original scan on screen. |
| 4 | Leave the replacement visible. | Tap **Check original again** without scanning. Wait for **Original QR rejected**. |
| 5 | Show the replacement on the same voucher. | Tap **Scan replacement**. Only **QR test passed** completes the check. |

If the cashier checks too early, the screen says the original still works. Wait for the replacement and check the original again. When a code expires, start over on both devices. A lost session, a camera error, a different voucher or an unavailable service cannot complete the check. Use the private text option if the camera is unavailable. Record which method you used.

### If the shopper sees “Replacement not confirmed”

1. Leave the original scan on the cashier’s screen. A connection problem can occur before or after the website has saved the change.
2. On the shopper’s phone, tap **Retry replacement** on the same voucher. Wait for **Replacement QR ready**. Continue at step 4. The timer still ends at the original deadline.
3. If the retry cannot finish, choose **Start again on both devices**. The cashier taps **Start again**. The shopper taps **Show first QR** on the same voucher. If the shopper has left the page, reopen that voucher under **My vouchers**. Do not claim a second voucher.

Stop if the screen asks for an amount or offers to confirm a redemption. Keep QR images and private codes out of messages, screenshots and reports. Compare the voucher’s remaining uses, the shopper’s total savings and the shop’s receipts before and after. All three should be unchanged.

## Implementation and scope

- The server flag `RUVANAS_RETAIL_REWARDS_QR_TEST_ONLY_ENABLED` defaults to off. The local tests set it to the exact string `true` in isolated fixtures only. There is no browser switch. The flag cannot open Rewards, public registration, payments or shopper access.
- The check requires the existing time-limited private preview, exactly one allowed organisation, an enrolled shopper, an authorised cashier at the location, and the existing shopper and checkout gates. Public claims must be off. Invalid flag values or expired access close checkout. Use a dedicated test shop. The flag blocks normal redemption across the configured instance while active.
- Getting a test coupon can issue a claim. Generating a code replaces the stored credential on that claim. Use a test voucher only. The cashier screen calls validation, never redemption. The checkout HTTP handler and the underlying service also block redemption attempts. Corrections are disabled. The status panel blocks sale readiness.
- The server hashes test credentials separately from regular checkout credentials. A previously issued test QR cannot be used for a sale after leaving test mode. The test screens mark their requests with `X-Ruvanas-QR-Test: 1` so a stale tab cannot create a claim or replace an ordinary checkout code when normal checkout resumes. The header grants no access. No schema change or separate service is required.
- For private QR tests, the first random code comes with an opaque version tied to its hash, claim, shop, shopper, session, membership and pilot start. **Get a fresh code** and **Retry replacement** send only that version in the authenticated request body. Separate server HMAC domains bind the version and its single replacement to the same context. Under the existing transaction locks the server either rotates the matching original, returns the already-current replacement without a write, or rejects a stale request. The replacement inherits the first expiry. Only the code hash is stored. Normal checkout keeps its existing request and response format.
- Retry data stays in memory. Hiding or leaving the page, expiry and restarting discard it. No retry timer issues a code. A damaged credential reply leaves the issued voucher intact. The shopper can retry if the original deadline has not passed. A shopper retry cannot itself prove the test passed. The cashier must still check the original and scan the matching replacement.
- A successful validation includes two opaque tags. One identifies the same voucher, location, cashier, session and test window. The other identifies the scan within that scope. The server checks that the credential is still current after checking eligibility and limits.
- The cashier keeps the first scan in memory. To advance, the same cashier session must receive a matching scan tag from a lookup that found the original credential missing. A generic 404, a temporary loss of eligibility or a timeout cannot establish replacement. The replacement must already have been issued at the time of the rejection. It must match the same voucher, use a different credential and validate before the original expiry. The test clears the original on completion, reset, timeout, hidden page or loss of authority.

## Local verification

From the repository root with installed dependencies and a generated Prisma client, the following tests use synthetic fixtures.

```sh
node --test tests/retail-rewards-qr-test-mode.test.mjs tests/retail-rewards-qr-test-cashier.test.mjs tests/retail-rewards-checkout-ui.test.mjs tests/retail-rewards-connected-dashboard.test.mjs tests/retail-rewards-pilot-navigation-ui.test.mjs
```

The separate RR-03c disposable PostgreSQL suite in `tests/retail-rewards-checkout-database.test.mjs` covers a free participating shop, a location-only cashier and a single-use coupon. Use the existing isolated database harness. The fixture checks the saved receipt count, wallet and savings and rejects test credentials when regular checkout returns. Never point the harness at a hosted database.
