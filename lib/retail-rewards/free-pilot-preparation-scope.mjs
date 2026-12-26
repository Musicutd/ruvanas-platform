import { rewardIdSchema } from "./contracts.mjs";
import { resolveRewardsEntitlements } from "./entitlements.mjs";
import { readFreeShopperRenewalPolicy } from "./free-shopper-renewal-contracts.mjs";
import { lockRewardsMerchantAuthority, projectRewardsMerchantParticipation, rewardMerchantParticipationSelect } from "./merchant-authority.mjs";

const id = value => rewardIdSchema.safeParse(value).success;

// A free shop can prepare its first cashier or shopper without any trial.
// On recheck, null pins the original trial path and an object pins the shop
// approved before the external check. Only an absent participation can use a trial.
export async function loadFreePilotScope(client, organisationId, env, abort, expected) {
  const row = await client.rewardMerchantParticipation.findUnique({ where: { organisationId }, select: rewardMerchantParticipationSelect });
  if (row === null) {
    if (expected) abort("PREPARATION_UNAVAILABLE");
    return null;
  }
  if (expected === null) abort("PREPARATION_UNAVAILABLE");
  const policy = readFreeShopperRenewalPolicy(env);
  if (!policy.available || !policy.organisationIds.includes(organisationId)) abort("PREPARATION_UNAVAILABLE");
  const participation = projectRewardsMerchantParticipation(row);
  if (!participation || participation.organisationId !== organisationId || participation.version < 2) abort("PREPARATION_UNAVAILABLE");
  const [organisation, program, origins, transitions] = await Promise.all([
    client.organisation.findUnique({ where: { id: organisationId }, select: { id: true, name: true } }),
    client.rewardProgram.findUnique({ where: { organisationId }, select: { id: true, organisationId: true, status: true } }),
    client.auditLog.findMany({ where: { organisationId, action: "FREE_REWARDS_MERCHANT_PREPARED",
      entityType: "Organisation", entityId: organisationId }, select: { actorUserId: true, details: true }, take: 2 }),
    client.rewardMerchantParticipationAudit.findMany({ where: { organisationId, participationId: participation.id,
      version: { in: [1, participation.version] } }, take: 3,
      select: { actorUserId: true, action: true, version: true, fromStatus: true, toStatus: true } })
  ]);
  const origin = origins[0], details = origin?.details;
  const prepared = transitions.find(entry => entry.version === 1);
  const activated = transitions.find(entry => entry.version === participation.version);
  if (organisation?.id !== organisationId || origins.length !== 1 || !id(origin.actorUserId) ||
      details?.participationId !== participation.id || details.audioChanged !== false ||
      !id(details.ownerUserId) || !id(details.locationId) ||
      transitions.length !== 2 || prepared?.action !== "PREPARED" || prepared.actorUserId !== origin.actorUserId ||
      prepared.fromStatus !== null || prepared.toStatus !== "PENDING" || activated?.action !== "ACTIVATED" ||
      !id(activated.actorUserId) || !["PENDING", "SUSPENDED"].includes(activated.fromStatus) || activated.toStatus !== "ACTIVE")
    abort("PREPARATION_UNAVAILABLE");
  if (expected && (participation.id !== expected.participation.id || participation.version !== expected.participation.version ||
      details.ownerUserId !== expected.ownerUserId || details.locationId !== expected.locationId ||
      program?.id !== expected.program.id)) abort("PREPARATION_UNAVAILABLE");
  const location = await client.location.findFirst({ where: { id: details.locationId, organisationId,
    status: "ACTIVE", correctionsFacility: { is: null } }, select: { id: true, organisationId: true } });
  if (location?.id !== details.locationId || location.organisationId !== organisationId) abort("PREPARATION_UNAVAILABLE");
  return { organisation, program, participation, ownerUserId: details.ownerUserId, locationId: location.id };
}

export function checkFreePilotScope(scope, env, now, abort) {
  const { organisation: { id: organisationId }, participation, program } = scope;
  const policy = readFreeShopperRenewalPolicy(env);
  if (!policy.available || !policy.organisationIds.includes(organisationId) ||
      !resolveRewardsEntitlements({ organisationId, subscription: null, participation, program, action: "READ", now }).allowed)
    abort("PREPARATION_UNAVAILABLE");
}

// Hold the approved participation and the exact records checked before the write.
export async function lockFreePilotScope(tx, scope, abort) {
  const { organisation: { id: organisationId }, program, participation, ownerUserId, locationId } = scope;
  const programs = await tx.$queryRaw`SELECT "id" FROM "RewardProgram" WHERE "organisationId" = ${organisationId} FOR UPDATE`;
  if (programs.length !== 1 || programs[0].id !== program.id || !await lockRewardsMerchantAuthority(tx, { organisationId,
    authority: { kind: "FREE_MERCHANT", id: participation.id, version: participation.version, subscriptionId: null } }))
    abort("PREPARATION_UNAVAILABLE");
  const locations = await tx.$queryRaw`SELECT "id" FROM "Location" WHERE "organisationId" = ${organisationId} AND "id" = ${locationId} FOR SHARE`;
  const owners = await tx.$queryRaw`SELECT m."userId" FROM "OrganisationMember" m JOIN "User" u ON u."id" = m."userId"
    WHERE m."organisationId" = ${organisationId} AND m."userId" = ${ownerUserId} AND m."role" = 'OWNER' FOR SHARE OF m, u`;
  if (locations.length !== 1 || locations[0].id !== locationId || owners.length !== 1 || owners[0].userId !== ownerUserId)
    abort("PREPARATION_UNAVAILABLE");
}
