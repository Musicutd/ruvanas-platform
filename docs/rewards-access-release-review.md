# Shopper and cashier access: local release review

Reviewed 28 November 2026. Branch: `codex/rewards-savings-navigation-20261128`. Base: `a079259f8f233e7c83a84fe6f21acb9aa1c85368`.

## Decision

Ready for release-commit preparation and full GitHub CI. No unresolved release blocker was found after correcting CI coverage and a downstream savings test. The candidate remains local and uncommitted.

No push, GitHub CI run, deployment, hosted access, feature activation or encoder action was performed. Rewards and registration settings were not changed. Added charges: US$0. The US$15.75/month ceiling is unchanged; hosted bills and runtime settings were not re-queried.

## Problem and resulting behaviour

An expired or rejected shopper session could leave private voucher details on screen when middleware returned HTTP 401/403 without the usual JSON error envelope. The cashier screen could retain a checkout code, purchase details and retry state after a denied redemption.

The request helpers now recognise native HTTP 401/403 before reading the response body. The connected shopper dashboard and standalone My vouchers screen clear private state, cancel pending reads and reject late updates after access loss. The cashier screen clears locations, codes, review, purchase amount, receipt and retry state, disposes its scanner, and directs the user back through the guarded Rewards entry point. Temporary failures still allow a safe retry using the same redemption payload and idempotency key.

Native 403 responses deliberately use general access-denied guidance, including a feature-off response whose JSON would otherwise provide a more specific message. This avoids waiting for or trusting the denial body. The savings page still clears old totals before a refresh; server-supplied `FEATURE_DISABLED` initial data retains its specific unavailable message. This review makes that distinction explicit in tests.

Server authorization, tenant scope, voucher rules, lifetime counters, savings calculations, stored wallets, claims and receipts are unchanged. The added database tests verify these existing protections rather than introducing new permissions.

## Review corrections and scope

The initial 12-file implementation is unchanged and matches its saved SHA256 manifest. Review adds:

- A step in the existing Node20/PostgreSQL16 wallet database CI job to run the new HTTP/database boundary suite last. Previously the ordinary unit job discovered but skipped this opt-in suite, and no database job selected it. No CI job, service or environment variable was added.
- CI routing assertions for suite selection, database ownership and execution order. The original wallet suite keeps its required empty database before the other suites run.
- Corrected savings test fixtures: they previously returned HTTP403 for unauthenticated and rate-limited responses as well. They now use 401/403/429, explicitly verify status-first guidance, test ignored denial bodies, and retain server-initial-data guidance coverage.
- This release review.

Final scope: 16 files (five production client/helper files, nine tests, one existing workflow and this document). No schema, migration, dependency, server route, deployment manifest or production environment change is included. The exact source and evidence hashes are recorded in workspace `output/retail-rewards-access-release-review-20261128/release-review.json`.

### Publication follow-up

The first published candidate, `b499595`, ran in draft PR #237. Eight of nine GitHub CI jobs passed, including every database job. The full validation suite found one further downstream fixture mismatch in `tests/retail-rewards-pilot-preparation-ui.test.mjs`: it forced authentication and preparation errors to HTTP403 despite the real contract using 401/403/409/429. The initial unit result was 3,208 passed, one failed and 18 deliberately skipped opt-in cases.

A test-only follow-up corrects those statuses, preserves the preparation-specific HTTP409 guidance and verifies that native denial bodies cannot restore private workspace details. No production code changed. This adds one test file to the release scope (17 files total) and updates this review; the original local review manifest remains preserved. A new commit must pass the complete workflow before deployment. The failed run and follow-up evidence are retained in workspace `output/retail-rewards-access-release-commit-20261128/`.

## Verification

| Check | Result and scope |
| --- | --- |
| Fresh Node20.20.2 regression | 224 passed, zero failures, cancellations or skips, across 25 files |
| Initial broader run | 221/222 passed; the inconsistent savings HTTP fixture failed. First-attempt evidence is retained. The corrected full rerun passed. |
| Static checks and production build | Passed on Node20.20.2; all 100 static pages generated |
| Prior cross-shop HTTP/PostgreSQL16 checks | 5 passed, including the parent test; real HTTP factories, policies and local database with synthetic session lookup/rate limiter |
| Prior renewal PostgreSQL16 checks | 21 passed; renewal preserves wallet/history and lifetime limits without reviving expired credentials |
| Prior focused lifetime PostgreSQL16 check | 1 passed, 2 unrelated name-filter skips; next Malta day has lifetime=1/daily=0, same shopper denied and another shopper succeeds |
| Prior actual React DOM checks | 18 passed: 8 connected shopper, 7 issued wallet and 3 cashier; synthetic transport and headless Chrome, cashier in StrictMode |
| Evidence integrity | All original 12 source hashes and 17 evidence hashes match; independent review also verified nested pins, 210 checks total |
| Independent reviews | No unresolved client, evidence or release-scope blocker |

Prior evidence is in `output/retail-rewards-local-boundaries-20261128/`. Its 54 shopper/request and four cashier unit passes overlap this review's broader regression and are not additional unique coverage. Independent reviewer runs on Node24.18.1 (58 focused checks and 18 savings checks) are supplementary; the root release verification used Node20.20.2.

The build used existing dependencies and the generated Prisma client. It has the same eight distinct CSS autoprefixer warnings as the previous successful build and expected diagnostics from an intentionally unreachable loopback database. It did not connect to a hosted database. Only tests and documentation changed after that build; production source is unchanged. A final static check covers the release document.

No database or browser rerun was necessary during review because the original source and evidence hashes match. Prior fixture cleanup confirms all seven owned local PostgreSQL fixtures stopped with closed ports; the DOM runs record closed browser processes and no external requests. This review started no server or database.

## Limits and compatibility

These checks do not establish hosted Next middleware, real login-cookie/session behaviour, or physical phone/camera acceptance. The database bridge uses production HTTP factories and services but synthetic business-session resolution. The renewal expiry case expires claim and token together; the separate lifetime test isolates the per-shopper lifetime cap from daily and other caps. The shopper DOM harness does not use StrictMode, while the cashier harness does; lifecycle review found no blocker.

An initial server denial on the standalone issued wallet still shows an error without the new terminal sign-in presentation until refresh. This pre-existing state contains no private claim data and is a non-blocking usability follow-up.

No data migration or environment change is required. Application rollback to `a079259f8f233e7c83a84fe6f21acb9aa1c85368` is schema-compatible and does not rewrite saved vouchers, claims or receipts, but restores the earlier access-loss UI defect. Verify the actual hosted revision before choosing a future rollback target. Refresh existing shopper and cashier tabs after any later deployment or rollback so they receive the selected client bundle.

## Remaining release steps

1. Preserve the reviewed release and its test-only follow-up (17 files in total). Exclude local logs, generated builds, synthetic databases and private configuration.
2. Run clean-install GitHub CI on that exact commit under `docs/runbooks/release-verification.md`, including the dedicated Node20/PostgreSQL16 boundary, checkout and renewal jobs. Local routing checks are not a successful GitHub database run.
3. Deploy the website only after successful CI and a later deployment instruction. No migration, Rewards activation, registration change or encoder deployment is required.
4. In a separately authorised private test, verify access loss on the connected and issued wallets and cashier checkout, successful sign-in recovery, and safe temporary-error retry. Close the temporary Rewards access afterward.

This review does not reopen or extend a private test window and is not public-launch approval.
