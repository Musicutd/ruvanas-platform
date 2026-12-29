import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { readShopperStripeMembershipPolicy } from "./shopper-stripe-membership-contracts.mjs";
import { readShopperStripeCatalog as configuration, stripePlanForAttempt } from "./shopper-stripe-plans.mjs";
import { pilotPreviewOrganisationIds } from "./pilot-preview-policy.mjs";
import { rewardsAccessDeadlineMs } from "./feature-policy.mjs";
import { COMPLIMENTARY_START_MS, COMPLIMENTARY_END_MS } from "./complimentary-term.mjs";

const date = z.date().refine(value => Number.isFinite(value.getTime()));
const membershipSchema = z.object({ id: rewardIdSchema, shopperId: rewardIdSchema, status: z.literal("ACTIVE"),
  source: z.enum(["MANUAL_INTERNAL", "STRIPE_TEST", "COMPLIMENTARY"]), startsAt: date, expiresAt: date,
  revokedAt: z.null(), version: z.number().int().positive().max(2_147_483_647) }).strict();
const stateSchema = z.object({ id: rewardIdSchema, bindingId: rewardIdSchema, shopperId: rewardIdSchema,
  attemptId: rewardIdSchema, membershipId: rewardIdSchema, accountId: z.string(), customerId: z.string(),
  subscriptionId: z.string(), status: z.enum(["active", "past_due"]), paidFrom: date, paidThrough: date,
  cancelAtPeriodEnd: z.boolean(), cancelAt: date.nullable(), canceledAt: date.nullable(), endedAt: z.null(),
  providerObservedAt: date, version: z.number().int().nonnegative().max(2_147_483_647) }).strict();
const stateSelect = Object.freeze({ id: true, bindingId: true, shopperId: true, attemptId: true,
  membershipId: true, accountId: true, customerId: true, subscriptionId: true, status: true,
  paidFrom: true, paidThrough: true, cancelAtPeriodEnd: true, cancelAt: true, canceledAt: true,
  endedAt: true, providerObservedAt: true, version: true });

// Capture effective policy before awaited authority reads, then compare it
// synchronously after the last await. This is a change detector, never proof of
// membership or pilot enrollment; callers still verify their database rows.
export function shopperPilotScopeKey(env = {}) {
  const scope = pilotPreviewOrganisationIds(env);
  return JSON.stringify(scope === null ? null : [...scope].sort());
}
export function shopperMembershipAuthorityKey(env = {}, source) {
  try {
    // A code or session issued at launch cannot carry over into a rehearsal.
    // Time-limited pilots may run even when private preview is off.
    if (source === "COMPLIMENTARY") {
      if (pilotPreviewOrganisationIds(env) !== null || rewardsAccessDeadlineMs(env) !== Infinity) return null;
      return JSON.stringify({ source, scope: null });
    }
    const scope = shopperPilotScopeKey(env);
    if (source === "MANUAL_INTERNAL") return JSON.stringify({ source, scope });
    if (source !== "STRIPE_TEST" || !readShopperStripeMembershipPolicy(env).enabled) return null;
    const config = configuration(env);
    return config ? JSON.stringify({ source, scope, config }) : null;
  } catch { return null; }
}

/** Durable member authority, not a provider-response DTO. Manual pilot and
 * complimentary access stay independent of billing. Stripe-test access needs its
 * exact recorded Checkout/binding provenance and can never extend beyond the
 * verified paid period. Transaction callers lock the shopper parent first. */
export async function readCurrentShopperMembership({ db, env = {}, membership, shopperId, now, lock = false, clock = () => now } = {}) {
  try {
    const parsed = membershipSchema.safeParse(membership);
    if (!parsed.success || !date.safeParse(now).success || parsed.data.shopperId !== shopperId ||
      parsed.data.startsAt > now || parsed.data.expiresAt <= now || parsed.data.startsAt >= parsed.data.expiresAt) return null;
    const member = parsed.data;
    if (member.source === "MANUAL_INTERNAL") return member;
    if (member.source === "COMPLIMENTARY") {
      // The sponsoring shop qualified at assignment. Its later participation
      // cannot shorten the fixed term or limit which shops the member can use.
      if (member.startsAt.getTime() !== COMPLIMENTARY_START_MS || member.expiresAt.getTime() !== COMPLIMENTARY_END_MS ||
          !shopperMembershipAuthorityKey(env, member.source)) return null;
      let locked;
      if (lock) {
        locked = await db.$queryRaw`SELECT "id" FROM "RewardComplimentaryMembership"
          WHERE "membershipId" = ${member.id} AND "shopperId" = ${shopperId} FOR SHARE`;
        if (!Array.isArray(locked) || locked.length !== 1) return null;
      }
      const grant = await db.rewardComplimentaryMembership.findUnique({ where: { membershipId: member.id },
        select: { id: true, membershipId: true, shopperId: true, revokedAt: true } });
      if (!grant || !rewardIdSchema.safeParse(grant.id).success || (lock && locked[0].id !== grant.id) ||
        grant.membershipId !== member.id || grant.shopperId !== shopperId || grant.revokedAt !== null) return null;
      const final = clock();
      if (!date.safeParse(final).success || final < now || final >= member.expiresAt ||
          !shopperMembershipAuthorityKey(env, member.source)) return null;
      return member;
    }
    if (!readShopperStripeMembershipPolicy(env).enabled) return null;
    const cfg = configuration(env); if (!cfg) return null;
    let locked;
    if (lock) {
      locked = await db.$queryRaw`SELECT "id" FROM "RewardShopperStripeMembership"
        WHERE "membershipId" = ${member.id} AND "shopperId" = ${shopperId} FOR SHARE`;
      if (!Array.isArray(locked) || locked.length !== 1) return null;
    }
    const decoded = stateSchema.safeParse(await db.rewardShopperStripeMembership.findUnique({
      where: { membershipId: member.id }, select: stateSelect }));
    if (!decoded.success) return null;
    const state = decoded.data;
    if (state.membershipId !== member.id || state.shopperId !== shopperId || state.accountId !== cfg.accountId ||
      (lock && locked[0].id !== state.id) || state.paidFrom > member.startsAt || state.paidThrough < member.expiresAt ||
      state.paidFrom >= state.paidThrough || state.providerObservedAt > now || state.providerObservedAt < state.paidFrom ||
      (state.cancelAt && (state.cancelAt <= now || member.expiresAt > state.cancelAt)) ||
      (state.canceledAt && state.canceledAt > now)) return null;
    const binding = await db.rewardShopperStripeCustomerBinding.findUnique({ where: { id: state.bindingId },
      select: { id: true, shopperId: true, accountId: true, customerId: true } });
    if (!binding || binding.id !== state.bindingId || binding.shopperId !== shopperId ||
      binding.accountId !== cfg.accountId || binding.customerId !== state.customerId) return null;
    const attempt = await db.rewardShopperStripeCheckoutAttempt.findUnique({ where: { id: state.attemptId },
      select: { id: true, bindingId: true, shopperId: true, priceId: true, productId: true, currency: true,
        unitAmountMinor: true, subscriptionId: true, providerSessionId: true, status: true } });
    if (!attempt || attempt.id !== state.attemptId || attempt.bindingId !== binding.id || attempt.shopperId !== shopperId ||
      attempt.subscriptionId !== state.subscriptionId || !/^sub_[A-Za-z0-9]{1,160}$/.test(state.subscriptionId) ||
      !/^cus_[A-Za-z0-9]{1,160}$/.test(state.customerId) || !/^cs_test_[A-Za-z0-9]{1,160}$/.test(attempt.providerSessionId || "") ||
      attempt.status !== "COMPLETE" || !stripePlanForAttempt(cfg, attempt)) return null;
    const final = clock();
    if (!date.safeParse(final).success || final < now || member.expiresAt <= final ||
      (state.cancelAt && state.cancelAt <= final) || !readShopperStripeMembershipPolicy(env).enabled ||
      JSON.stringify(configuration(env)) !== JSON.stringify(cfg)) return null;
    return member;
  } catch { return null; }
}
