const OFF = Object.freeze({ enabled: false, publicClaimsEnabled: false, valid: false });
const MAX_PILOT_MS = 2 * 60 * 60 * 1000;

function utcMillis(value) {
  if (typeof value !== "string" || value.length !== 24) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}

// Evaluate on every call, including after a server restart. There is no timer,
// request-supplied time or implicit extension. Ordinary non-preview operation
// has no extra cap. Either timestamp alone still requires a complete window.
export function rewardsAccessDeadlineMs(env) {
  const start = env.RUVANAS_RETAIL_REWARDS_PILOT_STARTS_AT;
  const end = env.RUVANAS_RETAIL_REWARDS_PILOT_EXPIRES_AT;
  const preview = env.RUVANAS_ENVIRONMENT === "PRIVATE_PREVIEW" ||
    (env.RUVANAS_PRIVATE_PREVIEW_ENABLED !== undefined && env.RUVANAS_PRIVATE_PREVIEW_ENABLED !== "0") ||
    (env.RUVANAS_PRIVATE_PREVIEW_PUBLIC_SITE !== undefined && env.RUVANAS_PRIVATE_PREVIEW_PUBLIC_SITE !== "0") ||
    env.RUVANAS_RETAIL_REWARDS_PILOT_PREVIEW_ENABLED === "true";
  if (!preview && start === undefined && end === undefined) return Infinity;
  const startsAt = utcMillis(start), expiresAt = utcMillis(end), now = Date.now();
  return startsAt <= now && now < expiresAt && expiresAt - startsAt <= MAX_PILOT_MS
    ? expiresAt : -Infinity;
}

// Server composition must explicitly supply its environment. Importing this
// policy reads no process state and missing configuration cannot enable it.
export function readRewardsFeaturePolicy(env = {}) {
  try {
    if (!env || typeof env !== "object" || Array.isArray(env)) return OFF;
    const enabled = env.RUVANAS_RETAIL_REWARDS_ENABLED;
    const publicClaims = env.RUVANAS_RETAIL_REWARDS_PUBLIC_CLAIMS_ENABLED;
    const valid = (value) => value === undefined || value === "false" || value === "true";
    if (!valid(enabled) || !valid(publicClaims)) return OFF;
    // An expired switch is still configured ON. Never treat that state as
    // safely switched off for the separate closed-only preparation workflow.
    if (enabled === "true" && rewardsAccessDeadlineMs(env) === -Infinity) return OFF;
    return Object.freeze({
      enabled: enabled === "true",
      publicClaimsEnabled: enabled === "true" && publicClaims === "true",
      valid: true
    });
  } catch {
    return OFF;
  }
}
