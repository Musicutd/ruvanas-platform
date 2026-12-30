import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { readShopperFeaturePolicy } from "./shopper-contracts.mjs";
import { rewardsDenied } from "./errors.mjs";
import { projectShopperSavings, withComplimentarySavings, withTestSubscriptionHistory, SAVINGS_MAX_RECEIPTS, SAVINGS_CURRENCIES } from "./shopper-savings-contracts.mjs";
import { COMPLIMENTARY_START_MS, COMPLIMENTARY_END_MS } from "./complimentary-term.mjs";

const accessSchema = z.object({ ok: z.literal(true), shopperId: rewardIdSchema, sessionId: rewardIdSchema, membershipId: rewardIdSchema,
  complimentary: z.literal(true).optional() }).strict();
const sameAccess = (a, b) => a.shopperId === b.shopperId && a.sessionId === b.sessionId &&
  a.membershipId === b.membershipId && a.complimentary === b.complimentary;
const date = z.date().refine(value => Number.isFinite(value.getTime()));
const scope = { id: rewardIdSchema, organisationId: rewardIdSchema, offerId: rewardIdSchema, shopperId: rewardIdSchema, locationId: rewardIdSchema };
const receiptSchema = z.object({ ...scope, claimId: rewardIdSchema, currency: z.enum(SAVINGS_CURRENCIES),
  discountMinor: z.number().int().min(0).max(100_000_000).nullable(), occurredAt: date,
  claim: z.object(scope).strict(),
  reversal: z.object({ redemptionId: rewardIdSchema, organisationId: rewardIdSchema, occurredAt: date }).strict().nullable()
}).strict();
const select = Object.freeze({ id: true, organisationId: true, offerId: true, shopperId: true, locationId: true, claimId: true,
  currency: true, discountMinor: true, occurredAt: true,
  claim: { select: { id: true, organisationId: true, offerId: true, shopperId: true, locationId: true } },
  reversal: { select: { redemptionId: true, organisationId: true, occurredAt: true } } });
class Abort extends Error { constructor(result) { super(result.code); this.result = result; } }
function now(clock) { const value = clock(); if (!date.safeParse(value).success) throw new Error("Invalid clock."); return new Date(value); }

/** Internal receipt reader. Call only after deriving the shopper from trusted
 * authentication; transaction/policy/authority checks belong to its caller. */
export async function readShopperSavingsReceipts(db, shopperId, at) {
  rewardIdSchema.parse(shopperId); date.parse(at);
  const rows = await db.rewardRedemption.findMany({ where: { shopperId: shopperId, occurredAt: { lte: at } },
    select, orderBy: [{ occurredAt: "asc" }, { id: "asc" }], take: SAVINGS_MAX_RECEIPTS + 1 });
  if (!Array.isArray(rows) || rows.length > SAVINGS_MAX_RECEIPTS) throw new Error("Savings history exceeds the bounded read.");
  const ids = new Set();
  return rows.map(value => {
    const row = receiptSchema.parse(value);
    if (ids.has(row.id) || row.shopperId !== shopperId || row.claim.id !== row.claimId ||
      ["organisationId", "offerId", "shopperId", "locationId"].some(key => row[key] !== row.claim[key]) || row.occurredAt > at ||
      row.reversal && (row.reversal.redemptionId !== row.id || row.reversal.organisationId !== row.organisationId || row.reversal.occurredAt < row.occurredAt)) {
      throw new Error("Receipt authority is unavailable.");
    }
    ids.add(row.id);
    return { id: row.id, shopperId: row.shopperId, currency: row.currency, discountMinor: row.discountMinor,
      occurredAt: row.occurredAt.toISOString(), reversedAt: row.reversal?.occurredAt.toISOString() || null };
  });
}

// The session guards check the active grant on both sides of this read.
// An all-time fee waiver also requires a dedicated identity with no billing
// link and no receipts from before the membership was assigned or began.
async function coversAllSavings(db, access, receipts, at) {
  if (at.getTime() < COMPLIMENTARY_START_MS || at.getTime() >= COMPLIMENTARY_END_MS) return false;
  const member = await db.rewardShopperMembership.findUnique({
    where: { id: access.membershipId, shopperId: access.shopperId, source: "COMPLIMENTARY",
      shopper: { is: { billingBinding: null, stripeCustomerBinding: null } } },
    select: { id: true, shopperId: true, createdAt: true }
  });
  if (member?.id !== access.membershipId || member.shopperId !== access.shopperId ||
      !date.safeParse(member.createdAt).success || member.createdAt > at) return false;
  const first = Math.max(COMPLIMENTARY_START_MS, member.createdAt.getTime());
  return receipts.every(receipt => Date.parse(receipt.occurredAt) >= first);
}

/** Shopper-owned, read-only history. No merchant/client billing is consulted.
 * Bound every pass; excess activity fails rather than displaying a partial sum.
 * Missing or incomplete payment evidence must never imply zero fees.
 */
export function createShopperSavingsService({ db, env = {}, loadShopper, readStripeHistory, clock = () => new Date() } = {}) {
  const enabled = () => readShopperFeaturePolicy(env).enabled;
  async function guard(previous) {
    if (!enabled()) throw new Abort(rewardsDenied("FEATURE_DISABLED"));
    const value = await loadShopper(db), parsed = accessSchema.safeParse(value);
    if (!parsed.success) throw new Abort(rewardsDenied(value?.ok === false ? value.code : "UNAUTHENTICATED"));
    if (previous && !sameAccess(previous, parsed.data)) throw new Abort(rewardsDenied("UNAUTHENTICATED"));
    return parsed.data;
  }

  return Object.freeze({ async inspect() {
    try {
      if (!enabled()) return rewardsDenied("FEATURE_DISABLED");
      const access = await guard(), started = now(clock);
      if (access.complimentary && (started.getTime() < COMPLIMENTARY_START_MS || started.getTime() >= COMPLIMENTARY_END_MS)) {
        return rewardsDenied("FORBIDDEN");
      }
      await readShopperSavingsReceipts(db, access.shopperId, started);
      await guard(access);
      const observed = now(clock); if (observed < started) return rewardsDenied("UNAVAILABLE");
      // Finish both coupon reads before checking the paid membership, so a
      // change during receipt lookup cannot leave an older statement attached.
      const receipts = await readShopperSavingsReceipts(db, access.shopperId, observed);
      let statement, feeWaived = false;
      if (access.complimentary) {
        try { feeWaived = await coversAllSavings(db, access, receipts, observed); }
        catch { /* Keep coupon savings visible without asserting a fee. */ }
      } else if (readStripeHistory) {
        await guard(access);
        try { statement = await readStripeHistory({ access, through: observed.toISOString() }); }
        catch { /* An unavailable statement must not hide verified coupon savings. */ }
      }
      // Use the read's own cut-off, not the later response time. A snapshot is
      // not a guarantee against a correction committed after that observation.
      const savings = projectShopperSavings({ shopperId: access.shopperId, receipts, checkedAt: observed.toISOString(), payments: null });
      await guard(access);
      const finished = now(clock);
      if (!enabled()) return rewardsDenied("FEATURE_DISABLED");
      // The launch term protects the whole statement, even when the fee
      // could not be verified. Include receipt processing in the final check.
      if (access.complimentary && finished.getTime() >= COMPLIMENTARY_END_MS) return rewardsDenied("FORBIDDEN");
      if (finished < observed || finished - started > 20000) return rewardsDenied("UNAVAILABLE");
      if (feeWaived) return withComplimentarySavings(savings) ?? savings;
      if (!statement) return savings;
      try {
        const history = statement();
        return history ? withTestSubscriptionHistory(savings, history) ?? savings : savings;
      } catch { return savings; }
    } catch (error) { return error instanceof Abort ? error.result : rewardsDenied("UNAVAILABLE"); }
  } });
}
