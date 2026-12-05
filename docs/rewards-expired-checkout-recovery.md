# Closed-state expired Checkout recovery

Use this maintenance-only operation when an accepted sandbox Checkout response was lost or rejected, the durable attempt has no saved provider session, and Stripe confirms its exact session is expired and unpaid. It supports CREATING or REVIEW_REQUIRED attempts after a one-hour cooling period. It cannot authorize membership, payment, shopper access, registration, a new Checkout, or a webhook replay.

## Evidence and authority

The operator supplies the existing organisation, shopper, attempt, expected version and exact cs_test session ID. Current ordinary Super Admin authority and internal prepared Test Shop provenance are rechecked before provider work, under transaction locks, and immediately before commit. Rewards flags must be absent/false, registration compiled closed, and the pilot organisation allowlist absent. Nothing constructs a fake enabled policy.

The separate adapter pins API version 2026-11-18.endive and api.stripe.com. It makes at most 18 GETs, with no redirects, retries or provider writes. Each response is capped at 131072 bytes and five seconds; the full operation and opaque evidence lifetime are 30 seconds. It verifies account, customer credits, cash, product and monthly price, absence of subscription/schedule/invoice/item/charge/payment-intent history, a complete inventory containing exactly the known session, and its single exact price/quantity line item. Direct session and complete inventory are both read twice. Ownership metadata, immutable expiry, creation time, currency, totals, card-only mode, fixed return URLs, expired/unpaid state and null subscription/payment-intent/invoice are mandatory. Extra or partial history declines recovery. Evidence is process-local, cannot be forged from JSON, and cannot be consumed by unused-customer preparation.

## Atomic history preservation

Migration 20261227000000_expired_checkout_recovery adds RewardShopperStripeExpiredCheckoutRecovery. It does not rewrite existing attempts or the original no-session audit. The new record includes the real provider session ID, original version, actor, scope, intent digest, evidence digest and observation/closure timestamps. Insert checks and a deferred pair constraint require the audit and EXPIRED attempt to commit together. The version-checked attempt update retains its ID, request key, binding, price, creation/expiry and all immutable intent; it attaches only the verified session ID and unpaid disposition. The recovered terminal row and audit cannot be replaced or deleted. Failed transactions roll back both. Repeated exact calls return the existing audit outcome without provider work; changed identities or versions decline.

The old NO_PROVIDER_HISTORY_AFTER_EXPIRY operation remains unchanged and cannot handle a real expired session. No provider receipt, membership or payment is fabricated. A fresh checkout always needs a later explicit shopper action during a separately approved rehearsal.

## Review and apply

Only after the exact source release and additive migration are reviewed, deployed and independently verified, use scripts/recover-expired-checkout.mjs. Supply --review or --apply, --expected-service=srv-… and --expected-commit=<exact deployed SHA>. The script requires exactly these three arguments and verifies both runtime identities. Structured stdin is {sessionId:<current ordinary administrator database session ID>,input:{organisationId,shopperId,attemptId,sessionId:<exact Stripe cs_test ID>,expectedVersion,confirmClose:true}}. Do not send an authentication token, cookie, secret key or raw provider response. Review is non-writing; apply repeats all provider and authority checks. Output is a bounded outcome with no credentials or provider payloads. Do not retry an uncertain apply before independently reading its saved attempt and audit.

For 01@manuelchircop.com, preserve cmx906zhn0003jv2qb8uzrenk and its original CLOSED_NO_SESSION audit. The candidate recovery is cmx9bjim00003np2ngus2hyw7 with known Stripe session cs_test_a0tya2GSbTVpXfSsp59FZd4YWrCrxT2F1CgY4IQZeEaqUAz2ei1DuWTSmi. Read its current version and scope anew; the prior observation was CREATING version 0. No hosted apply or new rehearsal is performed by implementation/validation.

## Validation

Run the expired-recovery provider and service Node tests, the original no-session regressions, and relevant Checkout/billing tests. The guarded database test requires an owned synthetic loopback PostgreSQL 16 cluster with explicit client/cluster identity, matching the existing reconciliation fixture conventions. It verifies migration preservation of legacy membership, attempts and original no-session audit, deferred pair rollback, stale versions, concurrent requests, exact replay, retained sibling history and immutable recovery records. No hosted database or Stripe network is used in regression tests. Run Prisma validation and the production build.
