/** A separately paid radio subscription keeps its own audio authority. Any
 * present free-participation record, even malformed/inactive, prevents an
 * organisation without a subscription from inheriting legacy test audio. */
export function isFreeRewardsOnlyOrganisation(organisation) {
  return !organisation?.subscription && organisation?.rewardMerchantParticipation != null;
}

/** Additional device boundary, not a radio entitlement or role grant. The
 * preparation service updates the same parent tuple before its first insert,
 * so a waiting Serializable transaction retries with a fresh snapshot. */
export async function lockPlayerProvisioningBoundary(tx, organisationId) {
  if (typeof organisationId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,190}$/.test(organisationId)) return false;
  const rows = await tx.$queryRaw`SELECT "id" FROM "Organisation" WHERE "id" = ${organisationId} FOR SHARE`;
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0].id !== organisationId) return false;
  const organisation = await tx.organisation.findUnique({ where: { id: organisationId }, select: {
    subscription: { select: { id: true } }, rewardMerchantParticipation: { select: { id: true } }
  } });
  const loaded = organisation && Object.hasOwn(organisation, "subscription") && Object.hasOwn(organisation, "rewardMerchantParticipation") &&
    (organisation.subscription === null || typeof organisation.subscription?.id === "string" && organisation.subscription.id.length > 0) &&
    (organisation.rewardMerchantParticipation === null || typeof organisation.rewardMerchantParticipation?.id === "string" && organisation.rewardMerchantParticipation.id.length > 0);
  return Boolean(loaded && !isFreeRewardsOnlyOrganisation(organisation));
}
