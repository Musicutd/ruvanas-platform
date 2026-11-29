# Staff-grant renewal: local release review

Reviewed 29 November 2026 against `846fe63569f687717730c1d5959ab6e3bc318d0c` on `codex/rewards-pilot-cashier-20261129`.

## Decision

No blocking findings. The candidate is ready for release-commit preparation and GitHub CI. This review changed documentation only: it records this decision and clarifies the original migration's historical request-ID wording. Application code and tests remain unchanged from the successful local run.

No commit, publication, CI run, migration, deployment, hosted account renewal or feature activation was performed. Rewards remains disabled, registration closed and both encoders untouched. No services, plans or charges were changed; the US$15.75/month ceiling remains unchanged. Hosted state and bills were not rechecked during this local review.

## Reviewed behaviour

The renewal operation accepts valid expired or revoked staff history in the exact allowed pilot organisation. It leaves staff grants, staff audit events, member roles, wallets, receipts and quota unchanged. Current/future unrevoked grants and malformed history still fail closed. Cancelling a future reservation is valid, but a future revocation timestamp does not count as closed authority.

The reviewed history is bounded to 1,000 rows and pinned by sorted IDs, scope, capabilities and timestamps. Added, changed or removed history requires fresh review. Exact shared row locks and the existing programme lock protect against committed reactivation while renewal is waiting; the transaction rechecks state and authority. Only the existing entitlement expiry, shopper membership expiry/version and renewal audit are written.

Two independent read-only reviews found no blocking security or compatibility defect. The tests compare complete historical rows, not just counts, and the PostgreSQL concurrency helper observes an actual lock wait before committing staff reactivation.

## Evidence verified

Evidence is retained in workspace `output/retail-rewards-staff-grant-renewal-local-20261129/`; this review's record is in `output/retail-rewards-staff-grant-renewal-release-review-20261129/`.

| Check | Verified result |
| --- | --- |
| Input integrity | All five candidate files matched the saved implementation manifest before documentation-only review edits |
| Database input integrity | All nine pinned integration inputs matched current files |
| Node 20.20.2 focused tests | 157 passed; zero failures or skips |
| PostgreSQL 16.16 tests | 28 passed, including 26 integration subchecks; zero failures or skips |
| Existing migration replay | 145 migrations applied to the new isolated local fixture |
| Static integrity, schema validation, production build | Passed |
| Fixture cleanup | Owned PostgreSQL stopped; port closure recorded |

These are the earlier successful test results, checked against current hashes and raw logs. No test suite was rerun during this review because application code and tests did not change. Existing CSS compatibility/cache warnings remain in unchanged stylesheets and did not prevent the build. The earlier invalid-Date test-assertion failure and sandboxed database-start failure remain documented; neither was hidden or treated as a pass.

## Compatibility and evidence limits

No schema, DTO, dependency, workflow or environment change is required. Staff history contributes only to the existing after-state digest; the renewal audit metadata shape is unchanged. Empty-history fingerprints retain the original format and existing retry conditions.

The new-row insertion race is supported by source inspection of shared programme locking, transaction authority checks, expiry caps and Serializable isolation; there is no new PostgreSQL test directly racing a previously absent staff row through staff management. The 1,000-row boundary is tested in the unit fixture. Neither limit is an identified defect.

The existing CI unit command and dedicated Node 20/PostgreSQL 16 renewal job include the changed tests. Its following preparation suite uses independent tenants and a full database-content baseline, so retained renewal history is compatible in source. The combined Linux sequence still needs CI on the exact release commit.

No old-binary compatibility run, hosted rehearsal, actual cashier sign-in, mobile scan or new compiled-route smoke was performed. Previous acceptance evidence is retained; this review does not replace a hosted test.

## Rollback and next gates

Returning the website to `846fe63` restores the old refusal when staff history exists. It does not undo a completed renewal or erase its audit. That version cannot confirm a nonempty-history renewal retry; inspect the recorded outcome instead of submitting another request ID. Retain schema and history and close any approved private window independently of rollback.

Next, prepare the exact release commit containing the implementation, two test files and three documentation files. Exclude local evidence, fixtures, builds and configuration. Run all required GitHub checks on that commit. Deployment requires its own request; an eventual private rehearsal also needs fresh quota, current access review and an approved bounded window. This review authorises none of those live actions.
