import { createHmac } from "node:crypto";
import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { rewardsDenied } from "./errors.mjs";
import { readShopperFeaturePolicy } from "./shopper-contracts.mjs";
import { pilotPreviewShopperAllowed } from "./pilot-preview-shopper.mjs";
import { readCurrentShopperMembership, shopperMembershipAuthorityKey } from "./shopper-membership-access.mjs";

export const SHOPPER_COOKIE = "ruvanas_rewards_shopper";
const TOKEN = /^[a-f0-9]{64}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const date = z.date().refine(value => Number.isFinite(value.getTime()));
const version = z.number().int().positive().max(2_147_483_647);
const sessionSchema = z.object({
  id: rewardIdSchema, shopperId: rewardIdSchema, tokenHash: z.string().regex(TOKEN),
  authVersion: version, createdAt: date, expiresAt: date, revokedAt: z.null(),
  shopper: z.object({ id: rewardIdSchema, status: z.literal("ACTIVE"), authVersion: version,
    membership: z.unknown() }).strict()
}).strict();
const sessionSelect = Object.freeze({
  id: true, shopperId: true, tokenHash: true, authVersion: true,
  createdAt: true, expiresAt: true, revokedAt: true,
  shopper: { select: { id: true, status: true, authVersion: true,
    membership: { select: { id: true, shopperId: true, status: true, source: true,
      startsAt: true, expiresAt: true, revokedAt: true, version: true } } } }
});

export function hashShopperSessionToken(token, secret) {
  if (typeof token !== "string" || !TOKEN.test(token) || typeof secret !== "string" || secret.length < 32) {
    throw new Error("Shopper session configuration is unavailable.");
  }
  return createHmac("sha256", secret).update(`ruvanas-rewards-shopper:v1:${token}`).digest("hex");
}

function currentTime(clock) {
  const value = clock();
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new Error("Invalid clock.");
  return new Date(value.getTime());
}

/** Read-only shopper authentication. Never consult User, Session, an organisation
 * membership, client billing, the business cookie or private-preview roles. */
export function requireRewardShopperAccess(options) {
  return checkShopperSession(options, false);
}

// Only the savings service needs the verified complimentary status. Keep the
// ordinary access object and the subscription admission path unchanged.
export function requireRewardShopperSavingsAccess(options) {
  return checkShopperSession(options, true);
}

async function checkShopperSession({ db, env = {}, token, clock = () => new Date(), forSubscription = false } = {}, forSavings) {
  try {
    if (!readShopperFeaturePolicy(env).enabled) return rewardsDenied("FEATURE_DISABLED");
    if (typeof token !== "string" || !TOKEN.test(token)) return rewardsDenied("UNAUTHENTICATED");
    const secret = env.SESSION_SECRET, tokenHash = hashShopperSessionToken(token, secret);
    const started = currentTime(clock);
    const parsed = sessionSchema.safeParse(await db.rewardShopperSession.findUnique({ where: { tokenHash }, select: sessionSelect }));
    if (!parsed.success) return rewardsDenied("UNAUTHENTICATED");
    const row = parsed.data, now = currentTime(clock);
    if (now < started || row.tokenHash !== tokenHash || row.shopper.id !== row.shopperId ||
      row.authVersion !== row.shopper.authVersion || row.createdAt > now || row.expiresAt <= now ||
      row.expiresAt <= row.createdAt || row.expiresAt.getTime() - row.createdAt.getTime() > DAY_MS) {
      return rewardsDenied("UNAUTHENTICATED");
    }
    // Subscription checkout is disabled for this source even after expiry.
    // A FORBIDDEN result would trigger the unpaid applicant admission path.
    if (forSubscription && row.shopper.membership?.source === "COMPLIMENTARY") return rewardsDenied("FEATURE_DISABLED");
    const authorityKey = shopperMembershipAuthorityKey(env, row.shopper.membership?.source);
    if (!authorityKey) return rewardsDenied("FORBIDDEN");
    const membership = await readCurrentShopperMembership({ db, env, membership: row.shopper.membership, shopperId: row.shopperId, now, clock });
    if (!membership) return rewardsDenied("FORBIDDEN");
    if (!await pilotPreviewShopperAllowed({ db, env, shopperId: row.shopperId })) return rewardsDenied("FORBIDDEN");
    const final = currentTime(clock);
    if (final < now || row.expiresAt <= final || membership.expiresAt <= final) return rewardsDenied("UNAUTHENTICATED");
    if (membership.source !== "MANUAL_INTERNAL" && !await readCurrentShopperMembership({ db, env,
      membership, shopperId: row.shopperId, now: final, clock })) return rewardsDenied("FORBIDDEN");
    const completed = currentTime(clock);
    if (completed < final || row.expiresAt <= completed || membership.expiresAt <= completed) return rewardsDenied("UNAUTHENTICATED");
    if (env.SESSION_SECRET !== secret) return rewardsDenied("UNAUTHENTICATED");
    if (shopperMembershipAuthorityKey(env, membership.source) !== authorityKey) return rewardsDenied("FORBIDDEN");
    if (!readShopperFeaturePolicy(env).enabled) return rewardsDenied("FEATURE_DISABLED");
    const access = { ok: true, shopperId: row.shopperId, sessionId: row.id, membershipId: membership.id };
    if (forSavings && membership.source === "COMPLIMENTARY") access.complimentary = true;
    return Object.freeze(access);
  } catch {
    return rewardsDenied("UNAVAILABLE");
  }
}
