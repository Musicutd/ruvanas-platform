# Saved-wallet removal: local release review

Reviewed 28 November 2026. Branch: `codex/rewards-accepted-shopper-renewal-20261128`. Base: `ccb389f0dbe8891ff5e2c2e6e14ac3429532826a`.

## Decision

The candidate passes local release review and is ready for release-commit preparation and the full GitHub CI workflow. No blocking finding was identified. This review adds this document only; application and test files match the successful implementation evidence.

The candidate remains local and uncommitted. No public push, GitHub CI run, deployment, hosted access, account change, feature activation or encoder action was performed. Rewards remains disabled and registration closed. Added charges: US$0. The US$15.75/month allowance is unchanged; hosted bills were not queried or re-estimated.

## Problem and resulting behaviour

Removing a saved voucher sent a bodyless DELETE. Next supplies an empty request stream for that request, so the existing wallet handler attempted to validate JSON and rejected it before removal. Earlier tests used native Request objects or unconditional mock success and missed this distinction.

Both available-card removal and unavailable-voucher removal now send the already-supported empty JSON object. The existing request helper sets `Content-Type: application/json`, same-origin credentials and no-store caching. Saving still sends the same shop/offer payload. This is a two-line production change in `app/rewards/ConnectedShopperDashboard.js`.

Removal affects the authenticated shopper's saved bookmark. It does not redeem, restore uses, change receipts or alter savings. The existing handler retains method and ID checks, canonical-origin protection, bounded JSON validation, query-selector rejection, authentication and rate limits. The service still deletes by bookmark ID and authenticated shopper ID, rechecks access inside its transaction, and gives the same response for absent, foreign and already-removed items.

## Evidence and review

Implementation evidence remains in workspace `output/retail-rewards-saved-wallet-removal-20261128/`. Review evidence is in `output/retail-rewards-saved-wallet-removal-release-review-20261128/`.

| Check | Result |
| --- | --- |
| Candidate integrity | All four application/test/helper files match the implementation manifest's SHA256 values |
| Original failure | Three component tests failed before the fix when routed through the installed Next adapter and actual wallet HTTP handler |
| Final Node 20.20.2 focused regression | 72 passed, zero failures, cancellations or skips |
| Local production checks | Static integrity and Next 15.5.28 build passed; all 100 static pages completed |
| Independent security review | No blocker; origin, access, ownership, malformed-body and disabled-feature guards retained |
| Independent compatibility review | No blocker; existing Node 20 `npm test` workflow discovers the changed and new suites |

These are the successful implementation results, verified against unchanged source and raw logs, not another full test run during review. The focused set includes the connected component, voucher adapter, saved-wallet HTTP/service, new Next-adapter regressions and private-preview routing. The new fixture imports the installed Next request adapter; no network, credentials or live database is used.

Regression coverage includes saving three vouchers, removing one, refreshing and remounting with two, then saving it again with three unique saved cards. It checks unchanged synthetic offer data and displayed savings and confirms no claim/redemption request was sent. Unavailable vouchers remain absent after refresh. Separate actual-service tests use in-memory storage to verify ownership and indistinguishable repeat/foreign/absent removal. Existing routing tests cover disabled Rewards and registration closure.

The first combined Node 20 run cancelled at an artificial zero-byte stream chunk in the new fixture. The fixture was corrected to represent an empty incoming HTTP body with no chunk; all assertions were retained and the complete focused run then passed. Both attempts remain saved. The build emitted the same existing CSS warnings as the baseline and expected database-unavailable diagnostics against an intentionally unreachable loopback database; it exited successfully.

This evidence does not prove a fresh real-browser/proxy/cookie/database journey or a hosted account removal. No PostgreSQL rerun was needed for this client-only change; the schema, service transaction and database query are unchanged. The local build used existing dependencies and the generated Prisma client, rather than the full clean-install `npm run build`/CI pipeline. The full Linux/GitHub workflow and later hosted verification remain separate gates.

## Compatibility and rollback

No migration, schema, dependency, middleware, API, workflow, hosting configuration, Rewards flag or registration change is included. Existing baseline database structures remain required; this review did not inspect hosted schema state.

The new client uses a payload already accepted by the baseline server. An old open browser tab still sends the broken bodyless request, so refresh shopper tabs after a later authorised deployment before testing removal. No server relaxation or compatibility bypass is required.

Application rollback to the reviewed source baseline `ccb389f0dbe8891ff5e2c2e6e14ac3429532826a` restores the old client behaviour, including this removal defect. It does not recreate removed bookmarks or reverse redemptions. Retain schema, wallet data, usage and receipt history; no database rollback is required for this candidate. Verify the actual hosted release and intended rollback target before a later deployment.

## Remaining release steps

1. Prepare the exact reviewed release commit with the two application edits, three test/helper files and this review. Exclude local evidence, generated builds and real configuration.
2. Run every required clean-install Node 20/PostgreSQL 16 GitHub check on that commit under `docs/runbooks/release-verification.md`. The existing workflow already discovers the new adapter test and runs the saved-wallet database suite; no new job or service is required.
3. Deploy only after the user's later deployment request and successful CI. Keep Rewards disabled, registration closed and both encoders untouched; this candidate adds no migration or hosting cost.
4. During a separately authorised private test, refresh the shopper page, verify save-three/remove-one/reload-two/re-save-three against actual saved data, and confirm uses and savings are unchanged. Test an unavailable saved voucher if a suitable test fixture is available. Close Rewards again at the end of that test.

This review does not reopen or extend a previous private test window.
