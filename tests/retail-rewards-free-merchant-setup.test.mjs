import assert from "node:assert/strict";
import test from "node:test";
import { createFreeMerchantSetupService } from "../lib/retail-rewards/free-merchant-setup-service.mjs";
import { FREE_MERCHANT_SETUP_LIMITS, freeMerchantSetupSchema, freeMerchantSetupPolicyValid } from "../lib/retail-rewards/free-merchant-setup-contracts.mjs";
import { pilotPreviewEnvironment } from "./fixtures/rewards-pilot-preview.mjs";

const NOW = new Date("2026-12-07T10:00:00Z"), PASSWORD = "synthetic merchant password", HASH = `$2b$12$${"a".repeat(53)}`;
const input = patch => ({ operation: "create", name: "Synthetic Free Shop", ownerName: "Synthetic Owner", ownerEmail: "merchant@example.invalid",
  password: PASSWORD, confirmCreate: true, locationName: "Valletta shop", timezone: "Europe/Malta", city: "Valletta", countryCode: "MT", ...patch });
const session = () => ({ id: "admin-session", userId: "admin-one", authMethod: "PASSWORD", revokedAt: null,
  createdAt: new Date(+NOW - 3_600_000), lastSeenAt: new Date(+NOW - 60_000), expiresAt: new Date(+NOW + 3_600_000), activeOrganisation: null,
  user: { id: "admin-one", role: "SUPER_ADMIN", email: "admin@example.invalid", privatePreviewAccess: null } });
function harness(options = {}) {
  let state = { users: [], organisations: [], members: [], programs: [], participations: [], locations: [], audits: [], participationAudits: [],
    credentials: [], invitations: [], setups: [], offers: [], staff: [] };
  const calls = [], h = { get state() { return state; }, calls, session: session(), env: {}, hashes: 0 };
  function client(transaction) {
    const record = (model, operation, args) => calls.push({ model, operation, args: structuredClone(args), transaction });
    const create = (model, collection, prefix) => async args => {
      record(model, "create", args); options.onWrite?.(model, h);
      if (options.fail === model) throw new Error(`synthetic confidential error ${PASSWORD} ${HASH}`);
      const row = { id: `${prefix}-${state[collection].length + 1}`, ...structuredClone(args.data) };
      state[collection].push(row); return structuredClone(row);
    };
    const insensitive = (model, collection, key) => async args => {
      record(model, "findFirst", args); assert.equal(args.where[key].mode, "insensitive");
      return state[collection].find(row => row[key].toLowerCase() === args.where[key].equals.toLowerCase()) ?? null;
    };
    return {
      session: { findUnique: async args => { record("session", "findUnique", args); options.onSession?.(transaction, h); return structuredClone(h.session); } },
      user: { findFirst: insensitive("user", "users", "email"), create: create("user", "users", "owner") },
      organisation: { findFirst: insensitive("organisation", "organisations", "slug"), create: create("organisation", "organisations", "org"),
        findUnique: async args => state.organisations.find(row => row.id === args.where.id) ?? null },
      organisationMember: { create: create("member", "members", "member"), findFirst: async args => {
        record("member", "findFirst", args); return state.members.find(row => row.organisationId === args.where.organisationId && row.role === "OWNER" &&
          state.users.some(user => user.id === row.userId && user.role === "OWNER" && user.privatePreviewAccess == null)) ?? null;
      } },
      rewardShopperCredential: { findFirst: insensitive("credential", "credentials", "emailCanonical") },
      rewardShopperInvitation: { findFirst: insensitive("invitation", "invitations", "emailCanonical") },
      rewardShopperSetup: { findFirst: insensitive("setup", "setups", "emailCanonical") },
      rewardProgram: { upsert: async args => {
        record("program", "upsert", args); assert.deepEqual(args.update, {});
        const found = state.programs.find(row => row.organisationId === args.where.organisationId);
        if (found) return structuredClone(found);
        return create("program", "programs", "program")({ data: { networkOptIn: false, ...args.create } });
      }, findUnique: async args => structuredClone(state.programs.find(row => row.organisationId === args.where.organisationId) ?? null),
      update: async args => { record("program", "update", args); const row = state.programs.find(row => row.id === args.where.id); Object.assign(row, args.data); return structuredClone(row); } },
      rewardMerchantParticipation: {
        findUnique: async args => state.participations.find(row => row.organisationId === args.where.organisationId) ?? null,
        count: async args => { record("participation", "count", args); return state.participations.length; },
        findMany: async args => {
          record("participation", "findMany", args);
          return state.participations.slice(args.skip, args.skip + args.take).map(row => ({ ...row,
            _count: { complimentaryMemberships: options.assigned ?? 0 },
            organisation: { ...state.organisations.find(org => org.id === row.organisationId),
              locations: state.locations.filter(place => place.organisationId === row.organisationId),
              rewardProgram: state.programs.find(program => program.organisationId === row.organisationId) } }));
        },
        create: create("participation", "participations", "participation"),
        updateMany: async args => {
          record("participation", "updateMany", args); options.onWrite?.("participation-update", h);
          const row = state.participations.find(row => Object.entries(args.where).every(([key, value]) => row[key] === value));
          if (!row) return { count: 0 };
          row.status = args.data.status; row.version++; row.revokedAt = args.data.revokedAt; return { count: 1 };
        }
      },
      rewardMerchantParticipationAudit: { create: create("participation-audit", "participationAudits", "participation-audit") },
      location: { create: create("location", "locations", "location"),
        findFirst: async args => { record("location", "findFirst", args); return state.locations.find(row => row.organisationId === args.where.organisationId &&
          (!args.where.id || row.id === args.where.id) && row.status === "ACTIVE" && !row.correctionsFacility) ?? null; },
        count: async args => state.locations.filter(row => row.organisationId === args.where.organisationId && ["ACTIVE", "PAUSED"].includes(row.status) && !row.correctionsFacility).length },
      rewardOffer: { count: async args => state.offers.filter(row => row.organisationId === args.where.organisationId && ["PUBLISHED", "PAUSED"].includes(row.state) && row.publishedEndsAt > args.where.publishedEndsAt.gt).length },
      rewardStaffGrant: { findMany: async args => { const rows = state.staff.filter(row => row.organisationId === args.where.organisationId && row.revokedAt === null && row.expiresAt > args.where.expiresAt.gt); return [...new Set(rows.map(row => row.organisationMemberId))].slice(0, args.take).map(organisationMemberId => ({ organisationMemberId })); } },
      auditLog: { create: create("audit", "audits", "audit") },
      $queryRaw: async (parts, ...values) => {
        const sql = parts.join("?"); record("lock", sql, values);
        if (sql.includes('FROM "User"')) return h.session?.user?.id === values[0] ? [{ id: values[0] }] : [];
        if (sql.includes('FROM "Session"')) return h.session?.id === values[0] ? [{ id: values[0] }] : [];
        if (sql.includes('FROM "PrivatePreviewAccess"') || sql.includes('FROM "EnterpriseSecurityPolicy"')) return [];
        if (sql.includes('FROM "Organisation"')) return state.organisations.filter(row => row.id === values[0]);
        if (sql.includes('FROM "RewardProgram"')) return state.programs.filter(row => row.organisationId === values[0]);
        if (sql.includes('UPDATE "Organisation"')) { assert.match(sql, /SET "updatedAt" = "updatedAt"/); return state.organisations.filter(row => row.id === values[0]); }
        if (sql.includes('UPDATE "RewardProgram"')) { assert.match(sql, /SET "updatedAt" = "updatedAt"/); return state.programs.filter(row => row.organisationId === values[0]); }
        if (sql.includes('FROM "RewardMerchantParticipation"')) return state.participations.filter(row => row.organisationId === values[0]);
        if (sql.includes('FROM "OrganisationMember"')) return state.members.filter(row => row.organisationId === values[0]);
        if (sql.includes('FROM "Location"')) return state.locations.filter(row => row.id === values[0] && row.organisationId === values[1] && row.status === "ACTIVE");
        assert.fail(`Unexpected SQL ${sql}`);
      }
    };
  }
  const db = { ...client(false), $transaction: async (work, config) => {
    if (config.isolationLevel === "RepeatableRead") {
      const start = calls.length;
      const result = await work(client(true));
      assert.deepEqual(calls.slice(start).map(c => c.operation), ["count", "findMany"]);
      options.afterPage?.(h);
      return result;
    }
    assert.deepEqual(config, { isolationLevel: "Serializable" }); const saved = structuredClone(state);
    try { return await work(client(true)); } catch (error) { state = saved; throw error; }
  } };
  h.service = createFreeMerchantSetupService({ db, env: h.env, loadSession: async () => structuredClone(h.session), clock: () => new Date(NOW),
    hashPassword: async (password, cost) => { h.hashes++; assert.equal(password, PASSWORD); assert.equal(cost, 12); options.onHash?.(h); return HASH; } });
  h.transition = (status, expectedVersion = h.state.participations[0]?.version) => h.service.run({ operation: "transition", organisationId: "org-1", expectedVersion, status, confirm: true });
  return h;
}
const noWrites = h => assert.equal(h.calls.filter(call => ["create", "updateMany", "update", "upsert"].includes(call.operation)).length, 0);

test("preparation creates one ordinary owner, a pending free merchant and one active shop without paid or audio models", async () => {
  const h = harness(), result = await h.service.run(input());
  assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(result.merchant.status, "PENDING"); assert.equal(h.hashes, 1);
  assert.equal(h.state.programs[0].status, "DISABLED"); assert.equal(h.state.locations[0].status, "ACTIVE");
  assert.equal(h.state.users[0].role, "OWNER"); assert.equal(h.state.users[0].passwordHash, HASH);
  assert.deepEqual(result.merchant.limits, FREE_MERCHANT_SETUP_LIMITS);
  assert.equal(result.merchant.networkOptIn, false);
  assert.deepEqual(h.state.participationAudits.map(row => [row.action, row.fromStatus, row.toStatus, row.version]), [["PREPARED", null, "PENDING", 1]]);
  const exposed = JSON.stringify({ result, audits: h.state.audits, participationAudits: h.state.participationAudits });
  for (const secret of [PASSWORD, HASH, "passwordHash"]) assert.ok(!exposed.includes(secret));
  assert.deepEqual([...new Set(h.calls.filter(call => call.operation === "create").map(call => call.model))],
    ["user", "organisation", "member", "program", "participation", "participation-audit", "location", "audit"]);
  assert.deepEqual(h.env, {});
});

test("activation, suspension, reactivation and closure preserve identity/policy/history and require reviewed versions", async () => {
  const h = harness(); await h.service.run(input()); const initial = structuredClone(h.state.participations[0]);
  for (const status of ["ACTIVE", "SUSPENDED", "ACTIVE", "CLOSED"]) assert.equal((await h.transition(status)).ok, true);
  const row = h.state.participations[0]; assert.equal(row.version, 5); assert.equal(h.state.programs[0].status, "DISABLED");
  for (const key of ["id", "organisationId", "startsAt", "expiresAt", ...Object.keys(FREE_MERCHANT_SETUP_LIMITS)]) assert.deepEqual(row[key], initial[key]);
  assert.deepEqual(h.state.participationAudits.map(row => row.action), ["PREPARED", "ACTIVATED", "SUSPENDED", "ACTIVATED", "CLOSED"]);
  assert.equal((await h.transition("ACTIVE")).code, "CONFLICT"); assert.equal(h.state.participationAudits.length, 5);
  const locks = h.calls.filter(call => call.model === "lock" || call.model === "participation" && call.operation === "create");
  assert.ok(locks.findIndex(call => call.operation.includes('FROM "RewardProgram"')) < locks.findIndex(call => call.operation === "create"));
});

test("stale/double activation, missing confirmation and direct policy or billing edits are rejected", async () => {
  const h = harness(); await h.service.run(input()); await h.transition("ACTIVE");
  assert.equal((await h.transition("SUSPENDED", 1)).code, "CONFLICT"); assert.equal((await h.transition("ACTIVE")).code, "CONFLICT");
  for (const extra of [{ confirm: false }, { activeOffers: 999 }, { expiresAt: NOW.toISOString() }, { subscriptionId: "paid" }]) {
    const result = await h.service.run({ operation: "transition", organisationId: "org-1", expectedVersion: 2, status: "SUSPENDED", confirm: true, ...extra });
    assert.equal(result.code, "INVALID_REQUEST");
  }
  assert.equal(h.state.participations[0].status, "ACTIVE"); assert.equal(h.state.participationAudits.length, 2);
});

test("authority and malformed configuration fail closed before writes or password hashing", async () => {
  const mutations = [h => { h.session = null; }, h => { h.session.user.role = "OWNER"; }, h => { h.session.expiresAt = NOW; },
    h => { h.session.revokedAt = NOW; }, h => { h.session.user.privatePreviewAccess = {}; }];
  for (const key of ["RUVANAS_RETAIL_REWARDS_ENABLED", "RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED", "RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED", "RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED"]) {
    for (const value of ["1", "unknown"]) mutations.push(h => { h.env[key] = value; });
  }
  for (const mutate of mutations) { const h = harness(); mutate(h); assert.equal((await h.service.run(input())).ok, false); noWrites(h); assert.equal(h.hashes, 0); }
  assert.equal(freeMerchantSetupPolicyValid(), true);
});

test("invalid inputs, collisions and authority changes during hashing never provision", async () => {
  for (const patch of [{ planId: "paid-plan" }, { role: "SUPER_ADMIN" }, { confirmCreate: false }, { password: "short" }, { timezone: "invalid" }, { countryCode: "mt" }, { locationName: "商店" }]) {
    const h = harness(); assert.equal((await h.service.run(input(patch))).code, "INVALID_REQUEST"); noWrites(h);
  }
  for (const collection of ["users", "credentials", "invitations", "setups"]) {
    const h = harness(); h.state[collection].push(collection === "users" ? { email: "MERCHANT@EXAMPLE.INVALID" } : { emailCanonical: "MERCHANT@EXAMPLE.INVALID" });
    assert.equal((await h.service.run(input())).code, "EMAIL_EXISTS"); noWrites(h); assert.equal(h.hashes, 0);
  }
  const h = harness({ onHash: h => { h.session.user.role = "OWNER"; } });
  assert.equal((await h.service.run(input())).code, "FORBIDDEN"); noWrites(h);
});

test("late failures and revoked authority roll back new records, state transitions and their audit", async () => {
  for (const fail of ["user", "organisation", "member", "program", "participation", "participation-audit", "location", "audit"]) {
    const h = harness({ fail }), result = await h.service.run(input()); assert.equal(result.ok, false);
    assert.equal(h.state.users.length + h.state.organisations.length + h.state.participations.length + h.state.participationAudits.length, 0);
    assert.ok(!JSON.stringify(result).includes(PASSWORD));
  }
  const h = harness({ onWrite: (model, h) => { if (model === "participation-update") h.session.revokedAt = NOW; } });
  await h.service.run(input()); assert.equal((await h.transition("ACTIVE")).code, "AUTH_REQUIRED");
  assert.equal(h.state.participations[0].status, "PENDING"); assert.equal(h.state.participationAudits.length, 1); assert.equal(h.state.programs[0].status, "DISABLED");
});

test("conversion reuses an exact existing ordinary-owner shop and never touches paid/audio records", async () => {
  const h = harness(); await h.service.run(input());
  h.state.participations = []; h.state.participationAudits = []; h.state.programs[0].status = "ACTIVE";
  const before = structuredClone({ users: h.state.users, members: h.state.members, locations: h.state.locations, programs: h.state.programs });
  const existing = { operation: "prepareExisting", organisationId: "org-1", locationId: "location-1", confirm: true };
  assert.equal((await h.service.run({ ...existing, locationId: "foreign-location" })).code, "LOCATION_UNAVAILABLE");
  assert.equal((await h.service.run(existing)).ok, true); assert.equal(h.state.participations[0].status, "PENDING");
  assert.deepEqual({ users: h.state.users, members: h.state.members, locations: h.state.locations, programs: h.state.programs }, before);
  assert.equal((await h.service.run(existing)).code, "CONFLICT");
});

test("activation requires an eligible owner, active shop and capacity; expired or malformed participation cannot activate", async () => {
  for (const [mutate, code] of [
    [h => { h.state.users[0].role = "MANAGER"; }, "OWNER_UNAVAILABLE"],
    [h => { h.state.locations[0].status = "PAUSED"; }, "LOCATION_UNAVAILABLE"],
    [h => { h.state.locations.push({ ...h.state.locations[0], id: "location-2" }); }, "LIMIT_REACHED"],
    [h => { for (let n = 0; n < 11; n++) h.state.offers.push({ organisationId: "org-1", state: "PUBLISHED", publishedEndsAt: new Date(+NOW + 60000) }); }, "LIMIT_REACHED"],
    [h => { for (let n = 0; n < 4; n++) h.state.staff.push({ organisationId: "org-1", organisationMemberId: `staff-${n}`, revokedAt: null, expiresAt: new Date(+NOW + 60000) }); }, "LIMIT_REACHED"],
    [h => { h.state.participations[0].revokedAt = NOW; }, "UNAVAILABLE"]
  ]) {
    const h = harness(); await h.service.run(input()); mutate(h);
    assert.equal((await h.transition("ACTIVE")).code, code); assert.equal(h.state.participationAudits.length, 1);
  }
});

test("private preparation listing returns bounded public fields without passwords", async () => {
  const h = harness(); await h.service.run(input()); const result = await h.service.list();
  assert.equal(result.ok, true); assert.equal(result.merchants.length, 1); assert.ok(!JSON.stringify(result).includes(HASH));
  assert.equal(h.calls.find(call => call.model === "participation" && call.operation === "findMany").args.take, 20);
  h.session.user.role = "OWNER"; assert.equal((await h.service.list()).code, "FORBIDDEN");
  assert.equal(freeMerchantSetupSchema.safeParse({ operation: "transition", organisationId: "org-1", expectedVersion: 1, status: "ACTIVE", confirm: true }).success, true);
});

test("directory pages use the same filter as totals, clamp after changes and expose only location labels and counts", async () => {
  const h = harness({ assigned: 5 }); await h.service.run(input()); h.calls.length = 0;
  const page = await h.service.list({ q: "  50%_off\\branch  ", status: "PENDING", page: 12 });
  assert.equal(page.ok, true);
  assert.deepEqual([page.page, page.total, page.pageSize], [1, 1, 20]);
  assert.deepEqual(page.merchants[0].locations, [{ name: "Valletta shop", city: "Valletta" }]);
  assert.equal(page.merchants[0].complimentaryAssigned, 5);
  const [count, rows] = h.calls.filter(c => c.model === "participation").map(c => c.args);
  assert.deepEqual(count.where, rows.where);
  assert.equal(rows.where.status, "PENDING");
  assert.equal(rows.where.OR[1].organisation.name.contains, "50\\%\\_off\\\\branch");
  const location = rows.select.organisation.select.locations;
  assert.deepEqual(location.where, rows.where.OR[2].organisation.locations.some);
  assert.deepEqual(location.where.correctionsFacility, { is: null });
  assert.deepEqual(location.where.status.in, ["ACTIVE", "PAUSED"]);
  assert.deepEqual(location.select, { name: true, city: true });
  assert.deepEqual(rows.select._count, { select: { complimentaryMemberships: true } });
  assert.deepEqual(rows.orderBy, [{ createdAt: "desc" }, { id: "asc" }]);
  assert.equal(rows.skip, 0);
  noWrites(h);
});

test("a revoked administrator, bad seat count or invalid directory request cannot return a shop", async () => {
  for (const options of [{ afterPage: h => { h.session.revokedAt = NOW; } }, { assigned: 6 }]) {
    const h = harness(options); await h.service.run(input());
    const result = await h.service.list();
    assert.equal(result.ok, false); assert.ok(!result.merchants);
  }
  const h = harness();
  for (const query of [{ organisationId: "test" }, { status: "SUSPEND" }, { page: "1" }, { q: "\n" }]) {
    assert.equal((await h.service.list(query)).code, "INVALID_REQUEST");
  }
  assert.ok(!h.calls.some(c => c.model === "participation"));
});

const consent = patch => ({ operation: "setDiscoveryConsent", organisationId: "org-1", expectedVersion: 2,
  expectedNetworkOptIn: false, networkOptIn: true, confirm: true, ...patch });

test("pilot review navigation respects the preview bridge while preserving ordinary admin access", async () => {
  const h = harness();
  await h.service.run(input()); await h.transition("ACTIVE"); await h.service.run(consent());
  const reviewPilot = async () => {
    const result = await h.service.list();
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.merchants[0].networkOptIn, true);
    return result.merchants[0].onboarding.reviewPilot;
  };
  Object.assign(h.env, { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_PILOT_ADMIN_ENABLED: "true",
    RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS: '["org-1"]' });
  assert.equal(await reviewPilot(), true);
  Object.assign(h.env, pilotPreviewEnvironment(["org-1"]));
  h.session.authMethod = "PREVIEW_PASSWORD";
  h.session.user.email = h.env.RUVANAS_PRIVATE_PREVIEW_ADMIN_EMAIL;
  h.session.user.privatePreviewAccess = { userId: h.session.userId, enabled: true, passwordEnabled: true,
    organisationId: null, expiresAt: null, pillars: [] };
  for (const flag of [undefined, "false", "invalid", "true"]) {
    h.env.RUVANAS_RETAIL_REWARDS_PILOT_PREVIEW_ENABLED = flag;
    assert.equal(await reviewPilot(), flag === "true");
  }
  h.env.RUVANAS_RETAIL_REWARDS_PILOT_ORGANISATION_IDS = '["another-shop"]';
  assert.equal(await reviewPilot(), false);
});

test("discovery consent is separate from activation, reviewed and audited without publishing a shop or offer", async () => {
  const h = harness(); await h.service.run(input()); await h.transition("ACTIVE");
  assert.equal(h.state.programs[0].networkOptIn, false);
  const frozen = structuredClone(h.state.participations[0]), writesBefore = h.calls.length;
  const result = await h.service.run(consent());
  assert.equal(result.ok, true, JSON.stringify(result)); assert.equal(result.merchant.networkOptIn, true);
  assert.deepEqual(h.state.participations[0], frozen); assert.equal(h.state.participationAudits.length, 2);
  assert.deepEqual(h.calls.slice(writesBefore).filter(call => ["create", "update", "updateMany"].includes(call.operation)).map(call => [call.model, call.operation]),
    [["program", "update"], ["audit", "create"]]);
  const audit = h.state.audits.at(-1);
  assert.equal(audit.action, "FREE_REWARDS_DISCOVERY_CONSENT_CHANGED");
  assert.deepEqual(audit.details, { participationId: "participation-1", participationVersion: 2, previousNetworkOptIn: false, networkOptIn: true, publishesShop: false });
  assert.equal((await h.service.run(consent())).code, "CONFLICT");
  assert.equal((await h.service.run(consent({ expectedNetworkOptIn: true, networkOptIn: false }))).ok, true);
  assert.equal(h.state.programs[0].networkOptIn, false);
});

test("discovery consent rejects stale versions, non-active or expired participation, disabled programs, missing identity and invalid policy", async () => {
  for (const [mutate, code] of [
    [h => { h.state.participations[0].version++; }, "CONFLICT"],
    [h => { h.state.participations[0].status = "PENDING"; }, "CONFLICT"],
    [h => { Object.assign(h.state.participations[0], { status: "SUSPENDED", revokedAt: NOW }); }, "CONFLICT"],
    [h => { Object.assign(h.state.participations[0], { status: "CLOSED", revokedAt: NOW }); }, "CONFLICT"],
    [h => { h.state.participations[0].startsAt = new Date(+NOW - 60_000); h.state.participations[0].expiresAt = NOW; }, "CONFLICT"],
    [h => { h.state.programs[0].status = "DISABLED"; }, "CONFLICT"],
    [h => { h.session.user.role = "OWNER"; }, "FORBIDDEN"],
    [h => { h.env.RUVANAS_RETAIL_REWARDS_ENABLED = "unknown"; }, "SETUP_UNAVAILABLE"]
  ]) {
    const h = harness(); await h.service.run(input()); await h.transition("ACTIVE"); mutate(h);
    assert.equal((await h.service.run(consent())).code, code); assert.equal(h.state.programs[0].networkOptIn, false); assert.equal(h.state.audits.length, 1);
  }
  for (const patch of [{ confirm: false }, { expectedNetworkOptIn: "false" }, { networkOptIn: 1 }, { autoPublish: true }]) {
    const h = harness(); await h.service.run(input()); await h.transition("ACTIVE");
    assert.equal((await h.service.run(consent(patch))).code, "INVALID_REQUEST");
  }
});

test("Super Admin can prepare and suspend or close a shop while Rewards is enabled without changing global flags", async () => {
  const h = harness(); Object.assign(h.env, { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED: "true",
    RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED: "true", RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED: "true" });
  const before = structuredClone(h.env);
  assert.equal((await h.service.run(input())).ok, true); assert.equal((await h.transition("ACTIVE")).ok, true);
  assert.equal((await h.service.run(consent())).ok, true); assert.equal((await h.transition("SUSPENDED")).ok, true);
  assert.equal((await h.transition("CLOSED")).ok, true); assert.deepEqual(h.env, before);
});
