# Unpaid-shopper Checkout access release review

Review date: 2 December 2026, Europe/Malta.

Candidate: `codex/rewards-checkout-admission-local-20261202`, based on `99cdf62bc563dc19006b71303b9d2592a1630c39`.

## Decision and scope

The local change is suitable for release-commit preparation and GitHub CI with all Rewards and admission gates left off. No release blocker was identified by the independent security, transaction/database and route/UI reviews. This is not approval to deploy, enable Rewards, provision hosted applicants or take payments.

Prepared private shoppers with no membership can accept an invitation, sign in and reach only Stripe test Checkout. Existing members retain their current behavior. An expired, disabled, revoked, future or malformed membership cannot be reinterpreted as an unpaid applicant. Coupon discovery, wallet, claims, redemption, savings and member payment-history guards remain unchanged.

`RUVANAS_RETAIL_REWARDS_CHECKOUT_ADMISSION_TEST_ENABLED` defaults off and requires the existing Rewards, shopper, authentication, payment-ledger and Stripe billing test gates. A completed Checkout still has `membershipChanged: false`; it creates no paid membership or verified savings.

## Reviewed protections

- Authority comes from the current shopper session, current authentication version, consumed unrevoked invitation, matching credentials, exact operator-prepared Stripe test-account binding and approved pilot provenance. Neither business credentials nor browser-supplied identity can substitute.
- Checkout-only authority is a strict, separate shape. Only the billing service accepts it. The middleware exception covers five exact method/path pairs: page GET/HEAD, overview/status GET and Checkout POST. Adjacent paths, server actions and other methods gain no exception.
- Authentication responses and browser navigation allow only `/rewards` or `/rewards/subscription`. Secrets stay out of JSON projections, URLs, storage and success callbacks; the session uses an HttpOnly cookie.
- Status and overview queries enforce shopper and binding ownership. Billing reauthenticates inside its transaction and after provider waits, preserving durable attempts when access is lost.
- The membership snapshot race discovered during implementation was reproduced against PostgreSQL 16. The fix locks the shopper parent, then performs a bounded fresh committed read that can only deny admission, while transaction authentication remains mandatory. This catches a membership committed after the earlier transaction snapshot. New membership FK inserts cannot pass the held parent lock. Missing, malformed, failed or stalled fresh-read results refuse access.

## Verification

All 17 implementation-file hashes were checked against the saved local test manifest. Runtime code, schema, dependencies and migration files were not changed during this release review. The only added release file is this report.

The matching retained evidence covers:

- Node 20.20.2: 367 focused checks passed, with no failures or skips.
- PostgreSQL 16.16: 27 checks passed in an owned disposable local database, including stale-snapshot races during invitation acceptance, login and Checkout, cross-shopper denial, provider-wait revocation, and signed test completion without coupon membership or paid history.
- Repository text integrity, Prisma schema validation and the production build passed.
- Nine final built-site checks confirmed disabled payment routes and closed registration with private, non-cacheable responses. The owned web server and database stopped afterward.

Independent reviewers also exercised the admission and authentication tests during this review; fresh results and exact commands are recorded in the accompanying local review evidence. The full database suite and production build were not repeated solely for this documentation review because their source hashes still match. No hosted account, database, Stripe destination or encoder was accessed.

One initial implementation smoke check timed out. The installed Next middleware patch was verified unchanged, a bounded diagnostic retained the timeout evidence, and the unchanged smoke passed on retry and again against the final build. This review does not attribute that transient timeout to an application defect or claim a production performance result. Existing build CSS warnings and diagnostics from the deliberately unavailable loopback build database remain documented in the saved build log.

## Release dependency and rollback

This diff adds no schema or migration change relative to `99cdf62`. It does depend on that commit's Stripe tables and migration `20261224000000_retail_rewards_stripe_billing_test`. Before any later combined deployment, establish that the inherited migration is applied; do not infer database readiness from the absence of a new migration here. The original `99cdf62` release remains separate and unchanged. Its prior CI delay is not a successful CI result, and this candidate has not been committed or submitted to CI in this review.

Rollback leaves the admission flag absent/false, denies Checkout-only sessions and preserves the existing member path. Returning to the earlier application code does not require dropping tables or deleting invitation, membership, Checkout or payment audit records. Keep the parent Rewards gates off and registration closed throughout release preparation.

## Remaining activation work

Private no-membership applicant preparation is fixture-only: no new browser provisioning workflow is provided. A future enabled rehearsal should load a fresh sign-in page; already-loaded older JavaScript does not understand the new Checkout destination and safely falls back to the member/sign-in route. The test-payment screen still includes member-only navigation links and lacks a dedicated unpaid-shopper sign-out control. These are rehearsal UX follow-ups, not authorization leaks or blockers for this disabled release.

The fresh committed check uses a second pooled connection and refuses access after two seconds if unavailable. Pool contention can therefore produce a safe refusal; it must not be bypassed to improve availability. Real Stripe Checkout/webhook rehearsal, verified invoice/subscription/refund-to-membership transitions, private applicant setup and full paid onboarding remain separate work.

No deployment, public code publication, hosted configuration change, email, charge or encoder operation was performed. Rewards was not enabled, registration was not opened, and no new service was added.
