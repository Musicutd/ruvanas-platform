# Complimentary shopper memberships for the 21 March launch

Each participating Rewards organisation has **five places in total**. Branches, cashiers and radio plans do not create extra places. Each member can use eligible vouchers across the Rewards network under the same conditions as other members.

The shared term starts at midnight on 21 March 2027 and ends at midnight on 21 March 2028 in Europe/Malta. The last included day is 20 March 2028. The term includes leap day. Accepting an invitation later does not move the expiry date.

## Super Admin workflow

1. Open **Free Rewards shops** in administration. Search by workspace name, shop name, town or exact workspace ID. You can narrow the results by participation status. Check the shop name and workspace ID, then choose **Manage 5 complimentary memberships** for the active shop.
2. Select **Assign** on an empty place. Enter a new shopper email, check the address and confirm. Existing shopper, invitation, reservation and business identities cannot be adopted. An assigned place is permanent, even after revocation.
3. Before launch the place shows **Scheduled**. Assignment reserves the email and term. It creates no session, password, email, payment or usable invitation.
4. During the term, when ordinary Rewards shopper sign-in is available, choose **Issue code**. Deliver the single-use invitation privately to the verified recipient. It is valid for up to 30 minutes or the remaining term, whichever is shorter. Reissuing replaces the previous code. The list never displays it again. If another administrator has already issued or replaced a code, refresh and check with them before replacing it.
5. The shopper enters the code at `/rewards/accept-invitation` and chooses their password. No credit card, subscription purchase, public registration or Retail Radio account is required. An accepted invitation cannot be reissued.
6. If access needs to end early, select **Revoke** and confirm. This ends the member’s sessions and invalidates outstanding invitations. No replacement place is created. Assignment, invitation and revocation are audited without email addresses or codes in the audit details.

Suspension or closure prevents further assignments and code issuance. It does not cancel a grant or an outstanding code. The Super Admin can still review and revoke places for that shop. There is no automatic conversion to paid access, renewal or refund. No automatic invitation emails are sent.

## What shop owners see

When Rewards is available, the owner of an approved free shop can open **Shop Rewards** and see **Team memberships** above **Your offers**. Select **Refresh** in **Your offers** to check the latest allocation. Only Super Admins can assign a place, issue or replace an invitation, or revoke access.

The five numbered places belong to the whole organisation. **Scheduled** means a place is reserved before launch. During the term, **Assigned** means the place has no usable invitation, **Invited** means the invitation is still open, and **Accepted** means the member has accepted it. A timed-out invitation returns to **Assigned**. **Revoked** and **Expired** places still count towards the five. No place can be assigned after the term ends.

The panel shows no member names, email addresses, invitation codes, purchases or savings. Staff and cashiers cannot view it. If the count is unavailable, the owner can still manage offers and try **Refresh** again.

## What members see

The shopper dashboard shows **Complimentary** and the last day of the term next to **My savings**. The savings page confirms that the membership has no fee or automatic renewal. A member can see the term before using a voucher. The page waits for a recorded redemption before showing any currency.

For example, two discounts of €6 and €6.50 give a net benefit of €12.50. Reversing the €6 redemption leaves €6.50. Each currency stays separate. If an active receipt lacks a monetary value, the page still shows the recorded savings and zero fee, but withholds the net benefit for that currency.

The savings reader checks the shopper session and active grant before and after reading the receipts. If the term ends during a request, the server withholds the entire statement. A dedicated membership must have no billing links and all receipts must fall within the membership period and on or after assignment. If that fee evidence is missing or inconsistent while access is valid, the page keeps the verified coupon savings and treats fees as unknown. No new billing or membership records are written.

## Finding a participating shop

The Super Admin directory covers all prepared workspaces, newest first, with 20 results per page. Select **Search** to apply the text and participation filter together. **Clear** returns to the first unfiltered page. **Refresh** reloads the applied search. A new search or page change cancels any unconfirmed participation review. Saving a new shop returns to the latest entries.

Each workspace appears once. Location matches use active and paused business locations and exclude corrections facilities. The list shows up to two matching location labels. Search leaves shopper names, email addresses and invitation codes out of the results. **Find complimentary memberships by workspace ID** still opens the guarded membership page directly.

The count measures places assigned, including expired and revoked grants. A shop showing **5 of 5 assigned** has no replacement place, even if a member leaves. Use its membership page to review individual invitations.

## Operational scope

- Existing Super Admin permissions protect both the page and the API. Assignment can be prepared while Rewards is closed. Closed settings, a private rehearsal or a future start date cannot be used to activate a launch account.
- This is a separate membership source. No Stripe customer, payment event, billing contract, radio seat, digital display or stream is created. The fixed term is checked on access, including checkout. Expiry requires no scheduled task.
- During the term, an active member who accepted the invitation can use **Forgot your shopper password?** on shopper sign-in when [shopper recovery](retail-rewards-shopper-recovery.md) is enabled for ordinary operation. A new recipient must accept the invitation first. Password recovery leaves the assigned place and expiry untouched. A private pilot cannot reset a launch account. Verify actual delivery before public launch.
- Use a dedicated email for each place. The system checks for business and school accounts and pending business invitations at assignment, code issuance and acceptance. Reusing the address for another account before acceptance can block activation and the assigned place remains used.
- The migration adds the grant table and broadens the source constraint. PostgreSQL enforces five slot numbers, shop association, the matching shopper reservation, unique membership, fixed timestamps and synchronized revocation. Previously issued manual and sandbox memberships keep their own rules.
- For rollback, close Rewards and keep the new schema, reservations and history. Older application code cannot authorise this membership source and may misclassify its reservations during pilot preparation. Pause pilot setup for any affected shop until compatible code is restored. Never delete or reassign a grant to work around this.

## Local verification

The three `tests/retail-rewards-complimentary-*.test.mjs` suites cover administration, shopper access, checkout, expiry and billing exclusion. The separate `tests/integration/retail-rewards-complimentary-database.test.mjs` suite requires an empty, isolated PostgreSQL 16 database named `ruvanas_rewards_gift_test` on loopback. It checks the server identity and closed switches before writing synthetic records. Do not use any existing website database for these fixtures.
