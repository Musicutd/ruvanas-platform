import { readPrivatePreviewPolicy } from "../private-preview-policy.mjs";
import { accountRecoveryEmailConfig } from "../account-recovery-email-config.mjs";
import { readPilotPreviewPolicy } from "./pilot-preview-policy.mjs";
import { readShopperAuthPolicy } from "./shopper-auth-contracts.mjs";

// A separate, opt-in private pilot. Neither business recovery nor shopper
// sign-in alone opens this route. Never infer the email origin from a request.
export function shopperRecoveryEnabled(env = {}) {
  try {
    return env.RUVANAS_RETAIL_REWARDS_SHOPPER_RECOVERY_ENABLED === "true" &&
      readShopperAuthPolicy(env).enabled && readPilotPreviewPolicy(env).enabled &&
      !!readPrivatePreviewPolicy(env).previewOrigin &&
      typeof env.SESSION_SECRET === "string" && env.SESSION_SECRET.trim().length >= 32 &&
      accountRecoveryEmailConfig(env).configured === true;
  } catch { return false; }
}
