# Stripe shopper membership lifecycle — local test mode

## Scope and disabled state

This candidate adds payment-backed shopper access for the existing private, invited Stripe test Checkout path. The independently default-off `RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED` policy also requires Rewards, shopper, shopper authentication, payment-ledger and Stripe billing test policies. Disabled policy rejects before membership database or provider work. Manual pilot memberships retain their existing rules and do not depend on this new flag.

The implementation is local only. It does not configure Stripe, enable a hosted flag, open registration, create a paid service, change either encoder, collect real money or issue refunds. Test prices and amounts in fixtures are synthetic, not a commercial pricing decision. Existing manually approved memberships are never converted, deleted or adopted as paid memberships.

## Verified activation and renewal

An initial grant needs an active prepared shopper, accepted invitation and credential provenance, the exact operator-prepared Stripe test account/customer binding and a saved COMPLETE Checkout with its immutable subscription and configured plan. The shopper must have no existing membership. A parent-row lock and fresh committed absence check protect against a concurrent manual-membership insertion.

The signed webhook is only a request to refresh evidence. Browser redirects, Checkout `payment_status`, event arrival order, customer email and metadata cannot authorize member access. For payment-backed grants, the provider independently retrieves the configured test account, customer, exact subscription, price, current subscription-item billing period, latest invoice, invoice payment allocation, successful automatic card PaymentIntent and captured charge. It rejects live objects, foreign identities, unsupported prices, credit-funded/out-of-band payments, discounts, taxes, prorations, refunds and disputes. Current material records are reread to detect observed changes during retrieval. HTTP is GET-only to the fixed Stripe endpoint, with TLS verification, no redirects and bounded time, bytes and calls.

The provider returns a process-local, short-lived capability. JSON or a copied object cannot recreate it. The service revalidates it before writes and before commit. This is bounded current evidence, not an atomic lock on Stripe or a proof of lifetime payment history.

Verified initial payment creates a `STRIPE_TEST` membership only for its paid interval. Renewal extends the saved paid-through date only to the end of another verified current paid invoice. A subscription update alone cannot extend access. The saved Checkout price determines which interval to verify on each [subscription event](https://docs.stripe.com/billing/subscriptions/webhooks). A yearly grant requires a one-year recurring price and a paid period of 365 or 366 days. Monthly periods retain their 35-day upper bound. An interval mismatch blocks the grant. After an unpaid gap, the current access interval starts at the new paid period; no retroactive access is inferred.

## Cancellation and failed payment

- Period-end cancellation retains access until the earlier of the verified paid-through date and scheduled cancellation. Stripe's `canceled_at` request timestamp is not treated as the end of paid access.
- An immediate canceled subscription ends access when observed, capped by its verified `ended_at`. Expiry and status are enforced on subsequent access checks, including already-issued checkout codes.
- A failed renewal does not extend access. Existing paid time is preserved for `past_due`; access expires at its saved boundary even without another webhook.
- `unpaid`, `paused`, `incomplete` and trial states grant no new access. A later verified active paid period may restore resumable access. Permanently canceled/incomplete-expired subscriptions cannot be resurrected by old invoices.
- Operator revocation is never cleared by a provider payment. The feature kill switch closes Stripe-test member access while preserving manual pilot access.

A verified cancellation or stop is independent of payment eligibility. Exact account/subscription/customer identity, test mode and current status/dates remain mandatory. When grant eligibility is unavailable, the provider may issue explicit `restrictionOnly` evidence with no paid invoice. This can only shorten an existing interval or stop access; it cannot activate, renew, resume a disabled member or restore a previously shorter expiry. Customer credits or changed payment terms therefore cannot prevent a valid stop. Transport, identity, clock and policy failures are never relabelled as restriction evidence.

This implements handling of Stripe cancellation state. It does not add a shopper cancellation button or send a cancellation command to Stripe. Customer-facing subscription management, resubscription after a terminal cancellation, live billing, grace-period choices and refund/dispute-to-membership policy remain separate work. Refund evidence is rejected for new grants; this release does not claim to implement a complete financial refund lifecycle.

## Durable webhook and transaction boundary

The existing signed webhook endpoint accepts supported invoice and subscription snapshots with exact object/customer identities. The existing inbox preserves raw-body digest and minimal envelope, without raw customer/card data. With the new lifecycle gate enabled, those receipts dispatch to the membership service; Checkout events retain their existing state-only handling. When the lifecycle gate is disabled or malformed, a known lifecycle receipt stays `PENDING` and processing returns `FEATURE_DISABLED` without provider or membership work. The endpoint returns a retryable failure, so re-enabling the gate can reconcile the same receipt using fresh provider evidence instead of losing a cancellation or renewal. Unrelated unsupported events still become `IGNORED`. No automatic background replay or paid queue is added.

An invoice that arrives before the bound Checkout is complete stays pending and receives a retryable failure. After a signed Checkout completion has saved the provider-verified COMPLETE state, the billing service also processes up to three oldest pending lifecycle receipts for that exact account/customer and intent. Subscription receipts must name the saved subscription. Same-customer invoice receipts are refresh hints only: their invoice IDs never authorize payment or access. The lifecycle service still independently verifies the exact saved subscription and its current paid invoice.

This catch-up is synchronous and bounded. Duplicate completed Checkout deliveries can resume the backlog without creating another Checkout or rewriting a receipt. Each sibling must be durably processed for the same attempt; failures, a closed lifecycle gate with known pending work, or remaining backlog return a retryable failure. A Checkout with no lifecycle backlog retains its state-only behavior. A signed completion snapshot whose current provider state is still OPEN or EXPIRED cannot trigger membership catch-up. No background queue, new service, automatic flag enablement or migration is introduced.

Unknown customers or unrelated subscriptions cannot be adopted. Provider reads take place outside database transactions. A saved state version is compared under locks, so concurrent observations cannot overwrite a newer cancellation or renewal. State-version and database serialization conflicts get at most three attempts, each reloading stored scope and fetching a fresh provider capability. Transaction retries never reuse an old proof. Other authority, configuration, transport or payment-proof failures are not retried internally. Exhausted retries leave the same signed receipt pending for redelivery. Duplicate processed events do not renew twice.

Lifecycle processing checks its 30-second wall-clock budget and the catch-up caller's shared budget before provider work, when validating evidence, and inside the transaction before commit. Expiry rolls back uncommitted membership, state, decision and receipt changes. A provider request already in progress may finish after the deadline, but its late result cannot commit access. Earlier siblings already committed remain durable and idempotent on redelivery.

The transaction writes the membership projection, increments its Stripe state version, appends the immutable decision and finishes the exact webhook receipt together. Failure, authority loss, malformed evidence or policy/configuration changes roll all of these back. No payment-ledger write or savings total is inferred from a membership grant.

### 6 December pending-invoice investigation

The saved private rehearsal showed an invoice receipt arriving before Checkout completion and a separate subscription event activating membership. That establishes ordering, but the saved receipt has no per-attempt error history, so it does not prove which production attempt failed. Local regression tests against the previous services reproduce both the missing post-Checkout catch-up and stale-proof concurrency behavior. PostgreSQL tests cover early invoice pickup, concurrent initial activation, duplicate delivery, serialization rollback/exhaustion, cancellation, gate closure and expiry after transaction writes. Synthetic tests exercise the real signed-receipt verifier and provider proof modules without Stripe credentials.

This is a local fix only. The hosted pending receipt is preserved and has not been replayed or marked processed. A later authorized release and controlled recovery verification remain necessary; Rewards and the webhook stay disabled until separately authorized. Stripe documents that deliveries can be reordered and retried: [webhook delivery behavior](https://docs.stripe.com/webhooks#event-ordering).

## Additive schema and rollback

Migration `20261225000000_retail_rewards_stripe_membership_test` adds `RewardShopperStripeMembership` and `RewardShopperStripeMembershipEvent`, plus scoped keys and guards. Existing manual data is preserved. The new state is tied to the same shopper, binding, Checkout subscription and membership. Deferred constraints require complete provenance and the corresponding processed webhook/decision before a grant can commit. Audit rows cannot be edited or deleted; paid-through history cannot shrink, and terminal state cannot regress.

Before restoring earlier application code, set the existing `RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED` gate off, or keep its parent Rewards gate off, and also leave the new membership gate off. Keep the existing gate closed throughout rollback. Earlier code such as `95a92c8` does not understand the membership gate: if billing is left open, it records invoice/subscription events as `IGNORED` with no scoped object/customer identifiers. On roll-forward, replay of those receipts can conflict or be skipped, so a missed cancellation must not be treated as evidence that paid access is still current.

Retain the additive tables, inbox, immutable decisions and all history. Do not convert paid records to manual, delete receipts, rewrite ignored events or reset use/payment history. Before reopening membership access, require a separately reviewed recovery reconciliation of affected subscriptions using fresh provider evidence, or a verified fresh provider-triggered reconciliation; deployment success or replay acknowledgement alone is insufficient. This candidate provides no automatic background replay or closed-access recovery procedure. If current state cannot be verified without reopening access, keep access closed until that recovery step is implemented and tested. The preceding Checkout migration remains a prerequisite. No hosted migration or rollback is performed here.

## Local verification and remaining acceptance

Tests use Node 20, a newly owned loopback PostgreSQL 16 cluster, a separately generated Prisma client and synthetic Stripe HTTP responses. The process environment keeps all Rewards flags false; isolated test objects exercise enabled branches. Provider, authority, transaction, schema, cancellation, repeated delivery and negative-path checks are recorded in `output/retail-rewards-shopper-membership-local-20261202` in the shared workspace. The owned database is stopped afterward.

Before public paid onboarding, remaining work includes real Stripe sandbox Checkout/webhook delivery, subscription management UI, public/private applicant preparation, the verified payment-ledger and savings connection, live-mode/payment commercial decisions and deployment/operational review. This candidate alone does not establish those outcomes.

Primary Stripe behavior references checked 2 December 2026:

- [Subscription webhooks](https://docs.stripe.com/billing/subscriptions/webhooks)
- [Cancellation and end-of-period behavior](https://docs.stripe.com/billing/subscriptions/cancel)
- [Subscription-item billing periods](https://docs.stripe.com/changelog/basil/2025-03-31/deprecate-subscription-current-period-start-and-end)

The application pins its existing Stripe test API version; synthetic tests exercise that exact response contract. No Stripe account or API credential was used for this local task.
