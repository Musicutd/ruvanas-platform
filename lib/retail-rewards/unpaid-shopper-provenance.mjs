import { rewardIdSchema } from "./contracts.mjs";

const finite = value => value instanceof Date && Number.isFinite(value.getTime());
const id = value => rewardIdSchema.safeParse(value).success;

// Read-only distinction for the legacy manual pilot roster. A missing manual
// membership is not sufficient: exact preparation audit and immutable binding
// must prove this identity belongs to the separate unpaid Checkout workflow.
export async function hasPreparedUnpaidShopperProvenance(tx, organisationId, shopperId, now, abort) {
  const origins = await tx.auditLog.findMany({ where: { organisationId, action: "STRIPE_UNPAID_SHOPPER_PREPARED", entityType: "RewardShopper", entityId: shopperId },
    select: { actorUserId: true, details: true }, take: 2 });
  if (!Array.isArray(origins) || origins.length > 1) abort("UNAVAILABLE");
  if (!origins.length) return false;
  const [setup, binding, dormant] = await Promise.all([
    tx.rewardShopperSetup.findUnique({ where: { shopperId }, select: { shopperId: true, organisationId: true, createdByUserId: true, createdAt: true } }),
    tx.rewardShopperStripeCustomerBinding.findUnique({ where: { shopperId }, select: { id: true, shopperId: true, accountId: true, customerId: true, createdByUserId: true, createdAt: true } }),
    tx.auditLog.findMany({ where: { organisationId, action: "DORMANT_SHOPPER_PREPARED", entityType: "RewardShopper", entityId: shopperId },
      select: { actorUserId: true, details: true }, take: 2 })
  ]);
  const origin = origins[0], detail = origin.details;
  if (!setup || setup.shopperId !== shopperId || setup.organisationId !== organisationId || !id(setup.createdByUserId) ||
      !finite(setup.createdAt) || setup.createdAt > now || !binding || binding.shopperId !== shopperId || !id(binding.id) ||
      binding.createdByUserId !== setup.createdByUserId || !finite(binding.createdAt) || binding.createdAt.getTime() !== setup.createdAt.getTime() ||
      origin.actorUserId !== setup.createdByUserId || detail?.shopperId !== shopperId || detail.bindingId !== binding.id ||
      detail.accountId !== binding.accountId || detail.customerId !== binding.customerId || detail.membershipGranted !== false || detail.accessGranted !== false ||
      !Array.isArray(dormant) || dormant.length !== 1 || dormant[0].actorUserId !== setup.createdByUserId ||
      dormant[0].details?.shopperId !== shopperId || dormant[0].details.status !== "DISABLED" || dormant[0].details.accessGranted !== false) abort("UNAVAILABLE");
  return true;
}
