import { createHmac } from "node:crypto";
import { after } from "next/server";
import { prisma } from "@/lib/prisma";
import { sendAccountRecoveryEmail } from "@/lib/account-recovery-email-service";
import { consumeRateLimit, createRateLimitKey } from "@/lib/rate-limit";
import { createShopperRecoveryHttp } from "./shopper-recovery-http.mjs";
import { createShopperRecoveryService } from "./shopper-recovery-service.mjs";

export const shopperRecoveryHttp = createShopperRecoveryHttp({
  env: process.env, defer: after,
  service: createShopperRecoveryService({ db: prisma, env: process.env, sendEmail: sendAccountRecoveryEmail }),
  rateLimit: ({ request, operation, identity }) => {
    const scope = `shopper-recovery-${operation}`;
    const key = identity === undefined ? createRateLimitKey(`${scope}-ip`, request) :
      `${scope}-identity:${createHmac("sha256", process.env.SESSION_SECRET).update(`${scope}:v1:${identity}`).digest("hex")}`;
    return consumeRateLimit({ key, limit: identity === undefined ? 15 : operation === "request" ? 3 : 6,
      windowMs: 15 * 60 * 1000 });
  }
});
