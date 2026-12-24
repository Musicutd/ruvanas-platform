# Private unpaid-shopper preparation

This is a local addition on top of `b0a9ad4`. It prepares a separate unpaid applicant for a future, explicitly authorised Stripe sandbox rehearsal. It does not activate Rewards, enable registration, start billing or alter either audio encoder. No database migration is needed.

## Administrator workflow

Open the verified Test Shop's **Pilot preparation** page, then **Prepare a separate unpaid shopper for a Stripe sandbox test**. The route is `/admin/retail-rewards/preparation/unpaid-shopper?organisationId=…`.

1. Review the saved applicants. This read works even when Stripe configuration is absent and makes no provider request.
2. Provide a separate name/email and a new, unused Stripe sandbox customer ID. Existing shopper, business, credential, invitation and setup identities cannot be adopted or converted here.
3. Explicitly confirm preparation. The server verifies the configured sandbox, monthly price, any configured yearly price and unused customer, then atomically saves a disabled shopper, its dormant setup, immutable customer binding and audit entries. It creates no membership, credentials, login session, invitation or payment.
4. Separately confirm a one-time invitation if needed. The server rechecks the disabled identity, unused sandbox customer and lack of membership or activity. It saves only the hashed invitation code and the Test Shop enrollment. A replacement invalidates the previous pending code; accepted accounts cannot be reset here. The code expires after 30 minutes and is returned once, without an email, URL token, browser storage or logging.
5. Invitation acceptance and checkout need a separately authorised private test window. Preparation itself keeps every Rewards feature switch off. Once accepted in that test, this applicant has Checkout-only admission until the existing verified Stripe membership flow records a qualifying payment. Accepting an invitation alone grants no coupon access.

The form clears its private state after authorization failure and requires a saved-state refresh after an uncertain write. Never repeat a timed-out write blindly.

Invitation responses include a server `checkedAt` timestamp and the saved expiry. Both response validators require a positive remaining lifetime of at most 30 minutes. The browser subtracts the full monotonic request duration, then uses a monotonic timer to hide the code; it does not compare the server expiry with its own wall clock. Responses arriving after the request timeout remain uncertain and cannot display a code or trigger an automatic reissue. The server still enforces the original saved expiry when accepting an invitation. No database field or migration is added. After deploying this response-contract update, fully reload any existing preparation tab before issuing an invitation; an older client fails closed on the new response field.

## Authority and isolation

The API supports only guarded GET inspection and same-origin POST preparation/invitation. Each operation requires current database-backed Super Admin authority and the exact audited internal Retail TRIAL workspace. Private preview must be valid and enabled; self-service registration must be disabled; every Rewards `*_ENABLED` switch must be absent or exactly `false`.

Both IP and account throttles apply before private request processing. Bodies are strict, capped at 8 KiB and have a three-second read deadline. Responses are private/no-store and no-referrer. Service transactions lock the target and authority, recheck permissions and provenance, and reject collisions or changed state. Provider evidence is opaque and checked again before commit.

The legacy manual invitation path cannot grant manual membership to a Stripe-bound applicant. The unpaid roster is separate from the manual pilot roster. Test access renewal must continue to reject active or ambiguous additional shoppers; any tolerated disabled unpaid entries must be proven, unchanged and unable to receive access from the renewal.

## Sandbox configuration

The server uses the existing test-only environment settings:

- `RUVANAS_REWARDS_STRIPE_TEST_SECRET_KEY`
- `RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID`
- `RUVANAS_REWARDS_STRIPE_TEST_PRODUCT_ID`
- `RUVANAS_REWARDS_STRIPE_TEST_PRICE_ID`
- `RUVANAS_REWARDS_STRIPE_TEST_CURRENCY`
- `RUVANAS_REWARDS_STRIPE_TEST_UNIT_AMOUNT_MINOR`

Invitation hashing also requires the existing `SESSION_SECRET`. The form never accepts or displays API keys or passwords. No credentials were accessed or configured during this local implementation.

The preparation provider uses bounded GET requests only to `https://api.stripe.com`, with TLS verification and redirects disabled. It verifies the exact account, active test product and each configured licensed price (monthly and optionally yearly), then rejects customers with existing subscriptions, subscription schedules, invoices, invoice items, charges, PaymentIntents, Checkout sessions, balances, discounts or default payment methods. Customer invoice credits and price currency options are explicitly expanded on both the initial and final reads; an omitted expanded field is not evidence that it is empty. Only the configured price currency is accepted. A clean preparation check makes 14 GET requests for monthly billing or 16 with the second price. Each price is read twice to catch changes. See the [shopper billing configuration](rewards-shopper-stripe-checkout-test.md#optional-yearly-shopper-membership). It does not create, update or delete Stripe resources. Evidence expires within 30 seconds from the beginning of inspection and is bound to the policy, key, configuration, customer and clock.

## Verification scope

The tests cover policy, current authority, origin and body boundaries, secret-safe response projection, UI request behavior, invitation expiry, provider failures and database transactions. A disposable loopback PostgreSQL 16 cluster with an isolated Prisma client exercises preparation, invitation acceptance, Checkout-only admission and rejection of coupon access. It preserves the pre-existing manual shopper membership and checks duplicate binding conflicts, cross-shop denial and rollback after authority loss.

GitHub CI has a dedicated `unpaid-shopper-database` job on Node 20/PostgreSQL 16. The test target requires an explicit CI switch, Linux GitHub runner identity, exact disposable database/role/data directory, and the server address inspected from this job's own PostgreSQL container. Its URL still connects only through the published loopback port. Local and CI modes cannot be combined, and there is no ambient database fallback. The suite checks actual server identity before fixture writes; malformed test configuration fails rather than silently skipping. This job does not start the website, encoders or a provider connection.

Provider transport is simulated locally. Passing these tests does not establish a successful hosted Stripe Checkout, webhook delivery, renewal, cancellation or real-device voucher scan. Those remain separate rehearsal work. No website deployment, public GitHub publication, hosted database change, account creation, feature activation, encoder restart or new charge is part of this change.
