import test from "node:test";
import assert from "node:assert/strict";
import { createFreeShopperAccessRenewal, FREE_SHOPPER_RENEWAL_MAX_MS } from "../lib/retail-rewards/free-shopper-access-renewal.mjs";
import { runSerializableTransaction } from "../lib/transaction-retry.mjs";

const NOW = new Date("2026-12-11T12:00:00.000Z"), BEFORE = new Date(+NOW - 86400000), EXPIRED = new Date(+NOW - 3600000);
const ACCEPTED = new Date(+BEFORE + 1000), END = new Date(+NOW + 3600000).toISOString();
const HASH = "$2a$12$tMXpeH0lil7Cmm8ozQ/hnenJOJsnNAhD5ZZVM4xCy1ILRUHdQjx7i";
const IDS = { organisationId: "org-one", shopperId: "shopper-one" };
const REQUEST = "11111111-1111-4111-8111-111111111111";
const LIMITS = { activeOffers: 10, locations: 1, staffSeats: 3, monthlyRedemptions: 1000, analyticsRetentionDays: 90,
  exportEnabled: true, brandingEnabled: false };
const copy = value => structuredClone(value);
function matches(row, where = {}) {
  return Object.entries(where).every(([key, expected]) => {
    const actual = row?.[key];
    if (expected instanceof Date) return actual instanceof Date && +actual === +expected;
    if (expected && typeof expected === "object") {
      if (Object.hasOwn(expected, "equals")) return expected.mode === "insensitive"
        ? typeof actual === "string" && actual.toLowerCase() === expected.equals.toLowerCase() : actual === expected.equals;
      if (Object.hasOwn(expected, "in")) return expected.in.includes(actual);
      if (Object.hasOwn(expected, "gt")) return actual > expected.gt;
      return matches(actual, expected);
    }
    return actual === expected;
  });
}
function project(row, select) { return !row ? null : select ? Object.fromEntries(Object.keys(select).map(key => [key, copy(row[key])])) : copy(row); }
function fixture() {
  let source = {
    rewardMerchantParticipation: [{ id: "participation-one", organisationId: IDS.organisationId, status: "ACTIVE", version: 2, policyVersion: 1,
      startsAt: BEFORE, expiresAt: null, revokedAt: null, limits: copy(LIMITS) }],
    rewardProgram: [{ id: "program-one", organisationId: IDS.organisationId, status: "ACTIVE", timezone: "Europe/Malta", networkOptIn: true, updatedAt: BEFORE }],
    rewardShopper: [{ id: IDS.shopperId, status: "ACTIVE", authVersion: 1, displayName: "Prepared synthetic shopper", updatedAt: ACCEPTED }],
    rewardShopperSetup: [{ ...IDS, emailCanonical: "shopper@example.invalid", createdByUserId: "preparing-admin", createdAt: BEFORE }],
    rewardPilotShopperEnrollment: [{ ...IDS, createdByUserId: "inviting-admin", createdAt: BEFORE }],
    rewardShopperMembership: [{ id: "membership-one", shopperId: IDS.shopperId, status: "ACTIVE", source: "MANUAL_INTERNAL", version: 7,
      startsAt: BEFORE, expiresAt: EXPIRED, revokedAt: null, updatedAt: BEFORE }],
    rewardShopperInvitation: [{ id: "invitation-one", shopperId: IDS.shopperId, emailCanonical: "shopper@example.invalid", authVersion: 1,
      tokenHash: "a".repeat(64), createdAt: BEFORE, expiresAt: EXPIRED, acceptedAt: ACCEPTED, revokedAt: null }],
    rewardShopperCredential: [{ shopperId: IDS.shopperId, emailCanonical: "shopper@example.invalid", passwordHash: HASH, createdAt: ACCEPTED, updatedAt: ACCEPTED }],
    user: [],
    auditLog: [{ id: "preparation-audit", organisationId: IDS.organisationId, entityId: IDS.shopperId, entityType: "RewardShopper",
      action: "DORMANT_SHOPPER_PREPARED", actorUserId: "preparing-admin", createdAt: BEFORE,
      details: { shopperId: IDS.shopperId, status: "DISABLED", accessGranted: false } }],
    rewardPilotAuditEvent: [{ id: "invitation-audit", organisationId: IDS.organisationId, targetId: IDS.shopperId, targetType: "SHOPPER",
      action: "SHOPPER_INVITED", actorUserId: "inviting-admin", createdAt: BEFORE, requestId: null,
      metadataJson: { status: "INVITED", expiresAt: EXPIRED.toISOString() } }],
    rewardShopperSession: [{ id: "expired-session", shopperId: IDS.shopperId, expiresAt: EXPIRED, revokedAt: null, authVersion: 1, tokenHash: "b".repeat(64) }],
    rewardClaim: [{ id: "expired-claim", shopperId: IDS.shopperId, expiresAt: EXPIRED, redemption: null }],
    rewardShopperStripeCustomerBinding: [], rewardShopperStripeCheckoutAttempt: [], rewardShopperStripeMembership: [],
    rewardShopperBillingBinding: [], rewardShopperPaymentEvent: [],
    rewardEntitlementGrant: [{ id: "untouched-trial", expiresAt: EXPIRED }], subscription: [{ id: "untouched-subscription", status: "TRIAL" }],
    rewardOffer: [{ id: "live-offer", state: "PUBLISHED", publishedEndsAt: new Date(END) }],
    rewardStaffGrant: [{ id: "live-cashier", expiresAt: new Date(END), revokedAt: null }],
    rewardSavedVoucher: [{ id: "saved-voucher", shopperId: IDS.shopperId }], rewardRedemption: [{ id: "old-receipt", shopperId: IDS.shopperId }]
  };
  let current = NOW, beforeTransaction, afterWrite, failAudit = false, committedLive = false, committedPayment, failedPaymentRead,
    serializationFailures = 0;
  const calls = [], writes = [], env = { closed: true };
  function client(data, root = false) {
    const result = {};
    for (const model of Object.keys(data)) result[model] = {
      async findUnique({ where, select }) { calls.push({ model, method: "findUnique" }); return project(data[model].find(row => matches(row, where)), select); },
      async findMany({ where, select, take } = {}) { calls.push({ model, method: "findMany" }); return data[model].filter(row => matches(row, where)).slice(0, take).map(row => project(row, select)); },
      async count({ where }) {
        calls.push({ model, method: "count", root });
        if (root && failedPaymentRead === model) throw new Error("Synthetic committed payment read failure");
        return root && (committedLive && model === "rewardShopperSession" || committedPayment === model)
          ? 1 : data[model].filter(row => matches(row, where)).length;
      },
      async update({ where, data: patch }) {
        writes.push({ model, method: "update", patch: copy(patch) });
        const row = data[model].find(row => matches(row, where)); assert.ok(row);
        Object.assign(row, copy(patch), { updatedAt: current }); afterWrite?.(data, model); return copy(row);
      },
      async create({ data: value }) {
        if (failAudit) throw new Error("Synthetic append-only audit failure");
        writes.push({ model, method: "create" });
        const row = { id: "renewal-audit", ...copy(value) }; data[model].push(row); afterWrite?.(data, model); return copy(row);
      }
    };
    result.$queryRaw = async (parts, ...values) => {
      const sql = parts.join("?"); calls.push({ model: "lock", sql });
      const table = /FROM "([^"]+)"/.exec(sql)?.[1], model = table?.[0].toLowerCase() + table?.slice(1);
      assert.ok(data[model], `Unsupported synthetic lock ${table}`);
      const key = table === "RewardShopper" ? "id" : table === "AuditLog" ? "organisationId" : "shopperId";
      let rows = data[model].filter(row => row[key] === values[0]);
      if (table === "RewardShopperSession") rows = rows.filter(row => row.revokedAt === null && row.expiresAt > values[1]).slice(0, 1001);
      if (["RewardShopperSetup", "RewardPilotShopperEnrollment"].includes(table)) rows = rows.filter(row => row.organisationId === values[1]);
      return rows.map(row => ({ id: row.id, shopperId: row.shopperId }));
    };
    result._state = data; return result;
  }
  const db = new Proxy({}, { get(_object, key) {
    if (key === "$transaction") return async (callback, options) => {
      assert.equal(options.isolationLevel, "Serializable");
      if (serializationFailures > 0) { serializationFailures--; throw Object.assign(new Error("Synthetic serialization failure"), { code: "P2034" }); }
      beforeTransaction?.(source);
      const draft = copy(source), result = await callback(client(draft)); source = draft; return result;
    };
    return client(source, true)[key];
  } });
  const abort = code => { throw Object.assign(new Error(code), { code }); };
  const core = createFreeShopperAccessRenewal({ db, env, abort,
    organisationState: async tx => ({ participation: copy(tx._state.rewardMerchantParticipation[0] ?? null), program: copy(tx._state.rewardProgram[0] ?? null) }),
    nowAt: earliest => { if (!env.closed) abort("FEATURE_DISABLED"); if (!Number.isFinite(+current) || current < earliest) abort("UNAVAILABLE"); return new Date(current); },
    requirePolicy: environment => { if (!environment.closed) abort("FEATURE_DISABLED"); }
  });
  return { db, calls, writes, env, get data() { return source; }, set now(value) { current = value; },
    set beforeTransaction(value) { beforeTransaction = value; }, set afterWrite(value) { afterWrite = value; },
    set failAudit(value) { failAudit = value; }, set committedLive(value) { committedLive = value; }, set serializationFailures(value) { serializationFailures = value; },
    set committedPayment(value) { committedPayment = value; }, set failedPaymentRead(value) { failedPaymentRead = value; },
    review: (patch = {}) => runSerializableTransaction(db, tx => core.review(tx, { ...IDS, expiresAt: END, ...patch }, current)),
    renew: (input, actor = "admin-one") => runSerializableTransaction(db, tx => core.renew(tx, input, { userId: actor }, current))
  };
}
async function renewalInput(f, patch = {}) {
  const review = await f.review();
  return { ...IDS, expiresAt: END, expectedState: review.expectedState, requestId: REQUEST, confirm: true, ...patch };
}
const denied = (operation, code) => assert.rejects(operation, error => code ? error.code === code : !!error.code);
const audit = f => f.data.rewardPilotAuditEvent.filter(row => row.action === "FREE_SHOPPER_ACCESS_RENEWED");

test("free renewal reviews accepted manual provenance without exposing credential material or writing", async () => {
  const f = fixture(), before = copy(f.data), review = await f.review();
  assert.equal(review.ok, true); assert.equal(review.invitation.status, "ACCEPTED");
  assert.equal(review.participation.version, 2); assert.equal(review.participation.expiresAt, null);
  assert.equal(review.membership.version, 7); assert.equal(review.expiresAt, END);
  assert.match(review.expectedState, /^[a-f0-9]{64}$/);
  assert.equal(/password|tokenHash|requestHash|afterStateHash|subscription|grantId/.test(JSON.stringify(review)), false);
  assert.deepEqual(f.data, before); assert.deepEqual(f.writes, []);
  assert.equal(f.calls.some(call => ["subscription", "rewardEntitlementGrant", "rewardOffer", "rewardStaffGrant"].includes(call.model)), false);
});

test("successful free renewal changes only membership expiry/version and appends one truthful audit", async () => {
  const f = fixture(), input = await renewalInput(f), before = copy(f.data), result = await f.renew(input);
  assert.equal(result.membershipVersion, 8); assert.equal(result.participationVersion, 2); assert.equal(result.expiresAt, END);
  assert.deepEqual(f.writes.map(row => [row.model, row.method]), [["rewardShopperMembership", "update"], ["rewardPilotAuditEvent", "create"]]);
  assert.deepEqual(f.writes[0].patch, { expiresAt: new Date(END), version: 8 });
  const evidence = audit(f); assert.equal(evidence.length, 1);
  assert.equal(evidence[0].targetType, "SHOPPER"); assert.equal(evidence[0].targetId, IDS.shopperId);
  assert.deepEqual(Object.keys(evidence[0].metadataJson).sort(), ["status", "shopperId", "membershipId", "participationId", "participationVersion",
    "membershipVersion", "previousMembershipExpiry", "expiresAt", "requestHash", "afterStateHash"].sort());
  assert.equal(evidence[0].metadataJson.previousMembershipExpiry, EXPIRED.toISOString());
  const after = copy(f.data); after.rewardShopperMembership = before.rewardShopperMembership; after.rewardPilotAuditEvent = before.rewardPilotAuditEvent;
  assert.deepEqual(after, before);
});

test("exact retry after normal sign-in returns one outcome, while changed parameters or competing requests fail", async () => {
  const f = fixture(), input = await renewalInput(f), original = await f.renew(input);
  f.data.rewardShopperSession.push({ id: "new-current-session", shopperId: IDS.shopperId, expiresAt: new Date(END), revokedAt: null });
  f.data.rewardClaim.push({ id: "new-current-claim", shopperId: IDS.shopperId, expiresAt: new Date(END), redemption: null });
  const before = copy(f.data); assert.deepEqual(await f.renew(input), original); assert.deepEqual(f.data, before);
  for (const patch of [{ expiresAt: new Date(+NOW + 1800000).toISOString() }, { expectedState: "f".repeat(64) },
    { requestId: "22222222-2222-4222-8222-222222222222" }]) await denied(f.renew({ ...input, ...patch }), "CONFLICT");
  await denied(f.renew(input, "different-admin"), "CONFLICT"); assert.equal(audit(f).length, 1);
});

test("initial renewal requires finite explicit deadline, two-hour maximum and finite merchant cap", async () => {
  const f = fixture();
  assert.equal((await f.review({ expiresAt: new Date(+NOW + FREE_SHOPPER_RENEWAL_MAX_MS).toISOString() })).ok, true);
  for (const expiresAt of [NOW.toISOString(), EXPIRED.toISOString(), new Date(+NOW + FREE_SHOPPER_RENEWAL_MAX_MS + 1).toISOString(),
    "2026-12-11T13:00:00Z", "2026-12-11T14:00:00.000+01:00", "not-a-date"]) await denied(f.review({ expiresAt }), "INVALID_REQUEST");
  f.data.rewardMerchantParticipation[0].expiresAt = new Date(+NOW + 1800000);
  await denied(f.review(), "INVALID_REQUEST");
  assert.equal((await f.review({ expiresAt: f.data.rewardMerchantParticipation[0].expiresAt.toISOString() })).ok, true);
});

test("review fingerprint binds the selected deadline and current free participation, programme, credential and membership", async () => {
  const changes = [f => f.data.rewardMerchantParticipation[0].version++, f => f.data.rewardMerchantParticipation[0].limits.staffSeats++,
    f => f.data.rewardProgram[0].timezone = "Europe/London", f => f.data.rewardShopperCredential[0].passwordHash = HASH.replace("tMX", "aMX"),
    f => f.data.rewardShopperCredential[0].updatedAt = new Date(+ACCEPTED + 1000), f => f.data.rewardShopperMembership[0].version++,
    f => f.data.rewardShopperInvitation[0].tokenHash = "c".repeat(64), f => f.data.rewardShopper[0].displayName = "Changed shopper"];
  for (const change of changes) {
    const f = fixture(), input = await renewalInput(f); change(f); const before = copy(f.data);
    await denied(f.renew(input), "CONFLICT"); assert.deepEqual(f.data, before); assert.equal(audit(f).length, 0);
  }
  const f = fixture(), input = await renewalInput(f);
  await denied(f.renew({ ...input, expiresAt: new Date(+NOW + 1800000).toISOString() }), "CONFLICT");
});

test("free authority fails closed for absent, suspended, expired, malformed or foreign participation without fallback", async () => {
  for (const change of [f => f.data.rewardMerchantParticipation.length = 0, f => f.data.rewardMerchantParticipation[0].status = "SUSPENDED",
    f => f.data.rewardMerchantParticipation[0].revokedAt = BEFORE, f => f.data.rewardMerchantParticipation[0].expiresAt = NOW,
    f => f.data.rewardMerchantParticipation[0].startsAt = new Date(END), f => f.data.rewardMerchantParticipation[0].organisationId = "foreign-org",
    f => f.data.rewardMerchantParticipation[0].limits.staffSeats = "3", f => f.data.rewardProgram[0].status = "SUSPENDED",
    f => f.data.rewardProgram[0].organisationId = "foreign-org"]) {
    const f = fixture(); change(f); await denied(f.review(), "NOT_ENTITLED"); assert.deepEqual(f.writes, []);
  }
});

test("accepted manual provenance rejects dormant/current/revoked/foreign/malformed identity and invitation records", async () => {
  const changes = [f => f.data.rewardShopper[0].status = "DISABLED", f => f.data.rewardShopper[0].status = "SUSPENDED",
    f => f.data.rewardShopper[0].updatedAt = new Date(END), f => f.data.rewardShopperMembership[0].status = "DISABLED",
    f => f.data.rewardShopperMembership[0].source = "STRIPE_TEST", f => f.data.rewardShopperMembership[0].revokedAt = BEFORE,
    f => f.data.rewardShopperMembership[0].startsAt = new Date(END), f => f.data.rewardShopperMembership[0].expiresAt = new Date("invalid"),
    f => f.data.rewardShopperMembership[0].updatedAt = new Date(END), f => f.data.rewardShopperInvitation[0].acceptedAt = null,
    f => f.data.rewardShopperInvitation[0].acceptedAt = EXPIRED, f => f.data.rewardShopperInvitation[0].revokedAt = BEFORE,
    f => f.data.rewardShopperInvitation[0].authVersion++, f => f.data.rewardShopperCredential[0].emailCanonical = "other@example.invalid",
    f => f.data.rewardShopperCredential.length = 0, f => f.data.rewardShopperSetup[0].organisationId = "foreign-org",
    f => f.data.rewardPilotShopperEnrollment[0].organisationId = "foreign-org", f => f.data.auditLog[0].actorUserId = "different-admin",
    f => f.data.auditLog[0].details.accessGranted = true, f => f.data.auditLog[0].createdAt = new Date(END),
    f => f.data.rewardPilotAuditEvent[0].actorUserId = "different-admin", f => f.data.rewardPilotAuditEvent[0].createdAt = ACCEPTED,
    f => f.data.rewardPilotAuditEvent[0].metadataJson.status = "RENEWED"];
  for (const change of changes) { const f = fixture(); change(f); await denied(f.review(), "INVITATION_UNAVAILABLE"); assert.deepEqual(f.writes, []); }
  const f = fixture(); f.data.rewardShopperMembership[0].expiresAt = new Date(END); await denied(f.review(), "CONFLICT");
});

test("identity collisions, mixed Stripe/payment authority and unpaid preparation provenance cannot become manual authority", async () => {
  const changes = [f => f.data.user.push({ id: "business-user", email: "SHOPPER@example.invalid" }),
    f => f.data.rewardShopperCredential.push({ shopperId: "foreign-shopper", emailCanonical: "SHOPPER@example.invalid" }),
    f => f.data.rewardShopperInvitation.push({ id: "foreign-invite", shopperId: "foreign-shopper", emailCanonical: "SHOPPER@example.invalid" }),
    f => f.data.rewardShopperSetup.push({ shopperId: "foreign-shopper", emailCanonical: "SHOPPER@example.invalid" }),
    f => f.data.auditLog.push({ ...copy(f.data.auditLog[0]), id: "unpaid-origin", action: "STRIPE_UNPAID_SHOPPER_PREPARED", organisationId: "foreign-org" }),
    ...["rewardShopperStripeCustomerBinding", "rewardShopperStripeCheckoutAttempt", "rewardShopperStripeMembership", "rewardShopperBillingBinding", "rewardShopperPaymentEvent"]
      .map(model => f => f.data[model].push({ id: "payment-authority", shopperId: IDS.shopperId }))];
  for (const change of changes) { const f = fixture(); change(f); await denied(f.review(), "INVITATION_UNAVAILABLE"); assert.deepEqual(f.writes, []); }
});

test("old live session or unused live claim prevents initial renewal, including a committed root-client veto", async () => {
  for (const model of ["rewardShopperSession", "rewardClaim"]) {
    const f = fixture(), input = await renewalInput(f); f.data[model][0].expiresAt = new Date(END);
    await denied(f.review(), "INVITATION_UNAVAILABLE"); await denied(f.renew(input), "INVITATION_UNAVAILABLE"); assert.deepEqual(f.writes, []);
  }
  const f = fixture(), input = await renewalInput(f); f.committedLive = true;
  await denied(f.renew(input), "INVITATION_UNAVAILABLE"); assert.deepEqual(f.writes, []);
  const g = fixture(); g.data.rewardShopperSession[0].expiresAt = new Date(END); g.data.rewardShopperSession[0].revokedAt = BEFORE;
  g.data.rewardClaim[0].expiresAt = new Date(END); g.data.rewardClaim[0].redemption = { id: "used-receipt" };
  assert.equal((await g.renew(await renewalInput(g))).ok, true);
});

test("committed payment authority missed by an earlier transaction snapshot vetoes initial renewal and exact replay", async () => {
  for (const model of ["rewardShopperStripeCustomerBinding", "rewardShopperStripeCheckoutAttempt", "rewardShopperStripeMembership",
    "rewardShopperBillingBinding", "rewardShopperPaymentEvent"]) {
    for (const replay of [false, true]) {
      const f = fixture(), input = await renewalInput(f);
      if (replay) await f.renew(input);
      const before = copy(f.data), writesBefore = f.writes.length;
      f.committedPayment = model;
      await denied(f.renew(input), "INVITATION_UNAVAILABLE");
      assert.deepEqual(f.data, before); assert.equal(f.writes.length, writesBefore);
      assert.equal(audit(f).length, replay ? 1 : 0);
    }
  }
});

test("failed committed payment reads fail closed without renewing or appending an audit", async () => {
  for (const replay of [false, true]) {
    const f = fixture(), input = await renewalInput(f);
    if (replay) await f.renew(input);
    const before = copy(f.data), writesBefore = f.writes.length;
    f.failedPaymentRead = "rewardShopperStripeCustomerBinding";
    await denied(f.renew(input), "INVITATION_UNAVAILABLE");
    assert.deepEqual(f.data, before); assert.equal(f.writes.length, writesBefore);
  }
});

test("changed authority or policy during confirmation rolls back the membership and audit", async () => {
  for (const change of [data => data.rewardShopperCredential[0].passwordHash = HASH.replace("tMX", "aMX"),
    data => data.rewardMerchantParticipation[0].version++, data => data.rewardShopperMembership[0].revokedAt = NOW]) {
    const f = fixture(), input = await renewalInput(f), before = copy(f.data); f.afterWrite = change;
    await denied(f.renew(input)); assert.deepEqual(f.data, before); assert.equal(audit(f).length, 0);
  }
  const f = fixture(), input = await renewalInput(f), before = copy(f.data);
  f.afterWrite = () => { f.env.closed = false; }; await denied(f.renew(input), "FEATURE_DISABLED"); assert.deepEqual(f.data, before);
});

test("audit failure, version exhaustion and expiry at commit cannot leave an unaudited extension", async () => {
  const f = fixture(), input = await renewalInput(f), before = copy(f.data); f.failAudit = true;
  await assert.rejects(f.renew(input), /audit failure/); assert.deepEqual(f.data, before);
  const g = fixture(), oldInput = await renewalInput(g); g.data.rewardShopperMembership[0].version = 2147483647;
  await denied(g.review(), "CONFLICT"); await denied(g.renew(oldInput), "CONFLICT"); assert.deepEqual(g.writes, []);
  const h = fixture(), delayedInput = await renewalInput(h), old = copy(h.data); h.afterWrite = () => { h.now = new Date(END); };
  await denied(h.renew(delayedInput), "INVALID_REQUEST"); assert.deepEqual(h.data, old);
});

test("the last available membership version can be renewed once and retried, then cannot produce another review", async () => {
  const f = fixture(); f.data.rewardShopperMembership[0].version = 2147483646;
  const input = await renewalInput(f), result = await f.renew(input);
  assert.equal(result.membershipVersion, 2147483647); assert.deepEqual(await f.renew(input), result); assert.equal(audit(f).length, 1);
  f.now = new Date(Date.parse(END) + 1);
  await denied(f.review({ expiresAt: new Date(Date.parse(END) + 3600000).toISOString() }), "CONFLICT");
  assert.equal(audit(f).length, 1);
});

test("same-request retry fails after revocation, expired deadline or changed credential even though an audit exists", async () => {
  for (const change of [f => f.data.rewardShopperMembership[0].revokedAt = NOW, f => f.data.rewardMerchantParticipation[0].status = "SUSPENDED",
    f => f.data.rewardShopperInvitation[0].revokedAt = NOW, f => f.data.rewardShopperCredential[0].passwordHash = HASH.replace("tMX", "aMX"),
    f => f.now = new Date(END)]) {
    const f = fixture(), input = await renewalInput(f); await f.renew(input); change(f); const before = copy(f.data);
    await denied(f.renew(input)); assert.deepEqual(f.data, before); assert.equal(audit(f).length, 1);
  }
});

test("serialization retries preserve the single membership change and lock identity before credential and sessions", async () => {
  const f = fixture(), input = await renewalInput(f); f.serializationFailures = 2;
  assert.equal((await f.renew(input)).ok, true); assert.equal(audit(f).length, 1);
  const locks = f.calls.filter(row => row.model === "lock").map(row => /FROM "([^"]+)"/.exec(row.sql)[1]);
  assert.deepEqual(locks.slice(0, 4), ["RewardShopper", "RewardShopperMembership", "RewardShopperInvitation", "RewardShopperCredential"]);
  assert.ok(locks.indexOf("RewardShopperSession") > locks.indexOf("RewardShopperCredential"));
});
