import assert from "node:assert/strict";
import test from "node:test";
import { loadTeamMemberships } from "../lib/retail-rewards/team-memberships.mjs";

const scope = { organisationId: "shop-A", participationId: "participation-A" };
const start = new Date("2027-03-20T23:00:00Z");
const end = new Date("2028-03-20T23:00:00Z");
const expiry = new Date("2027-03-20T23:30:00Z");
const invitation = { acceptedAt: null, revokedAt: null, expiresAt: expiry };
const grant = (slot, invite = null, revokedAt = null) => ({
  ...scope, slot, revokedAt, shopper: { invitation: invite }
});
const read = async (rows, now = start) => (await loadTeamMemberships({
  rewardComplimentaryMembership: { findMany: async () => rows }
}, scope))?.(now) ?? null;

test("the owner summary reads only status inputs for one participation and returns five places in slot order", async () => {
  const queries = [];
  const snapshot = await loadTeamMemberships({ rewardComplimentaryMembership: {
    findMany: async query => {
      queries.push(query);
      return [grant(5, invitation), grant(2), grant(4, null, start)];
    }
  } }, scope);
  assert.deepEqual(queries, [{
    where: scope, take: 6,
    select: {
      organisationId: true, participationId: true, slot: true, revokedAt: true,
      shopper: { select: { invitation: { select: { acceptedAt: true, revokedAt: true, expiresAt: true } } } }
    }
  }]);
  assert.deepEqual(snapshot(start), { phase: "current", slots: ["empty", "assigned", "empty", "revoked", "invited"] });
});

test("the launch term starts and ends at Malta midnight and never frees a revoked place", async () => {
  const rows = [grant(1), grant(3, null, new Date(start.getTime() - 1000))];
  assert.deepEqual(await read(rows, new Date(start.getTime() - 1)), {
    phase: "scheduled", slots: ["scheduled", "empty", "revoked", "empty", "empty"]
  });
  for (const now of [start, new Date("2028-02-29T12:00:00Z"), new Date(end.getTime() - 1)]) {
    assert.deepEqual(await read(rows, now), {
      phase: "current", slots: ["assigned", "empty", "revoked", "empty", "empty"]
    });
  }
  assert.deepEqual(await read(rows, end), {
    phase: "ended", slots: ["expired", "empty", "revoked", "empty", "empty"]
  });
});

test("an expired or withdrawn invitation leaves the place assigned, accepted invitations stay accepted", async () => {
  const accepted = { ...invitation, acceptedAt: start };
  const rows = [grant(1, invitation), grant(2, accepted), grant(3, { ...invitation, revokedAt: start }),
    grant(4, accepted, start), grant(5)];
  assert.deepEqual((await read(rows, new Date(expiry.getTime() - 1))).slots,
    ["invited", "accepted", "assigned", "revoked", "assigned"]);
  assert.deepEqual((await read(rows, expiry)).slots, ["assigned", "accepted", "assigned", "revoked", "assigned"]);
});

test("invalid scopes never query the database", async () => {
  let queries = 0;
  const db = { rewardComplimentaryMembership: { findMany: async () => { queries++; return []; } } };
  for (const input of [{}, { ...scope, organisationId: "" }, { ...scope, participationId: undefined }]) {
    assert.equal(await loadTeamMemberships(db, input), null);
  }
  assert.equal(queries, 0);
});

test("a stalled team query is optional and its result is discarded", { timeout: 8000 }, async () => {
  assert.equal(await read(new Promise(() => {})), null);
});

test("an inconsistent result withholds the whole panel instead of guessing how many places remain", async () => {
  for (const rows of [
    [grant(1), grant(1)], [grant(0)], [grant(6)], [grant(1.5)], null,
    [grant(1), { ...grant(2), organisationId: "shop-B" }],
    [{ ...grant(3), participationId: "participation-B" }],
    [grant(1, { ...invitation, expiresAt: new Date(NaN) })],
    [grant(2, { ...invitation, token: "unexpected" })],
    [{ ...grant(4), shopper: { invitation: null, email: "private@example.invalid" } }],
    [grant(1), grant(2), grant(3), grant(4), grant(5), grant(1)]
  ]) assert.equal(await read(rows), null);
});
