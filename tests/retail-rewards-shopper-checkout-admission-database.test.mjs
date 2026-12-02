import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHmac } from "node:crypto";
import { openStripeBillingDatabase } from "./fixtures/rewards-stripe-billing-database-target.mjs";
import { createShopperAuthService, hashShopperInvitationToken } from "../lib/retail-rewards/shopper-auth-service.mjs";
import { hashShopperSessionToken, requireRewardShopperAccess } from "../lib/retail-rewards/shopper-access.mjs";
import { createShopperCheckoutAccess } from "../lib/retail-rewards/shopper-checkout-admission.mjs";
import { createShopperPaymentAccess } from "../lib/retail-rewards/shopper-payment-access.mjs";
import { createShopperStripeBillingService } from "../lib/retail-rewards/shopper-stripe-billing-service.mjs";
import { verifyShopperStripeWebhook, SHOPPER_STRIPE_WEBHOOK_API_VERSION } from "../lib/retail-rewards/shopper-stripe-webhook-verifier.mjs";

const requested = process.env.RUVANAS_STRIPE_BILLING_DATABASE_TEST !== undefined;
const NOW = new Date("2026-12-02T12:00:00.000Z"), DAY = 86_400_000;
const PASSWORD = "Synthetic local checkout admission password";
const SECRET = "whsec_SyntheticAdmissionWebhookSecretForTestsOnly";
const suffix = () => randomUUID().replaceAll("-", "");
const latch = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function bounded(promise, message) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message || "Synthetic fixture timed out")), 4000);
  })]); } finally { clearTimeout(timer); }
}

async function fixture(db, { prepareBinding = true, onCreate } = {}) {
  const tag = suffix(), before = new Date(NOW.getTime() - 3_600_000), after = new Date(NOW.getTime() + 3_600_000);
  const env = { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
    RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true",
    RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED: "true", RUVANAS_RETAIL_REWARDS_CHECKOUT_ADMISSION_TEST_ENABLED: "true",
    RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID: "acct_CheckoutAdmission", SESSION_SECRET: "Synthetic-local-checkout-admission-secret-not-hosted" };
  const config = { accountId: env.RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID, priceId: "price_Admission",
    productId: "prod_Admission", currency: "EUR", unitAmountMinor: 1500 };
  const shopper = await db.rewardShopper.create({ data: { status: "DISABLED", createdAt: before } });
  const token = randomBytes(32).toString("hex"), email = `checkout-admission-${tag}@example.invalid`;
  const invitation = await db.rewardShopperInvitation.create({ data: { shopperId: shopper.id, emailCanonical: email,
    tokenHash: hashShopperInvitationToken(token, env.SESSION_SECRET), authVersion: shopper.authVersion,
    createdAt: before, expiresAt: after } });
  // Use the real ordinary SUPER_ADMIN authority loader and binding service.
  // This is private fixture preparation, never a public shopper creation path.
  const operator = await db.user.create({ data: { email: `admission-operator-${tag}@example.invalid`,
    passwordHash: "synthetic-no-login", role: "SUPER_ADMIN" } });
  const operatorToken = randomBytes(32).toString("hex");
  await db.session.create({ data: { userId: operator.id,
    tokenHash: createHmac("sha256", env.SESSION_SECRET).update(operatorToken).digest("hex"), authMethod: "PASSWORD",
    createdAt: before, lastSeenAt: before, expiresAt: after } });
  const f = { db, env, config, shopper, invitation, token, email, shopperToken: undefined, now: NOW,
    customerId: `cus_${tag}`, values: new Map(), providerCalls: [] };
  const clock = () => f.now;
  const operatorAccess = createShopperPaymentAccess({ db, env, operatorToken, clock });
  f.access = client => createShopperCheckoutAccess({ db, env, shopperToken: f.shopperToken, clock }).loadShopper(client);
  f.provider = {
    async preflightCustomer(input) { assert.equal(input.customerId, f.customerId); f.providerCalls.push("preflight"); },
    async createSession(input) {
      assert.equal(input.customerId, f.customerId); f.providerCalls.push("create");
      const value = { sessionId: `cs_test_${suffix()}`, customerId: f.customerId, expiresAt: input.expiresAt,
        status: "open", paymentStatus: "unpaid", subscriptionId: null,
        url: "https://checkout.stripe.com/c/pay/synthetic" };
      f.values.set(value.sessionId, value);
      await onCreate?.({ f, input, value });
      return value;
    },
    async retrieveSession(input) {
      assert.equal(input.customerId, f.customerId); f.providerCalls.push("retrieve");
      const value = f.values.get(input.sessionId); assert.ok(value); return value;
    }
  };
  f.service = createShopperStripeBillingService({ db, env, config, provider: f.provider, loadShopper: f.access,
    loadOperator: operatorAccess.loadOperator, clock });
  if (prepareBinding) {
    const binding = await f.service.bindCustomer({ shopperId: shopper.id, customerId: f.customerId });
    assert.equal(binding.ok, true, JSON.stringify(binding)); f.bindingId = binding.bindingId;
  }
  f.auth = createShopperAuthService({ db, env, clock });
  f.accept = async () => {
    const result = await f.auth.acceptInvite({ token, password: PASSWORD });
    if (result.ok) {
      f.shopperToken = result.rawSessionToken;
      f.session = await db.rewardShopperSession.findUnique({ where: { tokenHash: hashShopperSessionToken(f.shopperToken, env.SESSION_SECRET) } });
    }
    return result;
  };
  return f;
}

async function noCouponOrPaymentEntitlement(f) {
  assert.equal(await f.db.rewardShopperMembership.findUnique({ where: { shopperId: f.shopper.id } }), null);
  assert.equal(await f.db.rewardShopperBillingBinding.findUnique({ where: { shopperId: f.shopper.id } }), null);
  assert.equal(await f.db.rewardShopperPaymentEvent.count({ where: { shopperId: f.shopper.id } }), 0);
  assert.equal(await f.db.rewardShopperPaymentReconciliation.count({ where: { shopperId: f.shopper.id } }), 0);
  const shared = await requireRewardShopperAccess({ db: f.db, env: f.env, token: f.shopperToken, clock: () => f.now });
  const ledger = await createShopperPaymentAccess({ db: f.db, env: f.env, shopperToken: f.shopperToken, clock: () => f.now }).loadShopper();
  assert.equal(shared.ok, false); assert.equal(ledger.ok, false);
}

async function noAcceptance(f) {
  const shopper = await f.db.rewardShopper.findUnique({ where: { id: f.shopper.id } });
  const invitation = await f.db.rewardShopperInvitation.findUnique({ where: { id: f.invitation.id } });
  assert.equal(shopper.status, "DISABLED"); assert.equal(invitation.acceptedAt, null);
  assert.equal(await f.db.rewardShopperCredential.count({ where: { shopperId: shopper.id } }), 0);
  assert.equal(await f.db.rewardShopperSession.count({ where: { shopperId: shopper.id } }), 0);
}

function verifiedPaidEvent(f, value) {
  const timestamp = Math.floor(f.now.getTime() / 1000);
  const rawBody = Buffer.from(JSON.stringify({ id: `evt_${suffix()}`, object: "event", type: "checkout.session.completed",
    created: timestamp, livemode: false, api_version: SHOPPER_STRIPE_WEBHOOK_API_VERSION,
    data: { object: { id: value.sessionId, object: "checkout.session", livemode: false, mode: "subscription", customer: f.customerId } } }));
  const signature = `t=${timestamp},v1=${createHmac("sha256", SECRET).update(String(timestamp)).update(".").update(rawBody).digest("hex")}`;
  const proof = verifyShopperStripeWebhook({ rawBody, signature, secret: SECRET, clock: () => f.now });
  assert.ok(proof); return proof;
}

function pausedParentLockDatabase(db, shopperId) {
  const reached = latch(), release = latch(), stats = { intercepted: false, rootMembershipReads: 0 };
  const wrapped = new Proxy(db, { get(target, key) {
    if (key === "rewardShopperMembership") return new Proxy(target[key], { get(model, property) {
      if (property === "findUnique") return (...args) => { stats.rootMembershipReads++; return model.findUnique(...args); };
      const value = model[property]; return typeof value === "function" ? value.bind(model) : value;
    } });
    if (key === "$transaction") return (callback, options) => target.$transaction(async tx => {
      const inner = new Proxy(tx, { get(client, property) {
        if (property === "$queryRaw") return async (parts, ...values) => {
          if (!stats.intercepted && parts.join("?").includes('FROM "RewardShopper"')) {
            stats.intercepted = true;
            // Deliberately establish the old SERIALIZABLE snapshot before a
            // concurrent READ COMMITTED insertion commits outside this client.
            assert.equal(await client.rewardShopperMembership.findUnique({ where: { shopperId } }), null);
            reached.resolve(); await release.promise;
          }
          return client.$queryRaw(parts, ...values);
        };
        const value = client[property]; return typeof value === "function" ? value.bind(client) : value;
      } });
      return callback(inner);
    }, options);
    const value = target[key]; return typeof value === "function" ? value.bind(target) : value;
  } });
  return { wrapped, reached, release, stats };
}

test("PostgreSQL16 invited unpaid shopper Checkout admission remains separate from coupon authority", {
  skip: !requested && "Requires the explicitly owned Stripe billing PostgreSQL16 fixture.", timeout: 60_000
}, async t => {
  const { db } = await openStripeBillingDatabase(process.env);
  try {
    await t.test("invitation, later password login and own Checkout work without a membership or payment ledger", async () => {
      const f = await fixture(db), accepted = await f.accept();
      assert.equal(accepted.ok, true, accepted.code); assert.equal(accepted.checkoutOnly, true);
      assert.equal(accepted.expiresAt - NOW, DAY); await noCouponOrPaymentEntitlement(f);
      const login = await f.auth.login({ email: f.email, password: PASSWORD });
      assert.equal(login.ok, true, login.code); assert.equal(login.checkoutOnly, true);
      f.shopperToken = login.rawSessionToken;
      assert.equal(await db.rewardShopperSession.count({ where: { shopperId: f.shopper.id } }), 2);
      assert.deepEqual(await f.access(), { ok: true, shopperId: f.shopper.id,
        sessionId: (await db.rewardShopperSession.findUnique({ where: { tokenHash: hashShopperSessionToken(f.shopperToken, f.env.SESSION_SECRET) } })).id,
        scope: "STRIPE_TEST_CHECKOUT", bindingId: f.bindingId, invitationId: f.invitation.id });
      const before = f.providerCalls.length;
      const overview = await f.service.checkoutOverview(); assert.equal(overview.ok, true, JSON.stringify(overview));
      assert.equal(overview.attempt, null); assert.equal(f.providerCalls.length, before);
      const checkout = await f.service.createCheckout({ requestKey: randomUUID() });
      assert.equal(checkout.ok, true, JSON.stringify(checkout)); assert.equal(checkout.attempt.status, "OPEN");
      assert.equal(checkout.attempt.membershipChanged, false); assert.match(checkout.checkoutUrl, /^https:\/\/checkout\.stripe\.com\//);
      const status = await f.service.checkoutStatus({ attemptId: checkout.attempt.id }); assert.equal(status.ok, true);
      const other = await fixture(db); assert.equal((await other.accept()).ok, true);
      assert.equal((await other.service.checkoutStatus({ attemptId: checkout.attempt.id })).code, "FORBIDDEN");
      assert.equal((await other.service.checkoutOverview()).attempt, null);
      await noCouponOrPaymentEntitlement(f); await noCouponOrPaymentEntitlement(other);
    });

    await t.test("verified paid sandbox completion records Checkout state without creating coupon membership or paid history", async () => {
      const f = await fixture(db); assert.equal((await f.accept()).ok, true);
      const checkout = await f.service.createCheckout({ requestKey: randomUUID() }); assert.equal(checkout.ok, true, JSON.stringify(checkout));
      const [opened] = f.values.values();
      const complete = { ...opened, status: "complete", paymentStatus: "paid", subscriptionId: `sub_${suffix()}` };
      f.values.set(complete.sessionId, complete);
      const receipt = await f.service.ingestWebhook(verifiedPaidEvent(f, complete)); assert.equal(receipt.ok, true, JSON.stringify(receipt));
      const processed = await f.service.processWebhook({ eventId: receipt.eventId }); assert.equal(processed.ok, true, JSON.stringify(processed));
      const status = await f.service.checkoutStatus({ attemptId: checkout.attempt.id });
      assert.equal(status.ok, true); assert.equal(status.attempt.status, "COMPLETE"); assert.equal(status.attempt.paymentStatus, "paid");
      assert.equal(status.attempt.membershipChanged, false); await noCouponOrPaymentEntitlement(f);
      assert.equal((await f.access()).scope, "STRIPE_TEST_CHECKOUT");
    });

    await t.test("missing binding, another configured account and existing expired membership cannot activate an unpaid invitation", async () => {
      const unprepared = await fixture(db, { prepareBinding: false });
      assert.equal((await unprepared.accept()).code, "INVITATION_UNAVAILABLE"); await noAcceptance(unprepared);
      const wrongAccount = await fixture(db); wrongAccount.env.RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID = "acct_Other";
      assert.equal((await wrongAccount.accept()).code, "INVITATION_UNAVAILABLE"); await noAcceptance(wrongAccount);
      const expired = await fixture(db);
      await db.rewardShopperMembership.create({ data: { shopperId: expired.shopper.id, status: "ACTIVE",
        startsAt: new Date(NOW.getTime() - DAY), expiresAt: NOW } });
      assert.equal((await expired.accept()).code, "INVITATION_UNAVAILABLE"); await noAcceptance(expired);
    });

    await t.test("suspension, expired session and an existing invalid membership close Checkout access", async () => {
      for (const change of [async f => db.rewardShopper.update({ where: { id: f.shopper.id }, data: { status: "SUSPENDED" } }),
        async f => { f.now = new Date(NOW.getTime() + DAY); },
        async f => db.rewardShopperMembership.create({ data: { shopperId: f.shopper.id, status: "DISABLED",
          startsAt: NOW, expiresAt: new Date(NOW.getTime() + DAY) } })]) {
        const f = await fixture(db); assert.equal((await f.accept()).ok, true);
        await change(f); const calls = f.providerCalls.length;
        assert.equal((await f.access()).ok, false);
        assert.equal((await f.service.createCheckout({ requestKey: randomUUID() })).ok, false);
        assert.equal(f.providerCalls.length, calls);
        assert.equal(await db.rewardShopperStripeCheckoutAttempt.count({ where: { shopperId: f.shopper.id } }), 0);
      }
    });

    await t.test("session or accepted-invitation revocation during the provider wait withholds the redirect and preserves the pending intent", async () => {
      for (const revoke of [f => db.rewardShopperSession.update({ where: { id: f.session.id }, data: { revokedAt: NOW } }),
        f => db.rewardShopperInvitation.update({ where: { id: f.invitation.id }, data: { revokedAt: NOW } })]) {
        const started = latch(), release = latch();
        const f = await fixture(db, { onCreate: async () => { started.resolve(); await release.promise; } });
        assert.equal((await f.accept()).ok, true);
        const creating = f.service.createCheckout({ requestKey: randomUUID() });
        try {
          await bounded(started.promise, "Provider wait was not reached"); await revoke(f); release.resolve();
          const result = await bounded(creating); assert.equal(result.ok, false); assert.equal(result.checkoutUrl, undefined);
          const attempts = await db.rewardShopperStripeCheckoutAttempt.findMany({ where: { shopperId: f.shopper.id } });
          assert.equal(attempts.length, 1); assert.equal(attempts[0].status, "CREATING");
          assert.equal(attempts[0].providerSessionId, null); await noCouponOrPaymentEntitlement(f);
        } finally { release.resolve(); await bounded(creating); }
      }
    });

    for (const operation of ["invitation", "login", "checkout"]) {
      await t.test(`a membership inserted after the ${operation} snapshot vetoes unpaid admission before any session or Checkout write`, async () => {
        const f = await fixture(db);
        if (operation !== "invitation") assert.equal((await f.accept()).ok, true);
        const sessionsBefore = await db.rewardShopperSession.count({ where: { shopperId: f.shopper.id } });
        const { wrapped, reached, release, stats } = pausedParentLockDatabase(db, f.shopper.id);
        const auth = createShopperAuthService({ db: wrapped, env: f.env, clock: () => NOW });
        const billing = createShopperStripeBillingService({ db: wrapped, env: f.env, config: f.config, provider: f.provider,
          loadShopper: createShopperCheckoutAccess({ db: wrapped, env: f.env, shopperToken: f.shopperToken, clock: () => NOW }).loadShopper,
          clock: () => NOW });
        const pending = operation === "invitation" ? auth.acceptInvite({ token: f.token, password: PASSWORD }) :
          operation === "login" ? auth.login({ email: f.email, password: PASSWORD }) : billing.createCheckout({ requestKey: randomUUID() });
        try {
          await bounded(reached.promise, `${operation} snapshot was not reached`);
          await db.rewardShopperMembership.create({ data: { shopperId: f.shopper.id, status: "ACTIVE",
            startsAt: new Date(NOW.getTime() - DAY), expiresAt: NOW } });
          release.resolve();
          const result = await bounded(pending);
          assert.equal(result.ok, false, "A committed membership must veto unpaid admission.");
          assert.equal(result.code, operation === "invitation" ? "INVITATION_UNAVAILABLE" : operation === "login" ? "AUTH_FAILED" : "FORBIDDEN");
          assert.ok(stats.rootMembershipReads >= 1, "The existing snapshot must be checked against a fresh denial-only read.");
          assert.equal(await db.rewardShopperSession.count({ where: { shopperId: f.shopper.id } }), sessionsBefore);
          assert.equal(await db.rewardShopperStripeCheckoutAttempt.count({ where: { shopperId: f.shopper.id } }), 0);
          assert.equal(f.providerCalls.includes("create"), false);
          if (operation === "invitation") await noAcceptance(f);
        } finally { release.resolve(); await bounded(pending); }
      });
    }
  } finally { await db.$disconnect(); }
});
