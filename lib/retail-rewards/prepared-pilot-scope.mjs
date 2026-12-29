import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { createRewardsDatabaseAdapter } from "./database-adapter.mjs";

const finite = value => value instanceof Date && Number.isFinite(value.getTime());
const id = value => rewardIdSchema.safeParse(value).success;
const date = z.date().refine(finite);
const setupSchema = z.object({ shopperId: rewardIdSchema, organisationId: rewardIdSchema, createdByUserId: rewardIdSchema, createdAt: date,
  shopper: z.object({ id: rewardIdSchema, status: z.enum(["DISABLED", "ACTIVE", "SUSPENDED"]) }).strict() }).strict();
const setupSelect = { shopperId: true, organisationId: true, createdByUserId: true, createdAt: true,
  shopper: { select: { id: true, status: true } } };
function bounded(rows, abort, max = 100) {
  if (!Array.isArray(rows)) abort("UNAVAILABLE");
  if (rows.length > max) abort("REVIEW_TOO_LARGE");
  return rows;
}

// Shared read-only provenance. Expired preparation is allowed; this never
// renews access, grants permissions, reserves quota or creates any records.
export async function loadPreparedPilotScope(tx, organisationId, now, abort) {
  const organisation = await tx.organisation.findUnique({ where: { id: organisationId }, select: { id: true, name: true,
    subscription: { include: { plan: true, billingContract: true } } } });
  const sub = organisation?.subscription;
  if (!organisation || organisation.id !== organisationId || !id(sub?.id) || sub.organisationId !== organisationId ||
      sub.status !== "TRIAL" || sub.plan?.productFamily !== "RETAIL") abort("PREPARATION_UNAVAILABLE");
  const state = await createRewardsDatabaseAdapter(tx).loadRewardsState({ organisationId, subscriptionId: sub.id });
  if (!state.grant || state.grant.status !== "TRIAL" || state.grant.source !== "MANUAL_INTERNAL" || !state.program) abort("PREPARATION_UNAVAILABLE");
  const origins = bounded(await tx.auditLog.findMany({ where: { organisationId, action: "ORDINARY_OWNER_ORGANISATION_CREATED",
    entityType: "Organisation", entityId: organisationId }, take: 2, select: { actorUserId: true, details: true } }), abort, 1);
  if (origins.length !== 1 || !id(origins[0].actorUserId) || origins[0].details?.ownerRole !== "OWNER" ||
      origins[0].details.subscriptionStatus !== "TRIAL" || origins[0].details.planId !== sub.plan.id || !id(origins[0].details.ownerUserId)) abort("PREPARATION_UNAVAILABLE");
  const setups = await loadVerifiedShopperSetups(tx, organisationId, now, abort);
  if (!setups.length) abort("PREPARATION_UNAVAILABLE");
  const program = await tx.rewardProgram.findUnique({ where: { organisationId }, select: { id: true, organisationId: true, status: true, timezone: true, networkOptIn: true } });
  if (program?.id !== state.program.id || program.organisationId !== organisationId) abort("UNAVAILABLE");
  return { state: { ...state, organisation, subscription: sub, program }, setups, ownerUserId: origins[0].details.ownerUserId };
}

// An independently approved shop may be preparing its first shopper. Every
// existing setup, including a manual pilot shopper, must have a matching audit.
export async function loadVerifiedShopperSetups(tx, organisationId, now, abort) {
  // Launch memberships reserve an email too, but are never pilot candidates.
  const rawSetups = bounded(await tx.rewardShopperSetup.findMany({ where: { organisationId, shopper: { complimentaryGrant: { is: null } } }, orderBy: { shopperId: "asc" }, take: 101, select: setupSelect }), abort);
  if (!rawSetups.length) return [];
  const setups = rawSetups.map(row => { const parsed = setupSchema.safeParse(row); if (!parsed.success) abort("UNAVAILABLE"); return parsed.data; });
  if (new Set(setups.map(row => row.shopperId)).size !== setups.length || setups.some(row =>
    row.organisationId !== organisationId || row.shopper.id !== row.shopperId || row.createdAt > now)) abort("PREPARATION_UNAVAILABLE");
  const provenance = bounded(await tx.auditLog.findMany({ where: { organisationId, action: "DORMANT_SHOPPER_PREPARED", entityType: "RewardShopper",
    entityId: { in: setups.map(row => row.shopperId) } }, take: 101, select: { entityId: true, actorUserId: true, details: true } }), abort);
  if (provenance.length !== setups.length || new Set(provenance.map(row => row.entityId)).size !== provenance.length || setups.some(setup => {
    const origin = provenance.find(row => row.entityId === setup.shopperId);
    return !origin || origin.actorUserId !== setup.createdByUserId || origin.details?.shopperId !== setup.shopperId ||
      origin.details.status !== "DISABLED" || origin.details.accessGranted !== false;
  })) abort("PREPARATION_UNAVAILABLE");
  return setups;
}
