// One campaign, with both boundaries at midnight in Europe/Malta (CET).
// The exclusive end is the calendar anniversary, including 29 February 2028.
export const COMPLIMENTARY_START_MS = Date.parse("2027-03-21T00:00:00+01:00");
export const COMPLIMENTARY_END_MS = Date.parse("2028-03-21T00:00:00+01:00");
export const COMPLIMENTARY_SLOTS = 5;

export function complimentaryPhase(now) {
  if (now.getTime() < COMPLIMENTARY_START_MS) return "scheduled";
  return now.getTime() < COMPLIMENTARY_END_MS ? "current" : "ended";
}

// Both dashboards describe the invitation, never the shopper's billing or usage.
export function complimentarySlotStatus(grant, now) {
  if (grant.revokedAt) return "revoked";
  const phase = complimentaryPhase(now);
  if (phase === "ended") return "expired";
  if (phase === "scheduled") return "scheduled";
  const invite = grant.shopper.invitation;
  if (invite?.acceptedAt) return "accepted";
  return invite && !invite.revokedAt && now < invite.expiresAt ? "invited" : "assigned";
}
