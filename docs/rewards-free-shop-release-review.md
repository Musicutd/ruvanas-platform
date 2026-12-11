# Free Rewards shop access: release review

Reviewed 11 December 2026 (Europe/Malta). Base: `51452a520f365d1b2480a890d5d7684b2b367f1a`. This is a local, uncommitted candidate; nothing in this review authorises publication, migration on a hosted database, deployment or opening Rewards.

Decision: local release review passed; ready to prepare the release commit and run GitHub CI. This is not a hosted acceptance result or deployment approval.

The change gives participating shops their own Rewards authority without a Retail Radio subscription or merchant charge. Shopper payments remain separate. Super Admin preparation creates an ordinary owner, organisation and first location with pending participation; activation, suspension, closure and discovery consent are explicit, audited actions. It creates no paid subscription, trial, player, zone or streaming permission. Existing records are not converted automatically.

The provisional policy is 10 active offers, one location, three staff seats, 1,000 monthly redemptions and 90-day reports. These are internal limits, not published pricing promises. Onboarding remains admin-curated. Public self-registration, annual shopper plans, complete membership management and launch acceptance are separate work.

## Findings resolved

1. **Database CI coverage was missing.** The free-shop integration suite only accepted the owned Windows fixture and was absent from GitHub CI. A dedicated Node 20/PostgreSQL 16 job now invokes that same suite on its own database/container. The exact pre-change application is checked out for old-client compatibility, and the full dump/restore check is included. Guards reject wrong databases, enabled feature flags, unknown runners and unexpected server identity; the dedicated job cannot silently skip when its enabling flag is missing. Actual Linux/GitHub execution is still pending.

2. **Free-shop navigation depended on an absent subscription row.** A cancelled optional radio subscription or expired payment grace could send the shop to media activation despite independent Rewards participation. Routing now follows existing service entitlement rules: inactive media no longer hides the free shop home, while current active/trial media retains its existing navigation. The authenticated organisation switcher remains available on the free home.

3. **Historical device setup paths missed the new boundary.** Player listing/replacement did not load participation, and enrolment could consume a still-valid old code. The API allowance, shared replacement transaction and enrolment service now enforce the free-only boundary before issuing credentials or retiring the existing player. Missing authority projections fail closed. Administrative revocation, actual paid media and the separately guarded Retail test path retain their existing behaviour.

4. **First participation could be missed by an already waiting transaction.** Real PostgreSQL tests reproduced a device creation returning 201 and a legacy Rewards offer succeeding after the first pending participation had committed. A row lock alone did not refresh the earlier Serializable snapshot. Preparation now updates the existing Organisation and RewardProgram tuples while preserving every saved value, including their timestamps, before inserting participation. Waiting Serializable operations retry and see the new authority. Transaction isolation and quota checks were not weakened. Final tests verify denial of queued player creation, replacement, enrolment, listener leases and legacy offer creation, with old subscriptions, plans, grants and history preserved.

Independent review found no remaining confirmed blocker in the reviewed tenant, role, expiry, staff, quota, audit, migration and audio boundaries. This is a bounded release review, not a guarantee of absence of defects or public-launch acceptance.

## Validation and evidence

- The broad local unit run covered 479 files: 3,683 passed, zero failed, 37 guarded tests skipped. Those skips are not counted as database passes.
- After the final implementation changes, 434 focused tests passed with zero failures or skips. Candidate source hashes were unchanged during that run.
- The final owned PostgreSQL 16.16 suite passed 30 checks with zero failures or skips, including first-insertion races, migration/audit constraints, same-shop controls, full logical restore and old-client compatibility. All 151 migrations are current in the synthetic fixture.
- Both race failures were recorded before the fix and passed afterward. Earlier intermediate test results are retained rather than overwritten as final evidence.
- The production build passed. Ten compiled local HTTP checks passed: free owner login/home; owner denial at the Super Admin endpoint; player allowance zero with management disabled; replacement denied; registration closed; Rewards offers and wallet disabled; Checkout and webhook rejected before processing. All used a synthetic local identity.
- Static integrity and final diff checks passed. The local website and PostgreSQL fixture were stopped after verification. Final source manifest and results are recorded in the accompanying `result.json`. No hosted verification is inferred from local results.

Evidence is in `output/rewards-free-shop-release-review-20261211` in the surrounding task workspace. `unit-summary.json` records the broad run, `verification.json` the final focused run, `database-final.json`/`.tap` the database checks, and the two `*-race-before-fix.tap` files preserve the reproduced failures. No credential, provider key or music file is part of the release evidence.

## Migration, release and rollback

`20261228000000_free_rewards_merchants` follows the repository's existing migration sequence. It adds participation and append-only audit models and constraints; it does not backfill or rewrite legacy grants. Its sequence name is not a claimed deployment date. Apply it before a future authorised website deployment, even while Rewards is off, because normal login/dashboard queries now select the participation relation.

An application rollback keeps the additive tables and all audit history. The old application can read the expanded database but cannot operate a free-only merchant. Keep Rewards and webhook delivery disabled during rollback and review access before reopening. Do not drop the participation tables, delete audit rows, reset history or fabricate a paid subscription to roll back.

The next step is preparing the exact release commit and running GitHub CI. The new CI job must actually execute, including restore and rollback checks; a green run from an earlier commit is insufficient. Hosted migration/deployment and a temporary free-shop acceptance rehearsal require their own authorised steps. Real-device QR, hosted merchant/cashier acceptance and the wider launch checklist remain pending.

No commit, push, GitHub workflow, hosted migration or deployment was performed during this review. Rewards/webhook settings, registration, both encoders and other channels were untouched. No paid service or charge was added; the US$15.75/month constraint is unchanged.
