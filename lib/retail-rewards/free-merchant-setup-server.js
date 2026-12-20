import { getCurrentSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { consumeRateLimit, createRateLimitKey } from "@/lib/rate-limit";
import { authorizeFreeMerchantSetup } from "./free-merchant-setup-contracts.mjs";
import { createFreeMerchantSetupService } from "./free-merchant-setup-service.mjs";
import { createFreeMerchantSetupHttp } from "./free-merchant-setup-http.mjs";

export async function authorizeFreeMerchantSetupPage() {
  try { return authorizeFreeMerchantSetup(await getCurrentSession(), new Date(), process.env); }
  catch { return { ok: false, code: "UNAVAILABLE" }; }
}
export function loadFreeMerchantSetupService() {
  return createFreeMerchantSetupService({ db: prisma, loadSession: getCurrentSession, env: process.env });
}
export const freeMerchantSetupHttp = createFreeMerchantSetupHttp({ env: process.env,
  authorize: authorizeFreeMerchantSetupPage, loadService: loadFreeMerchantSetupService,
  rateLimit: ({ request, userId }) => consumeRateLimit({
    key: userId ? `free-merchant-setup:${request.method}:${userId}`
      : createRateLimitKey(`free-merchant-setup-ip:${request.method}`, request),
    limit: request.method === "GET" ? 60 : userId ? 5 : 20, windowMs: 60_000
  })
});
