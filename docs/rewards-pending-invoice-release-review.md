# Pending Stripe invoice webhook release review

Review date: 6 December 2026 (Europe/Malta).

Base commit: `09e377f50780049cb13e4f3ec8810af678a8cf04`.

Decision: local release review passed; ready to prepare the release commit and run GitHub CI. This does not establish hosted recovery acceptance or authorize deployment.

## Candidate scope

This code-only candidate handles early invoice delivery and concurrent membership updates in the existing default-off Stripe sandbox integration. A completed signed Checkout receipt can pick up up to three saved pending lifecycle receipts for the same configured account/customer and intent. State or serialization conflicts reload stored scope and fetch fresh provider evidence, with at most three attempts and a shared processing deadline.

The change preserves signed receipt verification, exact subscription/payment proof, terminal cancellation, manual membership isolation and immutable audit history. An invoice event remains a refresh hint; its payload cannot grant membership or create payment/savings history. An expired deadline inside a transaction rolls back its writes. A provider request already running may finish after the deadline, but its result cannot commit access.

There is no new migration, queue, service, package dependency, environment setting, registration route or encoder change. Deployment with the existing closed settings would not replay the hosted pending invoice or activate Rewards.

## Review and validation

Two independent read-only reviews examined the actual service diff, database constraints, authority boundaries, test evidence and recovery requirements. No unresolved code or security release blocker was identified.

All five implementation/test/documentation files exactly match the saved tested source manifest. Both runtime services and the membership database test also match the source hashes recorded by the final database run. The original baseline service copies match the `09e377f` Git blobs. Runtime source changes preceded the successful build.

Verified existing results for this unchanged candidate:

- 190 Stripe unit checks passed, with no failures or skips.
- 56 PostgreSQL integration checks passed under Node 20.20.2 and PostgreSQL 16.16, with no failures or skips.
- The baseline run reproduced six failing regression subtests against the old service implementations.
- Static integrity checked 2,285 files; Prisma validation and the production build passed. The build generated 100 static pages.
- Existing CSS warnings and diagnostics from the deliberately unavailable loopback build database did not fail the build. Database behavior was tested separately in the owned PostgreSQL fixture.
- The local PostgreSQL fixture was stopped. No hosted database or Stripe account was contacted for these checks.

Nine disabled-route checks passed on the built website using an owned loopback server and synthetic configuration. Checkout, overview/status, webhook, subscription pages and registration remained blocked with the expected 403/404 status and private no-store/noindex headers. The server was stopped afterward. Static integrity was checked again after adding this review document: 2,286 files passed.

The initial smoke run hit its 10-second timeout. A bounded diagnostic observed a local startup event-loop stall before request arrival. The final uninstrumented run retained all nine status/privacy assertions with a 30-second per-request allowance: the first POST returned 403 after 10,294 ms, and the remaining eight requests completed in 7–16 ms. No application code was changed for this test issue. This records a local cold-start latency limitation; it is not hosted performance evidence or a demonstrated invoice-code regression.

These built-route results are recorded separately from the prior unit/database/build results. The 246 earlier checks were verified against the unchanged source rather than rerun unnecessarily. GitHub CI has not been run for this candidate.

## Future release and rollback

The next stage is preparing the release commit and running Node 20/PostgreSQL 16 GitHub CI. The existing CI workflow already includes the unit tests and the billing, admission and membership database suites. Publishing the source or deploying the website is a separate action from this local review.

A future authorized release must keep Rewards, shopper billing/membership access and the Stripe destination disabled, with registration closed. Deploy only the reviewed website commit; do not rebuild an unrelated configured branch, restart either encoder, add services or alter plans. This candidate needs no database migration.

For application rollback, retain the current schema, signed inbox, membership state and immutable decision history. Keep all access and delivery gates closed before returning the website to the previously verified commit. Do not delete the pending receipt, edit processed state by hand, rewind versions, reset the customer/attempt or convert paid membership to manual access.

## Separate hosted recovery acceptance

The hosted invoice remains pending according to the saved rehearsal evidence. Its first receipt preceded Checkout completion, but no per-attempt error history was captured; the exact hosted failing attempt is not proven. Local reproduction and code review do not replace a hosted acceptance check.

Any recovery needs a new, explicit private-window authorization. Before that window, verify the deployed commit and exact saved sandbox account, customer, Checkout, subscription and receipt from the private handoff. Obtain fresh provider evidence that the subscription remains canceled and confirm its membership is disabled. Compare expiry/revocation, immutable history and unrelated memberships with the saved baseline. Check that the bounded catch-up query contains only the intended test records; stop on unexpected scope.

To exercise catch-up, request one fresh signed delivery of the existing Checkout completion, if Stripe still permits that delivery. Do not create another Checkout, fabricate a signed payload or directly edit receipt state. Expected evidence is the original pending invoice becoming processed for the same attempt, with one `TERMINAL_IGNORED` decision from fresh canceled-subscription evidence. Membership must remain disabled and retain its previous expiry and revocation. No new payment, refund or savings entry should be fabricated.

One duplicate delivery must produce no additional decision or state/membership version change. A successful HTTP acknowledgement alone is insufficient: inspect the durable receipt and audit projection. If processing fails, preserve the pending receipt and close the window; do not extend time or weaken guards to obtain a pass.

Close Rewards and the webhook before the authorized deadline, then verify closed runtime settings and registration, unchanged unrelated memberships and untouched encoders. No permission to open this window, contact Stripe or change hosted settings is granted by this review.

## Evidence

Implementation evidence: `output/retail-rewards-invoice-webhook-local-20261206` in the shared workspace. Release-review evidence: `output/retail-rewards-invoice-webhook-release-review-20261206`.

No commit, push, GitHub workflow, hosted migration or deployment was performed during this review. No paid service or charge was authorized. The US$15.75/month constraint remains unchanged. These are local results and saved hosted observations, not a fresh hosted-health check.
