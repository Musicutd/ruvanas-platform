# Local Stripe history rehearsal

This module is not connected to a route, webhook, runtime or encoder. It does not create Checkout sessions, write to Stripe, enable Rewards, or change registration. `RUVANAS_RETAIL_REWARDS_STRIPE_HISTORY_TEST_ENABLED` is independently off unless explicitly set to `true`, and all parent shopper/payment/Stripe-test flags must also be enabled in the isolated test process.

## Two different results

`AUDITED_UNRECONCILED` means all supported resource pages were read for the exact configured customer and subscription. It does **not** establish complete shopper lifetime history, nor an atomic provider snapshot. There is no reconciliation capability in this result. A current successful refund without authenticated original successful-transition evidence remains unproven; no settlement timestamp is inferred from its creation or balance transaction alone.

`TEST_REHEARSAL_COMPLETE` is restricted to a finite, declared fixture owned by the local test harness. It requires an exact account/customer/subscription/price/product binding, a ready and unchanged test clock, declared invoice/charge/refund identities, and a trusted synchronous write-exclusion lease. It proves coverage only for that declared test subscription. It must never enable production `VERIFIED_COMPLETE` savings or claims about a real shopper's lifetime fees.

Stripe test clocks freeze simulated billing time, not arbitrary API/refund writes. Two identical resource scans are a drift detector, not transaction isolation. The harness must stop **all** its fixture writes, keep its lease generation unchanged while the audit and local database transaction run, then increment the generation before resuming writes. Do not accept this lease callback or fixture inventory from an HTTP request.

## Internal interface

`createShopperStripeHistoryAdapter({env, readClient, clock, rehearsal}).auditHistory({binding, through})`

The optional trusted `rehearsal` contains:

```js
{
  fixtureId: "owned-local-fixture",
  testClockId: "clock_...",
  frozenTime: 1795824000,
  inventory: {
    invoiceIds: ["in_..."],
    chargeIds: ["ch_..."],
    refunds: [{refundId: "re_...", creationEventId: "evt_..."}]
  },
  readLease: () => ({fixtureId: "owned-local-fixture", generation: "1", writesStopped: true})
}
```

`through` is inclusive and cannot be in the future. It may exceed the frozen clock because refunds can use actual provider time. `historyStartsAt` must precede the customer's and subscription's creation, and no arbitrary recent-history filter is applied. A separate customer subscription, unrelated charge, unaccounted invoice/refund, credit, dispute, manual payment or ambiguous allocation fails closed.

The adapter reads all customer subscriptions with `status=all`, all customer invoices, all customer charges, each invoice's payment allocations and each charge's refunds until `has_more=false`. Customer-scoped invoice listing includes test-clock invoices that list-all requests can omit. Each supported invoice must contain a single non-prorated recurring membership line, one exact payment allocation and a settled captured card charge. Refunds need a retrieved immutable `refund.created` event already showing `succeeded` and the matching current successful refund. Initially pending refunds that succeed later are unsupported until a stable settlement witness design is implemented.

Immutable refund-event snapshots accept exactly `2026-11-18.endive` and `2026-08-26.dahlia`. The approved existing Stripe sandbox emitted the latter even with Endive GET requests; the temporary anonymous CLI sandbox could not create test clocks. Stripe's [Event contract](https://docs.stripe.com/api/events/object) says `data` remains in its creation-time API version. Both versions pass the same exact amount, currency, charge, PaymentIntent, creation time, test mode, customer, success, and no-transfer/no-failure validation. Unknown versions and other event types are rejected. Current resource reads still require the pinned Endive client. No account API settings are changed, and the partial-event adapter retains its existing version restriction.

The owned test-clock path keeps simulated and actual provider times distinct. Stripe's [test-clock documentation](https://docs.stripe.com/billing/testing/test-clocks/api-advanced-usage) describes advancing simulated Billing time; the actual sandbox showed invoice paid times in that simulated timeline, invoice allocation times at the current frozen time, and charge creation times on the actual provider clock. For this fixture only, each invoice must explicitly belong to the owned clock, and `invoice.created <= invoice.paid_at <= allocation.paid_at <= frozen_time`. The canonical test payment timestamp uses the provider's simulated `invoice.paid_at` without inventing a timestamp. Captured-charge creation is separately bounded by the actual cutoff. A refund cannot precede its charge creation or payment timestamp, and its authenticated successful witness must be observed no later than the cutoff. Ordinary history retains exact invoice/allocation paid-time agreement and ordinary charge chronology. Output includes `timingEvidence` and explicit simulated/mixed-time limitations; these test payment dates must never be represented as production settlement dates.

An isolated success includes an opaque in-process `evidence` identity. `verifyShopperStripeHistoryEvidence(evidence)` returns a deeply frozen DTO only while flags, lease generation and clock remain valid, for at most 30 seconds after the observation. JSON copies cannot forge it. `revalidateShopperStripeHistoryEvidence(evidence)` repeats the provider drift check before a database transaction; it does not renew the TTL. The transaction must synchronously recheck proof and its local-database fixture guard after awaited work. Invalid observed evidence is permanently revoked.

The fixed-host read client accepts only test-mode keys, including official anonymous-sandbox `rkcs_test_` keys. It makes GET requests to `https://api.stripe.com`, pins `2026-11-18.endive`, follows no redirects, caps each response at 128 KiB, and aborts a request after five seconds. History requests are sequential, limited to 160 requests, 20 pages and 100 objects per collection, with ten objects requested per page and a two-minute operation deadline. One audit per adapter instance runs at a time. Provider errors and raw bodies never leave the adapter.

## Local reconciliation and savings rehearsal

`createShopperStripeReconciliationService({db, env, loadOperator, loadShopper, loadLocalFixture, historyAdapter, bindings, clock})` exposes `reconcile({bindingId, through})` and `inspectSavings()`. The trusted `loadLocalFixture` callback verifies the actual owned loopback PostgreSQL cluster and database identity, returning `scope: "LOCAL_ISOLATED_TEST_DATABASE"`, the exact fixture ID and database identity. Neither a request boolean nor a caller-supplied manifest substitutes for this guard. It is rechecked before provider work and inside local database transactions.

The service verifies the existing SUPER_ADMIN session and stored billing binding, runs the history audit, revalidates the opaque provider capability, and appends canonical payments/refunds plus their exact digest marker in one serializable local transaction. It preserves replay identities and original-payment relationships. Missing, conflicting, stale or additional history cannot leave a partially committed reconciliation. The feature flags, fixture, actor and capability are checked again across awaited work.

The optional local savings wrapper compares ledger payments and coupon savings at the reconciled marker's exact cutoff, even when observation time is later. Its output remains explicitly `TEST_REHEARSAL_COMPLETE` with scope `LOCAL_TEST_REHEARSAL`; it cannot be treated as production lifetime completeness. A saved database marker alone is not lasting provider proof. Once the in-process capability expires, fixture writes resume, a new ledger event appears, access changes, or the process restarts, verified rehearsal savings become unavailable until a fresh audit succeeds. There is no production route or hosted-database integration.

## Repository CI coverage

The existing `rewards-wallet-database` job uses Node 20 and its disposable PostgreSQL 16 service. It runs payment-ledger tests, then the Stripe import and history-reconciliation database suites, followed by HTTP boundary tests. The Stripe suites use synthetic provider responses: CI has no Stripe credentials, makes no provider requests and does not start an encoder or the website. The job keeps Rewards disabled; individual isolated test objects exercise enabled policy branches without changing hosted settings.

`tests/fixtures/rewards-stripe-database-target.mjs` permits only that exact GitHub-hosted job/database identity or an explicitly owned local cluster with a separately generated client. The reconciliation suite repeats the connected identity check inside transactions. Guard and routing tests verify that malformed or missing ownership fails before connection and that CI selects both suites instead of silently skipping them. No extra CI job or paid service was added.

## Primary references checked 29 November 2026

- [Test Clock object](https://docs.stripe.com/api/test_clocks/object): frozen time, ready state and test mode.
- [Test-clock objects in list results](https://docs.stripe.com/search#test-clock-objects-omitted-in-list-all-results): explicit customer scope is required.
- [Subscription listing](https://docs.stripe.com/api/subscriptions/list): `status=all` includes canceled subscriptions.
- [Invoice listing](https://docs.stripe.com/api/invoices/list), [invoice payments](https://docs.stripe.com/api/invoice-payment/list), [charges](https://docs.stripe.com/api/charges/list), [refund listing](https://docs.stripe.com/api/refunds/list): cursor pagination and precise resource scope.
- [Refund object](https://docs.stripe.com/api/refunds/object) and [Event retrieval](https://docs.stripe.com/api/events/retrieve): current refund status is not a historical settlement timestamp; events are only retrievable for a limited recent period.

The focused synthetic tests exercise multi-page coverage, fixed scope, supported payment/refund evidence, exact inventory, wrong tenants and live objects, request bounds, missing settlement witnesses, drift, lease revocation, freshness, default-off behavior and redacted transport failures. Actual sandbox verification and local PostgreSQL reconciliation are separate checks; these unit tests alone do not claim either.
