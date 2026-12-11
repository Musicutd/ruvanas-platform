import assert from "node:assert/strict";
import test from "node:test";
import {
  appendPlayerListenerToken,
  claimPlayerListenerLease,
  isPlayerListenerTokenActive,
  normalizePlayerInstanceId,
  releasePlayerListenerLease,
  verifyPlayerListenerToken
} from "../lib/player-listener-lease.mjs";

const secret = "stage-15b-player-listener-test-secret";
const firstInstance = "11111111-1111-4111-8111-111111111111";
const secondInstance = "22222222-2222-4222-8222-222222222222";

function player(streamLimit = 1, id = "player-1") {
  return {
    id,
    organisationId: "organisation-1",
    organisation: {
      subscription: {
        status: "ACTIVE",
        plan: {
          active: true,
          code: "SHOP",
          stationLimit: streamLimit,
          storageLimitGb: 2,
          listenerLimit: 100,
          maxBitrateKbps: 128
        }
      }
    }
  };
}

function memoryDatabase(participation = null) {
  const leases = [];
  const listenerModel = {
    async deleteMany({ where }) {
      const before = leases.length;
      for (let index = leases.length - 1; index >= 0; index -= 1) {
        const lease = leases[index];
        const expired = where.expiresAt?.lte && lease.expiresAt <= where.expiresAt.lte;
        const exact = where.playerId && lease.playerId === where.playerId &&
          lease.organisationId === where.organisationId && lease.instanceHash === where.instanceHash &&
          (where.revokedAt !== null || lease.revokedAt == null);
        if ((where.expiresAt && lease.organisationId === where.organisationId && expired) || exact) leases.splice(index, 1);
      }
      return { count: before - leases.length };
    },
    async findMany({ where }) {
      return leases
        .filter((lease) => lease.organisationId === where.organisationId && lease.revokedAt == null && lease.expiresAt > where.expiresAt.gt)
        .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id));
    },
    async create({ data }) {
      const lease = { id: `lease-${leases.length + 1}`, createdAt: new Date(), ...data };
      leases.push(lease);
      return lease;
    },
    async update({ where, data }) {
      const lease = leases.find((item) => item.id === where.id);
      Object.assign(lease, data);
      return lease;
    },
    async delete({ where }) {
      const index = leases.findIndex((item) => item.id === where.id);
      return leases.splice(index, 1)[0];
    },
    async findUnique({ where }) {
      const key = where.playerId_instanceHash;
      return leases.find((lease) => lease.playerId === key.playerId && lease.instanceHash === key.instanceHash) || null;
    }
  };
  return {
    leases,
    playerListenerLease: listenerModel,
    rewardMerchantParticipation: { async findUnique({ where }) { assert.equal(where.organisationId, "organisation-1"); return participation; } },
    async $transaction(operation, options) {
      assert.equal(options.isolationLevel, "Serializable");
      return operation({ playerListenerLease: listenerModel,
        rewardMerchantParticipation: { async findUnique({ where }) { assert.equal(where.organisationId, "organisation-1"); return participation; } },
        async $queryRaw(parts, ...values) { assert.match(parts.join("?"), /FROM "Organisation".*FOR SHARE/); return [{ id: values[0] }]; }
      });
    }
  };
}

test("player instance IDs are strict and media listener tokens are signed", () => {
  assert.equal(normalizePlayerInstanceId(` ${firstInstance.toUpperCase()} `), firstInstance);
  assert.equal(normalizePlayerInstanceId("shared-link"), null);
  assert.equal(appendPlayerListenerToken("/api/player/media/track-1", "signed.token"), "/api/player/media/track-1?listener=signed.token");
});

test("free-only Rewards cannot obtain or reuse a legacy null-subscription listening lease", async () => {
  const instant = new Date("2026-12-07T10:00:00Z"), current = player(); current.organisation.subscription = null;
  const legacy = memoryDatabase(), valid = await claimPlayerListenerLease(legacy, { player: current, instanceId: firstInstance, instant, secret });
  assert.equal(valid.ok, true); assert.equal(valid.limit, 1);
  for (const participation of [{ id: "free-1" }, { status: "CLOSED" }, {}, "malformed"]) {
    const database = memoryDatabase(participation);
    const result = await claimPlayerListenerLease(database, { player: current, instanceId: firstInstance, instant, secret });
    assert.equal(result.code, "PLAYER_SERVICE_UNAVAILABLE"); assert.equal(database.leases.length, 0);
    assert.equal(await isPlayerListenerTokenActive(database, { player: current, token: valid.listenerToken, instant, secret }), false);
    const projected = { ...current, organisation: { ...current.organisation, rewardMerchantParticipation: participation } };
    assert.equal((await claimPlayerListenerLease({}, { player: projected, instanceId: firstInstance, instant, secret })).code, "PLAYER_SERVICE_UNAVAILABLE");
    assert.equal(await isPlayerListenerTokenActive({}, { player: projected, token: valid.listenerToken, instant, secret }), false);
  }
  const mixed = player(); mixed.organisation.rewardMerchantParticipation = { id: "free-1" };
  assert.equal((await claimPlayerListenerLease(memoryDatabase({ id: "free-1" }), { player: mixed, instanceId: firstInstance, instant, secret })).ok, true);
});

test("approved Retail devices use their verified listener cap and never an undefined allowance", async () => {
  const database = memoryDatabase(), instant = new Date("2026-11-01T12:00:00Z");
  const first = { ...player(100, "retail-one"), subscriberTestStream: { kind: "RETAIL_SHARED_STREAM" }, subscriberTestListenerLimit: 1 };
  const second = { ...first, id: "retail-two" };
  const held = await claimPlayerListenerLease(database, { player: first, instanceId: firstInstance, instant, secret });
  assert.equal(held.ok, true); assert.equal(held.limit, 1);
  const denied = await claimPlayerListenerLease(database, { player: second, instanceId: secondInstance, instant, secret });
  assert.equal(denied.code, "PLAYER_STREAM_LIMIT_REACHED"); assert.equal(denied.limit, 1);
  for (const limit of [undefined, null, NaN, -1, 0, 1.5]) {
    const result = await claimPlayerListenerLease({}, { player: { ...first, subscriberTestListenerLimit: limit }, instanceId: firstInstance, instant, secret });
    assert.equal(result.code, "PLAYER_SERVICE_UNAVAILABLE");
  }
});

test("an enrolled player renews its holder and refuses a copied session on another browser", async () => {
  const database = memoryDatabase();
  const currentPlayer = player(1);
  const instant = new Date("2026-09-01T12:00:00.000Z");
  const first = await claimPlayerListenerLease(database, { player: currentPlayer, instanceId: firstInstance, instant, secret });
  assert.equal(first.ok, true);
  assert.deepEqual({ active: first.activeCount, limit: first.limit }, { active: 1, limit: 1 });
  assert.ok(verifyPlayerListenerToken({ playerId: currentPlayer.id, token: first.listenerToken, instant }, secret));
  assert.equal(await isPlayerListenerTokenActive(database, { player: currentPlayer, token: first.listenerToken, instant, secret }), true);

  const renewed = await claimPlayerListenerLease(database, {
    player: currentPlayer,
    instanceId: firstInstance,
    instant: new Date(instant.getTime() + 30_000),
    secret
  });
  assert.equal(renewed.ok, true);
  assert.equal(database.leases.length, 1);

  const denied = await claimPlayerListenerLease(database, {
    player: currentPlayer,
    instanceId: secondInstance,
    instant: new Date(instant.getTime() + 31_000),
    secret
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 409);
  assert.equal(denied.code, "PLAYER_DEVICE_IN_USE");

  assert.equal(await releasePlayerListenerLease(database, { player: currentPlayer, instanceId: firstInstance, secret }), true);
  const replacement = await claimPlayerListenerLease(database, {
    player: currentPlayer,
    instanceId: secondInstance,
    instant: new Date(instant.getTime() + 32_000),
    secret
  });
  assert.equal(replacement.ok, true);
});

test("different enrolled players may use separate plan slots while organisation capacity is enforced", async () => {
  const database = memoryDatabase();
  const instant = new Date("2026-09-01T12:00:00.000Z");
  const firstPlayer = player(2, "player-1");
  const secondPlayer = player(2, "player-2");
  const thirdPlayer = player(2, "player-3");

  assert.equal((await claimPlayerListenerLease(database, { player: firstPlayer, instanceId: firstInstance, instant, secret })).ok, true);
  assert.equal((await claimPlayerListenerLease(database, { player: secondPlayer, instanceId: secondInstance, instant, secret })).ok, true);
  const denied = await claimPlayerListenerLease(database, {
    player: thirdPlayer,
    instanceId: "33333333-3333-4333-8333-333333333333",
    instant,
    secret
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 429);
  assert.equal(denied.code, "PLAYER_STREAM_LIMIT_REACHED");
});

test("expired leases free capacity automatically", async () => {
  const database = memoryDatabase();
  const currentPlayer = player(1);
  const instant = new Date("2026-09-01T12:00:00.000Z");
  await claimPlayerListenerLease(database, { player: currentPlayer, instanceId: firstInstance, instant, secret });
  const afterExpiry = await claimPlayerListenerLease(database, {
    player: currentPlayer,
    instanceId: secondInstance,
    instant: new Date(instant.getTime() + 91_000),
    secret
  });
  assert.equal(afterExpiry.ok, true);
  assert.equal(database.leases.length, 1);
});

test("a subscriber-revoked session cannot renew or use its signed media token", async () => {
  const database = memoryDatabase();
  const currentPlayer = player(1);
  const instant = new Date("2026-09-01T12:00:00.000Z");
  const claimed = await claimPlayerListenerLease(database, { player: currentPlayer, instanceId: firstInstance, instant, secret });
  const lease = database.leases[0];
  lease.revokedAt = new Date(instant.getTime() + 10_000);
  lease.expiresAt = new Date(instant.getTime() + 100_000);

  const denied = await claimPlayerListenerLease(database, {
    player: currentPlayer,
    instanceId: firstInstance,
    instant: new Date(instant.getTime() + 11_000),
    secret
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 403);
  assert.equal(denied.code, "PLAYER_SESSION_REVOKED");
  assert.equal(await isPlayerListenerTokenActive(database, {
    player: currentPlayer,
    token: claimed.listenerToken,
    instant: new Date(instant.getTime() + 11_000),
    secret
  }), false);
  assert.equal(await releasePlayerListenerLease(database, { player: currentPlayer, instanceId: firstInstance, secret }), false);
  assert.equal(database.leases.length, 1);
});
