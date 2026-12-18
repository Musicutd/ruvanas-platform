import { pilotWindowFixture } from "./fixtures/rewards-pilot-preview.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createShopperPaymentAccess } from "../lib/retail-rewards/shopper-payment-access.mjs";
import { hashShopperSessionToken } from "../lib/retail-rewards/shopper-access.mjs";

const NOW = new Date("2026-11-29T12:00:00.000Z"), TOKEN = "ab".repeat(32), SECRET = "synthetic-payment-access-secret-32-characters";
const ENV = { SESSION_SECRET: SECRET, RUVANAS_RETAIL_REWARDS_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true" };
function harness(options = {}) {
  const env = { ...ENV, ...options.env }, calls = [];
  const operator = { id: "operator-session", userId: "super-admin", tokenHash: createHmac("sha256", SECRET).update(TOKEN).digest("hex"),
    authMethod: "PASSWORD", revokedAt: null, createdAt: new Date(+NOW - 3600000), lastSeenAt: new Date(+NOW - 60000),
    expiresAt: new Date(+NOW + 3600000), activeOrganisation: null,
    user: { id: "super-admin", email: "admin@example.invalid", role: "SUPER_ADMIN", privatePreviewAccess: null } };
  const shopper = { id: "shopper-session", shopperId: "shopper-one", tokenHash: hashShopperSessionToken(TOKEN, SECRET),
    authVersion: 1, createdAt: new Date(+NOW - 3600000), expiresAt: new Date(+NOW + 3600000), revokedAt: null,
    shopper: { id: "shopper-one", status: "ACTIVE", authVersion: 1,
      membership: { id: "shopper-membership", shopperId: "shopper-one", status: "ACTIVE", source: "MANUAL_INTERNAL",
        startsAt: new Date(+NOW - 86400000), expiresAt: new Date(+NOW + 86400000), revokedAt: null, version: 1 } } };
  let now = new Date(NOW), reads = 0;
  const h = { env, calls, operator, shopper, get now() { return now; }, set now(value) { now = value; } };
  function client(transaction) {
    return {
      session: { findUnique: async args => {
        calls.push({ type: "operator", transaction, args });
        options.onRead?.(h, "operator", ++reads);
        assert.equal(args.where.tokenHash, operator.tokenHash);
        assert.equal(args.select.tokenHash, true);
        return structuredClone(operator);
      } },
      rewardShopperSession: { findUnique: async args => {
        calls.push({ type: "shopper", transaction, args });
        options.onRead?.(h, "shopper", ++reads);
        assert.equal(args.where.tokenHash, hashShopperSessionToken(TOKEN, SECRET));
        return structuredClone(shopper);
      } },
      rewardPilotShopperEnrollment: { findUnique: async () => {
        calls.push({ type: "enrollment", transaction });
        return { shopperId: shopper.shopperId, organisationId: "test-shop" };
      } },
      $queryRaw: async (parts, ...values) => {
        const sql = parts.join("?"); calls.push({ type: "lock", transaction, sql, values });
        assert.match(sql, /FOR SHARE/); options.onLock?.(h, sql, values);
        if (options.missingLock && sql.includes(options.missingLock)) return [];
        if (sql.includes('FROM "User"')) return [{ id: operator.userId }];
        if (sql.includes('FROM "Session"')) return [{ id: operator.id }];
        if (sql.includes('FROM "RewardShopper"')) return [{ id: shopper.shopperId }];
        if (sql.includes('FROM "RewardShopperMembership"')) return [{ id: shopper.shopper.membership.id }];
        if (sql.includes('FROM "RewardShopperSession"')) return [{ id: shopper.id }];
        if (sql.includes('FROM "PrivatePreviewAccess"') || sql.includes('FROM "EnterpriseSecurityPolicy"') ||
            sql.includes('FROM "RewardPilotShopperEnrollment"')) return [];
        assert.fail(`Unexpected lock: ${sql}`);
      }
    };
  }
  h.db = { ...client(false), $transaction: async () => assert.fail("Access resolver must not create a separate transaction.") };
  h.tx = client(true);
  h.access = createShopperPaymentAccess({ db: h.db, env, operatorToken: TOKEN, shopperToken: TOKEN, clock: () => now });
  return h;
}
const operatorDto = { ok: true, userId: "super-admin", sessionId: "operator-session", role: "SUPER_ADMIN" };
const shopperDto = { ok: true, shopperId: "shopper-one", sessionId: "shopper-session", membershipId: "shopper-membership" };

test("disabled payment gate performs no credential, clock or database work", async () => {
  const forbidden = new Proxy({}, { get() { assert.fail("Disabled access must not use DB."); } });
  for (const env of [{}, { ...ENV, RUVANAS_RETAIL_REWARDS_ENABLED: "false" },
    { ...ENV, RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "false" },
    { ...ENV, RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true-ish" }]) {
    const access = createShopperPaymentAccess({ db: forbidden, env, clock: () => assert.fail("Disabled clock") });
    assert.equal((await access.loadOperator()).code, "FEATURE_DISABLED");
    assert.equal((await access.loadShopper()).code, "FEATURE_DISABLED");
  }
});

test("root-client preflight resolves only current database identity without locks or session writes", async () => {
  const h = harness();
  assert.deepEqual(await h.access.loadOperator(), operatorDto);
  assert.deepEqual(await h.access.loadShopper(), shopperDto);
  assert.deepEqual(h.calls.map(call => call.type), ["operator", "shopper"]);
  assert.ok(h.calls.every(call => !call.transaction));
  assert.notEqual(h.operator.tokenHash, h.shopper.tokenHash);
  const output = JSON.stringify([operatorDto, shopperDto]);
  for (const secret of [TOKEN, SECRET, h.operator.tokenHash, h.shopper.tokenHash, "admin@example.invalid"]) assert.ok(!output.includes(secret));
});

test("operator transaction locks selected session authority before reauthentication", async () => {
  const h = harness(); assert.deepEqual(await h.access.loadOperator(h.tx), operatorDto);
  assert.deepEqual(h.calls.map(call => call.type), ["operator", "lock", "lock", "lock", "lock", "operator"]);
  const locks = h.calls.filter(call => call.type === "lock");
  assert.match(locks[0].sql, /FROM "User"/); assert.deepEqual(locks[0].values, ["super-admin"]);
  assert.match(locks[1].sql, /FROM "Session"/); assert.deepEqual(locks[1].values, ["operator-session", "super-admin"]);
  assert.match(locks[2].sql, /FROM "PrivatePreviewAccess"/);
  assert.match(locks[3].sql, /s\."activeOrganisationId" = p\."organisationId"/);
  assert.deepEqual(locks[3].values, ["operator-session"]); assert.ok(h.calls.every(call => call.transaction));
});

test("shopper transaction locks shopper, membership, matching session and existing enrollment", async () => {
  const h = harness(); assert.deepEqual(await h.access.loadShopper(h.tx), shopperDto);
  assert.deepEqual(h.calls.map(call => call.type), ["shopper", "lock", "lock", "lock", "lock", "shopper"]);
  const locks = h.calls.filter(call => call.type === "lock");
  assert.match(locks[0].sql, /FROM "RewardShopper"/);
  assert.deepEqual(locks[1].values, ["shopper-membership", "shopper-one"]);
  assert.deepEqual(locks[2].values, ["shopper-session", "shopper-one"]);
  assert.match(locks[3].sql, /FROM "RewardPilotShopperEnrollment"/);
});

test("owner/cashier roles, stale sessions, missing grant projection and cross-token identity fail before locks", async () => {
  for (const patch of [h => { h.operator.user.role = "OWNER"; }, h => { h.operator.user.role = "CASHIER"; },
    h => { h.operator.revokedAt = NOW; }, h => { h.operator.expiresAt = NOW; },
    h => { h.operator.user.id = "another-user"; }, h => { delete h.operator.user.privatePreviewAccess; },
    h => { h.operator.tokenHash = h.shopper.tokenHash; }]) {
    const h = harness(); patch(h); assert.equal((await h.access.loadOperator(h.tx)).ok, false);
    assert.equal(h.calls.filter(call => call.type === "lock").length, 0);
  }
  for (const patch of [h => { h.shopper.revokedAt = NOW; }, h => { h.shopper.expiresAt = NOW; },
    h => { h.shopper.shopper.membership.revokedAt = NOW; }, h => { h.shopper.authVersion = 2; },
    h => { h.shopper.tokenHash = h.operator.tokenHash; }]) {
    const h = harness(); patch(h); assert.equal((await h.access.loadShopper(h.tx)).ok, false);
    assert.equal(h.calls.filter(call => call.type === "lock").length, 0);
  }
});

test("loss of any required locked authority row denies access", async () => {
  for (const table of ['FROM "User"', 'FROM "Session"']) {
    const h = harness({ missingLock: table }); assert.equal((await h.access.loadOperator(h.tx)).code, "UNAUTHENTICATED");
  }
  for (const table of ['FROM "RewardShopper"', 'FROM "RewardShopperMembership"', 'FROM "RewardShopperSession"']) {
    const h = harness({ missingLock: table }); assert.equal((await h.access.loadShopper(h.tx)).code, "UNAUTHENTICATED");
  }
});

test("revocation, authority replacement and expiry encountered after waiting for locks deny access", async () => {
  for (const change of [h => { h.operator.revokedAt = NOW; }, h => { h.operator.user.role = "OWNER"; },
    h => { h.operator.authMethod = "SSO"; }, h => { h.operator.id = "replacement-session"; },
    h => { h.now = new Date(h.operator.expiresAt); }]) {
    const h = harness({ onLock(h, sql) { if (sql.includes('FROM "EnterpriseSecurityPolicy"')) change(h); } });
    assert.equal((await h.access.loadOperator(h.tx)).ok, false);
  }
  for (const change of [h => { h.shopper.revokedAt = NOW; }, h => { h.shopper.shopper.membership.revokedAt = NOW; },
    h => { h.shopper.shopper.authVersion++; }, h => { h.shopper.shopper.membership.id = "replacement-membership"; },
    h => { h.now = new Date(+NOW + 500); h.shopper.expiresAt = new Date(+NOW + 500); }]) {
    const h = harness({ onLock(h, sql) { if (sql.includes('FROM "RewardPilotShopperEnrollment"')) change(h); } });
    assert.equal((await h.access.loadShopper(h.tx)).ok, false);
  }
});

test("policy closure and secret rotation during database waits fail closed", async () => {
  for (const kind of ["Operator", "Shopper"]) {
    for (const mutate of [h => { h.env.RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED = "false"; },
      h => { h.env.SESSION_SECRET = "another-synthetic-secret-32-characters"; }]) {
      const h = harness({ onLock: h => mutate(h) });
      assert.equal((await h.access[`load${kind}`](h.tx)).ok, false);
    }
  }
});

test("serialization failures propagate to the owning transaction retry, other errors are redacted", async () => {
  for (const failure of [{ code: "P2034" }, { code: "P2010", meta: { code: "40001" } }]) {
    const error = Object.assign(new Error("synthetic serialization"), failure);
    const h = harness({ onLock() { throw error; } });
    await assert.rejects(h.access.loadOperator(h.tx), thrown => thrown === error);
    await assert.rejects(h.access.loadShopper(h.tx), thrown => thrown === error);
  }
  const h = harness({ onLock() { throw new Error(`private ${TOKEN} ${SECRET}`); } });
  for (const name of ["loadOperator", "loadShopper"]) {
    const result = await h.access[name](h.tx); assert.equal(result.code, "UNAVAILABLE");
    assert.ok(!JSON.stringify(result).includes(TOKEN)); assert.ok(!JSON.stringify(result).includes(SECRET));
  }
});

test("malformed tokens, unavailable secrets and non-transaction root clients are rejected", async () => {
  for (const token of [undefined, "", "business-session", TOKEN.toUpperCase(), `${TOKEN} `]) {
    const h = harness(), access = createShopperPaymentAccess({ db: h.db, env: h.env, operatorToken: token, shopperToken: token });
    assert.equal((await access.loadOperator()).code, "UNAUTHENTICATED");
    assert.equal((await access.loadShopper()).code, "UNAUTHENTICATED"); assert.equal(h.calls.length, 0);
  }
  const h = harness(); h.tx.$transaction = () => {};
  assert.equal((await h.access.loadOperator(h.tx)).code, "UNAVAILABLE");
  h.env.SESSION_SECRET = "short"; assert.equal((await h.access.loadShopper()).code, "UNAVAILABLE");
});

test("private preview Super Admin grant and selected policy are independently rechecked", async () => {
  function preview(options) {
    const h = harness(options);
    Object.assign(h.env, { ...pilotWindowFixture(), NODE_ENV: "production", RUVANAS_PRIVATE_PREVIEW_ENABLED: "1",
      RUVANAS_PRIVATE_PREVIEW_ALLOWED_EMAILS: "admin@example.invalid", RUVANAS_PRIVATE_PREVIEW_ADMIN_EMAIL: "admin@example.invalid",
      RUVANAS_PUBLIC_URL: "https://preview.example.invalid", RUVANAS_PUBLIC_COMING_SOON_URL: "https://public.example.invalid/" });
    h.operator.authMethod = "PREVIEW_PASSWORD";
    h.operator.user.privatePreviewAccess = { userId: "super-admin", enabled: true, passwordEnabled: true, organisationId: null, expiresAt: null, pillars: [] };
    return h;
  }
  const allowed = preview(); assert.deepEqual(await allowed.access.loadOperator(allowed.tx), operatorDto);
  const revoked = preview({ onLock(h, sql) { if (sql.includes('FROM "PrivatePreviewAccess"')) h.operator.user.privatePreviewAccess.enabled = false; } });
  assert.equal((await revoked.access.loadOperator(revoked.tx)).ok, false);
  const expired = harness({ onLock(h, sql) { if (sql.includes('FROM "EnterpriseSecurityPolicy"')) h.operator.activeOrganisation = {
    enterpriseSecurityPolicy: { sessionMaxAgeMinutes: 1, idleTimeoutMinutes: 1 } }; } });
  assert.equal((await expired.access.loadOperator(expired.tx)).code, "UNAUTHENTICATED");
});

test("backward, invalid and overlong clocks do not return payment authority", async () => {
  for (const at of [new Date(+NOW - 1), new Date(NaN), new Date(+NOW + 20001)]) {
    for (const kind of ["Operator", "Shopper"]) {
      const h = harness({ onLock(h) { h.now = at; } });
      assert.equal((await h.access[`load${kind}`](h.tx)).ok, false);
    }
  }
});
