# Shopper payment history foundation

Local candidate, 29 November 2026, based on website commit `7cb9507`. This completes the local storage and reconciliation foundation for shopper subscription fees. It does not complete paid shopper launch. No code is deployed, Rewards remains disabled, public registration remains closed, and neither encoder is involved.

## What this adds

Three additive models keep consumer fees separate from organisation subscriptions and optional business-media billing. Participating Rewards shops are free; there is no per-redemption platform charge:

- `RewardShopperBillingBinding` maps exactly one existing shopper to one source account. Identity, source, history start and recording actor are immutable. A source account cannot belong to two shoppers. This foundation supports one source per shopper; changing providers requires a later reviewed migration, not overwriting a binding.
- `RewardShopperPaymentEvent` records a settled membership payment or a linked partial/full refund. Events retain their source references, canonical digest and recording actor. They cannot be edited, deleted or truncated. Each insert advances the binding's ledger version in the same transaction.
- `RewardShopperPaymentReconciliation` preserves the source event count, canonical digest, exact cutoff and ledger version used for reconciliation. It is also immutable. Every later payment/refund invalidates earlier reconciliation for current reads, including a late-arriving event with an earlier settlement date.

Amounts use integer minor units. EUR, USD, GBP and CAD stay separate; no exchange rate or conversion is inferred. A payment/refund is bounded to 100,000,000 minor units, and each binding is bounded to 10,000 events in this stage. Exceeding the bound returns unavailable instead of displaying partial all-time totals. Larger histories need a separately reviewed aggregation design.

## Internal service boundary

`createShopperPaymentLedgerService` exposes internal `bind`, `append`, `reconcile` and `inspect` methods. It has no HTTP route, admin form, webhook, runtime factory or worker. The independent `RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED` policy defaults off and also requires the existing Rewards and shopper policies. No environment setting is added or enabled by this change.

Writes require a trusted database-backed Super Admin session resolver and recheck the same actor/session before and after the transaction. Shopper reads derive identity exclusively from the trusted shopper session resolver; callers cannot choose another shopper through the inspect request. These resolver dependencies are integration boundaries, not authorization claims accepted from JSON. Closing policy during either authorization await aborts the operation. Synthetic resolvers are used only in local tests.

Before adding a live factory or route, the trusted authority integration must also lock or otherwise serialize real session revocation with the transaction. Repeated session reads inside a Serializable transaction can still see its earlier database snapshot. Current synthetic resolver tests establish callback checks and rollback behavior, not concurrent hosted logout enforcement. This remains a required integration test alongside provider verification.

No method charges a card, executes a financial refund, changes shopper membership, sets a price, purchases a subscription or modifies merchant billing. No account is created by an import. Refund events are evidence of an externally settled refund, not instructions to send money.

## Reconciliation and truthful totals

Exact event replays return the existing event without incrementing the ledger. A reused event ID with different contents, duplicate payment identity, foreign original payment, currency mismatch, earlier refund or over-refund is rejected. Same-binding locking and SQL checks prevent concurrent refunds from exceeding the original payment. PostgreSQL also enforces ownership, reference uniqueness and immutable history directly.

A complete source manifest must match the immutable source/account binding, all-time history start, exact cutoff, event count and canonical full-history digest. Missing or partial manifests cannot silently become zero paid. A valid empty manifest can represent zero only after the future adapter has independently proved complete empty history. The binding's history must start no later than the shopper's creation before all-time evidence is produced.

The reader requires a reconciliation for the current ledger version and the requested cutoff, then rechecks count, digest, original-payment links and arithmetic. A different cutoff, new event or missing binding/reconciliation leaves payment evidence unavailable. It does not extend an old reconciliation to the current clock. A future integration must use one common reconciled cutoff for receipts and payment history or continue showing paid/net totals as unavailable.

**A digest, reconciliation row or Super Admin session is not proof of an external payment.** Before real data is connected, the selected provider adapter must authenticate the source, map the source account to the exact shopper, distinguish shopper membership fees from unrelated customer charges, prove settled status, fetch complete history including delayed refunds, and establish the coverage watermark. Pagination, missed events, provider outages, disputes and provider migration must be handled explicitly. This milestone's synthetic manifests test storage and reconciliation mechanics only.

The existing production savings service still supplies `payments: null`. Its visible subscription-paid and net-benefit values therefore stay unavailable. The local integration tests connect reconciled synthetic evidence to the existing pure savings projection to demonstrate €15 paid and €25 saved producing €10 net benefit, and the effects of refunds. Nothing claims that the Test Shop or shopper has actually paid these amounts.

## Migration and rollback

`20261223000000_retail_rewards_shopper_payments` creates only new tables, indexes, functions and triggers. It does not insert production fixtures or rewrite existing shopper, membership, wallet, claim, receipt, audit or subscription records. The local migration test applies the earlier migrations, retains existing synthetic history, applies the new migration and checks preservation.

Application rollback retains the additive tables and their contents; the previous application simply ignores them. Do not drop or reset financial evidence to roll back. Merchant workspace resets must not acquire ownership of this global shopper ledger. Database administrators remain a trusted boundary: these constraints do not defend against an operator intentionally disabling SQL triggers or altering the database schema.

## Verification and next release gates

Focused unit tests cover strict money/reference/date contracts, default-off behavior, denied ordinary roles, session-derived shopper identity, policy changes during awaits and redacted errors. A separate owned loopback PostgreSQL 16 fixture exercises real service transactions, migration preservation, idempotency, shopper isolation, reconciliation, direct SQL protections and refund concurrency under Node 20. Results and source hashes are saved in `output/retail-rewards-shopper-payments-local-20261129` in the shared workspace.

The release review adds the guarded payment suite to the existing Node 20/PostgreSQL 16 wallet CI job. It remains disabled in ordinary unit runs unless the exact owned local fixture or dedicated GitHub-hosted job is explicitly selected. CI routing tests reject mixed local settings, other jobs, wrong database identities and silent skips. The local pre-migration preservation check remains distinct from CI's post-migration synthetic fixture. Review evidence is saved separately in `output/retail-rewards-shopper-payments-release-review-20261129`.

The existing restore CI suite also includes a populated shopper binding, settled payment, partial refund and reconciliation. It uses standard `pg_dump`/`pg_restore`, then checks exact history and totals, idempotent replay, refund limits and immutable records. Valid write probes are rolled back and every source/restored table digest must still match. Its local release-review mode permits only the new owned loopback cluster, exact PostgreSQL 16 toolchain and validated isolated Prisma client. These synthetic checks do not establish a hosted backup policy or recover real payment-provider data.

Next: prepare a reviewed release commit and run GitHub CI when authorised. Before connecting real payments, choose and implement the trusted payment-provider adapter and checkout lifecycle. Subscription pricing, tax/commercial decisions, automatic access changes, public registration and hosted migration/deployment require their own appropriate scope. None is implied by this local foundation.
