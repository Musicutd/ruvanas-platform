import assert from "node:assert/strict";
import test from "node:test";
import {
  canManageSubscriberPlayers,
  createSubscriberPlayer,
  normalizeSubscriberPlayerInput,
  subscriberPlayerAllowance
} from "../lib/subscriber-player-setup.mjs";

function subscription(limit = 1, status = "ACTIVE") {
  return {
    status,
    plan: {
      active: true,
      code: "SHOP",
      stationLimit: limit,
      storageLimitGb: 5,
      listenerLimit: 100,
      maxBitrateKbps: 320,
      retailRadioEnabled: true
    },
    billingContract: null
  };
}

function memoryDatabase({ limit = 1, configured = 0, zoneOrganisationId = "organisation-1", subscriptionValue, participation = null } = {}) {
  const players = Array.from({ length: configured }, (_, index) => ({ id: `player-${index + 1}`, organisationId: "organisation-1", status: "ONLINE" }));
  const audits = [];
  const tx = {
    subscription: { async findUnique() { return subscriptionValue === undefined ? subscription(limit) : subscriptionValue; } },
    rewardMerchantParticipation: { async findUnique({ where }) { assert.equal(where.organisationId, "organisation-1"); return participation; } },
    async $queryRaw(parts, ...values) { assert.match(parts.join("?"), /FROM "Organisation".*FOR SHARE/); return [{ id: values[0] }]; },
    zone: {
      async findFirst({ where }) {
        return where.id === "zone-1" && where.location.organisationId === zoneOrganisationId
          ? { id: "zone-1", locationId: "location-1" }
          : null;
      }
    },
    player: {
      async count({ where }) { return players.filter((player) => player.organisationId === where.organisationId && player.status !== "DISABLED").length; },
      async create({ data }) { const player = { id: `player-${players.length + 1}`, status: "PENDING_ENROLMENT", ...data }; players.push(player); return player; }
    },
    auditLog: { async create({ data }) { audits.push(data); return data; } }
  };
  return {
    players,
    audits,
    async $transaction(operation, options) {
      assert.equal(options.isolationLevel, "Serializable");
      return operation(tx);
    }
  };
}

test("only organisation owners and managers can manage subscriber players", () => {
  assert.equal(canManageSubscriberPlayers("OWNER"), true);
  assert.equal(canManageSubscriberPlayers("MANAGER"), true);
  assert.equal(canManageSubscriberPlayers("CONTENT_EDITOR"), false);
  assert.equal(canManageSubscriberPlayers("VIEWER"), false);
});

test("player setup input is bounded and requires a zone", () => {
  assert.deepEqual(normalizeSubscriberPlayerInput({ name: " Main shop ", zoneId: " zone-1 " }), { name: "Main shop", zoneId: "zone-1" });
  assert.throws(() => normalizeSubscriberPlayerInput({ name: "x", zoneId: "zone-1" }), /at least two/);
  assert.throws(() => normalizeSubscriberPlayerInput({ name: "Main shop", zoneId: "" }), /Choose a location/);
});

test("legacy organisations retain one controlled setup slot", () => {
  assert.deepEqual(subscriberPlayerAllowance(null), { enabled: true, limit: 1, legacy: true });
});

test("free Rewards-only organisations never inherit legacy player capacity, including inactive or malformed participation", async () => {
  const instant = new Date("2026-12-07T10:00:00Z"), request = { organisationId: "organisation-1", actorUserId: "user-1",
    input: { name: "Historical zone", zoneId: "zone-1" }, enrolmentTokenHash: "synthetic-hash", enrolmentExpiresAt: new Date(+instant + 60000), instant };
  for (const participation of [{ id: "participation-1" }, { status: "CLOSED" }, {}, "malformed"]) {
    assert.deepEqual(subscriberPlayerAllowance(null, instant, participation), { enabled: false, limit: 0, legacy: false, physicalProduct: false });
    const database = memoryDatabase({ subscriptionValue: null, participation });
    assert.equal((await createSubscriberPlayer(database, request)).status, 403); assert.equal(database.players.length, 0); assert.equal(database.audits.length, 0);
  }
  assert.equal((await createSubscriberPlayer(memoryDatabase({ subscriptionValue: null }), request)).ok, true);
  assert.equal((await createSubscriberPlayer(memoryDatabase({ participation: { id: "free-1" } }), request)).ok, true);
  assert.equal(subscriberPlayerAllowance(subscription(), instant, { id: "free-1" }).enabled, true);
});

test("Online-only subscriptions cannot create a physical area player", () => {
  const online = subscription(3);
  online.plan.retailRadioEnabled = false;
  online.plan.onlineRadioEnabled = true;
  assert.deepEqual(subscriberPlayerAllowance(online), { enabled: false, limit: 0, legacy: false, physicalProduct: false });
});

test("an owner can create a tenant-zone player inside the subscribed allowance", async () => {
  const database = memoryDatabase({ limit: 2, configured: 1 });
  const instant = new Date("2026-09-01T17:00:00.000Z");
  const result = await createSubscriberPlayer(database, {
    organisationId: "organisation-1",
    actorUserId: "user-1",
    input: { name: "Main shop", zoneId: "zone-1" },
    enrolmentTokenHash: "hashed-one-time-code",
    enrolmentExpiresAt: new Date(instant.getTime() + 86_400_000),
    instant
  });
  assert.equal(result.ok, true);
  assert.deepEqual({ configured: result.configured, limit: result.limit }, { configured: 2, limit: 2 });
  assert.equal(database.audits[0].action, "SUBSCRIBER_PLAYER_CREATED");
  assert.equal(database.audits[0].organisationId, "organisation-1");
});

test("configured-player capacity and tenant boundaries are enforced", async () => {
  const instant = new Date("2026-09-01T17:00:00.000Z");
  const full = await createSubscriberPlayer(memoryDatabase({ limit: 1, configured: 1 }), {
    organisationId: "organisation-1",
    actorUserId: "user-1",
    input: { name: "Second shop", zoneId: "zone-1" },
    enrolmentTokenHash: "hashed-code",
    enrolmentExpiresAt: new Date(instant.getTime() + 86_400_000),
    instant
  });
  assert.equal(full.ok, false);
  assert.equal(full.status, 409);

  const crossTenant = await createSubscriberPlayer(memoryDatabase({ limit: 2, zoneOrganisationId: "other-organisation" }), {
    organisationId: "organisation-1",
    actorUserId: "user-1",
    input: { name: "Foreign zone", zoneId: "zone-1" },
    enrolmentTokenHash: "hashed-code",
    enrolmentExpiresAt: new Date(instant.getTime() + 86_400_000),
    instant
  });
  assert.equal(crossTenant.ok, false);
  assert.equal(crossTenant.status, 400);
});
