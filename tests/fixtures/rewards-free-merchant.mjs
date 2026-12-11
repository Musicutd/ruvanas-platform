// Synthetic authority rows for isolated service tests. No hosted account access.
export function freeMerchantParticipation(grant, patch = {}) {
  const { organisationId, startsAt, activeOffers, locations, staffSeats,
    monthlyRedemptions, analyticsRetentionDays, exportEnabled, brandingEnabled } = grant;
  return { id: `free-${organisationId}`, organisationId, status: "ACTIVE", policyVersion: 1,
    version: 1, startsAt, expiresAt: null, revokedAt: null,
    activeOffers, locations, staffSeats, monthlyRedemptions,
    analyticsRetentionDays, exportEnabled, brandingEnabled, ...patch };
}
