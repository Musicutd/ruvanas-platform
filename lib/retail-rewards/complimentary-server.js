import { cookies, headers } from "next/headers";
import { prisma } from "@/lib/prisma";
import { hashSessionToken, SESSION_COOKIE } from "@/lib/session-lookup";
import { consumeRateLimit, createRateLimitKey } from "@/lib/rate-limit";
import { PILOT_PREPARATION_SESSION_SELECT } from "./pilot-preparation-context.mjs";
import { authorizeFreeMerchantSetup } from "./free-merchant-setup-contracts.mjs";
import { createComplimentaryService } from "./complimentary-service.mjs";
import { createComplimentaryHttp } from "./complimentary-http.mjs";
import { complimentaryDenied } from "./complimentary-contracts.mjs";

async function loadSession() {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!/^[a-f0-9]{64}$/.test(token || "")) return null;
  return prisma.session.findUnique({ where: { tokenHash: hashSessionToken(token) }, select: PILOT_PREPARATION_SESSION_SELECT });
}
export async function authorizeComplimentaryPage() {
  try { return authorizeFreeMerchantSetup(await loadSession(), new Date(), process.env); }
  catch { return complimentaryDenied("UNAVAILABLE"); }
}
export const complimentaryHttp = createComplimentaryHttp({
  env: process.env, authorize: authorizeComplimentaryPage,
  loadService: () => createComplimentaryService({ db: prisma, env: process.env, loadSession }),
  rateLimit: ({ request, userId }) => consumeRateLimit({
    key: userId ? `complimentary:${userId}` : createRateLimitKey("complimentary-ip", request),
    limit: userId ? 30 : 60, windowMs: 60_000
  })
});
export async function loadComplimentaryPage(organisationId) {
  try {
    const response = await complimentaryHttp.run({ method: "GET", headers: await headers(),
      url: `http://ruvanas.local/api/admin/retail-rewards/merchants/complimentary?organisationId=${encodeURIComponent(organisationId)}` });
    return await response.json();
  } catch { return complimentaryDenied("UNAVAILABLE"); }
}
