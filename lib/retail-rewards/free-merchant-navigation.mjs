import { projectRewardsMerchantParticipation } from "./merchant-authority.mjs";
import { readRewardsFeaturePolicy } from "./feature-policy.mjs";
import { resolveEntitlements } from "../entitlements.mjs";

/** Display routing only; every Rewards page/API independently checks current
 * server authority. A missing subscription never creates audio entitlement. */
export function freeMerchantWorkspace(membership, user, env = {}, now = new Date()) {
  const organisation = membership?.organisation;
  if (!organisation || organisation.subscription === undefined || membership.organisationId !== organisation.id ||
    membership.userId !== user?.id || !["OWNER", "MANAGER", "CONTENT_EDITOR", "VIEWER"].includes(user.role) ||
    !["OWNER", "MANAGER", "CONTENT_EDITOR", "VIEWER"].includes(membership.role) ||
    !(now instanceof Date) || !Number.isFinite(now.getTime())) return null;
  const participation = projectRewardsMerchantParticipation(organisation.rewardMerchantParticipation);
  if (!participation || participation.organisationId !== organisation.id) return null;
  // Optional media subscriptions may remain saved after cancellation/expiry.
  // Their inactive state must not send an independently authorised free shop
  // to a media activation prompt. Current paid/trial services retain their UI.
  if (organisation.subscription !== null && resolveEntitlements(organisation.subscription, now).serviceEnabled) return null;
  const policy = readRewardsFeaturePolicy(env);
  const current = participation.status === "ACTIVE" && participation.revokedAt === null && participation.startsAt <= now &&
    (participation.expiresAt === null || participation.expiresAt > now);
  const enabled = policy.valid && policy.enabled && current && organisation.rewardProgram?.status === "ACTIVE" &&
    organisation.rewardProgram.organisationId === organisation.id;
  return { organisationId: organisation.id, status: participation.status, enabled,
    message: participation.status === "CLOSED" ? "Your shop’s Rewards participation is closed. Your saved history remains available to the platform administrator."
      : participation.status === "SUSPENDED" ? "Your shop’s Rewards participation is suspended. Contact the platform administrator to review access."
      : participation.status === "PENDING" ? "Your free shop workspace is prepared. The platform administrator must review and activate participation."
      : !enabled ? "Your free shop workspace is ready. Rewards is currently unavailable; no Retail Radio subscription is required."
      : "Manage your shop’s offers, staff access and redemptions. Participating in Rewards is free for shops." };
}
