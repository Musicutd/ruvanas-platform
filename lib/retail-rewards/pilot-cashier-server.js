import { cookies, headers } from "next/headers";
import { prisma } from "@/lib/prisma";
import { hashSessionToken, SESSION_COOKIE } from "@/lib/session-lookup";
import { consumeRateLimit, createRateLimitKey } from "@/lib/rate-limit";
import { PILOT_PREPARATION_SESSION_SELECT } from "./pilot-preparation-context.mjs";
import { authorizePilotCashierSession, createPilotCashierService } from "./pilot-cashier-provisioning.mjs";
import { rewardIdSchema } from "./contracts.mjs";
import { createPilotCashierHttp } from "./pilot-cashier-http.mjs";

async function loadSession() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return null;
  return prisma.session.findUnique({ where: { tokenHash: hashSessionToken(token) }, select: PILOT_PREPARATION_SESSION_SELECT });
}
async function authorize() {
  try { return authorizePilotCashierSession(await loadSession(), new Date(), process.env); }
  catch { return { ok: false, code: "UNAVAILABLE" }; }
}
export const pilotCashierHttp = createPilotCashierHttp({
  env: process.env, authorize,
  rateLimit: ({ request, operation, principal }) => consumeRateLimit({
    key: principal ? `${operation}:${principal}` : createRateLimitKey(`${operation}-ip`, request),
    limit: operation === "inspectPilotCashier" ? principal ? 15 : 60 : principal ? 5 : 20, windowMs: 60_000
  }),
  loadService: async () => createPilotCashierService({ db: prisma, loadSession, env: process.env })
});
export async function loadPilotCashierPage(organisationId) {
  try {
    if (!rewardIdSchema.safeParse(organisationId).success) return { ok: false, code: "INVALID_REQUEST" };
    // Same read authority and rate limits for page loads; this is not a network call.
    const response = await pilotCashierHttp.read({ method: "GET", headers: await headers(),
      url: `http://ruvanas.local/admin/retail-rewards/preparation/cashier?organisationId=${encodeURIComponent(organisationId)}` });
    return await response.json();
  } catch { return { ok: false, code: "UNAVAILABLE" }; }
}
