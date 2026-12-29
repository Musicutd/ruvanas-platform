import assert from "node:assert/strict";
import test from "node:test";
import bcrypt from "bcryptjs";
import { authorizePilotCashierSession, createPilotCashierService, pilotCashierInputSchema } from "../lib/retail-rewards/pilot-cashier-provisioning.mjs";
import { FREE_MERCHANT_SETUP_LIMITS } from "../lib/retail-rewards/free-merchant-setup-contracts.mjs";

const NOW = new Date("2026-11-29T12:00:00Z"), START = new Date("2026-11-18T10:00:00Z"), END = new Date("2026-11-28T10:00:00Z");
const PASSWORD = "synthetic cashier password", HASH = `$2b$12$${"a".repeat(53)}`;
const input = extra => ({ organisationId: "org-one", name: "Synthetic Cashier", email: "cashier@example.invalid", password: PASSWORD, confirmCreate: true, ...extra });
const clone = value => structuredClone(value);
function fixture() {
  return {
    now: NOW, participations: [],
    env: { NODE_ENV: "production", RUVANAS_PRIVATE_PREVIEW_ENABLED: "1", RUVANAS_PRIVATE_PREVIEW_ALLOWED_EMAILS: "admin@example.invalid",
      RUVANAS_PRIVATE_PREVIEW_ADMIN_EMAIL: "admin@example.invalid", RUVANAS_PUBLIC_URL: "https://preview.example.invalid",
      RUVANAS_PUBLIC_COMING_SOON_URL: "https://public.example.invalid/", RUVANAS_RETAIL_REWARDS_ENABLED: "false" },
    sessions: [{ id: "admin-session", userId: "admin-one", authMethod: "PREVIEW_PASSWORD", revokedAt: null,
      createdAt: new Date(+NOW - 3600000), lastSeenAt: new Date(+NOW - 60000), expiresAt: new Date(+NOW + 3600000), activeOrganisation: null,
      user: { id: "admin-one", email: "admin@example.invalid", role: "SUPER_ADMIN", privatePreviewAccess: {
        userId: "admin-one", enabled: true, passwordEnabled: true, organisationId: null, expiresAt: null, pillars: [] } } }],
    organisations: [{ id: "org-one", name: "Synthetic Rewards Shop", subscription: { id: "sub-one", organisationId: "org-one", status: "TRIAL",
      plan: { id: "plan-one", active: true, code: "RETAIL_START", productFamily: "RETAIL", retailRadioEnabled: true }, billingContract: null } }],
    programs: [{ id: "program-one", organisationId: "org-one", status: "ACTIVE", networkOptIn: true, timezone: "Europe/Malta" }],
    grants: [{ id: "grant-one", organisationId: "org-one", subscriptionId: "sub-one", capability: "RETAIL_REWARDS", source: "MANUAL_INTERNAL", tier: "REWARDS_STARTER",
      status: "TRIAL", startsAt: START, expiresAt: END, revokedAt: null, limitsVersion: 1,
      activeOffers: 3, locations: 1, staffSeats: 1, monthlyRedemptions: 4, analyticsRetentionDays: 30, exportEnabled: false, brandingEnabled: false }],
    setups: [{ shopperId: "shopper-one", organisationId: "org-one", emailCanonical: "shopper@example.invalid", createdByUserId: "admin-one", createdAt: START,
      shopper: { id: "shopper-one", status: "ACTIVE" } }],
    audits: [
      { id: "audit-owner", organisationId: "org-one", action: "ORDINARY_OWNER_ORGANISATION_CREATED", entityType: "Organisation", entityId: "org-one", actorUserId: "admin-one",
        details: { ownerRole: "OWNER", ownerUserId: "owner-one", planId: "plan-one", subscriptionStatus: "TRIAL" } },
      { id: "audit-shopper", organisationId: "org-one", action: "DORMANT_SHOPPER_PREPARED", entityType: "RewardShopper", entityId: "shopper-one", actorUserId: "admin-one",
        details: { shopperId: "shopper-one", status: "DISABLED", accessGranted: false } }
    ],
    users: [{ id: "owner-one", role: "OWNER", name: "Synthetic Owner", email: "shop@example.invalid", privatePreviewAccess: null }],
    members: [{ id: "member-owner", organisationId: "org-one", userId: "owner-one", role: "OWNER" }],
    enrollments: [{ shopperId: "shopper-one", organisationId: "org-one" }],
    credentials: [], shopperInvitations: [], teamInvitations: [], staff: [], channels: [], subscriptions: []
  };
}
function independentShop(f) {
  f.env.RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS = '["org-one"]';
  f.organisations[0].subscription = null;
  f.setups = []; f.enrollments = []; f.grants = [];
  f.locations = [{ id: "shop-one", organisationId: "org-one", status: "ACTIVE", correctionsFacility: null }];
  f.participations = [{ id: "participation-one", organisationId: "org-one", policyVersion: 1, version: 2, status: "ACTIVE",
    startsAt: START, expiresAt: null, revokedAt: null, ...FREE_MERCHANT_SETUP_LIMITS }];
  const origin = { organisationId: "org-one", participationId: "participation-one", actorUserId: "admin-one" };
  f.transitions = [{ ...origin, version: 1, action: "PREPARED", fromStatus: null, toStatus: "PENDING" },
    { ...origin, version: 2, action: "ACTIVATED", fromStatus: "PENDING", toStatus: "ACTIVE" }];
  f.audits = [{ id: "audit-shop", organisationId: "org-one", actorUserId: "admin-one",
    action: "FREE_REWARDS_MERCHANT_PREPARED", entityType: "Organisation", entityId: "org-one",
    details: { ownerUserId: "owner-one", locationId: "shop-one", participationId: "participation-one", audioChanged: false } }];
}
function project(row, select) {
  if (row == null || !select) return clone(row);
  return Object.fromEntries(Object.entries(select).map(([key, value]) => [key, value === true || value.include ? clone(row[key]) :
    Array.isArray(row[key]) ? row[key].map(item => project(item, value.select)) : project(row[key], value.select)]));
}
function matches(row, where = {}) {
  return Object.entries(where).every(([key, value]) => {
    if (key === "OR") return value.some(part => matches(row, part));
    if (key === "shopper" && value?.complimentaryGrant?.is === null) return row.shopper?.complimentaryGrant == null;
    if (value && typeof value === "object") {
      if ("in" in value) return value.in.includes(row[key]);
      if ("is" in value) return value.is === row[key];
      if ("equals" in value) return String(row[key]).toLowerCase() === value.equals.toLowerCase();
      if ("gt" in value) return row[key] > value.gt;
    }
    return row[key] === value;
  });
}
function harness(options = {}) {
  let f = fixture(); options.change?.(f);
  const calls = [], writes = []; let hashCalls = 0, transactions = 0;
  const h = { get f() { return f; }, calls, writes, get hashCalls() { return hashCalls; }, get transactions() { return transactions; } };
  function client(transaction) {
    function table(model, collection) {
      function rows() { return model === "organisationMember" ? f.members.map(row => ({ ...row, user: f.users.find(u => u.id === row.userId) })) : f[collection]; }
      function record(operation, args) { calls.push({ model, operation, transaction, args: clone(args) }); options.hook?.({ model, operation, transaction, h }); }
      return {
        findMany: async args => { record("findMany", args); return rows().filter(row => matches(row, args.where)).slice(0, args.take).map(row => project(row, args.select)); },
        findFirst: async args => { record("findFirst", args); return project(rows().find(row => matches(row, args.where)) ?? null, args.select); },
        findUnique: async args => { record("findUnique", args); return project(rows().find(row => matches(row, args.where)) ?? null, args.select); },
        count: async args => { record("count", args); return rows().filter(row => matches(row, args.where)).length; },
        create: async args => {
          record("create", args); writes.push(model);
          if (options.failCreate === model) throw new Error(`private failure ${PASSWORD} ${HASH}`);
          const row = { id: `${model}-${f[collection].length + 1}`, ...(model === "user" ? { privatePreviewAccess: null } : {}), ...clone(args.data) };
          f[collection].push(row); return project(row, args.select);
        }
      };
    }
    return {
      session: table("session", "sessions"), organisation: table("organisation", "organisations"), rewardProgram: table("rewardProgram", "programs"),
      rewardEntitlementGrant: table("rewardEntitlementGrant", "grants"), rewardShopperSetup: table("rewardShopperSetup", "setups"),
      rewardMerchantParticipation: table("rewardMerchantParticipation", "participations"),
      rewardMerchantParticipationAudit: table("rewardMerchantParticipationAudit", "transitions"), location: table("location", "locations"),
      auditLog: table("auditLog", "audits"), organisationMember: table("organisationMember", "members"), user: table("user", "users"),
      rewardPilotShopperEnrollment: table("rewardPilotShopperEnrollment", "enrollments"), rewardShopperCredential: table("rewardShopperCredential", "credentials"),
      rewardShopperInvitation: table("rewardShopperInvitation", "shopperInvitations"), organisationInvitation: table("organisationInvitation", "teamInvitations"),
      $queryRaw: async (parts, ...values) => {
        const sql = parts.join("?"); calls.push({ model: "lock", sql, transaction });
        if (sql.includes('FROM "Organisation"')) return f.organisations.filter(row => row.id === values[0]).map(row => ({ id: row.id }));
        if (sql.includes('FROM "User"')) return f.sessions[0]?.userId === values[0] ? [{ id: values[0] }] : [];
        if (sql.includes('FROM "Session"')) return f.sessions[0]?.id === values[0] ? [{ id: values[0] }] : [];
        if (sql.includes('FROM "RewardProgram"')) return f.programs.filter(row => row.organisationId === values[0]);
        if (sql.includes('FROM "RewardMerchantParticipation"')) return f.participations.filter(row =>
          row.organisationId === values[0] && row.id === values[1] && row.version === values[2]);
        if (sql.includes('FROM "Location"')) return f.locations.filter(row => row.organisationId === values[0] && row.id === values[1]);
        if (sql.includes('FROM "OrganisationMember" m')) return f.members.filter(row =>
          row.organisationId === values[0] && row.userId === values[1] && row.role === "OWNER");
        return [];
      }
    };
  }
  const db = { ...client(false), $transaction: async (run, config) => {
    assert.deepEqual(config, { isolationLevel: "Serializable" }); transactions++;
    const snapshot = clone(f);
    try { return await run(client(true)); }
    catch (error) { f = snapshot; throw error; }
  } };
  const config = { db, env: f.env, clock: () => f.now, loadSession: async () => clone(f.sessions[0] ?? null),
    hashPassword: async (value, cost) => { hashCalls++; assert.equal(value, PASSWORD); assert.equal(cost, 12); options.onHash?.(h); return options.hashResult ?? HASH; } };
  if (options.realHash) delete config.hashPassword;
  h.service = createPilotCashierService(config);
  return h;
}
const protectedState = f => clone({ organisations: f.organisations, programs: f.programs, grants: f.grants, setups: f.setups,
  locations: f.locations, participations: f.participations, transitions: f.transitions,
  sessions: f.sessions, staff: f.staff, channels: f.channels, subscriptions: f.subscriptions, enrollments: f.enrollments });

test("closed, expired preparation creates only explicit VIEWER user/member and scrubbed audit; roster confirms saved result", async () => {
  const h = harness(), before = protectedState(h.f), owner = clone(h.f.users[0]);
  assert.deepEqual((await h.service.inspect({ organisationId: "org-one" })).cashiers, []);
  const result = await h.service.create(input({ email: " Cashier@Example.Invalid " }));
  assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(result.accessGranted, false);
  assert.equal(result.cashier.role, "VIEWER"); assert.equal(result.cashier.email, "cashier@example.invalid");
  assert.equal(h.f.users.at(-1).role, "VIEWER"); assert.equal(h.f.members.at(-1).role, "VIEWER");
  assert.deepEqual(h.writes, ["user", "organisationMember", "auditLog"]);
  assert.deepEqual(protectedState(h.f), before); assert.deepEqual(h.f.users[0], owner);
  assert.deepEqual((await h.service.inspect({ organisationId: "org-one" })).cashiers, [result.cashier]);
  assert.doesNotMatch(JSON.stringify({ result, audit: h.f.audits.at(-1) }), /password|\$2b\$|cashier@example.invalid.*cashier@example.invalid/i);
  assert.deepEqual(h.f.audits.at(-1).details, { userId: result.cashier.userId, memberRole: "VIEWER", rewardsAccessGranted: false });
  assert.equal(h.f.users.at(-1).passwordHash, HASH);
});

test("default hasher stores usable bcrypt cost 12, with no raw password in the record or result", async () => {
  const h = harness({ realHash: true }), result = await h.service.create(input());
  assert.equal(result.ok, true); const hash = h.f.users.at(-1).passwordHash;
  assert.equal(bcrypt.getRounds(hash), 12); assert.equal(await bcrypt.compare(PASSWORD, hash), true);
  assert.ok(!JSON.stringify({ result, user: h.f.users.at(-1), audit: h.f.audits.at(-1) }).includes(PASSWORD));
});

test("an approved independent shop can prepare a Viewer before its first shopper without radio, billing or checkout access", async () => {
  const h = harness({ change: independentShop }), before = protectedState(h.f);
  const target = { organisationId: "org-one" };
  const first = await h.service.inspect(target);
  assert.equal(first.freeMerchant, true, JSON.stringify(first)); assert.deepEqual(first.cashiers, []);
  const result = await h.service.create(input());
  assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(result.accessGranted, false);
  assert.equal(result.cashier.role, "VIEWER"); assert.equal(h.f.members.at(-1).organisationId, target.organisationId);
  assert.deepEqual((await h.service.inspect(target)).cashiers, [result.cashier]);
  assert.deepEqual(h.writes, ["user", "organisationMember", "auditLog"]); assert.deepEqual(protectedState(h.f), before);
  assert.equal(h.f.audits.at(-1).details.rewardsAccessGranted, false);
  assert.ok(!h.calls.some(call => call.model === "rewardEntitlementGrant" || call.args?.select?.subscription ||
    /Subscription|BillingContract|RewardEntitlementGrant/.test(call.sql) || call.model === "rewardPilotShopperEnrollment"));
  for (const table of ["RewardProgram", "RewardMerchantParticipation", "Location", "OrganisationMember"])
    assert.ok(h.calls.some(call => call.transaction && call.sql?.includes(`FROM "${table}"`)), table);
  assert.equal((await h.service.create(input())).code, "EMAIL_EXISTS");
  assert.equal((await h.service.create(input({ freeMerchant: true }))).code, "INVALID_REQUEST");
});

test("free cashier setup requires a closed allowlisted independent shop, approved participation and original owner and location", async () => {
  for (const change of [
    f => { f.env.RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS = '["org-two"]'; },
    f => { f.env.RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS = '["org-one","org-one"]'; },
    f => { f.env.RUVANAS_RETAIL_REWARDS_STRIPE_WEBHOOK_ENABLED = "true"; },
    f => { f.env.RUVANAS_PUBLIC_REGISTRATION_ENABLED = "true"; },
    f => { f.participations[0].status = "SUSPENDED"; }, f => { f.participations[0].revokedAt = NOW; },
    f => { f.participations[0].expiresAt = NOW; }, f => { f.participations[0].startsAt = new Date(+NOW + 1); },
    f => { f.participations[0].organisationId = "foreign"; }, f => { f.participations[0].policyVersion = 2; },
    f => { f.programs[0].status = "PAUSED"; }, f => { f.programs[0].organisationId = "foreign"; },
    f => { f.audits[0].details.participationId = "foreign"; }, f => { f.audits[0].details.audioChanged = true; },
    f => { f.audits[0].details.ownerUserId = "foreign"; }, f => { f.audits[0].organisationId = "foreign"; },
    f => { f.audits.push(clone(f.audits[0])); }, f => { f.audits = []; },
    f => { f.transitions[0].actorUserId = "foreign"; }, f => { f.transitions[1].participationId = "foreign"; },
    f => { f.transitions[1].version = 3; }, f => { f.transitions[1].action = "CLOSED"; },
    f => { f.users[0].role = "VIEWER"; }, f => { f.users[0].privatePreviewAccess = { userId: "owner-one" }; },
    f => { f.members[0].organisationId = "foreign"; }, f => { f.locations[0].organisationId = "foreign"; },
    f => { f.locations[0].status = "PAUSED"; }, f => { f.locations[0].correctionsFacility = { id: "facility" }; }
  ]) {
    const h = harness({ change: f => { independentShop(f); change(f); } });
    assert.equal((await h.service.inspect({ organisationId: "org-one" })).ok, false, String(change));
    assert.equal((await h.service.create(input())).ok, false, String(change)); assert.equal(h.hashCalls, 0); assert.deepEqual(h.writes, []);
    const raced = harness({ change: independentShop, onHash: h => change(h.f) });
    assert.equal((await raced.service.create(input())).ok, false, String(change)); assert.deepEqual(raced.writes, []);
  }
});

test("converted trial shops cannot bypass creation provenance or fall back to their trial grant", async () => {
  for (const status of ["ACTIVE", "SUSPENDED", "PENDING", "CLOSED"]) {
    const h = harness({ change: f => {
      const trial = fixture(); independentShop(f);
      for (const key of ["organisations", "setups", "enrollments", "grants", "audits"]) f[key] = trial[key];
      f.participations[0].status = status;
    } });
    assert.equal((await h.service.create(input())).code, "PREPARATION_UNAVAILABLE");
    assert.equal(h.hashCalls, 0); assert.deepEqual(h.writes, []);
  }
});

test("free cashier setup rejects replaced approvals across hashing and rolls back lost authority after writes", async () => {
  const change = f => { f.participations[0].version = 4; f.transitions[1].version = 4; f.transitions[1].fromStatus = "SUSPENDED"; };
  const h = harness({ change: independentShop, onHash: h => change(h.f) });
  assert.equal((await h.service.create(input())).code, "PREPARATION_UNAVAILABLE"); assert.deepEqual(h.writes, []);
  for (const mutate of [change, f => { f.participations[0].expiresAt = NOW; }, f => { f.members[0].role = "VIEWER"; },
    f => { f.env.RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS = "[]"; }]) {
    const raced = harness({ change: independentShop, hook: ({ model, operation, h }) => {
      if (model === "auditLog" && operation === "create") mutate(h.f);
    } });
    const before = clone(raced.f);
    assert.equal((await raced.service.create(input())).code, "PREPARATION_UNAVAILABLE");
    assert.deepEqual(raced.f, before);
  }
});

test("requires valid private preview ON and Rewards OFF, including after hashing", async () => {
  for (const change of [f => { f.env.RUVANAS_PRIVATE_PREVIEW_ENABLED = "0"; }, f => { f.env.RUVANAS_PRIVATE_PREVIEW_ENABLED = "invalid"; },
    f => { f.env.RUVANAS_RETAIL_REWARDS_ENABLED = "true"; }, f => { f.env.RUVANAS_RETAIL_REWARDS_ENABLED = "0"; },
    f => { f.env.RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED = "invalid"; }, f => { f.env.RUVANAS_PRIVATE_PREVIEW_ADMIN_EMAIL = "other@example.invalid"; }]) {
    const h = harness({ change }); assert.equal((await h.service.create(input())).ok, false); assert.deepEqual(h.writes, []); assert.equal(h.hashCalls, 0);
    const raced = harness({ onHash: h => change(h.f) }); assert.equal((await raced.service.create(input())).ok, false); assert.deepEqual(raced.writes, []);
  }
});

test("non-admin, expired, revoked, bootstrap and malformed session authority fail before scope reads", async () => {
  const changes = [f => { f.sessions = []; }, f => { f.sessions[0].expiresAt = NOW; }, f => { f.sessions[0].revokedAt = NOW; },
    f => { f.sessions[0].authMethod = "PREVIEW_CODE"; }, f => { f.sessions[0].user.privatePreviewAccess = null; },
    f => { f.sessions[0].user.privatePreviewAccess.organisationId = "org-one"; }, f => { f.sessions[0].user.privatePreviewAccess.passwordEnabled = false; }];
  for (const role of ["OWNER", "MANAGER", "VIEWER", "SUPPORT", "CONTENT_EDITOR", "STUDENT"]) changes.push(f => { f.sessions[0].user.role = role; });
  for (const change of changes) {
    const h = harness({ change }); assert.equal((await h.service.create(input())).ok, false);
    assert.equal(h.calls.length, 0); assert.equal(h.hashCalls, 0); assert.deepEqual(h.writes, []);
  }
});

test("strict input rejects role/scope injection and invalid credentials before hashing", async () => {
  const extras = [{ role: "OWNER" }, { userId: "owner-one" }, { grant: ["REDEEM"] }, { confirmCreate: false }, { organisationId: "../foreign" },
    { name: "a\nname" }, { name: "x".repeat(101) }, { email: "invalid" }, { password: "too short" }, { password: "😀".repeat(20) },
    { password: "x".repeat(73) }, { password: "x".repeat(15) + "\0" }, { password: "x".repeat(15) + "\ud800" }];
  for (const extra of extras) {
    assert.equal(pilotCashierInputSchema.safeParse(input(extra)).success, false);
    const h = harness(); assert.equal((await h.service.create(input(extra))).code, "INVALID_REQUEST"); assert.equal(h.hashCalls, 0); assert.deepEqual(h.writes, []);
  }
});

test("foreign/missing/altered internal provenance and original owner are rejected", async () => {
  const changes = [f => { f.organisations[0].subscription.status = "ACTIVE"; }, f => { f.organisations[0].subscription.plan.productFamily = "ONLINE"; },
    f => { f.grants[0].status = "ACTIVE"; }, f => { f.grants[0].revokedAt = NOW; }, f => { f.audits.shift(); },
    f => { f.audits[0].details.planId = "foreign"; }, f => { f.setups = []; }, f => { f.setups[0].createdAt = new Date(+NOW + 1); },
    f => { f.audits[1].details.accessGranted = true; }, f => { f.audits[1].actorUserId = "foreign"; },
    f => { f.members[0].role = "VIEWER"; }, f => { f.users[0].privatePreviewAccess = { userId: "owner-one" }; },
    f => { f.enrollments[0].organisationId = "foreign"; }, f => { f.enrollments[0].shopperId = "unprepared"; }];
  for (const change of changes) {
    const h = harness({ change }); assert.equal((await h.service.create(input())).ok, false, String(change)); assert.equal(h.hashCalls, 0); assert.deepEqual(h.writes, []);
    const raced = harness({ onHash: h => change(h.f) }); assert.equal((await raced.service.create(input())).ok, false); assert.deepEqual(raced.writes, []);
  }
  const foreign = harness(); assert.equal((await foreign.service.create(input({ organisationId: "other-org" }))).code, "PREPARATION_UNAVAILABLE");
});

test("case-insensitive identity collisions and pending team invitations are rejected and never adopted", async () => {
  for (const [table, field] of [["users", "email"], ["credentials", "emailCanonical"], ["shopperInvitations", "emailCanonical"], ["setups", "emailCanonical"], ["teamInvitations", "email"]]) {
    const add = f => f[table].push({ id: "collision", shopperId: "collision", [field]: "CASHIER@EXAMPLE.INVALID", acceptedAt: null, revokedAt: null, expiresAt: new Date(+NOW + 1000) });
    // A foreign setup collision must still have valid existing target provenance.
    if (table === "setups") {
      const original = add; // Explicitly outside this target so only collision detection sees it.
      const wrapped = f => { original(f); f.setups.at(-1).organisationId = "foreign-org"; };
      const h = harness({ change: wrapped }); assert.equal((await h.service.create(input())).code, "EMAIL_EXISTS"); assert.deepEqual(h.writes, []);
    } else {
      const h = harness({ change: add }), before = clone(h.f); assert.equal((await h.service.create(input())).code, "EMAIL_EXISTS");
      assert.deepEqual(h.f, before); assert.deepEqual(h.writes, []);
      const raced = harness({ onHash: h => add(h.f) }); assert.equal((await raced.service.create(input())).code, "EMAIL_EXISTS"); assert.deepEqual(raced.writes, []);
    }
  }
});

test("expired or revoked team invitation does not confer authority and is not changed", async () => {
  for (const invitation of [{ expiresAt: NOW, revokedAt: null }, { expiresAt: new Date(+NOW + 1000), revokedAt: NOW }]) {
    const h = harness({ change: f => f.teamInvitations.push({ id: "old-invite", email: "cashier@example.invalid", acceptedAt: null, ...invitation }) });
    const before = clone(h.f.teamInvitations); assert.equal((await h.service.create(input())).ok, true); assert.deepEqual(h.f.teamInvitations, before);
  }
});

test("member review ceiling prevents the 101st member without requiring an active grant or spare monthly quota", async () => {
  const h = harness({ change: f => { f.members.push(...Array.from({ length: 99 }, (_, i) => ({ id: `m-${i}`, userId: `u-${i}`, organisationId: "org-one", role: "VIEWER" }))); } });
  assert.equal((await h.service.inspect({ organisationId: "org-one" })).ok, true);
  assert.equal((await h.service.create(input())).code, "REVIEW_TOO_LARGE"); assert.equal(h.hashCalls, 0);
  h.f.members.push({ id: "m-extra", userId: "u-extra", organisationId: "org-one", role: "VIEWER" });
  assert.equal((await h.service.inspect({ organisationId: "org-one" })).code, "REVIEW_TOO_LARGE");
  const noCapacity = harness({ change: f => { f.grants[0].staffSeats = 0; f.grants[0].monthlyRedemptions = 0; } });
  assert.equal((await noCapacity.service.create(input())).ok, true); assert.deepEqual(noCapacity.f.staff, []);
});

test("membership/audit failure and authority/policy loss after writes roll everything back", async () => {
  for (const failCreate of ["user", "organisationMember", "auditLog"]) {
    const h = harness({ failCreate }), before = clone(h.f), result = await h.service.create(input());
    assert.equal(result.code, "UNAVAILABLE"); assert.deepEqual(h.f, before); assert.ok(!JSON.stringify(result).includes(PASSWORD));
  }
  for (const change of [f => { f.sessions[0].revokedAt = NOW; }, f => { f.sessions[0].user.role = "OWNER"; },
    f => { f.env.RUVANAS_RETAIL_REWARDS_ENABLED = "true"; }, f => { f.env.RUVANAS_PRIVATE_PREVIEW_ENABLED = "0"; }]) {
    const h = harness({ hook: ({ model, operation, h }) => { if (model === "auditLog" && operation === "create") change(h.f); } }), before = clone(h.f);
    assert.equal((await h.service.create(input())).ok, false); assert.deepEqual(h.f.users, before.users); assert.deepEqual(h.f.members, before.members); assert.deepEqual(h.f.audits, before.audits);
  }
});

test("authority changes during hashing, invalid hashes and clock movement produce no new identities", async () => {
  for (const change of [f => { f.sessions[0].expiresAt = NOW; }, f => { f.sessions[0].authMethod = "PASSWORD"; },
    f => { f.now = new Date(+NOW - 1); }, f => { f.now = new Date(+NOW + 7200000); }]) {
    const h = harness({ onHash: h => change(h.f) }); assert.equal((await h.service.create(input())).ok, false); assert.deepEqual(h.writes, []);
  }
  for (const hashResult of ["plaintext", `$2b$04$${"a".repeat(53)}`, ""]) {
    const h = harness({ hashResult }); assert.equal((await h.service.create(input())).code, "UNAVAILABLE"); assert.deepEqual(h.writes, []);
  }
});

test("saved roster never labels removed, altered, foreign or duplicate members as prepared cashiers", async () => {
  for (const mutate of [f => { f.members.pop(); }, f => { f.members.at(-1).role = "OWNER"; },
    f => { f.members.at(-1).organisationId = "foreign"; }, f => { f.users.at(-1).role = "OWNER"; },
    f => { f.audits.push(clone(f.audits.at(-1))); }]) {
    const h = harness(); assert.equal((await h.service.create(input())).ok, true); mutate(h.f);
    assert.equal((await h.service.inspect({ organisationId: "org-one" })).ok, false);
  }
});

test("session authorization stays fail-closed for malformed configuration and dates", () => {
  const f = fixture(); assert.equal(authorizePilotCashierSession(f.sessions[0], NOW, f.env).ok, true);
  assert.equal(authorizePilotCashierSession(f.sessions[0], new Date(NaN), f.env).ok, false);
  assert.equal(authorizePilotCashierSession(f.sessions[0], NOW, {}).code, "PREPARATION_UNAVAILABLE");
});
