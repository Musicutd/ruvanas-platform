import { rewardsMutationOriginAllowed } from "./offer-http.mjs";
import { readShopperAuthBody } from "./shopper-auth-http.mjs";
import { readShopperRecoveryPolicy } from "./shopper-recovery-policy.mjs";
import { recoveryRequest, recoveryReset } from "./shopper-recovery-service.mjs";

const reply = (status, code, extra = {}) => Response.json(code ? { ok: false, code } : { ok: true }, {
  status, headers: { "Cache-Control": "private, no-store, max-age=0", "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff", ...extra }
});
const disabled = () => reply(403, "FEATURE_DISABLED");

export function createShopperRecoveryHttp({ env, service, rateLimit, defer }) {
  async function execute(request, operation) {
    try {
      const policy = readShopperRecoveryPolicy(env);
      if (!policy) return disabled();
      // An admitted request must stay in the same window and account scope,
      // including while queued after the generic response.
      const secret = env.SESSION_SECRET;
      const stillAllowed = () => env.SESSION_SECRET === secret && readShopperRecoveryPolicy(env)?.scope === policy.scope;
      if (request.method !== "POST") return reply(405, "INVALID_REQUEST", { Allow: "POST" });
      if (!rewardsMutationOriginAllowed(request, env)) return reply(403, "INVALID_REQUEST");
      if (new URL(request.url).search) return reply(400, "INVALID_REQUEST");
      const limit = await rateLimit({ request, operation });
      if (!limit.allowed) return reply(429, "RATE_LIMITED", { "Retry-After": String(limit.retryAfterSeconds || 900) });
      const requesting = operation === "request";
      const parsed = (requesting ? recoveryRequest : recoveryReset).safeParse(await readShopperAuthBody(request));
      if (!parsed.success) return reply(400, "INVALID_REQUEST");
      if (!stillAllowed()) return disabled();
      const identityLimit = await rateLimit({ request, operation, identity: requesting ? parsed.data.email : parsed.data.token });
      if (!stillAllowed()) return disabled();
      if (requesting) {
        // Defer both lookup and delivery, even for an unknown address. Never
        // signal another person's request history through the identity limit.
        if (identityLimit.allowed) defer(async () => {
          try { if (stillAllowed()) await service.request(parsed.data); }
          catch { /* Do not log addresses, credentials or provider diagnostics. */ }
        });
        return reply(202);
      }
      if (!identityLimit.allowed) return reply(429, "RATE_LIMITED", { "Retry-After": String(identityLimit.retryAfterSeconds || 900) });
      const result = await service.reset(parsed.data);
      if (result === "PASSWORD_UNCHANGED") return reply(400, result);
      return result === true ? reply(200) : reply(400, "RESET_UNAVAILABLE");
    } catch { return reply(503, "UNAVAILABLE"); }
  }
  return Object.freeze({ request: request => execute(request, "request"), reset: request => execute(request, "reset") });
}
