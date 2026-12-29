import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function checkComplimentaryConstraints(db, {
  organisationId, otherOrganisationId, participationId, otherParticipationId, adminId, grant
}) {
  // Force deferred checks inside the transaction. Even an unexpected success rolls back.
  const rejects = (code, reason, write) => assert.rejects(() => db.$transaction(async tx => {
    await write(tx);
    await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
    assert.fail(`Database accepted a write forbidden by ${reason}`);
  }), error => error.code === "P2010" && error.meta?.code === code && error.meta.message.includes(reason));

  const used = await db.rewardComplimentaryMembership.findMany({ where: { organisationId: otherOrganisationId } });
  const free = [1, 2, 3, 4, 5].find(slot => !used.some(row => row.slot === slot));
  assert.ok(free, "A free slot in the other organisation is required for isolated FK checks");
  const active = grant.revokedAt ? await db.rewardComplimentaryMembership.findFirstOrThrow({
    where: { organisationId, revokedAt: null }
  }) : grant;
  const starts = new Date("2027-03-20T23:00:00Z"), ends = new Date("2028-03-20T23:00:00Z");
  const shopper = async (tx, setupOrg = otherOrganisationId) => {
    const { id: shopperId } = await tx.rewardShopper.create({ data: {} });
    if (setupOrg !== null) await tx.rewardShopperSetup.create({ data: {
      shopperId, organisationId: setupOrg, createdByUserId: adminId, emailCanonical: `${randomUUID()}@example.invalid`
    } });
    return shopperId;
  };
  const member = async (tx, { source = "COMPLIMENTARY", from = starts, until = ends, setupOrg } = {}) => {
    const shopperId = await shopper(tx, setupOrg);
    const membershipId = randomUUID();
    await tx.$executeRaw`INSERT INTO "RewardShopperMembership"
      (id, "shopperId", status, source, "startsAt", "expiresAt", "updatedAt")
      VALUES (${membershipId}, ${shopperId}, 'ACTIVE', ${source}, ${from}, ${until}, now())`;
    return { shopperId, membershipId };
  };
  const issue = (tx, { shopperId, membershipId }, org = otherOrganisationId, participation = otherParticipationId, slot = free) =>
    tx.$executeRaw`INSERT INTO "RewardComplimentaryMembership"
      (id, "organisationId", "participationId", slot, "shopperId", "membershipId", "createdByUserId")
      VALUES (${randomUUID()}, ${org}, ${participation}, ${slot}, ${shopperId}, ${membershipId}, ${adminId})`;

  const mismatch = "Complimentary membership and grant must agree";
  const term = "RewardShopperMembership_complimentary_term_check";
  await rejects("23514", mismatch, tx => member(tx));
  await rejects("23514", mismatch, async tx => issue(tx, await member(tx, { source: "MANUAL_INTERNAL" })));
  await rejects("23514", term, tx => member(tx, { from: new Date(+starts - 1) }));
  await rejects("23514", term, tx => member(tx, { until: new Date(+ends + 1) }));
  await rejects("23514", "RewardComplimentary_slot_check", async tx =>
    issue(tx, await member(tx, { setupOrg: organisationId }), organisationId, participationId, 6));
  await rejects("23503", "RewardComplimentary_participation_fkey", async tx =>
    issue(tx, await member(tx), otherOrganisationId, participationId));
  // Missing and cross-shop reservations must both fail even with a valid
  // shopper, matching membership and a free slot at the destination shop.
  for (const setupOrg of [null, organisationId]) {
    await rejects("23503", "RewardComplimentary_setup_fkey", async tx =>
      issue(tx, await member(tx, { setupOrg })));
  }
  await rejects("23503", "RewardComplimentary_membership_fkey", async tx => {
    await issue(tx, { ...await member(tx), shopperId: await shopper(tx) });
  });
  for (const key of ["shopperId", "membershipId"]) {
    // Prisma returns PostgreSQL's conflicting key detail for unique violations.
    await rejects("23505", `Key ("${key}")=(${grant[key]}) already exists`, async tx =>
      issue(tx, { ...await member(tx), [key]: grant[key] }));
  }

  const immutable = "A complimentary grant can only be revoked once";
  const noRelease = "Complimentary membership slots cannot be released";
  const noChange = "A complimentary membership can only be revoked once";
  await rejects("23514", immutable, tx => tx.$executeRaw`UPDATE "RewardComplimentaryMembership"
    SET "organisationId" = ${otherOrganisationId}, "participationId" = ${otherParticipationId}, slot = ${free}
    WHERE id = ${active.id}`);
  await rejects("23514", noRelease, tx => tx.$executeRaw`DELETE FROM "RewardComplimentaryMembership" WHERE id = ${grant.id}`);
  await rejects("23514", noRelease, tx => tx.$executeRaw`TRUNCATE "RewardComplimentaryMembership"`);
  await rejects("23503", "RewardComplimentary_membership_fkey", tx =>
    tx.$executeRaw`DELETE FROM "RewardShopperMembership" WHERE id = ${grant.membershipId}`);
  const deleteSetup = tx => tx.$executeRaw`DELETE FROM "RewardShopperSetup" WHERE "shopperId" = ${active.shopperId}`;
  await rejects("23503", "RewardComplimentary_setup_fkey", deleteSetup);
  await rejects("23514", noChange, tx => tx.$executeRaw`UPDATE "RewardShopperMembership"
    SET source = 'MANUAL_INTERNAL', version = version + 1 WHERE id = ${active.membershipId}`);
  await rejects("23514", noChange, tx => tx.$executeRaw`UPDATE "RewardShopperMembership"
    SET "expiresAt" = "expiresAt" + interval '1 day' WHERE id = ${active.membershipId}`);

  const at = new Date(+active.createdAt + 1000);
  const revokeGrant = tx => tx.$executeRaw`UPDATE "RewardComplimentaryMembership"
    SET "revokedAt" = ${at}, "revokedByUserId" = ${adminId} WHERE id = ${active.id}`;
  const revokeMember = (tx, when = at) => tx.$executeRaw`UPDATE "RewardShopperMembership"
    SET status = 'DISABLED', "revokedAt" = ${when}, version = version + 1 WHERE id = ${active.membershipId}`;
  await rejects("23514", "RewardComplimentary_revocation_check", tx =>
    tx.$executeRaw`UPDATE "RewardComplimentaryMembership" SET "revokedAt" = ${at} WHERE id = ${active.id}`);
  await rejects("23514", mismatch, revokeGrant);
  await rejects("23514", mismatch, revokeMember);
  await rejects("23514", mismatch, async tx => {
    await revokeGrant(tx);
    await revokeMember(tx, new Date(+at + 1));
  });
  await rejects("23503", "RewardComplimentary_setup_fkey", async tx => {
    await revokeGrant(tx);
    await revokeMember(tx);
    await deleteSetup(tx);
  });
  await rejects("23514", immutable, async tx => {
    await revokeGrant(tx);
    await revokeMember(tx);
    await tx.$executeRaw`UPDATE "RewardComplimentaryMembership"
      SET "revokedAt" = NULL, "revokedByUserId" = NULL WHERE id = ${active.id}`;
  });
  await rejects("23505", `Key ("organisationId", slot)=(${organisationId}, ${active.slot}) already exists`, async tx => {
    await revokeGrant(tx);
    await revokeMember(tx);
    await issue(tx, await member(tx, { setupOrg: organisationId }), organisationId, participationId, active.slot);
  });
}
