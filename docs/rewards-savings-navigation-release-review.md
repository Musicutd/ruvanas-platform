# My vouchers navigation: local release review

Reviewed 28 November 2026. Branch: `codex/rewards-savings-navigation-20261128`. Base: `972974aad74d9cdff3fc4e2de139f395ad27c669`.

## Decision

Ready for release-commit preparation and full GitHub CI. No release blocker was found. This review adds documentation only; the four application/test files match the successful implementation evidence.

The candidate remains local and uncommitted. No push, GitHub CI run, deployment, hosted access, feature activation or encoder action was performed. Rewards remains disabled and registration closed. Added charges: US$0. The US$15.75/month ceiling is unchanged; hosted bills and runtime settings were not re-queried.

## Problem and resulting behaviour

The savings page displayed an enabled My vouchers link even when checkout was disabled. Its destination, `/rewards/wallet`, correctly returned 404 under the existing checkout guard. The link led to issued vouchers and receipts; it was separate from the connected dashboard's saved-card wallet.

The server-rendered savings page now passes the effective `readCheckoutPolicy(process.env).enabled` boolean to `ShopperSavingsClient`. The client defaults to disabled and passes that boolean to the existing navigation component. Missing, false or invalid checkout configuration produces a native disabled button with no wallet URL. Enabled checkout retains the normal link. The synthetic mobile preview explicitly enables its existing simulated checkout navigation.

Only the boolean crosses the server/client boundary. The existing wallet route guard, shopper authentication, tenant scope, rate limits, savings calculations, saved-wallet persistence and registration controls are unchanged. This fix does not enable checkout or issue, redeem or modify a voucher.

## Verification

Implementation evidence is in workspace `output/retail-rewards-savings-navigation-20261128/`; review evidence is in `output/retail-rewards-savings-navigation-release-review-20261128/`.

| Check | Result |
| --- | --- |
| Candidate integrity | All four application/test files match the implementation SHA256 manifest |
| Node 20.20.2 focused regression | 86 passed; no failures, cancellations or skips |
| Local production checks | Static integrity and Next build passed; all 100 static pages generated |
| Security review | No blocker; effective parent flags and server authorization retained |
| Compatibility review | No blocker; both component consumers covered and CI discovers the regressions |

The added tests exercise actual savings-page wiring with the real pure checkout/shopper policies and a stubbed data loader. They verify absent, false, invalid and true checkout values; a disabled native button or enabled link/callback; and Rewards-off rejection before data loading. The focused suite also covers savings rendering and refresh, connected dashboard behaviour, saved-wallet service isolation and private-preview routing.

The passing application tests and build were not repeated during review because their source hashes match. A final static check covers this added document. The build has the same eight distinct existing CSS autoprefixer warnings as the previous baseline build and expected diagnostics from an intentionally unreachable loopback database. It completed successfully without contacting a hosted database.

The local build used existing dependencies and generated Prisma client. It is not a replacement for clean-install Linux/GitHub CI. No real browser, hosted session or physical-device test was performed for this candidate. Such verification remains a later release gate, not a result claimed here.

## Compatibility and rollback

No schema migration, dependency, API, workflow, hosting configuration or feature-setting change is included. The two consumers are the server savings page and the synthetic mobile preview. The existing CI workflow uses Node 20/PostgreSQL 16 and `npm test`, which discovers `tests/retail-rewards-savings-ui.test.mjs` automatically.

Application rollback to the reviewed source baseline `972974aad74d9cdff3fc4e2de139f395ad27c669` restores the navigation defect. It does not change saved vouchers, claims, redemption history or savings. No database rollback is required. Verify the actual hosted release before selecting a future rollback target. Refresh existing shopper tabs after any later deployment; an already-open page can retain its prior navigation until refreshed.

## Remaining release steps

1. Prepare a commit containing the two application files, the UI regression test, the synthetic preview fixture and this review. Exclude local logs, generated builds and real configuration.
2. Run all required clean-install GitHub CI checks on that exact commit under `docs/runbooks/release-verification.md`. No new CI service or paid hosting resource is required by this change.
3. Deploy only after a later deployment instruction and successful CI. Keep Rewards disabled, registration closed and both encoders untouched; this candidate needs no migration or feature activation.
4. In a separately authorised private test, refresh My savings with checkout off and confirm there is no usable issued-voucher link while Explore, savings and the saved-card wallet remain available. Verify checkout-on navigation only within a separately authorised checkout test window; never enable it merely as part of deployment. Close private Rewards access afterward.

This review does not reopen or extend any private test window.
