import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes, createHash, createHmac } from "node:crypto";
import path from "node:path";
import { stripeBillingDatabaseTarget, openStripeBillingDatabase } from "./fixtures/rewards-stripe-billing-database-target.mjs";
import { createShopperStripeBillingService } from "../lib/retail-rewards/shopper-stripe-billing-service.mjs";
import { createShopperPaymentAccess } from "../lib/retail-rewards/shopper-payment-access.mjs";
import { hashShopperSessionToken } from "../lib/retail-rewards/shopper-access.mjs";
import { verifyShopperStripeWebhook, SHOPPER_STRIPE_WEBHOOK_API_VERSION } from "../lib/retail-rewards/shopper-stripe-webhook-verifier.mjs";

const NOW = new Date("2026-11-30T12:00:00.000Z"), END = new Date("2026-11-30T12:30:00.000Z");
const suffix = () => randomUUID().replaceAll("-", "");
const requested = process.env.RUVANAS_STRIPE_BILLING_DATABASE_TEST !== undefined;

test("Stripe billing database guard rejects unowned connections before opening a client", async () => {
  const cluster = path.resolve("output/retail-rewards-shopper-stripe-checkout-local-20261130/pg-123-abcdef/cluster");
  const url = "postgresql://local_fixture@127.0.0.1:55432/rewards_shopper_payments_fixture?schema=public&connection_limit=6&pool_timeout=10";
  const env = { RUN_DATABASE_TESTS: "1", RUVANAS_STRIPE_BILLING_DATABASE_TEST: "1", RUVANAS_REWARDS_SHOPPER_PAYMENTS_LOCAL_TEST: "1",
    DATABASE_URL: url, RUVANAS_REWARDS_DATABASE_URL: url, RUVANAS_REWARDS_CLUSTER_DIR: cluster,
    RUVANAS_REWARDS_GENERATED_CLIENT: path.join(path.dirname(cluster), "generated-client", "index.js") };
  assert.equal(stripeBillingDatabaseTarget(env, { realpath: v => v }).mode, "LOCAL");
  for (const patch of [{ RUN_DATABASE_TESTS: undefined }, { RUVANAS_STRIPE_BILLING_DATABASE_TEST: "true" },
    { RUVANAS_REWARDS_SHOPPER_PAYMENTS_LOCAL_TEST: undefined }, { DATABASE_URL: undefined },
    { RUVANAS_REWARDS_CLUSTER_DIR: path.resolve("output/unowned/cluster") },
    { RUVANAS_REWARDS_GENERATED_CLIENT: path.resolve("node_modules/@prisma/client/index.js") },
    ...[url.replace("127.0.0.1", "localhost"), url.replace("127.0.0.1", "production.invalid"),
      url.replace("local_fixture@", "local_fixture:secret@"), url.replace("payments_fixture", "production"), `${url}&sslmode=require`]
      .map(value => ({ DATABASE_URL: value, RUVANAS_REWARDS_DATABASE_URL: value }))]) {
    let opened = 0;
    await assert.rejects(openStripeBillingDatabase({ ...env, ...patch }, { realpath: v => v, createClient: () => { opened++; } }));
    assert.equal(opened, 0);
  }
  let disconnected = 0;
  await assert.rejects(openStripeBillingDatabase(env, { realpath: v => v, createClient: () => ({
    $queryRawUnsafe: async () => [{ directory: "/unowned", database: "production", role: "postgres", host: "127.0.0.1", port: 5432, version: 160016 }],
    $disconnect: async () => { disconnected++; }
  }) }));
  assert.equal(disconnected, 1);
});

const BILLING_ON = { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true", RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED: "true",
  SESSION_SECRET: "synthetic-stripe-billing-local-test-secret-not-hosted" };
const SECRET = "whsec_SyntheticStripeWebhookSecretForLocalTests123";
const latch = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function serviceFixture(db, hooks = {}) {
  const tag = suffix(), env = { ...BILLING_ON }, before = new Date(NOW.getTime() - 3_600_000), after = new Date(NOW.getTime() + 10_800_000);
  const user = await db.user.create({ data: { email: `billing-${tag}@example.invalid`, passwordHash: "synthetic-no-login", role: "SUPER_ADMIN" } });
  const operatorToken = randomBytes(32).toString("hex"), shopperToken = randomBytes(32).toString("hex");
  const operatorSession = await db.session.create({ data: { userId: user.id,
    tokenHash: createHmac("sha256", env.SESSION_SECRET).update(operatorToken).digest("hex"), authMethod: "PASSWORD",
    createdAt: before, lastSeenAt: before, expiresAt: after } });
  const shopper = await db.rewardShopper.create({ data: { status: "ACTIVE", createdAt: before } });
  const membership = await db.rewardShopperMembership.create({ data: { shopperId: shopper.id, status: "ACTIVE", startsAt: before, expiresAt: after } });
  const session = await db.rewardShopperSession.create({ data: { shopperId: shopper.id,
    tokenHash: hashShopperSessionToken(shopperToken, env.SESSION_SECRET), authVersion: 1, createdAt: before, expiresAt: after } });
  const access = createShopperPaymentAccess({ db, env, operatorToken, shopperToken, clock: () => NOW });
  const config = { accountId: "acct_Sandbox", priceId: "price_Sandbox", productId: "prod_Sandbox", currency: "EUR", unitAmountMinor: 1500 };
  const customerId = `cus_${tag}`, calls = [], providerCalls = [], values = new Map(), keys = new Map();
  const provider = {
    async preflightCustomer(input) { providerCalls.push({ method: "preflightCustomer", ...input }); assert.equal(input.customerId, customerId); },
    async createSession(input) {
      providerCalls.push({ method: "createSession", ...input });
      assert.equal(input.customerId, customerId); calls.push({ ...input });
      let value = keys.get(input.idempotencyKey);
      if (!value) {
        value = { sessionId: `cs_test_${suffix()}`, customerId, expiresAt: input.expiresAt, status: "open", paymentStatus: "unpaid",
          subscriptionId: null, url: "https://checkout.stripe.com/c/pay/synthetic" };
        keys.set(input.idempotencyKey, value); values.set(value.sessionId, value);
      }
      if (hooks.create) await hooks.create({ input, value, values });
      return value;
    },
    async retrieveSession(input) {
      providerCalls.push({ method: "retrieveSession", ...input });
      assert.equal(input.customerId, customerId);
      const value = values.get(input.sessionId); assert.ok(value);
      if (hooks.retrieve) await hooks.retrieve(input);
      return value;
    }
  };
  if (hooks.dual) config.yearly = { priceId: "price_SandboxAnnual", unitAmountMinor: 15000 };
  const service = createShopperStripeBillingService({ db, env, ...access, config, provider,
    providerForPlan: hooks.dual ? () => provider : undefined, clock: () => NOW });
  const bound = await service.bindCustomer({ shopperId: shopper.id, customerId });
  assert.equal(bound.ok, true, JSON.stringify(bound));
  return { service, shopper, session, membership, operatorSession, env, config, calls, providerCalls, values, keys, customerId, bindingId: bound.bindingId };
}
function proof(f, value, eventId = `evt_${suffix()}`, objectPatch = {}) {
  const timestamp = Math.floor(NOW.getTime() / 1000);
  const rawBody = Buffer.from(JSON.stringify({ id: eventId, object: "event", type: "checkout.session.completed",
    created: timestamp, livemode: false, api_version: SHOPPER_STRIPE_WEBHOOK_API_VERSION,
    data: { object: { id: value.sessionId, object: "checkout.session", livemode: false, mode: "subscription", customer: f.customerId, ...objectPatch } } }));
  const signature = `t=${timestamp},v1=${createHmac("sha256", SECRET).update(String(timestamp)).update(".").update(rawBody).digest("hex")}`;
  const result = verifyShopperStripeWebhook({ rawBody, signature, secret: SECRET, clock: () => NOW });
  assert.ok(result); return result;
}

test("PostgreSQL16 durable Checkout and webhook service with real shopper authority", {
  skip: !requested && "Requires the explicitly owned Stripe billing PostgreSQL16 fixture.", timeout: 60_000
}, async t => {
  const { db } = await openStripeBillingDatabase(process.env);
  try {
    await t.test("overview reads only its shopper's current or latest intent without provider calls or mutations", async () => {
      const f = await serviceFixture(db), other = await serviceFixture(db);
      const foreignRequest = { requestKey: randomUUID() };
      const foreign = await other.service.createCheckout(foreignRequest);
      assert.equal(foreign.ok, true, JSON.stringify(foreign));
      const plan = { currency: "EUR", unitAmountMinor: 1500, interval: "month", testMode: true };
      const shopperIds = [f.shopper.id, other.shopper.id];
      async function snapshot() {
        const out = { paymentEvidence: await unchangedPaymentEvidence(db),
          providerCalls: structuredClone([f.providerCalls, other.providerCalls]) };
        for (const model of ["rewardShopperMembership", "rewardShopperSession", "rewardShopperStripeCustomerBinding", "rewardShopperStripeCheckoutAttempt"]) {
          out[model] = await db[model].findMany({ where: { shopperId: { in: shopperIds } }, orderBy: { id: "asc" } });
        }
        out.shoppers = await db.rewardShopper.findMany({ where: { id: { in: shopperIds } }, orderBy: { id: "asc" } });
        out.webhooks = await db.rewardShopperStripeWebhookEvent.findMany({
          where: { accountId: f.config.accountId, customerId: { in: [f.customerId, other.customerId] } }, orderBy: { id: "asc" } });
        return out;
      }
      const emptyBefore = await snapshot();
      assert.deepEqual(await f.service.checkoutOverview(), { ok: true, plan, attempt: null });
      assert.deepEqual(await snapshot(), emptyBefore);

      // Retain a genuinely older terminal intent so the real query must select
      // the outstanding request and later the newest terminal request.
      const historical = await db.rewardShopperStripeCheckoutAttempt.create({ data: {
        bindingId: f.bindingId, shopperId: f.shopper.id, requestKey: randomUUID(),
        priceId: f.config.priceId, productId: f.config.productId, currency: f.config.currency,
        unitAmountMinor: f.config.unitAmountMinor, createdAt: new Date(NOW.getTime() - 2000),
        updatedAt: new Date(NOW.getTime() - 2000), expiresAt: new Date(END.getTime() - 2000)
      } });
      await updateAttempt(db, historical, { status: "EXPIRED", providerSessionId: `cs_test_${suffix()}`, paymentStatus: "unpaid" });
      const request = { requestKey: randomUUID() }, current = await f.service.createCheckout(request);
      assert.equal(current.ok, true, JSON.stringify(current));
      const currentBefore = await snapshot();
      assert.deepEqual(await f.service.checkoutOverview(), { ok: true, plan,
        attempt: { ...current.attempt, requestKey: request.requestKey } });
      assert.deepEqual(await other.service.checkoutOverview(), { ok: true, plan,
        attempt: { ...foreign.attempt, requestKey: foreignRequest.requestKey } });
      for (const input of [{ shopperId: other.shopper.id }, { attemptId: foreign.attempt.id }, foreignRequest]) {
        assert.equal((await f.service.checkoutOverview(input)).code, "INVALID_REQUEST");
      }
      assert.deepEqual(await snapshot(), currentBefore);

      await updateAttempt(db, current.attempt, { status: "EXPIRED" });
      const expiredBefore = await snapshot();
      assert.deepEqual(await f.service.checkoutOverview(), { ok: true, plan,
        attempt: { ...current.attempt, status: "EXPIRED", requestKey: request.requestKey } });
      assert.deepEqual(await snapshot(), expiredBefore);

      await db.rewardShopperSession.update({ where: { id: f.session.id }, data: { revokedAt: NOW } });
      const revokedBefore = await snapshot(), denied = await f.service.checkoutOverview();
      assert.equal(denied.ok, false); assert.equal(denied.plan, undefined); assert.equal(denied.attempt, undefined);
      assert.deepEqual(await snapshot(), revokedBefore);
    });
    await t.test("unknown create outcome reuses its saved intent and provider idempotency key", async () => {
      let failOnce = true;
      const f = await serviceFixture(db, { create: () => { if (failOnce) { failOnce = false; throw Error("Synthetic lost reply"); } } });
      const request = { requestKey: randomUUID() };
      assert.equal((await f.service.createCheckout(request)).ok, false);
      const pending = await db.rewardShopperStripeCheckoutAttempt.findFirst({ where: { bindingId: f.bindingId } });
      assert.equal(pending.status, "CREATING");
      assert.equal((await f.service.createCheckout({ requestKey: randomUUID() })).code, "CONFLICT");
      const retry = await f.service.createCheckout(request); assert.equal(retry.ok, true, JSON.stringify(retry));
      assert.equal(retry.attempt.id, pending.id); assert.equal(retry.attempt.status, "OPEN");
      assert.equal(f.keys.size, 1); assert.equal(new Set(f.calls.map(c => c.idempotencyKey)).size, 1);
      assert.equal(await db.rewardShopperStripeCheckoutAttempt.count({ where: { bindingId: f.bindingId } }), 1);
      assert.deepEqual(await db.rewardShopperMembership.findUnique({ where: { shopperId: f.shopper.id } }), f.membership);
    });
    await t.test("simultaneous same request is replayed; different requests cannot create duplicate subscriptions", async () => {
      const f = await serviceFixture(db), request = { requestKey: randomUUID() };
      const same = await Promise.all([f.service.createCheckout(request), f.service.createCheckout(request)]);
      assert.ok(same.every(r => r.ok), JSON.stringify(same)); assert.equal(same[0].attempt.id, same[1].attempt.id); assert.equal(f.keys.size, 1);
      const other = await serviceFixture(db);
      const different = await Promise.all([other.service.createCheckout({ requestKey: randomUUID() }), other.service.createCheckout({ requestKey: randomUUID() })]);
      assert.equal(different.filter(r => r.ok).length, 1, JSON.stringify(different));
      assert.equal(different.filter(r => r.code === "CONFLICT").length, 1); assert.equal(other.keys.size, 1);
    });
    await t.test("monthly and annual requests racing across tabs persist just one exact recurring price", async () => {
      for (const sameKey of [true, false]) {
        const f = await serviceFixture(db, { dual: true });
        const key = randomUUID();
        const { catalogVersion } = await f.service.checkoutOverview();
        const choices = [{ requestKey: key, interval: "year", catalogVersion },
          { requestKey: sameKey ? key : randomUUID(), interval: "month", catalogVersion }];
        const results = await Promise.all(choices.map(i => f.service.createCheckout(i)));
        assert.equal(results.filter(r => r.ok).length, 1);
        assert.equal(results.filter(r => r.code === "CONFLICT").length, 1);
        const winner = choices[results.findIndex(r => r.ok)];
        const stored = await db.rewardShopperStripeCheckoutAttempt.findMany({ where: { bindingId: f.bindingId } });
        assert.equal(stored.length, 1);
        assert.equal(stored[0].requestKey, winner.requestKey);
        const expected = winner.interval === "year" ? f.config.yearly : f.config;
        assert.equal(stored[0].priceId, expected.priceId);
        assert.equal(stored[0].unitAmountMinor, expected.unitAmountMinor);
        assert.equal(f.keys.size, 1);
        const overview = await f.service.checkoutOverview();
        assert.equal(overview.plan.interval, winner.interval);
        assert.equal(overview.attempt.id, stored[0].id);
      }
    });
    await t.test("webhook before create response wins over a late open response", async () => {
      const started = latch(), release = latch(); let pending;
      const f = await serviceFixture(db, { create: async data => { pending = data; started.resolve(); await release.promise; } });
      const creating = f.service.createCheckout({ requestKey: randomUUID() });
      try {
        await started.promise;
        const complete = { ...pending.value, status: "complete", paymentStatus: "paid", subscriptionId: `sub_${suffix()}` };
        pending.values.set(complete.sessionId, complete);
        const ingested = await f.service.ingestWebhook(proof(f, complete)); assert.equal(ingested.ok, true, JSON.stringify(ingested));
        const processed = await f.service.processWebhook({ eventId: ingested.eventId }); assert.equal(processed.ok, true, JSON.stringify(processed));
        release.resolve();
        const result = await creating; assert.equal(result.ok, true, JSON.stringify(result));
        assert.equal(result.attempt.status, "COMPLETE"); assert.equal(result.attempt.paymentStatus, "paid"); assert.equal(result.checkoutUrl, undefined);
        assert.deepEqual(await db.rewardShopperMembership.findUnique({ where: { shopperId: f.shopper.id } }), f.membership);
      } finally { release.resolve(); await creating; }
    });
    await t.test("signed concurrent duplicate delivery is durable and processing remains idempotent", async () => {
      const f = await serviceFixture(db), checkout = await f.service.createCheckout({ requestKey: randomUUID() });
      assert.equal(checkout.ok, true); const [value] = f.values.values();
      const eventId = `evt_${suffix()}`, verified = proof(f, value, eventId);
      const duplicate = await Promise.all([f.service.ingestWebhook(verified), f.service.ingestWebhook(verified)]);
      assert.ok(duplicate.every(r => r.ok), JSON.stringify(duplicate)); assert.equal(duplicate[0].eventId, duplicate[1].eventId);
      assert.equal(await db.rewardShopperStripeWebhookEvent.count({ where: { accountId: f.config.accountId, eventId } }), 1);
      const processed = await Promise.all(duplicate.map(r => f.service.processWebhook({ eventId: r.eventId })));
      assert.ok(processed.every(r => r.ok), JSON.stringify(processed));
      const different = await f.service.ingestWebhook(proof(f, value, eventId, { payment_status: "paid" }));
      assert.equal(different.code, "CONFLICT");
      const row = await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: duplicate[0].eventId } });
      assert.equal(row.status, "PROCESSED"); assert.equal(row.attemptId, checkout.attempt.id);
    });
    await t.test("another shopper cannot read a Checkout and a revoked session cannot receive its redirect", async () => {
      const started = latch(), release = latch();
      const f = await serviceFixture(db, { create: async () => { started.resolve(); await release.promise; } });
      const creating = f.service.createCheckout({ requestKey: randomUUID() });
      try {
        await started.promise;
        const attempt = await db.rewardShopperStripeCheckoutAttempt.findFirst({ where: { bindingId: f.bindingId } });
        const other = await serviceFixture(db);
        assert.equal((await other.service.checkoutStatus({ attemptId: attempt.id })).code, "FORBIDDEN");
        await db.rewardShopperSession.update({ where: { id: f.session.id }, data: { revokedAt: NOW } });
        release.resolve(); const result = await creating;
        assert.equal(result.ok, false); assert.equal(result.checkoutUrl, undefined);
        assert.equal((await f.service.checkoutStatus({ attemptId: attempt.id })).ok, false);
        assert.equal((await db.rewardShopperStripeCheckoutAttempt.findUnique({ where: { id: attempt.id } })).status, "CREATING");
        assert.deepEqual(await db.rewardShopperMembership.findUnique({ where: { shopperId: f.shopper.id } }), f.membership);
      } finally { release.resolve(); await creating; }
    });
  } finally { await db.$disconnect(); }
});

async function fixture(db) {
  const tag = suffix(), shopper = await db.rewardShopper.create({ data: { status: "DISABLED", createdAt: NOW } });
  const binding = await db.rewardShopperStripeCustomerBinding.create({ data: { shopperId: shopper.id,
    accountId: `acct_${tag}`, customerId: `cus_${tag}`, createdByUserId: "synthetic-super-admin", createdAt: NOW } });
  return { shopper, binding, tag };
}
const intentData = (f, extra = {}) => ({ bindingId: f.binding.id, shopperId: f.shopper.id, requestKey: suffix(),
  priceId: `price_${f.tag}`, productId: `prod_${f.tag}`, currency: "EUR", unitAmountMinor: 1500,
  createdAt: NOW, updatedAt: NOW, expiresAt: END, ...extra });
const eventData = (f, extra = {}) => ({ accountId: f.binding.accountId, eventId: `evt_${suffix()}`,
  eventType: "checkout.session.completed", objectId: `cs_test_${f.tag}`, customerId: f.binding.customerId,
  payloadDigest: "a".repeat(64), providerCreatedAt: NOW, receivedAt: NOW, ...extra });
const updateAttempt = (db, a, data) => db.rewardShopperStripeCheckoutAttempt.update({ where: { id: a.id },
  data: { version: { increment: 1 }, updatedAt: NOW, ...data } });
async function unchangedPaymentEvidence(db) {
  const out = {};
  for (const name of ["RewardShopperBillingBinding", "RewardShopperPaymentEvent", "RewardShopperPaymentReconciliation", "RewardShopperMembership"]) {
    const rows = await db.$queryRawUnsafe(`SELECT row_to_json(t)::text AS value FROM public."${name}" t ORDER BY row_to_json(t)::text`);
    out[name] = createHash("sha256").update(JSON.stringify(rows)).digest("hex");
  }
  return out;
}

test("PostgreSQL16 sandbox Checkout constraints and immutable webhook receipts", {
  skip: !requested && "Requires the explicitly owned Stripe billing PostgreSQL16 fixture."
}, async t => {
  const { db } = await openStripeBillingDatabase(process.env);
  const before = await unchangedPaymentEvidence(db);
  try {
    await t.test("binding customer ownership is unique and immutable", async () => {
      const f = await fixture(db), other = await db.rewardShopper.create({ data: {} });
      await assert.rejects(db.rewardShopperStripeCustomerBinding.create({ data: { shopperId: other.id,
        accountId: f.binding.accountId, customerId: f.binding.customerId, createdByUserId: "synthetic-super-admin" } }));
      await assert.rejects(db.rewardShopperStripeCustomerBinding.update({ where: { id: f.binding.id }, data: { customerId: `cus_${suffix()}` } }));
      await assert.rejects(db.rewardShopperStripeCustomerBinding.delete({ where: { id: f.binding.id } }));
      await assert.rejects(db.$executeRawUnsafe('TRUNCATE TABLE public."RewardShopperStripeCustomerBinding" CASCADE'));
      assert.deepEqual(await db.rewardShopperStripeCustomerBinding.findUnique({ where: { id: f.binding.id } }), f.binding);
    });
    await t.test("cross-shopper intent association and forged initial state are rejected", async () => {
      const f = await fixture(db), other = await db.rewardShopper.create({ data: {} });
      for (const patch of [{ shopperId: other.id }, { status: "OPEN", providerSessionId: `cs_test_${suffix()}` },
        { providerSessionId: `cs_test_${suffix()}` }, { subscriptionId: `sub_${suffix()}` }, { version: 1 }, { paymentStatus: "paid" },
        { unitAmountMinor: 0 }, { unitAmountMinor: 100000001 }, { currency: "XXX" }, { currency: "CAD" }, { expiresAt: NOW }, { updatedAt: new Date(NOW - 1) }]) {
        await assert.rejects(db.rewardShopperStripeCheckoutAttempt.create({ data: intentData(f, patch) }));
      }
      assert.equal(await db.rewardShopperStripeCheckoutAttempt.count({ where: { bindingId: f.binding.id } }), 0);
    });
    await t.test("concurrent requests produce one outstanding intent per customer", async () => {
      const f = await fixture(db);
      const attempts = await Promise.allSettled([1, 2].map(() => db.rewardShopperStripeCheckoutAttempt.create({ data: intentData(f) })));
      assert.equal(attempts.filter(r => r.status === "fulfilled").length, 1);
      assert.equal(attempts.filter(r => r.status === "rejected").length, 1);
      assert.equal(await db.rewardShopperStripeCheckoutAttempt.count({ where: { bindingId: f.binding.id } }), 1);
    });
    await t.test("intent fields, provider IDs and versions cannot be replaced", async () => {
      const f = await fixture(db), a = await db.rewardShopperStripeCheckoutAttempt.create({ data: intentData(f) });
      for (const patch of [{ unitAmountMinor: 2000 }, { priceId: `price_${suffix()}` }, { requestKey: suffix() },
        { expiresAt: new Date(END.getTime() + 1) }, { version: 0 }, { status: "OPEN" }, { providerSessionId: `cs_live_${suffix()}` },
        { providerSessionId: `cs_test_bad_${suffix()}` }]) {
        await assert.rejects(updateAttempt(db, a, patch));
      }
      const opened = await updateAttempt(db, a, { status: "OPEN", providerSessionId: `cs_test_${f.tag}`, paymentStatus: "unpaid" });
      assert.equal(opened.version, 1);
      for (const patch of [{ providerSessionId: null }, { providerSessionId: `cs_test_${suffix()}` }, { status: "CREATING" }]) {
        await assert.rejects(updateAttempt(db, a, patch));
      }
      const complete = await updateAttempt(db, a, { status: "COMPLETE", subscriptionId: `sub_${f.tag}`, paymentStatus: "paid" });
      assert.equal(complete.version, 2);
      await assert.rejects(updateAttempt(db, a, { subscriptionId: `sub_${suffix()}` }));
      await assert.rejects(updateAttempt(db, a, { status: "OPEN" }));
      await assert.rejects(updateAttempt(db, a, { status: "EXPIRED" }));
      await assert.rejects(db.rewardShopperStripeCheckoutAttempt.create({ data: intentData(f) }));
      await assert.rejects(db.rewardShopperStripeCheckoutAttempt.delete({ where: { id: a.id } }));
      await assert.rejects(db.$executeRawUnsafe('TRUNCATE TABLE public."RewardShopperStripeCheckoutAttempt" CASCADE'));
    });
    await t.test("verified expiration permits a new intent but retains the original request key", async () => {
      const f = await fixture(db), data = intentData(f), a = await db.rewardShopperStripeCheckoutAttempt.create({ data });
      await updateAttempt(db, a, { status: "EXPIRED", providerSessionId: `cs_test_${f.tag}`, paymentStatus: "unpaid" });
      await assert.rejects(updateAttempt(db, a, { status: "OPEN" }));
      await assert.rejects(db.rewardShopperStripeCheckoutAttempt.create({ data }));
      const next = await db.rewardShopperStripeCheckoutAttempt.create({ data: intentData(f) });
      assert.notEqual(next.id, a.id);
    });
    await t.test("ambiguous outcome blocks a second checkout and cannot silently reopen", async () => {
      const f = await fixture(db), a = await db.rewardShopperStripeCheckoutAttempt.create({ data: intentData(f) });
      await updateAttempt(db, a, { status: "REVIEW_REQUIRED" });
      await assert.rejects(db.rewardShopperStripeCheckoutAttempt.create({ data: intentData(f) }));
      await assert.rejects(updateAttempt(db, a, { status: "OPEN", providerSessionId: `cs_test_${f.tag}` }));
    });
    await t.test("webhook identity and digest cannot be overwritten by duplicate delivery", async () => {
      const f = await fixture(db), data = eventData(f), e = await db.rewardShopperStripeWebhookEvent.create({ data });
      await assert.rejects(db.rewardShopperStripeWebhookEvent.create({ data }));
      await assert.rejects(db.rewardShopperStripeWebhookEvent.create({ data: { ...data, payloadDigest: "b".repeat(64) } }));
      await assert.rejects(db.rewardShopperStripeWebhookEvent.update({ where: { id: e.id }, data: { payloadDigest: "b".repeat(64) } }));
      await assert.rejects(db.rewardShopperStripeWebhookEvent.create({ data: eventData(f, { status: "PROCESSED", processedAt: NOW, reasonCode: "CHECKOUT_COMPLETE" }) }));
      assert.deepEqual(await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: e.id } }), e);
    });
    await t.test("webhook attachment is bounded to its actual account and customer", async () => {
      const f = await fixture(db), other = await fixture(db), a = await db.rewardShopperStripeCheckoutAttempt.create({ data: intentData(f) });
      for (const patch of [{ customerId: other.binding.customerId }, { accountId: other.binding.accountId }, { customerId: null, eventType: "invoice.paid" }]) {
        const foreign = await db.rewardShopperStripeWebhookEvent.create({ data: eventData(f, patch) });
        await assert.rejects(db.rewardShopperStripeWebhookEvent.update({ where: { id: foreign.id },
          data: { status: "PROCESSED", attemptId: a.id, processedAt: NOW, reasonCode: "CHECKOUT_COMPLETE" } }));
        assert.equal((await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: foreign.id } })).status, "PENDING");
      }
      const e = await db.rewardShopperStripeWebhookEvent.create({ data: eventData(f) });
      const processed = await db.rewardShopperStripeWebhookEvent.update({ where: { id: e.id },
        data: { status: "PROCESSED", attemptId: a.id, processedAt: NOW, reasonCode: "CHECKOUT_COMPLETE" } });
      assert.equal(processed.attemptId, a.id);
      await assert.rejects(db.rewardShopperStripeWebhookEvent.update({ where: { id: e.id }, data: { status: "REVIEW_REQUIRED", reasonCode: "CHANGED" } }));
      await assert.rejects(db.rewardShopperStripeWebhookEvent.delete({ where: { id: e.id } }));
      await assert.rejects(db.$executeRawUnsafe('TRUNCATE TABLE public."RewardShopperStripeWebhookEvent"'));
    });
    await t.test("ignored receipt needs no shopper link and state/times stay explicit", async () => {
      const f = await fixture(db);
      for (const patch of [{ payloadDigest: "bad" }, { providerCreatedAt: new Date(NOW.getTime() + 1) }, { reasonCode: "UNSUPPORTED_EVENT" }, { processedAt: NOW }]) {
        await assert.rejects(db.rewardShopperStripeWebhookEvent.create({ data: eventData(f, patch) }));
      }
      const e = await db.rewardShopperStripeWebhookEvent.create({ data: eventData(f, { customerId: null, objectId: null, eventType: "invoice.paid" }) });
      await assert.rejects(db.rewardShopperStripeWebhookEvent.update({ where: { id: e.id }, data: { status: "IGNORED", processedAt: NOW } }));
      const ignored = await db.rewardShopperStripeWebhookEvent.update({ where: { id: e.id }, data: { status: "IGNORED", processedAt: NOW, reasonCode: "UNSUPPORTED_EVENT" } });
      assert.equal(ignored.attemptId, null);
      assert.equal(ignored.status, "IGNORED");
    });
    assert.deepEqual(await unchangedPaymentEvidence(db), before, "Existing membership and immutable payment history remain unchanged.");
  } finally { await db.$disconnect(); }
});
