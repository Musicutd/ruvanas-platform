# Stripe test payment intake

Local candidate, reviewed 30 November 2026. This is a **test-mode evidence intake adapter**, not live billing, Checkout, a webhook route, or complete payment reconciliation. Initial unit tests used synthetic provider objects. A later, separately authorised rehearsal used an existing Stripe sandbox and verified two simulated payments and two refunds through the [declared-history adapter](rewards-shopper-stripe-history-test.md). Its temporary local credentials were removed, its owned test clock/customer deleted and its test price/product archived. No real money moved; the website and both encoders were untouched.

## What can be tested locally

`createShopperStripeTestAdapter` accepts an internal event ID and a trusted mapping of an existing shopper to one Stripe account, customer, subscription, membership price and product. Optional `invoiceId` is a hint required for refund intake; it must pass the full invoice/payment/charge/refund linkage checks. It is not authority.

The adapter retrieves current Stripe objects with a test-only read client. It checks exact account/customer ownership, invoice subscription and membership price/product, a single paid invoice allocation, the successful automatic card PaymentIntent and its captured, undisputed Charge. Invoice totals, allocation, intent and charge amounts/currencies must agree. Provider metadata, email addresses and request-supplied roles never establish shopper ownership.

The client pins API version `2026-11-18.endive`, permits only `sk_test_`, `rk_test_` or official anonymous-sandbox `rkcs_test_` credentials, and supports fixed GET endpoints on `https://api.stripe.com`. It cannot submit a charge or refund. It does not follow redirects or retry. Responses are bounded to 128 KiB, each request has a five-second timeout, and event-adapter calls have a maximum of 12 reads and a 20-second elapsed budget. Errors redact response bodies, keys and source details. Repository tests and CI inject synthetic responses instead of connecting to Stripe; the separate sandbox harness is not part of CI.

The independent `RUVANAS_RETAIL_REWARDS_STRIPE_TEST_ENABLED` flag defaults off and requires the shopper-payment ledger, shopper and Rewards policies too. This change does not set an environment variable or wire a runtime factory. A future operator must supply credentials securely; no code searches for or persists them.

## Event and refund behavior

Supported triggers are `invoice.payment_succeeded`, `invoice.paid`, and an already-successful `refund.created`. The adapter fetches the Event through the authenticated read API; it does not accept unsigned webhook JSON. Both the event and applicable current resources must be test-mode objects on the pinned event/API version. Connect/context events are rejected.

Canonical payment identity is `payment:<charge ID>`; refund identity is `refund:<refund ID>`. Different event deliveries therefore produce the same evidence. A refund result includes its original payment first, with `originalPaymentExternalEventId` for the importer to resolve to its internal immutable payment ID. This supports duplicate and refund-before-payment delivery without inventing an original internal ID.

Payment time is the matching invoice and invoice-payment `paid_at` value. A refund's creation time is used **only when its immutable `refund.created` snapshot already says succeeded and the retrieved refund still agrees**. A refund that was pending at creation and succeeded later is rejected. `refund.updated` does not provide a sufficiently stable first-success timestamp for this version, so the adapter does not substitute the latest event time. Delayed event delivery is different from delayed financial settlement.

This narrow first adapter also refuses mixed/partial allocations, truncated lists, multiple lines, manual invoices, subscription changes/proration, credits, discounts, tax adjustments, non-card payments, disputes, Connect transfers and mismatched currencies. These are explicit unsupported cases, not silently treated as zero paid. Supporting more commercial arrangements requires additional reviewed mappings and tests.

## Coverage and launch limitations

Every successful result says `coverage: "PARTIAL_EVENT_ONLY"`. It supplies no manifest, digest-based completeness claim or `VERIFIED_COMPLETE` savings proof. Stripe retains retrievable Events for a limited recent period; an event or a signature cannot prove lifetime history. The importer must preserve incomplete evidence as incomplete. It must not reconcile a partial event stream, claim no other refunds exist, or publish paid/net savings merely because this adapter accepted one event.

The separate history adapter now supports bounded enumeration and atomic local reconciliation of a declared, isolated test subscription. Its `TEST_REHEARSAL_COMPLETE` result is not production lifetime coverage. Production full-history reconciliation, delayed refund settlements, disputes/credit-note effects, price migrations, Checkout and tax configuration, durable account mapping and secret management, webhook signature verification plus durable dispatch, and access lifecycle changes remain separate work. Commercial prices and policies are not chosen here. No Rewards access or public registration is enabled.

## Primary reference sources

- [Stripe API version pinning](https://docs.stripe.com/upgrades)
- [Retrieve an Event and the recent-event limit](https://docs.stripe.com/api/events/retrieve)
- [Event API version and mode](https://docs.stripe.com/api/events/object)
- [Invoice and subscription parent](https://docs.stripe.com/api/invoices/object)
- [Invoice line price/product](https://docs.stripe.com/api/invoice-line-item/object)
- [Invoice payment allocation and paid timestamp](https://docs.stripe.com/api/invoice-payment/object)
- [List invoice payments](https://docs.stripe.com/api/invoice-payment/list)
- [Charge state, captured amount and disputes](https://docs.stripe.com/api/charges/object)
- [Refund states and creation timestamp](https://docs.stripe.com/api/refunds/object)

Tests are in `tests/retail-rewards-shopper-stripe-test-adapter.test.mjs`; reusable synthetic provider objects are in `tests/fixtures/rewards-stripe-test-fixture.mjs`. They prove parsing and failure boundaries against fixtures, not connectivity or real Stripe account acceptance.

## Local importer and saved-history connection

`createShopperStripeImportService` connects the adapter to the existing immutable ledger. It accepts an event ID, a pre-existing billing-binding ID, and an optional invoice hint. A trusted server configuration maps that binding to the exact shopper, Stripe account, customer, subscription, price and product. The saved binding must match; the importer cannot create shoppers, assign customers by email, change a binding or accept a caller-supplied payment amount. The source is `STRIPE_TEST` and its account reference is `<Stripe account ID>:<customer ID>` so identically named customers from different Stripe accounts cannot collide.

Every import requires the real established Super Admin session. `createShopperPaymentAccess` provides read-only session resolvers and locks the actual authority rows inside ledger transactions. It rechecks role, session, private access, membership, expiry and feature policy. The outer importer pins the actor across provider reads and every append, including the independent Stripe flag. It never constructs an operator identity from a webhook. No token, key, card detail or raw provider response is persisted by this integration.

Payment and refund inserts are separate immutable, idempotent transactions. If the second insert fails, the first may already exist. The returned `recordedEvents` makes that explicit; retrying the same verified event reuses the original payment and safely retries the refund. A successful import remains partial and does not create a reconciliation, activate membership or execute a financial transaction.

`createShopperPaymentSavingsService` is an optional local bridge, also gated off. It reads the current ledger version and latest eligible reconciliation, requires an independent trusted local coverage reader to confirm that exact source/account/count/digest/cutoff, and reads coupon receipts at the same cutoff in one Serializable transaction. Missing, partial or invalid coverage leaves paid/net totals unavailable. It never turns a missing payment history into zero, extends an old cutoff to now, or accepts coverage from HTTP JSON. Stripe event intake intentionally cannot satisfy complete-history coverage.

The existing website savings factory remains unchanged and coupon-only. No runtime route imports these new factories. The declared sandbox rehearsal passed, including replay and local savings totals, but a production completeness design and its verification are still required before the production savings factory is wired. Any historical snapshot must be presented as **through its saved cutoff**, not as a current account balance.

The owned local PostgreSQL 16 suite exercises real persisted operator/shopper sessions, Stripe-shaped refund-first input through the actual adapter/importer/ledger, duplicate replay, missing completeness, exact-cutoff savings, partial/full refunds, concurrent revocation, and concurrent refund/read serialization. Synthetic complete coverage is injected only by that disposable test fixture. Evidence is recorded outside the repository in `output/retail-rewards-shopper-stripe-local-20261129`.

No new schema migration is needed for this local step. The previously deployed `971fe45` remains the website release. Rollback or removal of this candidate must retain all existing ledger and audit history. No source publication or deployment is authorised by this local build.
