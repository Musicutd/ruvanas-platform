# Closed-state Checkout reconciliation

This narrow operator path closes a prepared unpaid sandbox shopper's `REVIEW_REQUIRED` attempt only when no Stripe session or billing history exists. It preserves the attempt ID, original request key, binding, plan, amount, timestamps and null provider identities. It neither creates nor activates a membership. There is no public reconciliation route and no automatic retry.

## Eligibility

- Private preview remains valid and enabled; self-service registration is compiled closed; **every** Rewards enabled switch is absent or exactly `false`; the pilot organisation allowlist must be absent.
- The established current Super Admin session passes the existing closed-preparation authority checks. User, session, preview access, enterprise session policy, shopper, setup, binding and attempt are locked/rechecked during the write.
- The exact organisation has internal Retail trial preparation provenance. The attempt belongs to the explicit prepared shopper, binding and configured sandbox plan. No shopper/customer selection is inferred from email alone.
- The attempt is `REVIEW_REQUIRED` at the explicitly expected version, with no provider session, subscription or payment status. Its original expiry must be at least one hour in the past, allowing earlier bounded in-flight operations to finish.
- No local membership, Stripe membership, payment-ledger event, or same-customer/attempt webhook receipt exists.
- The existing closed-state Stripe preparation verifier freshly confirms the configured account, test customer, pinned plan, no credit/cash balance and no subscriptions (including terminal ones), schedules, invoices, invoice items, charges, payment intents or Checkout sessions. Any history, pagination, missing field, foreign identity, changed configuration or uncertainty keeps the attempt blocked.

Only opaque in-process evidence minted by that verifier may authorize the write. It expires within 30 seconds from the inspection's start, uses wall and monotonic time limits, and is revalidated immediately before transaction completion. JSON copied from logs or a browser, a supplied request ID, a claimed HTTP 400, an email address or an empty-looking Dashboard are not accepted as proof.

## Atomic disposition

Migration `20261226000000_checkout_no_session_reconciliation` adds an immutable `RewardShopperStripeCheckoutReconciliation` record and terminal `CLOSED_NO_SESSION` state. The record contains operator/session attribution, exact scope, original attempt version, observation/closure timestamps, reason `NO_PROVIDER_HISTORY_AFTER_EXPIRY` and a digest of the minimal verified disposition. It contains no token, key, card information or raw provider payload.

One serializable transaction inserts that record and compare-and-swaps `REVIEW_REQUIRED` to `CLOSED_NO_SESSION`, incrementing its version once. Database triggers require matching scope, no linked financial history and a current Super Admin session. The audit and state must commit together. Audit updates/deletes/truncation, attempt deletion, fabricated provider IDs, unsupported transitions and reopening a closed attempt are refused. A lost reply can replay the same expected-version command without repeating a disposition.

The outstanding-attempt uniqueness rule continues blocking all creating/open/completed/unresolved-review attempts. A reconciled no-session attempt is excluded by its distinct terminal state. Its **old key always returns its terminal disposition**. A separate explicit shopper click may create a new key only after ordinary private access and billing gates are separately opened. Read-only refresh and closure never create a new intent or Stripe session. Any changed disposition while a click is pending forces another review.

## Reviewed maintenance entry point

`scripts/reconcile-checkout-no-session.mjs` runs inside the intended existing website runtime. It requires exact expected Render service and commit arguments and reads at most 2 KB of JSON from standard input. It uses the runtime's existing test configuration and performs only read-only Stripe requests. Do not copy credentials, cookie tokens or signing secrets into input or logs.

Input shape (synthetic identifiers):

```json
{"sessionId":"current-admin-session-id","input":{"organisationId":"prepared-test-org","shopperId":"prepared-unpaid-shopper","attemptId":"reviewed-attempt","expectedVersion":1,"confirmClose":true}}
```

Use the established administrator's existing session ID through the trusted maintenance channel; the script reloads its database-backed authority, rather than treating an ID as authorization by itself. An untrusted caller cannot access a public route for this operation. Review operator input privately and never substitute a new account/customer or the existing manual member.

Run with `--review --expected-service=srv-… --expected-commit=<exact-live-SHA>` first. Review verifies fresh evidence and authority but makes no disposition write. After the specific disposition is authorized, repeat with `--apply` and the same scope/version, obtaining fresh evidence again. Both modes keep Rewards closed. A failure is redacted; inspect the saved attempt/audit before retrying an uncertain result.

## Release boundary

Local implementation and synthetic validation do not apply the migration, deploy the release, reconcile a real shopper, or authorize another rehearsal. A reviewed deployment must apply the additive migration and matching application code while all gates remain closed, then verify runtime closure before the real maintenance operation. Do not roll back to application code that lacks `CLOSED_NO_SESSION` support after applying a real disposition. No encoder or other channel is involved.
