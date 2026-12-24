# Stripe Checkout and webhook sandbox integration

## Scope and default state

This is a local, test-mode integration for an already invited, authenticated shopper. Existing manual pilot members keep their current access. The separately gated [unpaid Checkout admission](rewards-shopper-checkout-admission.md) also permits explicitly prepared shoppers with no membership to reach only the payment screen. It adds server-owned customer mappings, durable Checkout attempts, a verified webhook inbox and a gated shopper test-payment screen. Checkout commands do not activate a membership; supported invoice/subscription receipts can now dispatch to the separately gated [membership lifecycle](rewards-shopper-stripe-membership-test.md). Neither path writes payment/refund ledger entries, calculates verified lifetime savings, opens registration or changes any encoder. There is no public customer-creation, binding or subscription-management endpoint.

`RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED` defaults off. It also requires the existing Rewards, shopper and payment-ledger policy to be enabled. Missing or malformed configuration fails closed. With the flag off, the routes reject before database or provider work. Local test objects exercise enabled branches; the production configuration is not changed.

The existing Stripe event-import and history-reconciliation adapters remain separate. A Checkout status of `COMPLETE`, including `paymentStatus: "paid"`, is **not** a reconciled invoice, proof of lifetime payment history or authority to grant access. The status DTO explicitly reports `membershipChanged: false`.

## Internal setup and API

The server stores the test account, shopper product and monthly price. These settings support the existing monthly option on their own.

- `RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID`
- `RUVANAS_REWARDS_STRIPE_TEST_PRODUCT_ID`
- `RUVANAS_REWARDS_STRIPE_TEST_PRICE_ID`
- `RUVANAS_REWARDS_STRIPE_TEST_CURRENCY`: `EUR`, `USD` or `GBP`
- `RUVANAS_REWARDS_STRIPE_TEST_UNIT_AMOUNT_MINOR`: positive integer in minor units
- `RUVANAS_REWARDS_STRIPE_TEST_SECRET_KEY`: test-mode key only
- `RUVANAS_REWARDS_STRIPE_TEST_WEBHOOK_SECRET`: endpoint-specific signing secret
- `APP_BASE_URL`: the exact application origin, matching `RUVANAS_PUBLIC_URL` when present

### Optional yearly shopper membership

To offer both durations, use EUR and supply both `RUVANAS_REWARDS_STRIPE_TEST_YEARLY_PRICE_ID` and `RUVANAS_REWARDS_STRIPE_TEST_YEARLY_UNIT_AMOUNT_MINOR`. The amount is the full yearly charge in cents. The yearly price must have its own ID under the same test account and product. Each [Stripe recurring price](https://docs.stripe.com/api/prices/object) must have one matching interval, either month or year. Missing one yearly setting, reusing the monthly ID, an invalid amount or a non-EUR dual configuration disables billing. Omitting both yearly settings preserves the monthly-only setup. Test fixture amounts do not set launch prices.

Only shoppers choose a paid plan. Shops can participate for free without a Retail Radio subscription. This change uses the price ID, product, amount and currency already saved on each attempt and requires no schema migration. Keep both prices configured while existing attempts or memberships depend on them. A missing or mismatched price prevents reuse. There is no automatic conversion, active plan switching or second concurrent subscription.

The overview returns the saved plan or the monthly default in `plan`. With yearly billing configured it also returns both choices in `plans` and an opaque `catalogVersion`. Send that version unchanged with the chosen `interval` of `month` or `year`. The server compares the version with its current configuration before contacting Stripe or saving a new checkout. A stale selection needs a fresh review. The version conveys no authority to set prices. With just one monthly price the original request containing only a request key remains valid. A retry must match the saved interval.

After a confirmed expiry or a verified no-session closure, the shopper can start again. If the closed attempt used a retired price, the overview displays the current options without offering to reuse the attempt. Its history stays intact. A missing price on an open, completed or unresolved attempt still blocks a new checkout.

### Rollback and price changes

Keep the feature switches off for a code-only rollout. Before any hosted rehearsal, verify both sandbox prices and confirm the monthly amount, including any previously zero-padded minor units. Keep the current configuration while a membership, retry, invoice or reconciliation depends on it. If an issue occurs, suspend billing and review pending events and memberships before removing the yearly settings or reverting to a monthly-only build. A monthly-only build cannot process yearly records. Preserve the records and their price IDs. No database rollback is required.

Do not put real secrets in tests, source, command output or evidence. No settings or Stripe destination were configured as part of this local change. Only HTTPS origins are accepted, except loopback `http://127.0.0.1` outside production. The fixed return paths are `/rewards/subscription?billing=return` and `/rewards/subscription?billing=cancel`; neither query changes payment or access state.

`createShopperStripeBillingService(...).bindCustomer({shopperId, customerId})` requires a real, revalidated SUPER_ADMIN session. It verifies the configured Stripe account and test customer before saving an immutable, unique mapping. Repeating the identical mapping is safe; another customer, account or shopper cannot replace it. This internal setup service is intentionally not exposed through a browser route.

| Route | Request | Authority and result |
| --- | --- | --- |
| `GET /api/rewards/billing/stripe/overview` | No body or query | Current shopper session; returns the available test prices and the shopper’s own saved attempt/retry key, with no Stripe call or mutation. |
| `POST /api/rewards/billing/stripe/checkout` | JSON `{ "requestKey": "<UUID>", "interval": "year", "catalogVersion": "<version from overview>" }` for a yearly selection | Requires the current shopper session and same origin. Returns the attempt and, while open, a validated Stripe-hosted test Checkout URL. |
| `GET /api/rewards/billing/stripe/status?attemptId=<id>` | Exact saved attempt ID | Current shopper session and ownership; reads saved status without contacting Stripe or granting access. |
| `POST /api/rewards/billing/stripe/webhook` | Unchanged JSON bytes and `Stripe-Signature` | Endpoint signature; no shopper or business cookie is used as authority. Returns success only after durable processing or an explicit ignored result. |

The shopper cannot submit a price, amount, customer ID, subscription ID, return URL or another shopper's identity. Extra fields, query parameters and server-action headers are rejected. Responses are private, non-cacheable and excluded from indexing. Requests are rate limited and body reads are bounded in size and time.

## Shopper screen and safe returns

The separately gated `/rewards/subscription` page is linked as **Subscription test** from the existing shopper Account area only when the effective billing policy is enabled. Both page and overview API fail closed before authentication/database work when disabled. Its server loader uses the same real shopper authority and throttles as the API. Unprepared shoppers see a generic unavailable message; no customer ID, provider session, API key or another shopper's plan is exposed.

The dark/light, responsive page displays the selected test amount, billing period and last saved Checkout status. Its initial render, query-string handling and manual **Refresh status** action never create a Checkout session. A return or cancellation notice is informational only. Completed and review-required attempts offer no further payment action. No subscription fees or savings are inferred from this screen.

The read-only overview selects the exact shopper binding, prefers its outstanding attempt and otherwise returns its latest expired attempt. A saved request key is returned only to that same authenticated shopper; it is an idempotency identifier, not an access credential. Authority is rechecked inside the read transaction. No Stripe request, expiry mutation, membership grant or ledger write occurs during this read.

An explicit checkout click first refreshes the saved overview. A changed price, different attempt or newly expired session is shown for review before another click. Current OPEN/CREATING attempts reuse their saved request key. An already known expired session can start a new intent only through the explicit new-checkout action. Double clicks are serialized. A lost reply can recover the same saved attempt after a page reload or read-only refresh; no Checkout URL, identity or retry key is persisted in browser storage.

Only a current OPEN reply may redirect, after validating its expiry and exact HTTPS `checkout.stripe.com/c/pay/cs_test_…` URL. The client sends the request key and, for two prices, the selected interval and catalog version. The server supplies the amount and return URL. Response projections are strict, bounded and redacted. Timeout, disposal or a newer read invalidates late replies even when the transport ignores cancellation. Access denial clears private projections and prevents further actions until a new authorized screen is mounted. A failed navigation leaves a recoverable non-busy screen.

When Browser Back restores the page from the back/forward cache, a persisted `pageshow` event triggers one read-only overview refresh. This clears a restored redirect state and rechecks access without automatically retrying Checkout. Ordinary page-show events send no request, and effect cleanup removes the restore listener.

`scripts/build-shopper-checkout-preview.mjs` and `scripts/check-shopper-checkout-browser.mjs` exercise the real component/controller against an isolated synthetic transport. The preview binds only loopback, uses no account sessions or payments, records navigation rather than visiting Stripe and aborts non-loopback browser requests. Browser checks cover mobile/desktop layouts, both themes, keyboard focus, read-only returns, saved-key recovery, completion and access denial. These are local UI tests, not evidence of a real Stripe Checkout payment.

## Checkout and retry behaviour

The pinned `2026-11-18.endive` API requires `allowed_payment_method_types[0]=card` when creating a session. The removed create parameter `payment_method_types` returns HTTP 400. The response still uses `payment_method_types`; the provider continues requiring exactly one returned method, `card`, before exposing a Checkout URL. See [Stripe's Endive migration](https://docs.stripe.com/changelog/endive/2026-09-30/remove-payment-method-types-checkout-sessions).

A parameter migration must not rotate a saved attempt's idempotency key or silently retry an old ambiguous intent with changed parameters. An existing failed/expired `CREATING` attempt remains subject to review and duplicate-prevention rules. Reconcile its provider outcome separately before a newly approved rehearsal; a local provider fix alone does not clear a saved attempt or authorize another subscription.

The service saves the exact immutable intent before making a provider write. Its Stripe idempotency key comes from that saved attempt, not a new random value for each retry. A lost provider reply leaves the attempt available for a retry using the same request key, price and expiry. Provider calls are outside retried database transactions. Authority is rechecked before provider work and within locked serializable database writes.

Only one creating, open, complete or review-required attempt is allowed for each customer mapping. Concurrent different request keys cannot create parallel local intentions. A completed attempt blocks a new subscription until a future, explicit subscription lifecycle design handles replacement. A known expired session permits a later new attempt. A creating attempt whose outcome remains unknown past its one-hour expiry becomes `REVIEW_REQUIRED`; it does not silently roll over to a fresh subscription or idempotency key. The separately authorized [closed-state no-session reconciliation](rewards-checkout-no-session-reconciliation.md) may close only a verified no-history case as `CLOSED_NO_SESSION`, preserving the old intent and an immutable operator disposition. Every other uncertain outcome remains blocked; history is never deleted or rewritten to fabricate a session.

The provider verifies the exact test account/customer and configured price/product. It supports one fixed, licensed monthly or yearly recurring card subscription without trials, promotions, tax, adaptive pricing, prorations or additional lines. Existing non-terminal subscriptions and incomplete subscription listings block a new checkout. Calls are restricted to `https://api.stripe.com`, pin API version `2026-11-18.endive`, do not follow redirects, and enforce response, time and request-count bounds. Provider errors are redacted.

Hosted sandbox redirects use one shared validator in the provider, HTTP projection and browser. It accepts only HTTPS `checkout.stripe.com` URLs with `/c/pay/cs_test_…` or `/g/pay/cs_test_…` paths, no credentials, non-default port or query string, and at most 8192 characters. The provider also binds the path to the exact verified session ID. Stripe's signed fragment is retained unchanged. A sandbox response observed in December 2026 used `/g/pay/`; requiring `/c/pay/` alone rejected the response after the session had been created and its line items read. Regression tests cover this path at all three boundaries and retain the existing host, ownership, price and payment checks.

A URL-validation correction does not itself reconcile an existing ambiguous intent. Preserve both the original no-session disposition and any later attempt with real expired provider history. Do not delete the attempt, rotate its request key, pretend it has no provider history, or automatically start another checkout. A known expired session requires a separately reviewed supported recovery operation before a new rehearsal.

## Webhook receipt and current-state processing

The verifier checks HMAC-SHA256 against the unchanged bounded body using constant-time signature comparison and a five-minute timestamp tolerance. It rejects live-mode, Connect/context, unsupported API versions, malformed identities and forged proofs. A successful verification produces a short-lived, in-process capability; a plain object cannot substitute for it.

Four sandbox event types update Checkout status:

- `checkout.session.completed`
- `checkout.session.expired`
- `checkout.session.async_payment_succeeded`
- `checkout.session.async_payment_failed`

Recognized invoice and subscription events are reserved for the separately gated [membership lifecycle](rewards-shopper-stripe-membership-test.md). They remain `PENDING` with a retryable failure while that gate is disabled; enabling it permits fresh reconciliation of the same receipt. Other valid unsupported events are recorded as `IGNORED`; they do not import money or alter membership. The inbox retains minimal identifiers, a digest, observation times and processing outcome, rather than raw provider bodies or payment credentials. Event identity is unique within the configured account. Duplicate delivery of the same immutable content reuses its receipt; conflicting content under the same event ID is refused. Mutable delivery counters are excluded from the canonical digest.

Processing locates the exact saved session first. If the callback arrived before the creation reply, it can match the one pending attempt using the provider's validated attempt reference. It retrieves current provider state rather than treating event arrival order as authoritative. A delayed expiry for an old session cannot select a newer attempt. Database constraints and service rules prevent terminal-state regression and replacement of session or subscription identifiers.

The event receipt commits before processing. Provider failure leaves it pending and returns a non-success response so Stripe can retry. There is no background worker or new paid queue. A retry or explicitly scoped internal replay can resume pending processing; the endpoint never acknowledges an unprocessed supported event merely because its receipt exists. A feature-off response and an ignored, unmapped event are not payment failures.

Only the exact enabled webhook POST bypasses private-preview browser-cookie and Origin requirements. Canonical host checks, signature verification and feature policy remain in force. Adjacent routes, other verbs and server actions gain no exemption.

## Additive database change and rollback

Migration `20261224000000_retail_rewards_stripe_billing_test` adds three tables:

1. `RewardShopperStripeCustomerBinding`: immutable shopper/account/customer mapping and creating administrator.
2. `RewardShopperStripeCheckoutAttempt`: immutable intent with constrained, versioned status updates.
3. `RewardShopperStripeWebhookEvent`: immutable receipt envelope with a single terminal processing outcome.

Foreign keys, uniqueness, a partial active-attempt index and triggers enforce scope, money/identity shape and audit preservation. Delete/truncate operations are blocked. Existing shopper, membership, ledger, reconciliation, radio and organisation rows are not rewritten. The local migration check preserves a seeded pre-migration shopper and applies the complete migration chain on PostgreSQL 16.

Rollback means turning the existing billing feature off before returning to earlier application code, and keeping it off throughout rollback while retaining the additive tables and recorded history. If Stripe-test memberships have been activated, also follow the [membership recovery requirements](rewards-shopper-stripe-membership-test.md#additive-schema-and-rollback): older code does not understand the new membership gate, and paid access must not reopen from stale state. Do not drop these tables or remove audit guards to recover from an application failure. A later correction must use a reviewed forward migration. No hosted database migration was run for this task.

## Verification and remaining work

Unit and HTTP checks use synthetic provider replies and real signature verification. The owned loopback PostgreSQL 16 suite checks immutable history, tenant constraints, concurrent intents, lost replies, early callbacks, duplicate events, cross-shopper access and persisted session revocation. Test-target guards reject unowned databases before connecting. The existing CI database job runs this suite only with its explicit disposable-database marker; no Stripe credentials or external Stripe calls are needed.

This does not claim a browser Checkout rehearsal against Stripe's sandbox. That still needs a separately approved test configuration, a prepared customer mapping and a signed destination pinned to the supported API version. Do not enable this on the live site as part of a code-only deployment.

Before a paid shopper launch, finish private unpaid-applicant preparation and its sandbox rehearsal; connect verified invoice/subscription/refund lifecycle evidence to the audited ledger and membership rules; handle cancellations, failed renewals, duplicates across billing cycles and reconciliation after missed deliveries; add a reviewed replay/alerting process; and run the complete sandbox journey. A successful return URL or Checkout event must never replace these checks.

The local admission path distinguishes permission to enter Checkout from permission to browse, claim or redeem rewards. Existing active-membership guards remain unchanged. Customer provisioning remains server-owned; verified subscription/invoice evidence must establish paid access atomically and idempotently in a future change. No such entitlement transition is implemented by this local change.

## Primary references checked 30 November 2026

- [Create a Checkout Session](https://docs.stripe.com/api/checkout/sessions/create) and [Checkout Session object](https://docs.stripe.com/api/checkout/sessions/object): server-controlled subscription setup and current session state.
- [Stripe webhooks](https://docs.stripe.com/webhooks): raw-body signature verification, retries, duplicate delivery and unordered events.
- [Subscription webhooks](https://docs.stripe.com/billing/subscriptions/webhooks): invoice and subscription lifecycle handling required before granting paid access.
