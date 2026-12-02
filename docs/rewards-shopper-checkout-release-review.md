# Shopper payment screen and Stripe Checkout release review

Review date: 2 December 2026 (Europe/Malta).

Baseline: `43b05403018a0279b94e5f7cafb30d0504a8b536` on `codex/rewards-shopper-stripe-20261130`.

## Release scope

The candidate combines the default-off Stripe test Checkout/webhook backend with the shopper test-payment screen, saved-checkout overview and additive database migration. It is for an existing invited shopper with active manual pilot membership and a server-prepared test customer mapping. It is not paid shopper onboarding or a production billing launch.

The reviewed path keeps the configured amount, product, account, customer and return addresses under server control. A browser return does not confirm payment or change membership, savings or the payment ledger. Signed webhook processing records Checkout status; invoice/subscription/refund lifecycle integration remains separate work.

## Resolved finding

**P2: Browser Back could restore a screen stuck on “Opening Stripe…”**

Chrome's back/forward cache preserves the departing React component. Its redirect state disabled both Continue and Refresh indefinitely because returning did not remount it. The isolated browser reproduced this with a real persisted `pageshow` event and loopback navigation, without visiting Stripe.

The component now listens only for persisted page restoration and refreshes the saved overview. This releases the busy state and rechecks the shopper session. It does not retry Checkout, generate another request key or navigate automatically. The effect removes its listener on cleanup. Ordinary page-show events and initial renders make no request.

Three UI regressions cover restore-only reads, StrictMode/listener cleanup, redirect recovery and access denial. Two real Chrome Back scenarios verify one additional GET and no additional payment POST or navigation, including clearing expired access.

## Independent reviews

- Payment processing: reviewed durable intents, idempotency, concurrent attempts, provider bounds, signature verification, callback ordering, receipt replay and terminal-state preservation. No unresolved release blocker identified.
- Access and database: reviewed real shopper and Super Admin authority, exact webhook middleware exception, feature-off gates, response privacy, additive migration, CI routing and rollback. No unresolved release blocker identified.
- Shopper screen: reviewed read-only initial/return behavior, explicit actions, safe navigation, server-owned retry keys, stale-response suppression, mobile layouts and keyboard use. The Back-button finding above was fixed and retested.

## Verification

The final local checks passed. The accompanying `result.json` records `LOCAL_RELEASE_REVIEW_PASSED` and the candidate hashes.

- Node 20.20.2: 313 focused checks passed, including the three new restoration regressions.
- PostgreSQL 16.16: 18 integration checks passed in a new owned loopback database. The complete migration chain applied, a pre-migration shopper remained intact, and the isolated generated client exercised the real database constraints.
- The new PostgreSQL overview test verifies own current/latest intent, another shopper's isolation, rejected injected fields, revoked sessions and no provider calls or business-row mutations.
- Isolated headless Chrome: 15 checks passed at 320, 390 and 1440 pixels in light/dark mode, with keyboard focus checks and actual back/forward-cache restoration. No hosted account, database or Stripe navigation was used.
- Repository text integrity, Prisma validation and the production build passed. Nine built-site checks confirmed the payment routes stay disabled and registration stays closed, with private non-cacheable responses. The owned test server stopped afterward.

The production build retained existing CSS/autoprefixer warnings and expected connection diagnostics from the deliberately unavailable loopback database used during static generation. It completed successfully; actual migration and database behavior were tested separately against the owned PostgreSQL 16 fixture.

Focused checks were rerun for the reviewed changes. This is not a claim that the entire historical test suite or GitHub CI was rerun during this review. A release commit and GitHub CI remain the next stage.

## Migration and rollback

`20261224000000_retail_rewards_stripe_billing_test` adds the customer binding, Checkout attempt and webhook receipt tables. It does not rewrite existing shopper, membership, ledger, organisation or audio rows. Its constraints and triggers preserve tenant ownership and immutable audit history. No hosted migration was applied.

Keep `RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED` and its parent features off during any later code-only release. Rollback retains the additive tables and their audit records while returning to the earlier application code. Do not drop or rewrite history as an application rollback; schema corrections require a reviewed forward migration.

## Remaining work and release decision

This review supports preparing the combined release commit and running CI with billing disabled. It does not authorize deployment or enabling Checkout.

Before a private Stripe Checkout rehearsal, prepare the test account/customer mapping and signed webhook destination, then verify the complete sandbox browser and delivery journey. This review uses synthetic provider responses and local signature tests, not a real Stripe Checkout payment.

Before taking real payments, implement checkout-only admission for invited unpaid shoppers, verified invoice/subscription/refund reconciliation, paid membership transitions, cancellation and failed-renewal behavior, and reviewed replay/alerting. Preserve existing voucher-access membership checks. Ambiguous expired attempts remain `REVIEW_REQUIRED` until a reviewed reconciliation procedure exists.

## Evidence and unchanged systems

Local evidence is under `output/retail-rewards-shopper-checkout-release-review-20261202` in the workspace: `result.json`, `build-input-hashes.json`, `postgres16-integration-result.json`, `checks/`, and `ui-bfcache/browser-results.json` with screenshots. The final result records the candidate source hashes and links the guarded PostgreSQL fixture logs.

No commit, public push, GitHub workflow, hosted migration or deployment was performed. No Stripe account/key was accessed, no real payment was attempted, no paid service was added and no charges were incurred. Rewards and registration settings were not changed; both encoders and other channels were untouched. These are local verification results, not a fresh hosted-health observation.
