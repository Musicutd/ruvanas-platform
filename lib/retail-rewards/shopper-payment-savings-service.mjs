import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { rewardsDenied } from "./errors.mjs";
import { shopperPaymentBindingInput, shopperPaymentManifestInput, readShopperPaymentLedgerPolicy } from "./shopper-payment-ledger-contracts.mjs";
import { readShopperPaymentEvidence } from "./shopper-payment-ledger-service.mjs";
import { readShopperSavingsReceipts } from "./shopper-savings-service.mjs";
import { projectShopperSavings } from "./shopper-savings-contracts.mjs";
import { runSerializableTransaction, isRetryableTransactionError } from "../transaction-retry.mjs";

const accessSchema = z.object({ ok: z.literal(true), shopperId: rewardIdSchema,
  sessionId: rewardIdSchema, membershipId: rewardIdSchema }).strict();
const coverageSchema = shopperPaymentManifestInput.extend({ shopperId: rewardIdSchema, bindingId: rewardIdSchema,
  ledgerVersion: z.number().int().min(0).max(2_147_483_647), complete: z.literal(true) }).strict();
const bindingSelect = { id: true, shopperId: true, source: true, externalAccountRef: true,
  historyStartsAt: true, ledgerVersion: true };
const markerSelect = { id: true, bindingId: true, shopperId: true, ledgerVersion: true,
  through: true, sourceEventCount: true, sourceDigest: true, createdAt: true };
const finite = value => value instanceof Date && Number.isFinite(value.getTime());
const iso = value => { if (!finite(value)) throw new Error("Invalid snapshot time."); return value.toISOString(); };
const sameAccess = (a, b) => a.shopperId === b.shopperId && a.sessionId === b.sessionId && a.membershipId === b.membershipId;
class Abort extends Error { constructor(code) { super(code); this.code = code; } }
const abort = code => { throw new Abort(code); };

/** OPTIONAL LOCAL INTEGRATION ONLY: no runtime factory or HTTP route uses this.
 * loadShopper must be a trusted DB session resolver which locks shopper authority
 * when passed a transaction (createShopperPaymentAccess provides this boundary).
 * loadVerifiedCoverage is a trusted server-only, bounded LOCAL proof reader. It
 * must independently establish complete provider history, including late events,
 * disputes and refunds. It is never HTTP JSON, a price, webhook acknowledgement,
 * or the reconciliation row itself. Stripe event intake does not supply it.
 * Network synchronisation belongs outside this short database transaction.
 * Missing/invalid proof leaves paid/net unknown; it cannot silently mean zero.
 * The optional bridge requires the independent ledger flag. The production
 * coupon-only service remains separate and unchanged when that flag is off.
 */
export function createShopperPaymentSavingsService({ db, env = {}, loadShopper,
  loadVerifiedCoverage, clock = () => new Date() } = {}) {
  const enabled = () => readShopperPaymentLedgerPolicy(env).enabled;
  const now = () => new Date(iso(clock()));
  async function guard(client, previous) {
    if (!enabled()) abort("FEATURE_DISABLED");
    if (typeof loadShopper !== "function") abort("UNAUTHENTICATED");
    const value = await loadShopper(client);
    if (!enabled()) abort("FEATURE_DISABLED");
    const parsed = accessSchema.safeParse(value);
    if (!parsed.success) abort(value?.ok === false && ["UNAUTHENTICATED", "FORBIDDEN", "FEATURE_DISABLED"].includes(value.code)
      ? value.code : "UNAUTHENTICATED");
    if (previous && !sameAccess(parsed.data, previous)) abort("UNAUTHENTICATED");
    return parsed.data;
  }
  function bounded(started, previous) {
    const value = now();
    if (value < started || previous && value < previous || value - started > 20000) abort("UNAVAILABLE");
    return value;
  }
  async function selection(tx, access, observed) {
    // Share the binding lock with the ledger writer. A committed append before
    // this snapshot serializes/retries; later appends follow this read's commit.
    const locked = await tx.$queryRaw`SELECT "id" FROM "RewardShopperBillingBinding" WHERE "shopperId" = ${access.shopperId} FOR SHARE`;
    if (!Array.isArray(locked) || locked.length > 1) abort("UNAVAILABLE");
    if (locked.length === 0) return null;
    const binding = await tx.rewardShopperBillingBinding.findUnique({ where: { shopperId: access.shopperId }, select: bindingSelect });
    if (!binding || binding.id !== locked[0].id || binding.shopperId !== access.shopperId ||
        !Number.isInteger(binding.ledgerVersion) || binding.ledgerVersion < 0) abort("UNAVAILABLE");
    const identity = shopperPaymentBindingInput.parse({ shopperId: binding.shopperId, source: binding.source,
      externalAccountRef: binding.externalAccountRef, historyStartsAt: iso(binding.historyStartsAt) });
    const marker = await tx.rewardShopperPaymentReconciliation.findFirst({ where: { bindingId: binding.id,
      shopperId: access.shopperId, ledgerVersion: binding.ledgerVersion, through: { lte: observed } },
      orderBy: [{ through: "desc" }, { id: "desc" }], select: markerSelect });
    if (!marker) return null;
    if (marker.bindingId !== binding.id || marker.shopperId !== access.shopperId || marker.ledgerVersion !== binding.ledgerVersion ||
        !finite(marker.through) || marker.through > observed || marker.through < binding.historyStartsAt ||
        !finite(marker.createdAt) || marker.createdAt > observed) abort("UNAVAILABLE");
    rewardIdSchema.parse(marker.id);
    const candidate = coverageSchema.parse({ ...identity, bindingId: binding.id, ledgerVersion: binding.ledgerVersion,
      through: iso(marker.through), sourceEventCount: marker.sourceEventCount, sourceDigest: marker.sourceDigest, complete: true });
    return { candidate, markerId: marker.id };
  }
  async function stillSelected(tx, selected) {
    const { candidate, markerId } = selected;
    const binding = await tx.rewardShopperBillingBinding.findUnique({ where: { shopperId: candidate.shopperId }, select: bindingSelect });
    if (!binding || binding.id !== candidate.bindingId || binding.shopperId !== candidate.shopperId ||
        binding.ledgerVersion !== candidate.ledgerVersion || binding.source !== candidate.source ||
        binding.externalAccountRef !== candidate.externalAccountRef || iso(binding.historyStartsAt) !== candidate.historyStartsAt) abort("UNAVAILABLE");
    const marker = await tx.rewardShopperPaymentReconciliation.findFirst({ where: { bindingId: candidate.bindingId,
      shopperId: candidate.shopperId, ledgerVersion: candidate.ledgerVersion, through: new Date(candidate.through) }, select: markerSelect });
    if (!marker || marker.id !== markerId || marker.bindingId !== candidate.bindingId || marker.shopperId !== candidate.shopperId ||
        marker.ledgerVersion !== candidate.ledgerVersion || iso(marker.through) !== candidate.through ||
        marker.sourceEventCount !== candidate.sourceEventCount || marker.sourceDigest !== candidate.sourceDigest) abort("UNAVAILABLE");
  }
  return Object.freeze({ async inspect() {
    try {
      if (!enabled()) return rewardsDenied("FEATURE_DISABLED");
      const initial = await guard(db), started = now();
      return await runSerializableTransaction(db, async tx => {
        const access = await guard(tx, initial), observed = bounded(started);
        let payments = null, cutoff = observed, selected = null;
        if (typeof loadVerifiedCoverage === "function") {
          selected = await selection(tx, access, observed);
          if (selected) {
            let proof;
            const { complete: ignoredCompleteness, ...requestedCoverage } = selected.candidate;
            try { proof = coverageSchema.safeParse(await loadVerifiedCoverage(tx, Object.freeze(requestedCoverage))); }
            catch { proof = { success: false }; }
            await guard(tx, initial);
            const checked = bounded(started, observed);
            if (!enabled()) abort("FEATURE_DISABLED");
            const matches = proof.success && Object.keys(selected.candidate).every(key => proof.data[key] === selected.candidate[key]);
            if (matches) {
              await stillSelected(tx, selected);
              cutoff = new Date(selected.candidate.through);
              payments = await readShopperPaymentEvidence(tx, { shopperId: access.shopperId,
                through: selected.candidate.through, observedAt: checked });
              if (!payments) abort("UNAVAILABLE");
            } else {
              selected = null;
              cutoff = checked;
            }
          }
        }
        const receipts = await readShopperSavingsReceipts(tx, access.shopperId, cutoff);
        if (payments) await stillSelected(tx, selected);
        await guard(tx, initial);
        bounded(started, observed);
        if (!enabled()) abort("FEATURE_DISABLED");
        return projectShopperSavings({ shopperId: access.shopperId, receipts, checkedAt: iso(cutoff), payments });
      });
    } catch (error) {
      return rewardsDenied(error instanceof Abort ? error.code : isRetryableTransactionError(error) ? "CONFLICT" : "UNAVAILABLE");
    }
  } });
}
