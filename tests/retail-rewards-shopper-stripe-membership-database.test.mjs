import assert from "node:assert/strict";
import test from "node:test";
import { pilotWindowFixture } from "./fixtures/rewards-pilot-preview.mjs";
import { randomBytes, randomUUID, createHmac } from "node:crypto";
import { openStripeBillingDatabase } from "./fixtures/rewards-stripe-billing-database-target.mjs";
import { createStripeSavingsReceipt } from "./fixtures/rewards-stripe-savings-receipt.mjs";
import { annualMembershipFixture, stripeMembershipProviderFixture } from "./fixtures/stripe-membership-provider.mjs";
import { createShopperStripeMembershipProvider } from "../lib/retail-rewards/shopper-stripe-membership-provider.mjs";
import { createShopperStripeMembershipService } from "../lib/retail-rewards/shopper-stripe-membership-service.mjs";
import { createShopperStripeBillingService } from "../lib/retail-rewards/shopper-stripe-billing-service.mjs";
import { createShopperSavingsService } from "../lib/retail-rewards/shopper-savings-service.mjs";
import { createShopperStripeSavingsReader } from "../lib/retail-rewards/shopper-stripe-savings-reader.mjs";
import { createShopperStripeTestReadClient } from "../lib/retail-rewards/shopper-stripe-test-adapter.mjs";
import { createShopperCheckoutAccess } from "../lib/retail-rewards/shopper-checkout-admission.mjs";
import { createShopperAuthService, hashShopperInvitationToken } from "../lib/retail-rewards/shopper-auth-service.mjs";
import { hashShopperSessionToken, requireRewardShopperAccess } from "../lib/retail-rewards/shopper-access.mjs";
import { verifyShopperStripeWebhook, SHOPPER_STRIPE_WEBHOOK_API_VERSION } from "../lib/retail-rewards/shopper-stripe-webhook-verifier.mjs";

const requested = process.env.RUVANAS_STRIPE_BILLING_DATABASE_TEST !== undefined;
const PASSWORD = "Synthetic local membership rehearsal password";
const SIGNING_SECRET = "whsec_SyntheticMembershipWebhookSecretForTestsOnly";
const tag = () => randomUUID().replaceAll("-", "");
const latch = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function bounded(promise) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error("Owned race fixture timed out")), 5000); })]); }
  finally { clearTimeout(timer); }
}

async function fixture(db, hooks = {}, { openCheckout = false, annual = false } = {}) {
  const suffix = tag(), p = stripeMembershipProviderFixture({ customerId: `cus_${suffix}`, subscriptionId: `sub_${suffix}`,
    ...hooks, ...(annual ? { config: annualMembershipFixture } : {}) });
  const catalog = annual ? {
    accountId: p.config.accountId, productId: p.config.productId, currency: p.config.currency,
    priceId: "price_Membership", unitAmountMinor: 1500,
    yearly: { priceId: p.config.priceId, unitAmountMinor: p.config.unitAmountMinor }
  } : p.config;
  Object.assign(p.env, { RUVANAS_RETAIL_REWARDS_CHECKOUT_ADMISSION_TEST_ENABLED: "true",
    RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID: catalog.accountId,
    RUVANAS_REWARDS_STRIPE_TEST_PRICE_ID: catalog.priceId,
    RUVANAS_REWARDS_STRIPE_TEST_PRODUCT_ID: catalog.productId,
    RUVANAS_REWARDS_STRIPE_TEST_CURRENCY: catalog.currency,
    RUVANAS_REWARDS_STRIPE_TEST_UNIT_AMOUNT_MINOR: String(catalog.unitAmountMinor),
    ...(annual ? { RUVANAS_REWARDS_STRIPE_TEST_YEARLY_PRICE_ID: catalog.yearly.priceId,
      RUVANAS_REWARDS_STRIPE_TEST_YEARLY_UNIT_AMOUNT_MINOR: String(catalog.yearly.unitAmountMinor) } : {}),
    SESSION_SECRET: "Synthetic-membership-session-secret-not-hosted" });
  const now = p.clock(), before = new Date(now.getTime() - 3_600_000), after = new Date(now.getTime() + 3_600_000);
  const shopper = await db.rewardShopper.create({ data: { status: "DISABLED", createdAt: before } });
  const invitationToken = randomBytes(32).toString("hex"), email = `membership-${suffix}@example.invalid`;
  const invitation = await db.rewardShopperInvitation.create({ data: { shopperId: shopper.id, emailCanonical: email,
    tokenHash: hashShopperInvitationToken(invitationToken, p.env.SESSION_SECRET), authVersion: 1, createdAt: before, expiresAt: after } });
  const binding = await db.rewardShopperStripeCustomerBinding.create({ data: { shopperId: shopper.id,
    accountId: p.config.accountId, customerId: p.customerId, createdByUserId: "synthetic-membership-operator", createdAt: before } });
  const auth = createShopperAuthService({ db, env: p.env, clock: p.clock });
  const accepted = await auth.acceptInvite({ token: invitationToken, password: PASSWORD });
  assert.equal(accepted.ok, true, JSON.stringify(accepted)); assert.equal(accepted.checkoutOnly, true);
  const f = { db, p, shopper, binding, invitation, auth, email, shopperToken: accepted.rawSessionToken };
  f.provider = createShopperStripeMembershipProvider(p);
  f.membershipService = createShopperStripeMembershipService({ db, env: p.env, config: catalog, clock: p.clock,
    ...(annual ? { providerForPlan: plan => createShopperStripeMembershipProvider({ ...p, config: plan }) } : { provider: f.provider }) });
  f.checkoutAccess = client => createShopperCheckoutAccess({ db, env: p.env, shopperToken: f.shopperToken, clock: p.clock }).loadShopper(client);
  const checkoutProvider = { preflightCustomer: async () => {}, createSession: async input => ({
    sessionId: `cs_test_${suffix}`, customerId: p.customerId, subscriptionId: openCheckout ? null : p.subscriptionId,
    expiresAt: input.expiresAt, status: openCheckout ? "open" : "complete", paymentStatus: openCheckout ? "unpaid" : "paid",
    url: openCheckout ? `https://checkout.stripe.com/c/pay/cs_test_${suffix}` : null }),
    retrieveSession: async () => ({ sessionId: `cs_test_${suffix}`, customerId: p.customerId, subscriptionId: p.subscriptionId,
      expiresAt: (await db.rewardShopperStripeCheckoutAttempt.findUnique({ where: { id: f.attemptId } })).expiresAt,
      status: "complete", paymentStatus: "paid", url: null }) };
  f.billing = createShopperStripeBillingService({ db, env: p.env, config: catalog,
    ...(annual ? { providerForPlan: plan => { assert.deepEqual(plan, p.config); return checkoutProvider; } } : { provider: checkoutProvider }),
    membershipService: f.membershipService, loadShopper: f.checkoutAccess, clock: p.clock });
  const checkout = await f.billing.createCheckout({ requestKey: randomUUID(), ...(annual ? {
    interval: "year", catalogVersion: (await f.billing.checkoutOverview()).catalogVersion
  } : {}) });
  assert.equal(checkout.ok, true, JSON.stringify(checkout)); assert.equal(checkout.attempt.status, openCheckout ? "OPEN" : "COMPLETE");
  assert.equal(checkout.attempt.membershipChanged, false); f.attemptId = checkout.attempt.id;
  f.sessionId = `cs_test_${suffix}`;
  assert.equal(await db.rewardShopperMembership.findUnique({ where: { shopperId: shopper.id } }), null);
  f.readMember = () => db.rewardShopperMembership.findUnique({ where: { shopperId: shopper.id } });
  f.readState = () => db.rewardShopperStripeMembership.findUnique({ where: { bindingId: binding.id } });
  f.readEvents = () => db.rewardShopperStripeMembershipEvent.findMany({ where: { state: { bindingId: binding.id } }, orderBy: { nextVersion: "asc" } });
  f.access = () => requireRewardShopperAccess({ db, env: p.env, token: f.shopperToken, clock: p.clock });
  f.login = async () => { const result = await auth.login({ email, password: PASSWORD }); if (result.ok) f.shopperToken = result.rawSessionToken; return result; };
  return f;
}

function verified(f, type = "invoice.paid", { eventId = `evt_${tag()}`, customerId = f.p.customerId, objectId,
  createdAt = f.p.clock(), unsigned = false } = {}) {
  const invoice = type.startsWith("invoice."), checkout = type.startsWith("checkout.session."), timestamp = Math.floor(f.p.clock().getTime() / 1000);
  const rawBody = Buffer.from(JSON.stringify({ id: eventId, object: "event", type,
    created: Math.floor(createdAt.getTime() / 1000), livemode: false, api_version: SHOPPER_STRIPE_WEBHOOK_API_VERSION,
    data: { object: { id: objectId || (invoice ? f.p.invoice.id : checkout ? f.sessionId : f.p.subscriptionId),
      object: invoice ? "invoice" : checkout ? "checkout.session" : "subscription", livemode: false, customer: customerId,
      ...(checkout ? { mode: "subscription" } : {}) } } }));
  const signature = `t=${timestamp},v1=${createHmac("sha256", SIGNING_SECRET).update(String(timestamp)).update(".").update(rawBody).digest("hex")}`;
  const proof = verifyShopperStripeWebhook({ rawBody, signature: unsigned ? "missing" : signature, secret: SIGNING_SECRET, clock: f.p.clock });
  if (!unsigned) assert.ok(proof); return proof;
}
async function queue(f, type = "invoice.paid", options) {
  const ingested = await f.billing.ingestWebhook(verified(f, type, options));
  assert.equal(ingested.ok, true, JSON.stringify(ingested)); return ingested;
}
async function deliver(f, type = "invoice.paid", options) {
  const event = await queue(f, type, options), result = await f.billing.processWebhook({ eventId: event.eventId });
  assert.equal(result.ok, true, JSON.stringify(result)); return event;
}
async function activate(f) { await deliver(f); const member = await f.readMember(); assert.equal(member.source, "STRIPE_TEST"); return member; }
function cancel(f) {
  f.p.setTime(new Date(f.p.clock().getTime() + 1000));
  Object.assign(f.p.subscription, { status: "canceled", canceled_at: Math.floor(f.p.clock().getTime() / 1000),
    ended_at: Math.floor(f.p.clock().getTime() / 1000), cancel_at_period_end: false, cancel_at: null });
}
async function financialCounts(db) {
  return { bindings: await db.rewardShopperBillingBinding.count(), payments: await db.rewardShopperPaymentEvent.count(),
    reconciliations: await db.rewardShopperPaymentReconciliation.count() };
}
async function rejectsSql(tx, sql, args, expected) {
  await tx.$executeRawUnsafe("SAVEPOINT membership_rejected_write");
  let error;
  try { await tx.$executeRawUnsafe(sql, ...args); await tx.$executeRawUnsafe("SET CONSTRAINTS ALL IMMEDIATE"); }
  catch (failure) { error = failure; }
  await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT membership_rejected_write");
  await tx.$executeRawUnsafe("RELEASE SAVEPOINT membership_rejected_write");
  assert.ok(error, "PostgreSQL accepted a forbidden membership write");
  assert.ok([expected].flat().includes(error.meta?.code), `Unexpected SQL state: ${error.meta?.code}`);
}

test("PostgreSQL16 Stripe membership lifecycle uses verified provider evidence and preserves history", {
  skip: !requested && "Requires the explicitly owned local Stripe billing PostgreSQL16 fixture.", timeout: 120_000
}, async t => {
  const { db, verify } = await openStripeBillingDatabase(process.env);
  const moneyBefore = await financialCounts(db);
  try {
    await t.test("completed Checkout alone grants nothing; paid activation opens the real shopper gate", async () => {
      const f = await fixture(db);
      assert.equal((await f.access()).ok, false);
      const event = await deliver(f), member = await f.readMember(), state = await f.readState();
      assert.equal(member.source, "STRIPE_TEST"); assert.equal(member.status, "ACTIVE");
      assert.equal(member.expiresAt.getTime(), f.p.subscription.items.data[0].current_period_end * 1000);
      assert.equal(state.membershipId, member.id); assert.equal(state.version, 0);
      assert.equal((await f.access()).ok, true);
      const signedIn = await f.login();
      assert.equal(signedIn.ok, true); assert.equal(signedIn.checkoutOnly, undefined);
      assert.deepEqual((await f.readEvents()).map(row => [row.effect, row.previousVersion, row.nextVersion]), [["ACTIVATED", -1, 0]]);
      assert.equal((await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: event.eventId } })).reasonCode, "MEMBERSHIP_TEST_APPLIED");
    });
    for (const [interval, amountMinor] of [["month", 1500], ["year", 15000]]) {
      await t.test(`dashboard reads one verified ${interval}ly fee after activation and stops at cancellation`, async () => {
        const f = await fixture(db, {}, { annual: interval === "year" }), { p } = f;
        const env = { ...p.env, RUVANAS_RETAIL_REWARDS_STRIPE_TEST_ENABLED: "true",
          RUVANAS_RETAIL_REWARDS_STRIPE_HISTORY_TEST_ENABLED: "true" };
        p.values.customer.created = p.subscription.created - 86400; // Predates the local customer binding.
        // Serve the same synthetic customer and invoice used to establish the membership.
        const readClient = createShopperStripeTestReadClient({ secretKey: p.apiKey, fetchImpl: async (url, init) => {
          const { origin, pathname, searchParams } = new URL(url);
          assert.equal(origin, "https://api.stripe.com"); assert.equal(init.method, "GET");
          const item = { "/v1/subscriptions": p.subscription, "/v1/invoices": p.invoice, "/v1/charges": p.charge }[pathname];
          if (!item) return p.fetchImpl(url, init);
          assert.equal(searchParams.get("customer"), p.customerId);
          return Response.json({ object: "list", data: [item], has_more: false });
        } });
        const readStripeHistory = createShopperStripeSavingsReader({ db, env, clock: p.clock, readClient });
        const dashboard = createShopperSavingsService({ db, env, clock: p.clock, loadShopper: f.access, readStripeHistory });
        assert.equal((await dashboard.inspect()).ok, false);
        await activate(f);
        await deliver(f); // A second notification for this invoice must not double the fee.
        const user = await db.user.create({ data: { email: `owner-${tag()}@example.invalid`, passwordHash: "synthetic-no-login", role: "OWNER" } });
        const at = p.clock();
        await createStripeSavingsReceipt(db, { shopper: f.shopper, user, createdAt: at,
          expiresAt: new Date(at.getTime() + 3_600_000), occurredAt: at });
        const snapshot = await dashboard.inspect();
        assert.equal(snapshot.paymentEvidence, "STRIPE_TEST_SUBSCRIPTION");
        assert.deepEqual(snapshot.history, { interval, currency: "EUR", entries: [
          { kind: "PAYMENT", amountMinor, occurredAt: new Date(p.invoice.status_transitions.paid_at * 1000).toISOString() }
        ] });
        assert.deepEqual(snapshot.currencies, [{ currency: "EUR", couponSavingsMinor: 2500, valuedRedemptions: 1,
          unvaluedRedemptions: 0, subscriptionPaidMinor: amountMinor, netBenefitMinor: 2500 - amountMinor }]);
        assert.doesNotMatch(JSON.stringify(snapshot), /cus_|sub_|in_Membership|ch_Membership|price_Membership/);
        p.charge.customer = "cus_WrongShopper";
        const unavailable = await dashboard.inspect();
        assert.equal(unavailable.paymentEvidence, "UNAVAILABLE");
        assert.equal(unavailable.currencies[0].couponSavingsMinor, 2500);
        assert.equal(unavailable.currencies[0].netBenefitMinor, null);
        p.charge.customer = p.customerId;
        cancel(f); await deliver(f, "customer.subscription.deleted");
        assert.equal((await dashboard.inspect()).ok, false);
      });
    }
    await t.test("annual checkout catches up an early invoice, renews over leap day and ends at the scheduled cutoff", async () => {
      const f = await fixture(db, {}, { openCheckout: true, annual: true });
      const overview = await f.billing.checkoutOverview();
      assert.equal(overview.plan.interval, "year");
      assert.equal(overview.plan.unitAmountMinor, annualMembershipFixture.unitAmountMinor);
      const attempt = await db.rewardShopperStripeCheckoutAttempt.findUnique({ where: { id: f.attemptId } });
      assert.equal(attempt.priceId, annualMembershipFixture.priceId);
      const early = await queue(f);
      assert.equal((await f.billing.processWebhook({ eventId: early.eventId })).code, "CONFLICT");
      assert.equal(await f.readMember(), null);
      await deliver(f, "checkout.session.completed");
      const first = await f.readMember();
      assert.equal(first.expiresAt - first.startsAt, 365 * 86_400_000);
      assert.equal((await f.access()).ok, true);
      f.p.renew();
      const renewal = await deliver(f);
      assert.equal((await f.billing.processWebhook({ eventId: renewal.eventId })).ok, true);
      const current = await f.readMember();
      assert.equal(current.id, first.id);
      assert.equal(current.expiresAt - first.expiresAt, 366 * 86_400_000);
      assert.equal((await f.login()).ok, true);
      assert.equal((await f.access()).ok, true);
      f.p.subscription.cancel_at_period_end = true;
      f.p.subscription.cancel_at = f.p.subscription.items.data[0].current_period_end;
      await deliver(f, "customer.subscription.updated");
      assert.deepEqual((await f.readMember()).expiresAt, current.expiresAt);
      assert.deepEqual((await f.readEvents()).map(row => row.effect), ["ACTIVATED", "RENEWED", "CANCEL_SCHEDULED"]);
      assert.equal((await f.access()).ok, true);
      f.p.setTime(current.expiresAt);
      assert.equal((await f.login()).ok, false);
      cancel(f); await deliver(f, "customer.subscription.deleted");
      assert.equal((await f.readMember()).status, "DISABLED");
      assert.equal((await f.readEvents()).at(-1).effect, "ENDED");
    });
    await t.test("a misrouted monthly payment cannot activate the annual checkout", async () => {
      const f = await fixture(db, {}, { annual: true });
      f.p.subscription.items.data[0].price.recurring.interval = "month";
      const queued = await queue(f);
      assert.equal((await f.billing.processWebhook({ eventId: queued.eventId })).ok, false);
      assert.equal(await f.readMember(), null);
      assert.equal((await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: queued.eventId } })).status, "PENDING");
      f.p.subscription.items.data[0].price.recurring.interval = "year";
      assert.equal((await f.billing.processWebhook({ eventId: queued.eventId })).ok, true);
      assert.equal((await f.access()).ok, true);
      cancel(f); await deliver(f, "customer.subscription.deleted");
      assert.equal((await f.access()).ok, false);
      assert.deepEqual((await f.readEvents()).map(row => row.effect), ["ACTIVATED", "ENDED"]);
    });
    await t.test("renewal uses a new verified paid invoice, preserves member identity and survives expired browser sessions", async () => {
      const f = await fixture(db), original = await activate(f), first = await f.readState();
      f.p.renew(); assert.equal((await f.access()).ok, false);
      await deliver(f);
      const current = await f.readMember(), state = await f.readState();
      assert.equal(current.id, original.id); assert.equal(current.startsAt.getTime(), original.startsAt.getTime());
      assert.ok(current.expiresAt > original.expiresAt); assert.equal(state.paidFrom.getTime(), first.paidFrom.getTime());
      assert.equal(state.version, 1); assert.equal((await f.readEvents())[1].effect, "RENEWED");
      assert.equal((await f.login()).ok, true); assert.equal((await f.access()).ok, true);
    });
    await t.test("period-end cancellation retains access only through the paid cutoff", async () => {
      const f = await fixture(db), original = await activate(f);
      f.p.subscription.cancel_at_period_end = true;
      f.p.subscription.cancel_at = f.p.subscription.items.data[0].current_period_end;
      f.p.subscription.canceled_at = Math.floor(f.p.clock().getTime() / 1000);
      await deliver(f, "customer.subscription.updated");
      const pending = await f.readMember(); assert.equal(pending.status, "ACTIVE");
      assert.equal(pending.expiresAt.getTime(), original.expiresAt.getTime()); assert.equal((await f.access()).ok, true);
      assert.equal((await f.readEvents())[1].effect, "CANCEL_SCHEDULED");
      f.p.setTime(new Date(original.expiresAt.getTime()));
      assert.equal((await f.login()).ok, false); assert.equal((await f.access()).ok, false);
      await deliver(f, "customer.subscription.updated");
      assert.equal((await f.readMember()).status, "DISABLED");
    });
    await t.test("an invoice renewed while cancellation is scheduled keeps the paid-invoice audit", async () => {
      const f = await fixture(db); await activate(f); f.p.renew();
      f.p.subscription.cancel_at_period_end = true; f.p.subscription.cancel_at = f.p.subscription.items.data[0].current_period_end;
      await deliver(f, "customer.subscription.updated");
      assert.equal((await f.readEvents())[1].effect, "RENEWED");
      assert.equal((await f.readState()).cancelAtPeriodEnd, true);
    });
    await t.test("immediate cancellation closes access and late paid events cannot resurrect it", async () => {
      const f = await fixture(db), original = await activate(f); cancel(f);
      await deliver(f, "customer.subscription.deleted");
      const stopped = await f.readMember(), state = await f.readState();
      assert.equal(stopped.status, "DISABLED"); assert.ok(stopped.revokedAt); assert.ok(stopped.expiresAt < original.expiresAt);
      assert.equal((await f.access()).ok, false);
      // Simulate a delayed provider read contradicting its terminal history.
      f.p.subscription.status = "active"; f.p.subscription.ended_at = null; f.p.subscription.canceled_at = null;
      await deliver(f, "invoice.paid", { createdAt: new Date(f.p.clock().getTime() - 1000) });
      const final = await f.readMember(); assert.equal(final.status, "DISABLED"); assert.deepEqual(final.revokedAt, stopped.revokedAt);
      assert.equal((await f.readState()).paidThrough.getTime(), state.paidThrough.getTime());
      assert.equal((await f.readEvents()).at(-1).effect, "TERMINAL_IGNORED");
    });
    await t.test("customer credits and changed payment terms cannot block a verified immediate cancellation", async () => {
      const f = await fixture(db); await activate(f); const before = await f.readState();
      f.p.values.customer.balance = -100;
      f.p.subscription.automatic_tax.enabled = true;
      f.p.subscription.items.data[0].price.product = "prod_ChangedAfterPayment";
      cancel(f); await deliver(f, "customer.subscription.deleted");
      const member = await f.readMember(); assert.equal(member.status, "DISABLED");
      assert.equal((await f.access()).ok, false); assert.ok(member.revokedAt);
      assert.deepEqual((await f.readState()).paidThrough, before.paidThrough);
      assert.equal((await f.readEvents()).at(-1).effect, "ENDED");
      assert.equal((await f.readEvents()).at(-1).invoiceId, null);
    });
    await t.test("scheduled cancellation with credits caps only and cannot activate or restore time", async () => {
      const f = await fixture(db); await activate(f);
      f.p.values.customer.balance = -100;
      const cap = new Date(f.p.clock().getTime() + 3600000);
      f.p.subscription.cancel_at = Math.floor(cap.getTime() / 1000);
      await deliver(f, "customer.subscription.updated");
      assert.deepEqual((await f.readMember()).expiresAt, cap);
      assert.equal((await f.access()).ok, true); assert.equal((await f.readEvents()).at(-1).invoiceId, null);
      f.p.subscription.cancel_at = f.p.subscription.items.data[0].current_period_end;
      await deliver(f, "customer.subscription.updated");
      assert.deepEqual((await f.readMember()).expiresAt, cap, "Grant-ineligible cap cannot restore a longer interval");
      const applicant = await fixture(db);
      applicant.p.values.customer.balance = -100;
      applicant.p.subscription.cancel_at = applicant.p.subscription.items.data[0].current_period_end;
      await deliver(applicant, "customer.subscription.updated");
      assert.equal(await applicant.readMember(), null); assert.equal(await applicant.readState(), null);
    });
    await t.test("a cancellation cap without eligible payment cannot renew or resume access", async () => {
      const f = await fixture(db), original = await activate(f); f.p.renew();
      f.p.values.customer.balance = -100; f.p.subscription.cancel_at_period_end = true;
      f.p.subscription.cancel_at = f.p.subscription.items.data[0].current_period_end;
      await deliver(f, "customer.subscription.updated");
      assert.equal((await f.readMember()).status, "DISABLED");
      assert.deepEqual((await f.readMember()).expiresAt, original.expiresAt);
      assert.deepEqual((await f.readState()).paidThrough, original.expiresAt);
      assert.equal((await f.readEvents()).at(-1).invoiceId, null);
      f.p.values.customer.balance = 0;
      await deliver(f, "invoice.paid");
      assert.equal((await f.readMember()).status, "ACTIVE");
      assert.equal((await f.readEvents()).at(-1).effect, "RENEWED");
    });
    await t.test("failed renewal never extends previously paid access", async () => {
      const f = await fixture(db), original = await activate(f); f.p.renew({ paid: false });
      await deliver(f, "invoice.payment_failed");
      const member = await f.readMember(); assert.equal(member.expiresAt.getTime(), original.expiresAt.getTime());
      assert.equal(member.status, "DISABLED"); assert.equal((await f.login()).ok, false);
      assert.equal((await f.readEvents())[1].effect, "PAYMENT_PENDING");
      assert.equal((await f.readState()).paidThrough.getTime(), original.expiresAt.getTime());
    });
    await t.test("unpaid initial subscription and forged webhook do not activate access", async () => {
      const f = await fixture(db);
      assert.equal((await f.billing.ingestWebhook(verified(f, "invoice.paid", { unsigned: true }))).ok, false);
      f.p.subscription.status = "incomplete"; f.p.invoice.status = "open"; f.p.invoice.amount_paid = 0;
      f.p.invoice.amount_remaining = 1500; f.p.invoice.status_transitions.paid_at = null;
      await deliver(f, "invoice.payment_failed");
      assert.equal(await f.readMember(), null); assert.equal(await f.readState(), null); assert.equal((await f.access()).ok, false);
    });
    await t.test("simultaneous duplicate deliveries create one membership and one immutable decision", async () => {
      const f = await fixture(db), proof = verified(f);
      const queued = await Promise.all([f.billing.ingestWebhook(proof), f.billing.ingestWebhook(proof)]);
      assert.ok(queued.every(row => row.ok), JSON.stringify(queued)); assert.equal(queued[0].eventId, queued[1].eventId);
      const processed = await Promise.all(queued.map(row => f.billing.processWebhook({ eventId: row.eventId })));
      assert.ok(processed.every(row => row.ok), JSON.stringify(processed));
      assert.equal(await db.rewardShopperMembership.count({ where: { shopperId: f.shopper.id } }), 1);
      assert.equal((await f.readEvents()).length, 1); assert.equal((await f.readState()).version, 0);
    });
    await t.test("early invoice is picked up by Checkout completion without another invoice delivery", async () => {
      const f = await fixture(db, {}, { openCheckout: true }), early = await queue(f);
      const receiptBefore = await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: early.eventId } });
      assert.equal((await f.billing.processWebhook({ eventId: early.eventId })).code, "CONFLICT");
      assert.equal(await f.readMember(), null);
      const checkout = await deliver(f, "checkout.session.completed");
      const receiptAfter = await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: early.eventId } });
      assert.equal(receiptAfter.status, "PROCESSED"); assert.equal(receiptAfter.attemptId, f.attemptId);
      for (const key of ["id", "eventId", "payloadDigest", "receivedAt", "providerCreatedAt"]) assert.deepEqual(receiptAfter[key], receiptBefore[key]);
      assert.equal((await f.readMember()).status, "ACTIVE");
      assert.equal((await f.readEvents()).length, 1);
      assert.equal((await f.billing.processWebhook({ eventId: checkout.eventId })).ok, true);
      assert.equal((await f.billing.processWebhook({ eventId: early.eventId })).ok, true);
      assert.equal((await f.readEvents()).length, 1, "Redelivery must not duplicate the activation audit");
    });
    await t.test("concurrent first invoice and subscription activation complete with a fresh proof", async () => {
      const f = await fixture(db), invoice = await queue(f), started = latch(), release = latch();
      let reads = 0;
      const delayed = createShopperStripeMembershipService({ db, env: f.p.env, config: f.p.config, clock: f.p.clock,
        provider: { inspectSubscription: async input => {
          reads += 1; const proof = await f.provider.inspectSubscription(input);
          if (reads === 1) { started.resolve(); await bounded(release.promise); } return proof;
        } } });
      const pending = delayed.processWebhook({ eventId: invoice.eventId });
      try {
        await bounded(started.promise); await deliver(f, "customer.subscription.created");
        release.resolve(); assert.equal((await pending).ok, true); assert.equal(reads, 2);
        assert.deepEqual((await f.readEvents()).map(row => [row.effect, row.previousVersion, row.nextVersion]),
          [["ACTIVATED", -1, 0], ["NO_CHANGE", 0, 1]]);
        assert.equal(await db.rewardShopperMembership.count({ where: { shopperId: f.shopper.id } }), 1);
        assert.equal((await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: invoice.eventId } })).status, "PROCESSED");
      } finally { release.resolve(); await pending; }
    });
    await t.test("Checkout redelivery picks up pending invoice after reopening the local gate without reviving a canceled subscription", async () => {
      const f = await fixture(db, {}, { openCheckout: true }), invoice = await queue(f);
      assert.equal((await f.billing.processWebhook({ eventId: invoice.eventId })).code, "CONFLICT");
      f.p.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "false";
      const checkout = await queue(f, "checkout.session.completed");
      assert.equal((await f.billing.processWebhook({ eventId: checkout.eventId })).ok, false);
      assert.equal((await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: checkout.eventId } })).status, "PROCESSED");
      assert.equal((await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: invoice.eventId } })).status, "PENDING");
      cancel(f); f.p.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "true";
      assert.equal((await f.billing.processWebhook({ eventId: checkout.eventId })).ok, true);
      const saved = await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: invoice.eventId } });
      assert.equal(saved.status, "PROCESSED"); assert.equal(saved.reasonCode, "NO_PAID_MEMBERSHIP");
      assert.equal(await f.readMember(), null); assert.equal((await f.readEvents()).length, 0);
    });
    await t.test("serialization rollback discards its decision and refetches provider proof before committing once", async () => {
      const f = await fixture(db), event = await queue(f); let decisions = 0, reads = 0;
      const wrappedDb = new Proxy(db, { get(target, key) {
        if (key === "$transaction") return (callback, options) => target.$transaction(async tx => callback(new Proxy(tx, { get(client, property) {
          if (property === "rewardShopperStripeMembershipEvent") return new Proxy(client[property], { get(delegate, method) {
            if (method === "create") return async args => {
              const row = await delegate.create(args); decisions += 1;
              if (decisions === 1) throw Object.assign(new Error("synthetic serialization rollback after writes"), { code: "P2034" });
              return row;
            };
            const value = delegate[method]; return typeof value === "function" ? value.bind(delegate) : value;
          } });
          const value = client[property]; return typeof value === "function" ? value.bind(client) : value;
        } })), options);
        const value = target[key]; return typeof value === "function" ? value.bind(target) : value;
      } });
      const service = createShopperStripeMembershipService({ db: wrappedDb, env: f.p.env, config: f.p.config, clock: f.p.clock,
        provider: { inspectSubscription: async input => { reads += 1; return f.provider.inspectSubscription(input); } } });
      assert.equal((await service.processWebhook({ eventId: event.eventId })).ok, true);
      assert.equal(reads, 2); assert.equal(decisions, 2);
      assert.equal((await f.readEvents()).length, 1); assert.equal((await f.readState()).version, 0);
      assert.equal((await f.readMember()).version, 1);
    });
    await t.test("serialization retries fetch new evidence and stop after three attempts", async () => {
      const f = await fixture(db), event = await queue(f); let transactions = 0, reads = 0;
      const wrappedDb = new Proxy(db, { get(target, key) {
        if (key === "$transaction") return async () => { transactions += 1; throw Object.assign(new Error("synthetic serialization failure"), { code: "P2034" }); };
        const value = target[key]; return typeof value === "function" ? value.bind(target) : value;
      } });
      const service = createShopperStripeMembershipService({ db: wrappedDb, env: f.p.env, config: f.p.config, clock: f.p.clock,
        provider: { inspectSubscription: async input => { reads += 1; return f.provider.inspectSubscription(input); } } });
      assert.equal((await service.processWebhook({ eventId: event.eventId })).code, "CONFLICT");
      assert.equal(transactions, 3); assert.equal(reads, 3);
      assert.equal(await f.readMember(), null); assert.equal((await f.readEvents()).length, 0);
      assert.equal((await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: event.eventId } })).status, "PENDING");
      assert.equal((await f.billing.processWebhook({ eventId: event.eventId })).ok, true);
      assert.equal((await f.readEvents()).length, 1);
    });
    await t.test("caller catch-up deadline expiring after writes rolls back membership, decision and receipt", async () => {
      const f = await fixture(db), event = await queue(f); let expired = false;
      const wrappedDb = new Proxy(db, { get(target, key) {
        if (key === "$transaction") return (callback, options) => target.$transaction(async tx => callback(new Proxy(tx, { get(client, property) {
          if (property === "rewardShopperStripeMembershipEvent") return new Proxy(client[property], { get(delegate, method) {
            if (method === "create") return async args => {
              const row = await delegate.create(args);
              assert.equal(await client.rewardShopperMembership.count({ where: { shopperId: f.shopper.id } }), 1);
              expired = true; return row;
            };
            const value = delegate[method]; return typeof value === "function" ? value.bind(delegate) : value;
          } });
          const value = client[property]; return typeof value === "function" ? value.bind(client) : value;
        } })), options);
        const value = target[key]; return typeof value === "function" ? value.bind(target) : value;
      } });
      const service = createShopperStripeMembershipService({ db: wrappedDb, env: f.p.env, config: f.p.config, clock: f.p.clock, provider: f.provider });
      const result = await service.processWebhook({ eventId: event.eventId }, () => { if (expired) throw Error("Synthetic caller deadline expired"); });
      assert.equal(expired, true); assert.equal(result.code, "UNAVAILABLE");
      assert.equal(await f.readMember(), null); assert.equal(await f.readState(), null); assert.equal((await f.readEvents()).length, 0);
      assert.equal((await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: event.eventId } })).status, "PENDING");
    });
    await t.test("caller closure between retries prevents another provider request", async () => {
      const f = await fixture(db), event = await queue(f); let expired = false, reads = 0;
      const wrappedDb = new Proxy(db, { get(target, key) {
        if (key === "$transaction") return async () => { expired = true; throw Object.assign(new Error("synthetic serialization conflict"), { code: "P2034" }); };
        const value = target[key]; return typeof value === "function" ? value.bind(target) : value;
      } });
      const service = createShopperStripeMembershipService({ db: wrappedDb, env: f.p.env, config: f.p.config, clock: f.p.clock,
        provider: { inspectSubscription: async input => { reads += 1; return f.provider.inspectSubscription(input); } } });
      const result = await service.processWebhook({ eventId: event.eventId }, () => { if (expired) throw Error("Synthetic caller closed"); });
      assert.equal(result.code, "UNAVAILABLE"); assert.equal(reads, 1); assert.equal(await f.readMember(), null);
      assert.equal((await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: event.eventId } })).status, "PENDING");
    });
    await t.test("current provider state wins over reordered old deliveries", async () => {
      const f = await fixture(db); await activate(f);
      const oldCreatedAt = f.p.clock(); f.p.renew(); await deliver(f);
      const through = (await f.readState()).paidThrough;
      await deliver(f, "invoice.payment_failed", { objectId: "in_OlderUnpaidInvoice", createdAt: oldCreatedAt });
      assert.equal((await f.readMember()).expiresAt.getTime(), through.getTime());
      assert.equal((await f.readState()).paidThrough.getTime(), through.getTime());
      assert.equal((await f.readState()).version, 2);
    });
    await t.test("in-flight older renewal cannot overwrite a committed cancellation", async () => {
      const f = await fixture(db); await activate(f); f.p.renew();
      const queued = await queue(f), started = latch(), release = latch(); let reads = 0;
      const delayedProvider = { inspectSubscription: async input => {
        reads += 1;
        const proof = await f.provider.inspectSubscription(input); started.resolve(); await bounded(release.promise); return proof;
      } };
      const delayed = createShopperStripeMembershipService({ db, env: f.p.env, config: f.p.config, provider: delayedProvider, clock: f.p.clock });
      const pending = delayed.processWebhook({ eventId: queued.eventId });
      try {
        await bounded(started.promise); cancel(f); await deliver(f, "customer.subscription.deleted");
        release.resolve(); assert.equal((await pending).ok, true); assert.equal(reads, 2);
        assert.equal((await f.readMember()).status, "DISABLED");
        assert.equal((await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: queued.eventId } })).status, "PROCESSED");
        assert.equal((await f.readEvents()).at(-1).effect, "TERMINAL_IGNORED");
        assert.equal((await f.billing.processWebhook({ eventId: queued.eventId })).ok, true);
        assert.equal((await f.readMember()).status, "DISABLED");
      } finally { release.resolve(); await pending; }
    });
    await t.test("manual pilot membership remains byte-for-byte unchanged and cannot be adopted", async () => {
      const f = await fixture(db), now = f.p.clock();
      const manual = await db.rewardShopperMembership.create({ data: { shopperId: f.shopper.id, status: "ACTIVE",
        source: "MANUAL_INTERNAL", startsAt: new Date(now - 1000), expiresAt: new Date(+now + 3600000), updatedAt: now } });
      const event = await queue(f), result = await f.billing.processWebhook({ eventId: event.eventId });
      assert.equal(result.code, "FORBIDDEN"); assert.deepEqual(await f.readMember(), manual); assert.equal(await f.readState(), null);
    });
    await t.test("unmapped customer and foreign subscription cannot grant another shopper's membership", async () => {
      const f = await fixture(db), event = await deliver(f, "invoice.paid", { customerId: `cus_${tag()}` });
      assert.equal((await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: event.eventId } })).reasonCode, "UNMAPPED_CUSTOMER");
      await deliver(f, "customer.subscription.updated", { objectId: `sub_${tag()}` });
      assert.equal(await f.readMember(), null); assert.equal(await f.readState(), null);
      const other = await fixture(db);
      const wrong = await queue(f, "invoice.paid", { customerId: other.p.customerId });
      const result = await f.billing.processWebhook({ eventId: wrong.eventId });
      assert.equal(result.ok, false); assert.equal(await f.readMember(), null); assert.equal(await other.readMember(), null);
    });
    await t.test("disabled policy, changed authority and revoked sessions fail closed", async () => {
      const f = await fixture(db), event = await queue(f);
      f.p.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "false";
      assert.equal((await f.membershipService.processWebhook({ eventId: event.eventId })).code, "FEATURE_DISABLED");
      assert.equal(await f.readMember(), null);
      f.p.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "true";
      await db.rewardShopper.update({ where: { id: f.shopper.id }, data: { authVersion: { increment: 1 } } });
      assert.equal((await f.membershipService.processWebhook({ eventId: event.eventId })).code, "FORBIDDEN");
      assert.equal(await f.readMember(), null);
      const active = await fixture(db); await activate(active);
      active.p.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "false";
      assert.equal((await active.access()).ok, false);
      active.p.env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "true";
      const session = await db.rewardShopperSession.findUnique({ where: { tokenHash: hashShopperSessionToken(active.shopperToken, active.p.env.SESSION_SECRET) } });
      await db.rewardShopperSession.update({ where: { id: session.id }, data: { revokedAt: active.p.clock() } });
      assert.equal((await active.access()).ok, false);
    });
    await t.test("policy closure during a provider read leaves webhook pending and writes no access", async () => {
      const f = await fixture(db, { beforeRead: (key, { env }) => { if (key === "subscription") env.RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED = "false"; } });
      const event = await queue(f), result = await f.billing.processWebhook({ eventId: event.eventId });
      assert.equal(result.ok, false); assert.equal(await f.readMember(), null); assert.equal(await f.readState(), null);
      assert.equal((await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: event.eventId } })).status, "PENDING");
    });
    await t.test("pilot allowlist removal after state and decision writes rolls back all access and receipt changes", async () => {
      const f = await fixture(db), event = await queue(f), originalEnv = { ...f.p.env };
      const org = await db.organisation.create({ data: { name: "Synthetic membership allowlist fixture", slug: `membership-${tag()}` } });
      await db.rewardPilotShopperEnrollment.create({ data: { shopperId: f.shopper.id, organisationId: org.id,
        createdByUserId: "synthetic-membership-operator", createdAt: f.p.clock() } });
      Object.assign(f.p.env, { ...pilotWindowFixture(), RUVANAS_PRIVATE_PREVIEW_ENABLED: "1",
        RUVANAS_PRIVATE_PREVIEW_ALLOWED_EMAILS: "operator@example.invalid",
        RUVANAS_PRIVATE_PREVIEW_ADMIN_EMAIL: "operator@example.invalid", RUVANAS_PUBLIC_URL: "https://preview.example.invalid",
        RUVANAS_RETAIL_REWARDS_PILOT_ADMIN_ENABLED: "true", RUVANAS_RETAIL_REWARDS_PILOT_PREVIEW_ENABLED: "true",
        RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS: JSON.stringify([org.id]) });
      let removalApplied = false;
      const wrappedDb = new Proxy(db, { get(target, key) {
        if (key === "$transaction") return (callback, options) => target.$transaction(async tx => {
          const wrappedTx = new Proxy(tx, { get(client, property) {
            if (property === "rewardShopperStripeMembershipEvent") return new Proxy(client[property], { get(delegate, method) {
              if (method === "create") return async args => {
                const row = await delegate.create(args);
                assert.equal(await client.rewardShopperStripeMembership.count({ where: { bindingId: f.binding.id } }), 1);
                assert.equal(await client.rewardShopperMembership.count({ where: { shopperId: f.shopper.id } }), 1);
                // This is the fixture's isolated env object, never process.env or a hosted flag.
                f.p.env.RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS = JSON.stringify([`removed-${tag()}`]);
                removalApplied = true; return row;
              };
              const value = delegate[method]; return typeof value === "function" ? value.bind(delegate) : value;
            } });
            const value = client[property]; return typeof value === "function" ? value.bind(client) : value;
          } });
          return callback(wrappedTx);
        }, options);
        const value = target[key]; return typeof value === "function" ? value.bind(target) : value;
      } });
      try {
        const service = createShopperStripeMembershipService({ db: wrappedDb, env: f.p.env, config: f.p.config,
          provider: f.provider, clock: f.p.clock });
        const result = await service.processWebhook({ eventId: event.eventId });
        assert.equal(removalApplied, true, "The allowlist must close only after real member/state/decision writes");
        assert.equal(result.code, "FORBIDDEN"); assert.equal(await f.readMember(), null); assert.equal(await f.readState(), null);
        assert.equal((await f.readEvents()).length, 0);
        assert.equal((await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: event.eventId } })).status, "PENDING");
      } finally {
        for (const key of Object.keys(f.p.env)) if (!(key in originalEnv)) delete f.p.env[key];
        Object.assign(f.p.env, originalEnv);
      }
    });
    await t.test("SQL rejects provenance gaps, source conversion, state rewind and audit mutation", async () => {
      const f = await fixture(db); await activate(f); const state = await f.readState(), member = await f.readMember(), [event] = await f.readEvents();
      const rollback = new Error("ROLLBACK_OWNED_MEMBERSHIP_SCHEMA_PROBES");
      try {
        await db.$transaction(async tx => {
          await verify(tx);
          await rejectsSql(tx, 'UPDATE "RewardShopperMembership" SET "source"=\'MANUAL_INTERNAL\',"version"="version"+1 WHERE "id"=$1', [member.id], "55000");
          await rejectsSql(tx, 'UPDATE "RewardShopperStripeMembership" SET "version"="version"+2 WHERE "id"=$1', [state.id], "55000");
          await rejectsSql(tx, 'UPDATE "RewardShopperStripeMembership" SET "paidThrough"="paidThrough"-interval \'1 second\',"version"="version"+1 WHERE "id"=$1', [state.id], "55000");
          await rejectsSql(tx, 'UPDATE "RewardShopperStripeMembership" SET "providerObservedAt"="providerObservedAt"-interval \'1 second\',"version"="version"+1 WHERE "id"=$1', [state.id], "55000");
          await rejectsSql(tx, 'UPDATE "RewardShopperStripeMembership" SET "version"="version"+1 WHERE "id"=$1', [state.id], "23514");
          await rejectsSql(tx, 'UPDATE "RewardShopperStripeMembershipEvent" SET "effect"=\'NO_CHANGE\' WHERE "id"=$1', [event.id], "55000");
          await rejectsSql(tx, 'DELETE FROM "RewardShopperStripeMembershipEvent" WHERE "id"=$1', [event.id], "55000");
          await rejectsSql(tx, 'DELETE FROM "RewardShopperStripeMembership" WHERE "id"=$1', [state.id], "55000");
          await rejectsSql(tx, 'TRUNCATE TABLE "RewardShopperStripeMembershipEvent"', [], "55000");
          const isolated = await tx.rewardShopper.create({ data: { status: "ACTIVE" } });
          await rejectsSql(tx, 'INSERT INTO "RewardShopperMembership" ("id","shopperId","status","source","startsAt","expiresAt","updatedAt") VALUES ($1,$2,\'ACTIVE\',\'STRIPE_TEST\',$3,$4,$5)',
            [tag(), isolated.id, member.startsAt, member.expiresAt, f.p.clock()], "23514");
          const manual = await tx.rewardShopperMembership.create({ data: { shopperId: isolated.id, status: "ACTIVE", startsAt: member.startsAt, expiresAt: member.expiresAt } });
          await rejectsSql(tx, 'UPDATE "RewardShopperMembership" SET "source"=\'STRIPE_TEST\',"version"="version"+1 WHERE "id"=$1', [manual.id], "55000");
          throw rollback;
        }, { isolationLevel: "Serializable", timeout: 20000 });
      } catch (error) { if (error !== rollback) throw error; }
      assert.deepEqual(await f.readState(), state); assert.deepEqual(await f.readMember(), member); assert.deepEqual(await f.readEvents(), [event]);
    });
    for (const stoppedStatus of ["unpaid", "paused"]) {
      await t.test(`${stoppedStatus} access stays closed without paid proof and resumes only with current same-period proof`, async () => {
        const f = await fixture(db), original = await activate(f), originalState = await f.readState();
        f.p.setTime(new Date(f.p.clock().getTime() + 1000));
        f.p.subscription.status = stoppedStatus;
        await deliver(f, "customer.subscription.updated");
        const stopped = await f.readMember();
        assert.equal(stopped.status, "DISABLED"); assert.equal(stopped.revokedAt, null);
        assert.ok(stopped.expiresAt < original.expiresAt);
        assert.equal((await f.access()).ok, false);

        const paidInvoiceId = f.p.subscription.latest_invoice;
        f.p.subscription.latest_invoice = null;
        for (const reportedStatus of ["active", "past_due"]) {
          f.p.setTime(new Date(f.p.clock().getTime() + 1000));
          f.p.subscription.status = reportedStatus;
          await deliver(f, "customer.subscription.updated");
          const denied = await f.readMember(), state = await f.readState();
          assert.equal(denied.status, "DISABLED", `${reportedStatus} without a paid invoice cannot restore access`);
          assert.equal(denied.expiresAt.getTime(), stopped.expiresAt.getTime());
          assert.equal(state.status, stoppedStatus);
          assert.equal(state.paidThrough.getTime(), originalState.paidThrough.getTime());
          assert.equal((await f.readEvents()).at(-1).invoiceId, null);
          assert.equal((await f.access()).ok, false);
          assert.equal((await f.login()).ok, false);
        }

        f.p.setTime(new Date(f.p.clock().getTime() + 1000));
        f.p.subscription.status = "active"; f.p.subscription.latest_invoice = paidInvoiceId;
        await deliver(f, "customer.subscription.updated");
        const resumed = await f.readMember(), state = await f.readState(), history = await f.readEvents();
        assert.equal(resumed.id, original.id); assert.equal(resumed.status, "ACTIVE");
        assert.equal(resumed.revokedAt, null); assert.equal(state.status, "active");
        assert.equal(resumed.startsAt.getTime(), original.startsAt.getTime());
        assert.equal(resumed.expiresAt.getTime(), original.expiresAt.getTime());
        assert.equal(state.paidThrough.getTime(), originalState.paidThrough.getTime());
        assert.equal(history.at(-1).invoiceId, paidInvoiceId);
        assert.deepEqual(history.map(row => row.nextVersion), [0, 1, 2, 3, 4]);
        assert.equal((await f.access()).ok, true); assert.equal((await f.login()).ok, true);
      });
    }
    assert.deepEqual(await financialCounts(db), moneyBefore, "Membership processing must not fabricate or rewrite payment/refund history");
  } finally { await db.$disconnect(); }
});
