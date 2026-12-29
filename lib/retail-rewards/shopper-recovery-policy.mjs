import { readPrivatePreviewPolicy } from "../private-preview-policy.mjs";
import { accountRecoveryEmailConfig } from "../account-recovery-email-config.mjs";
import { readPilotPreviewPolicy } from "./pilot-preview-policy.mjs";
import { readShopperAuthPolicy } from "./shopper-auth-contracts.mjs";
import { rewardsAccessDeadlineMs } from "./feature-policy.mjs";
import { COMPLIMENTARY_START_MS, COMPLIMENTARY_END_MS } from "./complimentary-term.mjs";

// A configured mail origin is mandatory in both modes. Never fall back to
// Host, forwarded headers or a URL supplied by the shopper.
export function readShopperRecoveryPolicy(env = {}, nowMs = Date.now()) {
  try {
    if (env.RUVANAS_RETAIL_REWARDS_SHOPPER_RECOVERY_ENABLED !== "true" ||
        !readShopperAuthPolicy(env).enabled || typeof env.SESSION_SECRET !== "string" ||
        env.SESSION_SECRET.trim().length < 32 || !accountRecoveryEmailConfig(env).configured) return null;
    const preview = readPrivatePreviewPolicy(env), pilot = readPilotPreviewPolicy(env);
    const deadline = rewardsAccessDeadlineMs(env);
    if (!preview.valid || !pilot.valid) return null;
    if (preview.enabled) {
      if (!pilot.enabled || !preview.previewOrigin || !Number.isFinite(deadline)) return null;
      // Preserve the exact scope used by links issued before complimentary recovery.
      const scope = JSON.stringify([preview.previewOrigin, env.RUVANAS_RETAIL_REWARDS_PILOT_STARTS_AT, deadline, pilot.organisationIds]);
      return { mode: "pilot", origin: preview.previewOrigin, deadline, organisationIds: pilot.organisationIds, scope };
    }
    // A partially configured or timed rehearsal must never become launch access.
    if (deadline !== Infinity || env.RUVANAS_RETAIL_REWARDS_PILOT_ADMIN_ENABLED === "true") return null;
    if (!Number.isFinite(nowMs) || nowMs < COMPLIMENTARY_START_MS || nowMs >= COMPLIMENTARY_END_MS) return null;
    const raw = env.RUVANAS_PUBLIC_URL, url = new URL(raw);
    if (url.protocol !== "https:" || (raw !== url.origin && raw !== url.origin + "/")) return null;
    const scope = JSON.stringify([url.origin, "complimentary", COMPLIMENTARY_START_MS, COMPLIMENTARY_END_MS]);
    return { mode: "complimentary", origin: url.origin, deadline: COMPLIMENTARY_END_MS, scope };
  } catch { return null; }
}

export function shopperRecoveryEnabled(env = {}) {
  return readShopperRecoveryPolicy(env) !== null;
}
