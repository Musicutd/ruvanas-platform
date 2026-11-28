# Accepted-shopper access renewal: local release review

Reviewed 28 November 2026. Branch: `codex/private-account-recovery-local-20261125`. Base: `5f42572f6f3595f4641f001e95744b72501ca395`.

## Decision

The candidate passes local release review and is ready for release-commit preparation and the full GitHub CI workflow. No blocking application defect was found. This review changed documentation only: it clarifies rollback to the exact baseline and records the evidence and remaining gates. Application source and tests are unchanged from the successful local validation.

This is not deployment or activation clearance. No commit, public push, CI run, hosted database access, account renewal, feature-flag change, deployment, paid service or encoder action was performed. Rewards remains disabled and registration closed; both encoders remain outside this work. Added charges: US$0. The US$15.75/month allowance is unchanged; existing hosted bills were not queried or re-estimated.

## Reviewed behaviour and boundaries

An authorised Super Admin reviews the same prepared shopper's expired internal trial grant and membership, then confirms a fixed end within two hours. The update changes only the existing grant expiry, membership expiry/version and one renewal audit event. It preserves the shopper identity, credential/password, consumed invitation, saved wallet, historical receipts and usage records.

An accepted shopper signs in again with their existing password. Renewal creates no session, invitation, claim or checkout token. Old expired sessions remain expired, and an already accepted invitation cannot be accepted again. An initial renewal refuses any unexpired unrevoked shopper session or unused live claim that could regain authority through the renewed membership.

The existing disabled-shopper path remains separate: it requires a revoked, unaccepted invitation, leaves the shopper disabled, and requires a later invitation replacement and acceptance. Suspended shoppers, revoked memberships or grants, normal paid access, identity collisions and foreign provenance remain ineligible. The existing single-enrolled-shopper, no-staff-grant and no-live-published-offer restrictions remain; this change does not broaden them or publish a shop's drafts.

Tenant allowlisting, feature flags and current Super Admin authority are rechecked. Serializable transactions and row locks protect the reviewed state. The fingerprint pins the credential without exposing its hash. Same-request retries return the existing outcome, including after a new normal sign-in; stale state, competing requests and committed revocation cannot silently extend access twice.

## Review and evidence

Review evidence is in workspace `output/retail-rewards-accepted-shopper-renewal-release-review-20261128/`. The implementation evidence remains in `output/retail-rewards-accepted-shopper-renewal-20261128/` and was not overwritten.

| Check | Result |
| --- | --- |
| Candidate integrity | All nine input files matched the successful implementation manifest before this review's documentation-only changes |
| Database evidence integrity | Every pinned application, test, schema and migration hash matched the successful integration run |
| Independent security review | No blocking finding in authority, tenant provenance, credential handling, session expiry or concurrency |
| Independent compatibility review | UI, client validator and server DTO consistently support accepted and revoked invitations; dormant guidance retained |
| Previous Node 20.20.2 regression run | 870/870 passed across 93 files; zero skipped |
| Previous PostgreSQL 16.16 run | 19/19 passed; zero skipped; all 145 baseline migrations applied to a new owned loopback fixture |
| Previous production checks | Static integrity, Prisma schema validation, production build and nine compiled disabled-route checks passed |
| Cleanup evidence | Owned local database and web servers stopped; database port closure verified |

The test results above are the existing 28 November results, verified against current file hashes and raw logs, not a fresh full run during this review. Full clean-install Linux/GitHub CI remains a separate gate. The existing workflow already includes the updated renewal database suite; no new job or service is needed.

The database suite uses actual invitation acceptance, renewal and authentication services. It proves expired sign-in denial, renewal followed by original-password sign-in, old-session and consumed-invitation refusal, unchanged saved-wallet/history rows, unchanged two consumed uses, unchanged EUR12 historical savings, stale-credential refusal, exact retries and revocation races.

It does not perform a new end-to-end redemption attempt using an old checkout token, or issue a new claim against the exhausted limit after renewal. Those expiry and usage checks remain in the unchanged checkout implementation and existing regression coverage. Preserve that distinction rather than describing the new database test as proof of those entire journeys.

The UI tests use compiled React components with a hook/transport harness. The compiled website tests verify disabled routes. These are not a real-browser enabled Next/session/database journey or a hosted-account acceptance test. No claim is made that the real shopper has been renewed or can currently sign in.

## Earlier failed attempt

The first database attempt had two synthetic timestamps outside existing SQL expiry caps; the test fixtures were corrected. A separate first-fixture dormant preparation returned `UNAVAILABLE` before invitation or renewal logic. Its underlying cause is not established: the service's generic error response and PostgreSQL's nearby connection-reset message do not identify a cause.

A fresh isolated run then passed the complete 19-test suite with no retries or suppressed assertions, including that preparation path. All attempts are retained. This does not block local release preparation, but if the preparation failure recurs in clean CI, investigate and preserve the underlying test-only diagnostics before accepting the release. Do not weaken assertions, add blind retries or attribute the failure to load, Prisma regeneration or an environment fault without evidence.

Existing unchanged CSS compatibility warnings remain non-blocking in the successful build.

## Schema, mixed versions and rollback

No new migration, schema, dependency, middleware, workflow or Render configuration change is included. The extension reuses the existing `PILOT_ACCESS_RENEWED` action and unchanged metadata. This assumes the hosted installation has the required baseline migrations; hosted schema state was not inspected here.

Release the renewal service, server DTO, client validator and UI together. An old UI cannot select the accepted shopper, and the old backend rejects that renewal. A new tab talking to the old backend fails safely but cannot complete or confirm the operation. Refresh admin tabs after a later authorised release and before a separately authorised rehearsal.

The exact source baseline `5f42572` already recognises `PILOT_ACCESS_RENEWED`. The original documentation's warning about an unknown audit action applies to earlier releases predating that feature. Reverting to `5f42572` removes accepted-shopper renewal and prevents confirming its retry; it does not undo renewed expiries or delete any credential, wallet, receipt or audit. Retain schema and history, keep Rewards disabled and close any attended test through its approved shutdown process. Do not reverse expiry or audit rows manually.

Compatibility with that baseline was reviewed in source; an old binary was not executed against the successful fixture. Verify the actual hosted baseline and intended rollback target before any later deployment.

## Remaining release gates

1. Prepare the exact reviewed release commit, including this review and clarified guide. Exclude workspace evidence, database clusters, generated builds and real configuration. No commit or public push was made here.
2. Run all required clean-install Node 20/PostgreSQL 16 GitHub checks on that exact commit, following `docs/runbooks/release-verification.md`. Investigate failures rather than bypassing them.
3. After a separate deployment request, verify hosted baseline, migration status and rollback reference; deploy only the website with Rewards disabled, registration closed and both encoders untouched. There is no new migration in this candidate.
4. After a separate attended private-test authorisation, review actual shop/shopper eligibility and expiry, renew the existing identity, and verify fresh real sessions. This local review does not authorise activating Rewards or extending a previous test window.
