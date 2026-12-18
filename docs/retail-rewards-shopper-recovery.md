# Private shopper password recovery and voucher updates

## What shoppers see

During an authorised private test, eligible shoppers can choose **Forgot your shopper password?** on the shopper sign-in page. They enter the email used to accept the original invitation and see the same acknowledgement whether or not a matching account exists. Only the most recently issued link works. It expires after 30 minutes or when the pilot ends, whichever comes first. The message shows the deadline in GMT.

The shopper opens the link, enters a different password twice and signs in again. Entering the current password prompts for a new one and keeps the link available for a retry until it expires. A successful reset signs out all active shopper sessions and invalidates outstanding checkout codes for unredeemed vouchers belonging to that shopper. A shopper at the till can sign back in and open the same voucher for a fresh code. The reset preserves business accounts, the accepted invitation, voucher history, wallet, billing and membership. A shopper whose membership expired will still need a separate renewal before accessing member benefits. A prior administrator renewal review must be refreshed if the credential changed.

Closing checkout, returning to the tab or changing dashboard views reloads the shop’s voucher counts, saved wallet and savings from the server. Returning from a voucher to **My vouchers** reloads issued coupons. The shop search and requested wallet page are preserved. While a save or removal is pending, return events queue a single refresh. The refreshed count is visible on both sides of connected cards. There is no background polling, automatic redemption or automatic code issuance. If the cashier finishes later, use **Refresh uses** or return to the dashboard again.

## Operational boundaries

- The additive migration `20261230000000_shopper_password_recovery` creates one empty table. Existing code can run with it present. Apply it before releasing code that uses it. No data backfill is required.
- The server-only setting `RUVANAS_RETAIL_REWARDS_SHOPPER_RECOVERY_ENABLED` defaults to off. Leave it off outside an approved test. It also requires a valid private preview and pilot window, the organisation allowlist, Rewards shopper authentication, a session secret and configured recovery mail. Business account recovery keeps its existing policy. Public registration, Stripe, audio and checkout have no new dependency on shopper recovery.
- The server checks an active shopper with a credential, matching accepted invitation and immutable enrollment at an allowed pilot shop. Acceptance must have occurred within the invitation’s original lifetime. A pending invitation is handled by the invitation flow.
- Recovery routes accept same-origin JSON POSTs. The request response precedes lookup and delivery. Acknowledgement does not prove delivery. Request and reset attempts have separate IP and identity limits. Mail failures discard the affected token without deleting newer requests.
- The reset link uses a random, one-use value in the URL fragment. The client clears the fragment before accepting input. Never record the link in tickets, logs, screenshots or analytics. The database holds only keyed hashes, timestamps and the shopper reference. The binding includes the original credential, invitation and pilot scope. An expired row is inert and may be replaced by a later request. Success removes it in the same transaction that changes the password and revokes sessions.
- To withdraw recovery, turn off the shopper recovery setting. Verify the sign-in link has disappeared and both recovery pages and POST handlers deny requests. An expired pilot also closes these routes. Leave the additive table in place for an application rollback. For suspected compromise, invalidate outstanding recovery rows before reopening the same window.

## Restoring a database backup

A restore can bring back earlier passwords, sessions, checkout codes and spent recovery links. Keep Rewards and recovery off during the restore. Before allowing access, invalidate restored reset links and outstanding checkout codes, revoke restored sessions and reconcile any password changes made since the backup. Preserve claims, receipts and audit history. Use a new pilot window and verify that previous links are rejected before resuming the rehearsal.

## Verification before a hosted rehearsal

Run the shopper recovery HTTP, UI and PostgreSQL suites, connected dashboard tests and checkout UI tests. The dedicated database test checks that it is targeting a disposable PostgreSQL 16 instance before creating synthetic accounts. It uses a fake mail transport. A separately authorised rehearsal is required for real inbox delivery and a phone-to-cashier QR check.
