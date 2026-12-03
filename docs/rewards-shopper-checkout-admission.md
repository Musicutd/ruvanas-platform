# Invited unpaid shopper Checkout admission

## Local scope

An explicitly prepared shopper without a membership can accept a private invitation, sign in, and reach `/rewards/subscription`. They can view only their own prepared test price and Checkout attempt. They cannot browse vouchers, save a wallet, claim, redeem or read member savings/payment history. A completed Stripe test Checkout still reports `membershipChanged: false`.

This work is separate from pending release `99cdf62`. It adds no database migration, hosted settings, live charges, public registration or encoder changes. Rewards remains disabled in the deployed environment. No existing pilot account has its membership removed to exercise this path.

## Default-off access contract

`RUVANAS_RETAIL_REWARDS_CHECKOUT_ADMISSION_TEST_ENABLED` defaults off and accepts only literal `true`/`false` values. Admission also requires the existing Rewards, shopper, shopper authentication, payment-ledger and Stripe billing test gates. It is not a paid entitlement or a public signup switch.

An unpaid applicant must have all of the following server-owned evidence:

- Exactly no membership row. An expired, revoked, future, disabled, malformed or unsupported existing membership never becomes an unpaid fallback.
- An immutable, operator-prepared Stripe test customer binding for the configured exact test account.
- A private invitation for that shopper/email/current authentication version. Login and subsequent billing requests require a consumed, unrevoked invitation accepted within its original bounded validity window and matching current credentials.
- A current, unrevoked shopper session with a matching authentication version, at most 24 hours long, and an active shopper identity.
- The existing approved pilot provenance while private pilot restrictions apply.

Invitation acceptance activates only the shopper identity and credential. It creates a bounded session, not a membership, business role or ledger entry. Historical invitation expiry after valid acceptance does not undo that acceptance. Revocation, authentication-version change, pilot removal and session expiry remain effective.

Existing manual members still use the unchanged member authority. The new strict Checkout authority carries `scope: STRIPE_TEST_CHECKOUT`, binding and invitation identifiers; it deliberately has no membership identifier. Only the Stripe billing service accepts it. The shared coupon and ledger access loaders remain unchanged.

## Routes and races

The preview middleware admits this authority only for the exact subscription page (`GET`/`HEAD`), overview/status (`GET`), and Checkout creation (`POST`). Adjacent routes, other methods and server actions gain no exemption. Same-origin writes, throttles, private caching and canonical host checks remain in force.

Authentication returns one of two fixed destinations: `/rewards` for current members or `/rewards/subscription` for Checkout-only sessions. The browser allows only these two destinations; it never trusts an arbitrary return URL.

Transaction loaders lock the shopper parent, existing membership, binding, invitation, credential, session and pilot provenance, then revalidate. The parent lock protects against new membership FK insertions while held; absent membership is never described as a locked row. An earlier insert can be invisible to a SERIALIZABLE snapshot, so the absent-membership path also performs a fresh committed membership read through the root client after acquiring the parent lock. This read can only veto; it never replaces transaction authentication. It refuses existing, malformed, failed or stalled results, with a two-second deadline. SERIALIZABLE retries and final identity checks still protect existing-row changes. Flags, secret, account configuration, dates and authority are rechecked before authorization/commit. A provider outcome received after loss of access cannot authorize the caller or grant membership.

## Verification and next boundary

Unit, compiled-component, actual middleware and owned PostgreSQL 16 tests use synthetic accounts and a fake Stripe provider. The database guard permits only the explicitly owned local fixture or disposable CI service. No hosted shopper, shop, credential or Stripe customer is used.

Private applicant preparation is not yet a browser feature: existing pilot provisioning creates manual memberships, so new no-membership applicants are fixture-only in this step. Do not repurpose existing pilot memberships or delete audit history. The separately gated [Stripe membership lifecycle](rewards-shopper-stripe-membership-test.md) now implements verified invoice/subscription activation, renewal and cancellation locally. A reviewed private preparation flow and real sandbox acceptance remain needed. A browser return or Checkout status alone must never activate coupon access.

Rollback: leave the new admission flag absent/false. Existing member login and billing retain their prior behavior. No schema rollback is required; retain invitation and payment audit history.
