# Expired private pilot access renewal

Initially prepared 19 November 2026 from voucher-wallet release `6c3c4fe`; extended locally on 28 November 2026 from recovery release `5f42572` to support an already accepted shopper. This work does not enable Rewards, open registration, deploy the website, create accounts or operate either encoder.

## Problem and intended behaviour

A rehearsal can expire before its prepared shopper accepts an invitation. First-time preparation correctly refuses to recreate the programme or grant; invitation reissue correctly refuses expired entitlement and membership. A Super Admin needs a separate, reviewed way to extend the existing internal test access.

The flow reviews the exact existing trial grant, prepared shopper, membership and invitation. A confirmed renewal extends only the permitted expiry and membership revision, with a maximum two-hour window. It preserves account and access-record identities, subscription and limits, historical usage, receipts and audit records. It creates no password or shopper session.

An unaccepted shopper remains disabled with their invitation revoked. Invitation reissue and the shopper's own acceptance remain separate steps. An already accepted shopper keeps their existing credential and accepted invitation, then signs in again with their existing password. Their saved wallet and previous activity remain intact; no replacement invitation or password is needed.

## Access boundary

Both read-only review and renewal require the existing Rewards/private-pilot configuration, an allowed organisation and current Super Admin authority. They confer no merchant or shopper bypass. With Rewards disabled, the operations fail closed before database access.

Only an expired, unrevoked internal trial grant and matching expired internal membership are eligible. The shopper must be the same prepared identity with matching immutable setup/enrollment provenance, in one of two states:

- Disabled, with a revoked, unaccepted invitation and no credentials or previous sessions, claims or redemptions.
- Active, with an accepted, unrevoked invitation and the matching existing credential. Historical sessions, saved vouchers, claims and redemptions are preserved. An initial renewal refuses an unexpired unrevoked session or unused checkout claim, so extending access cannot revive an old live bearer credential.

Suspended shoppers, revoked memberships or entitlement grants, foreign records, identity collisions and normal paid access remain outside this narrow recovery path. The single-shopper and no-live-published-offer restrictions remain in place. The 29 November local extension permits valid expired or revoked staff-grant history, without changing those rows; current or future unrevoked staff authority still prevents renewal. Malformed history or a future revocation timestamp also fails closed. Renewal does not publish offers, add checkout authority, reset usage or approve a fresh test by itself.

Review returns an opaque fingerprint of the saved state. For an accepted shopper, that fingerprint also pins the credential identity, timestamps and a digest of its password hash; the credential and its hash are never returned in the review or audit response. Renewal pins the fingerprint, a fixed requested expiry and a request ID. A transaction rechecks authority and saved state, updates existing rows atomically and appends safe audit evidence. A matching retry returns the same outcome without extending time or duplicating audit history, including after a new successful sign-in. Stale or changed requests fail rather than silently applying new authority.

When closed staff history is present, the fingerprint also pins its sorted IDs, scope, capabilities and timestamps. Review is bounded to 1,000 staff rows in the exact organisation. Added, removed or changed history requires a fresh review. Exact staff-row locks during renewal protect against committed authority changes while waiting for the existing programme lock. Zero-staff fingerprints retain their previous format so already committed retries with no staff history remain compatible. See [staff-grant renewal](rewards-staff-grant-renewal.md) for the local change and evidence.

## Administrator workflow after a separately approved release

1. During an explicitly approved private rehearsal window, select the existing allowed test workspace and prepared shopper.
2. Review the saved expiry and unchanged allowances. Choose the new expiry in Malta time, no more than two hours ahead.
3. Confirm renewal of these existing records. A successful result does not send an invitation or sign anyone in.
4. For an accepted shopper, use normal shopper sign-in with their existing password. For an unaccepted disabled shopper, use the separate invitation reissue action; the shopper enters and submits their own new password on the acceptance page. The Client Admin signs in separately.
5. Complete only the approved simulated tests, reconcile receipts and close access by the agreed deadline.

Do not recreate a shopper or location, reuse an old invitation, change paid plans or update production database rows manually. Existing features and controls remain off until a separate hosted rehearsal is authorised.

## Validation and release status

Implementation and local test outcomes are recorded in `output/retail-rewards-pilot-renewal-20261119/report.md` in the workspace. Synthetic positive tests use an isolated local database and fixture flags; they are not evidence of hosted account activation or real shopper acceptance.

Local validation on 19 November passed: 704 Node 20 regression tests across 74 files, 14 isolated PostgreSQL 16 checks, Prisma schema validation, the production website build and nine compiled localhost route checks. The route checks verified disabled Rewards pages, blocked renewal endpoints in private preview, and closed registration. Owned test servers were stopped afterward. Existing CSS compatibility warnings remain in unchanged stylesheets; they did not prevent the build.

The GitHub workflow includes a dedicated Node 20/PostgreSQL 16 job for this regression. Adding the job locally does not run GitHub CI or publish code. Publication, any production migration and deployment require a later request.

The 28 November accepted-shopper extension is local only. Its current results belong in `output/retail-rewards-accepted-shopper-renewal-20261128` in the workspace, separately from the earlier release evidence above. These checks use synthetic accounts and loopback services; they do not renew the hosted shopper or change the live Rewards flags.

Local validation on 28 November passed: 870 Node 20 regression tests across 93 files, 19 PostgreSQL 16 integration checks, static integrity and Prisma schema validation, the production build and nine compiled localhost route checks. There were no skipped tests. The database test exercised real invitation acceptance, expired-access refusal, renewal and sign-in with the original password, preserving the saved wallet and two consumed voucher uses. All owned test servers were stopped. Existing CSS compatibility warnings remain; the database evidence also records the initial fixture corrections and a first-attempt preparation failure that did not recur on the clean successful run.

## Migration and rollback

The additive migration adds `PILOT_ACCESS_RENEWED`, a strict audit metadata validator and request uniqueness. It updates no existing access expiry, identity, credential, limit, programme, feature flag or historical receipt. The function pins its search path for logical restore compatibility. Existing audit immutability triggers remain in place.

The accepted-shopper extension needs no additional migration. It uses the existing renewal action and unchanged audit metadata, and updates only the existing grant expiry and membership expiry/version. No credential, invitation, session, saved wallet, claim or redemption is rewritten.

Before first applying the original renewal migration in a separately authorised environment, check for duplicate non-null `(organisationId, action, requestId)` values in `RewardPilotAuditEvent`. Before that feature was introduced, service writes used null request IDs; current renewal events use explicit request IDs. Historically inserted non-null duplicates would cause the original unique index to fail safely. Resolve any finding through a reviewed migration change; do not delete or rewrite audit history. The staff-history extension adds no migration and this local review has not inspected production audit rows.

For application rollback, retain the additive schema and audit evidence and leave Rewards disabled. Releases predating the original renewal feature may not recognise `PILOT_ACCESS_RENEWED`; the accepted-shopper extension's baseline `5f42572` already recognises that action. Returning to that baseline removes accepted-shopper renewal and prevents confirming its retry, but does not undo already extended grant or membership expiries. Do not drop enum values, erase renewal events or reverse renewed expiries with ad hoc database changes. Any future hosted rehearsal must close access through its approved shutdown procedure, independently of application rollback.

The accepted-shopper extension's local release decision, evidence limits and remaining CI/hosted gates are recorded in [its release review](rewards-accepted-shopper-renewal-release-review.md).
