import { cookies, headers } from "next/headers";
import { prisma } from "@/lib/prisma";
import { hashSessionToken, SESSION_COOKIE } from "@/lib/session-lookup";
import { consumeRateLimit, createRateLimitKey } from "@/lib/rate-limit";
import { PILOT_PREPARATION_SESSION_SELECT } from "./pilot-preparation-context.mjs";
import { authorizeFreeShopperRenewalSession, freeShopperRenewalDenied, freeShopperRenewalSchemas } from "./free-shopper-renewal-contracts.mjs";
import { createFreeShopperRenewalService } from "./free-shopper-renewal-service.mjs";
import { createFreeShopperRenewalHttp } from "./free-shopper-renewal-http.mjs";

// Read the existing ordinary session. No sign-in bridge, expiry extension or
// session heartbeat is performed by preparation or review.
async function loadSession() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return null;
  return prisma.session.findUnique({ where: { tokenHash: hashSessionToken(token) }, select: PILOT_PREPARATION_SESSION_SELECT });
}
export async function authorizeFreeShopperRenewalPage(organisationId) {
  try { return authorizeFreeShopperRenewalSession(await loadSession(), new Date(), process.env, organisationId); }
  catch { return freeShopperRenewalDenied("UNAVAILABLE"); }
}
export function loadFreeShopperRenewalService() {
  return createFreeShopperRenewalService({ db: prisma, env: process.env, loadContext: loadSession });
}
export const freeShopperRenewalHttp = createFreeShopperRenewalHttp({ env: process.env,
  authorize: authorizeFreeShopperRenewalPage, loadService: loadFreeShopperRenewalService,
  rateLimit: ({ request, userId }) => consumeRateLimit({
    key: userId ? `free-shopper-renewal:${userId}` : createRateLimitKey("free-shopper-renewal-ip", request),
    limit: userId ? 15 : 60, windowMs: 60_000
  })
});
export async function loadFreeShopperRenewalPage(organisationId) {
  try {
    const parsed = freeShopperRenewalSchemas.snapshot.safeParse({ organisationId });
    if (!parsed.success) return freeShopperRenewalDenied("INVALID_REQUEST");
    // Same rate limits for server page loads and explicit API refreshes. This
    // is an in-process request description, not a network request.
    const response = await freeShopperRenewalHttp.run({ method: "GET", headers: await headers(),
      url: `http://ruvanas.local/api/admin/retail-rewards/merchants/shopper-renewal?organisationId=${encodeURIComponent(parsed.data.organisationId)}` });
    return await response.json();
  } catch { return freeShopperRenewalDenied("UNAVAILABLE"); }
}
