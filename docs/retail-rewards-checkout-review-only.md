# Review-only cashier checkout

Use this private rehearsal to check whether a cashier loses access to an already open review. A shopper shows one code and a cashier reviews it twice. The server blocks redemptions and receipt corrections for everyone in this mode, including owners. The separate [two-scan QR check](retail-rewards-qr-test-mode.md) tests code replacement.

## Before the check

- Use an isolated test offer, a shopper, a cashier with a single location-scoped REDEEM grant, and a separate shop owner. Owners have independent authority and cannot stand in for the cashier.
- Note remaining uses, the shopper’s savings and the shop’s receipt count. Getting a test coupon can issue a claim. Showing a code replaces the current credential for that claim. Use a disposable offer.
- The server flag `RUVANAS_RETAIL_REWARDS_CHECKOUT_REVIEW_ONLY_ENABLED` defaults to off. The only active value is `true`. It requires the existing Rewards, shopper and checkout gates and an active private preview with one allowlisted organisation and a fixed window of at most two hours. Public claims, public registration, Stripe billing, the webhook and QR replacement mode must be off. Conflicting or malformed settings close checkout.
- For a future approved rehearsal, set the review-only flag together with the other pilot settings before opening access. Wait for every web instance to run the intended configuration, then reload both screens. Keep the Stripe webhook and registration closed. No migration or new service is needed.
- **Stop if either screen lacks “Review only · Redemption disabled” or asks for a purchase amount, confirmation or payment.**

## Run one check

1. **Shopper** opens the test offer, selects **Test checkout** and gets a test coupon if needed. An issued voucher can also be opened from **My vouchers**.
2. **Cashier** selects **Open review-only checkout** and chooses the assigned shop. **Shopper** selects **Show checkout code**. Keep the same code visible.
3. **Cashier** scans once and selects **Review coupon**. Wait for **First review accepted**. Keep the cashier screen visible. Leaving that page clears the scan and stops any pending review. Finish before the displayed deadline, at most five minutes from issue.
4. **Owner** revokes the cashier’s only checkout grant and verifies the saved access record. Preserve the audit history.
5. **Cashier** selects **Review coupon again** without rescanning. The expected result is **Checkout access ended** and cleared details. **Review accepted again** means access was still available. Stop and investigate if that happens.
6. Confirm the revocation record and timing, unchanged receipt count, remaining uses and savings. Expiry, a changed code, a lost session, a closed pilot or a connection failure alone cannot prove revocation. Keep codes, screenshots of codes and credentials out of evidence.
7. For any authorised hosted run, verify the grant remains revoked, pause the test offer and close Rewards and checkout together with the test flag. Never remove just the review-only flag while leaving ordinary checkout open.

## Interrupted checks

- Hiding the shopper QR clears the screen. A cashier who already scanned the code can finish checking it until it expires. Choosing **Restart with a new code** replaces the old code. Clear the old review first.
- If the cashier changes apps or the code expires, stop the check. A new review requires a fresh scan. Check the owner’s access record first. Avoid restoring permissions just to retry.
- If a cashier has grants at multiple shops, removing one location clears the open review for that shop. Other locations can still be accessed by reopening checkout. A voucher unavailable error by itself says nothing about staff access.
- When checkout is unavailable, the card can still show **View terms**. Stop the rehearsal if that appears instead of **Test checkout**.

## Enforcement and regression tests

Checkout POSTs require the matching `X-Ruvanas-Review-Only: 1` marker. The server selects the mode from its own configuration. Successful responses identify the mode so incompatible pages can stop. A mode change detected inside the claim transaction rolls back both the claim and its retry record. Review codes are scoped to this rehearsal and cannot authorise purchases in ordinary checkout. Each review rechecks the staff session, grant, shop, credential and voucher eligibility. The cashier can clear the review at any time.

The HTTP and service tests are in [checkout review-only](../tests/retail-rewards-checkout-review-only.test.mjs). The [cashier screen tests](../tests/retail-rewards-cashier-session-ui.test.mjs) check controls, timeouts and access loss. The [isolated database test](../tests/retail-rewards-checkout-database.test.mjs) uses the owner’s staff service to revoke the grant and verifies that the owner can still review the same code.
