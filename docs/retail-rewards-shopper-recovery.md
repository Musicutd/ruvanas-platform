# Shopper password recovery and voucher updates

## What shoppers see

Eligible shoppers can choose **Forgot your shopper password?** on the shopper sign-in page. They enter the email used to accept the original invitation and see the same acknowledgement whether or not a matching account exists. A first-time shopper must accept the invitation before requesting a reset. Only the latest link works. It expires after 30 minutes or when the applicable pilot window or complimentary term ends, whichever comes first. The message shows the deadline in GMT.

## Who can recover

- **Complimentary members** can recover during ordinary Rewards operation from 21 March 2027 through 20 March 2028 inclusive in Malta. The invitation must have been accepted on time. Its original 30-minute acceptance window may have ended. The shopper, credential, email reservation, active fixed-term membership and unrevoked grant must still match. A shop closing later does not shorten a member’s term. A revoked grant or expired term cannot be restored by resetting a password.
- **Private pilot shoppers** keep their existing checks. They need a valid pilot window, an accepted invitation, a matching credential and enrolment at an allowed pilot shop. A password change never extends a pilot or renews benefits.
- A link cannot be used across these two modes. A shop login, a pending invitation, a manual membership or a Stripe payment alone never qualifies for complimentary recovery. No business password, card details, new slot or radio subscription is required.

## After a reset

The shopper opens the link, enters a different password twice and signs in again. Entering the current password prompts for a new one and keeps the link available for a retry until it expires. A successful reset signs out all active shopper sessions and invalidates outstanding checkout codes for unredeemed vouchers belonging to that shopper. A shopper at the till can sign back in and open the same voucher for a fresh code. The reset preserves business accounts, the accepted invitation, voucher history, wallet, billing and membership. A shopper whose membership expired will still need a separate renewal before accessing member benefits. A prior administrator renewal review must be refreshed if the credential changed.

Closing checkout, returning to the tab or changing dashboard views reloads the shop’s voucher counts, saved wallet and savings from the server. Returning from a voucher to **My vouchers** reloads issued coupons. The shop search and requested wallet page are preserved. While a save or removal is pending, return events queue a single refresh. The refreshed count is visible on both sides of connected cards. There is no background polling, automatic redemption or automatic code issuance. If the cashier finishes later, use **Refresh uses** or return to the dashboard again.

## Operational boundaries

- The additive migration `20261230000000_shopper_password_recovery` creates one empty table. Existing code can run with it present. Apply it before releasing code that uses it. No data backfill is required.
- The server-only setting `RUVANAS_RETAIL_REWARDS_SHOPPER_RECOVERY_ENABLED` defaults to off. It requires Rewards, shopper access and shopper authentication, a session secret and configured recovery mail. Keep it off until an authorised rollout. Business account recovery keeps its own policy. Public registration, Stripe and audio settings are independent.
- In ordinary operation the same switch permits only eligible complimentary shoppers. Configure `RUVANAS_PUBLIC_URL` as a trusted HTTPS origin. Private preview, timed rehearsals and pilot administration must be off. In private preview the pilot bridge, window and organisation list must all be valid. Recovery cannot infer the origin from browser headers or fall back from an invalid pilot to ordinary access.
- The complimentary flow uses the existing shopper reset table and the grant migration `20261231000000_rewards_complimentary_memberships`. No new migration or data import is needed.
- The sign-in link, recovery pages and both endpoints follow the same membership dates in ordinary operation. A private pilot follows its own time window. A queued request is dropped if the origin, recovery mode, window, pilot shop list or session secret changes before processing.
- Recovery routes accept same-origin JSON POSTs. The request response precedes lookup and delivery. Acknowledgement does not prove delivery. Request and reset attempts have separate IP and identity limits. Mail failures discard the affected token without deleting newer requests.
- The reset link uses a random, one-use value in the URL fragment. The client clears the fragment before accepting input. Never record the link in tickets, logs, screenshots or analytics. The database holds only keyed hashes, timestamps and the shopper reference. The binding includes the original credential, invitation, configured origin and either the pilot scope or the exact grant, membership and term. An expired row is inert and may be replaced by a later request. Success removes it in the same transaction that changes the password and revokes sessions.
- To withdraw recovery, turn off the shopper recovery setting. Verify the sign-in link has disappeared and both recovery pages and POST handlers deny requests. An expired pilot also closes these routes. Leave the additive table in place for an application rollback. For suspected compromise, invalidate outstanding recovery rows before reopening the same window.

## Restoring a database backup

A restore can bring back earlier passwords, sessions, checkout codes and spent recovery links. Keep Rewards and recovery off during the restore. Before allowing access, invalidate restored reset links and outstanding checkout codes, revoke restored sessions and reconcile any password changes made since the backup. Preserve claims, receipts and audit history. Use a new pilot window and verify that previous links are rejected before resuming the rehearsal.

## Verification before a hosted rehearsal

Run the shopper recovery HTTP, UI and PostgreSQL suites, connected dashboard tests and checkout UI tests. The recovery database suite calls `tests/integration/complimentary-recovery.mjs` after verifying a disposable PostgreSQL 16 instance. It uses simulated launch dates and captures mail in memory. A separately authorised rehearsal is required for real inbox delivery. A pilot cannot stand in for complimentary access.
