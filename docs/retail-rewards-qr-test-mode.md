# Private QR replacement test

Use this check to prove that a new QR replaces an earlier one on the same voucher. The cashier can validate codes without entering a purchase amount. Neither a scan nor a successful test redeems the voucher.

## Two-device walkthrough

Reload both pages after any website update. Keep both pages open. Use the same cashier session and shop throughout the check. Finish before the first QR expires, within five minutes or sooner if the voucher or pilot ends.

| Step | Shopper | Cashier |
| --- | --- | --- |
| 1 | Open the voucher, choose **Test QR**, then **Get test coupon** if needed. | Choose **Open QR test**. Confirm the page says **Test only · Redemption disabled**. Select the authorised shop if needed. |
| 2 | Tap **Show first QR** and leave it visible. | Tap **Scan first QR**. Wait for **First QR accepted**. |
| 3 | After the cashier sees **First QR accepted**, tap **Get a fresh code** once. | Keep the cashier screen open. |
| 4 | Leave **Replacement QR ready** and the new QR visible. | Tap **Scan replacement** and scan the new QR. The cashier screen checks both codes automatically. Only **QR test passed** completes the check. |

The final screen confirms the first scan, rejection of the original before expiry and acceptance of the replacement on the same voucher. Record the final message and whether you used the camera or the private text option. Keep codes and images private.

If the cashier scans the first QR twice, wait for **Replacement QR ready** and scan the new QR. A failed connection may need a rescan of the same replacement. The cashier can try again after a 20-second request timeout.

If either page was hidden, time ran out or the QR changed outside the test sequence, restart both phones on the same voucher. On the cashier phone, tap **Start again** if shown. On the shopper phone, tap **Hide code** if shown, then **Show first QR**. Continue at step 2. A lost session, a camera error, a different voucher or an unavailable service cannot complete the check.

### If the shopper sees “Replacement not confirmed”

1. Keep both screens open. A connection problem can occur before or after the website has saved the change.
2. On the shopper’s phone, tap **Retry replacement** on the same voucher. Wait for **Replacement QR ready**. Continue at step 4. The timer still ends at the original deadline.
3. If the retry cannot finish, choose **Start again on both devices**. The cashier taps **Start again**. The shopper taps **Show first QR** on the same voucher. If the shopper has left the page, reopen that voucher under **My vouchers**. Do not claim a second voucher.

Stop if the screen asks for an amount or offers to confirm a redemption. Keep QR images and private codes out of messages, screenshots and reports. Compare the voucher’s remaining uses, the shopper’s total savings and the shop’s receipts before and after. All three should be unchanged.

## Implementation and scope

- The server flag `RUVANAS_RETAIL_REWARDS_QR_TEST_ONLY_ENABLED` defaults to off. The local tests set it to the exact string `true` in isolated fixtures only. There is no browser switch. The flag cannot open Rewards, public registration, payments or shopper access.
- The check requires the existing time-limited private preview, exactly one allowed organisation, an enrolled shopper, an authorised cashier at the location, and the existing shopper and checkout gates. Public claims must be off. Invalid flag values or expired access close checkout. Use a dedicated test shop. The flag blocks normal redemption across the configured instance while active.
- Getting a test coupon can issue a claim. Generating a code replaces the stored credential on that claim. Use a test voucher only. The cashier screen calls validation, never redemption. The checkout HTTP handler and the underlying service also block redemption attempts. Corrections are disabled. The status panel blocks sale readiness.
- The server hashes test credentials separately from regular checkout credentials. A previously issued test QR cannot be used for a sale after leaving test mode. Test requests for claims, credentials and validation require `X-Ruvanas-QR-Test: 2`. Older tabs and unmarked checkout requests cannot start or validate this test. Ordinary checkout refuses test markers. Read-only wallet and shop lists work without a marker. The header grants no access. No schema change or separate service is required.
- For private QR tests, the first random code comes with an opaque two-part version. Its reference binds the code hash to the claim, shop, location and pilot start. Its proof binds that reference to the shopper, session and membership. **Get a fresh code** and **Retry replacement** send only that version in the authenticated request body. Separate server HMAC domains bind the version and its single replacement to the same context. Under the existing transaction locks the server either rotates the matching original, returns the already-current replacement without a write, or rejects a stale request. The replacement inherits the first expiry. Only the code hash is stored. Normal checkout keeps its existing request and response format.
- Retry data stays in memory. Hiding or leaving the page, expiry and restarting discard it. No retry timer issues a code. A damaged credential reply leaves the issued voucher intact. The shopper can retry if the original deadline has not passed. The cashier must still scan the matching replacement.
- A successful test validation includes three opaque tags. They identify the voucher and cashier context, the scan and the single expected replacement. The cashier receives no shopper version or replacement credential from the validation service. The server checks that the credential is still current after checking eligibility and limits.
- The cashier keeps the first scan in memory. A distinct second scan triggers a recheck of the original, followed by validation of the replacement. Both requests share one cancellation signal. No background polling runs. The same cashier session must receive a matching scan tag from a lookup that found the original credential missing. A generic 404, a temporary loss of eligibility or a timeout cannot establish replacement.
- A retry after confirmed rejection uses the same rejection time. The replacement must already have been issued then. It must match the expected replacement tag, voucher and original expiry and validate before that expiry. Starting a new first QR on the same voucher cannot pass, even if both codes expire together. The test clears the original on completion, reset, expiry, hidden page or loss of authority. The result lists the three checks without displaying either code.

## Local verification

From the repository root with installed dependencies and a generated Prisma client, the following tests use synthetic fixtures.

```sh
node --test tests/retail-rewards-qr-test-mode.test.mjs tests/retail-rewards-qr-test-cashier.test.mjs tests/retail-rewards-checkout-ui.test.mjs tests/retail-rewards-connected-dashboard.test.mjs tests/retail-rewards-pilot-navigation-ui.test.mjs
```

The separate RR-03c disposable PostgreSQL suite in `tests/retail-rewards-checkout-database.test.mjs` covers a free participating shop, a location-only cashier and a single-use coupon. Use the existing isolated database harness. The fixture checks the saved receipt count, wallet and savings and rejects test credentials when regular checkout returns. Never point the harness at a hosted database.
