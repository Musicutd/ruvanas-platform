import { cookies, headers } from "next/headers";
import { prisma } from "@/lib/prisma";
import { hashSessionToken, SESSION_COOKIE } from "@/lib/session-lookup";
import { consumeRateLimit, createRateLimitKey } from "@/lib/rate-limit";
import { PILOT_PREPARATION_SESSION_SELECT } from "./pilot-preparation-context.mjs";
import { rewardIdSchema } from "./contracts.mjs";
import { authorizeUnpaidShopperPreparationSession } from "./unpaid-shopper-preparation-contracts.mjs";
import { createUnpaidShopperPreparationService } from "./unpaid-shopper-preparation-service.mjs";
import { createUnpaidShopperStripePreparationProvider, readUnpaidShopperStripePreparationConfig } from "./unpaid-shopper-stripe-preparation-provider.mjs";
import { createUnpaidShopperPreparationHttp } from "./unpaid-shopper-preparation-http.mjs";

async function loadSession() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return null;
  return prisma.session.findUnique({ where: { tokenHash: hashSessionToken(token) }, select: PILOT_PREPARATION_SESSION_SELECT });
}
async function authorize() {
  try { return authorizeUnpaidShopperPreparationSession(await loadSession(), new Date(), process.env); }
  catch { return { ok: false, code: "UNAVAILABLE" }; }
}
export const unpaidShopperPreparationHttp = createUnpaidShopperPreparationHttp({
  env: process.env, authorize,
  rateLimit: ({ request, operation, principal }) => consumeRateLimit({
    key: principal ? `${operation}:${principal}` : createRateLimitKey(`${operation}-ip`, request),
    limit: operation === "unpaidShopper:inspect" ? principal ? 15 : 60 : principal ? 5 : 20, windowMs: 60_000
  }),
  loadService: async () => {
    const config = readUnpaidShopperStripePreparationConfig(process.env);
    // Reading the page works with missing configuration; it makes no provider request.
    const provider = config ? createUnpaidShopperStripePreparationProvider({ env: process.env, config }) : null;
    return createUnpaidShopperPreparationService({ db: prisma, loadSession, env: process.env, config, provider });
  }
});
export async function loadUnpaidShopperPreparationPage(organisationId) {
  try {
    if (!rewardIdSchema.safeParse(organisationId).success) return { ok: false, code: "INVALID_REQUEST" };
    const response = await unpaidShopperPreparationHttp.read({ method: "GET", headers: await headers(),
      url: `http://ruvanas.local/admin/retail-rewards/preparation/unpaid-shopper?organisationId=${encodeURIComponent(organisationId)}` });
    return await response.json();
  } catch { return { ok: false, code: "UNAVAILABLE" }; }
}
