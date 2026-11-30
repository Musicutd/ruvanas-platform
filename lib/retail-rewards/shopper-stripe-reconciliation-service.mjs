import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { rewardsDenied } from "./errors.mjs";
import { createShopperPaymentLedgerService } from "./shopper-payment-ledger-service.mjs";
import { createShopperPaymentSavingsService } from "./shopper-payment-savings-service.mjs";
import { paymentHistoryDigest, shopperPaymentIso } from "./shopper-payment-ledger-contracts.mjs";
import { readShopperStripeTestPolicy, shopperStripeTestBindingInput } from "./shopper-stripe-test-adapter.mjs";
import { verifyShopperStripeHistoryEvidence, revalidateShopperStripeHistoryEvidence } from "./shopper-stripe-history-adapter.mjs";

const operatorSchema = z.object({ ok: z.literal(true), userId: rewardIdSchema,
  sessionId: rewardIdSchema, role: z.literal("SUPER_ADMIN") }).strict();
const fixtureSchema = z.object({ scope: z.literal("LOCAL_ISOLATED_TEST_DATABASE"), fixtureId: rewardIdSchema,
  databaseIdentity: z.string().min(1).max(300) }).strict();
const requestSchema = z.object({ bindingId: rewardIdSchema, through: shopperPaymentIso }).strict();
const bindingSelect = { id: true, shopperId: true, source: true, externalAccountRef: true, historyStartsAt: true };
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
class Abort extends Error { constructor(code) { super(code); this.code = code; } }
const stop = code => { throw new Abort(code); };

/** LOCAL REHEARSAL ONLY. No runtime factory, HTTP handler or hosted database.
 * loadLocalFixture is a trusted harness guard which verifies actual loopback
 * PostgreSQL/database/owned-cluster identity; a boolean or caller JSON is not a
 * fixture. It runs before provider work and inside every write/read transaction.
 * Provider completeness is ONLY the owned, write-stopped test subscription's
 * declared inventory. Its opaque capability expires and is revoked when writes
 * resume. Nothing here establishes real customer lifetime payment coverage.
 * Only the optional local savings wrapper consumes this fixture capability; its
 * output deliberately cannot pass the production VERIFIED_COMPLETE contract.
 */
export function createShopperStripeReconciliationService({ db, env = {}, loadOperator, loadShopper,
  loadLocalFixture, historyAdapter, bindings = [], clock = () => new Date() } = {}) {
  let mappings;
  try {
    mappings = bindings.map(value => ({ bindingId: rewardIdSchema.parse(value.bindingId), stripe: shopperStripeTestBindingInput.parse(value.stripe) }));
    if (mappings.length > 100 || new Set(mappings.map(value => value.bindingId)).size !== mappings.length ||
        new Set(mappings.map(value => value.stripe.shopperId)).size !== mappings.length ||
        new Set(mappings.map(value => `${value.stripe.stripeAccountId}:${value.stripe.customerId}`)).size !== mappings.length) mappings = null;
  } catch { mappings = null; }
  const completed = new Map();
  const enabled = () => readShopperStripeTestPolicy(env).enabled && env.RUVANAS_RETAIL_REWARDS_STRIPE_HISTORY_TEST_ENABLED === "true";
  const at = () => { const value = clock(); if (!(value instanceof Date) || !Number.isFinite(value.getTime())) stop("UNAVAILABLE"); return new Date(value); };
  async function fixture(client, previous) {
    if (!enabled()) stop("FEATURE_DISABLED");
    if (typeof loadLocalFixture !== "function") stop("FORBIDDEN");
    const parsed = fixtureSchema.safeParse(await loadLocalFixture(client));
    if (!enabled()) stop("FEATURE_DISABLED");
    if (!parsed.success || previous && !equal(parsed.data, previous)) stop("FORBIDDEN");
    return parsed.data;
  }
  async function operator(client, previous) {
    if (!enabled()) stop("FEATURE_DISABLED");
    if (typeof loadOperator !== "function") stop("UNAUTHENTICATED");
    const value = await loadOperator(client), parsed = operatorSchema.safeParse(value);
    if (!enabled()) stop("FEATURE_DISABLED");
    if (!parsed.success) stop(value?.code === "FORBIDDEN" || value?.ok === true ? "FORBIDDEN" : "UNAUTHENTICATED");
    if (previous && !equal(parsed.data, previous)) stop("UNAUTHENTICATED");
    return parsed.data;
  }
  async function bound(client, mapping) {
    const row = await client.rewardShopperBillingBinding.findUnique({ where: { id: mapping.bindingId }, select: bindingSelect });
    if (!row || row.id !== mapping.bindingId || row.shopperId !== mapping.stripe.shopperId || row.source !== "STRIPE_TEST" ||
        row.externalAccountRef !== `${mapping.stripe.stripeAccountId}:${mapping.stripe.customerId}` ||
        !(row.historyStartsAt instanceof Date) || row.historyStartsAt.toISOString() !== mapping.stripe.historyStartsAt) stop("CONFLICT");
  }
  function verified(evidence, mapping, through, local) {
    if (!enabled()) stop("FEATURE_DISABLED");
    const data = verifyShopperStripeHistoryEvidence(evidence);
    if (!data || data.coverage !== "TEST_REHEARSAL_COMPLETE" || data.scope !== "ISOLATED_DECLARED_TEST_SUBSCRIPTION" ||
        data.source !== "STRIPE_TEST" || data.shopperId !== mapping.stripe.shopperId ||
        data.externalAccountRef !== `${mapping.stripe.stripeAccountId}:${mapping.stripe.customerId}` ||
        data.historyStartsAt !== mapping.stripe.historyStartsAt || data.through !== through || !equal(data.binding, mapping.stripe) ||
        data.fixtureId !== local.fixtureId || !Array.isArray(data.events)) stop("UNAVAILABLE");
    const observed = new Date(data.observedThrough), now = at();
    if (!Number.isFinite(observed.getTime()) || observed > now || now - observed > 30_000) stop("UNAVAILABLE");
    return data;
  }
  function snapshot(data) {
    const digestEvents = data.events.map(({ originalPaymentExternalEventId, ...event }) => ({ ...event,
      originalPaymentEventId: originalPaymentExternalEventId === null ? null : "rehearsal-linked-payment" }));
    return { scope: "LOCAL_TEST_REHEARSAL", events: data.events, manifest: { source: data.source,
      externalAccountRef: data.externalAccountRef, historyStartsAt: data.historyStartsAt, through: data.through,
      sourceEventCount: data.events.length, sourceDigest: paymentHistoryDigest(digestEvents) } };
  }
  return Object.freeze({
    async reconcile(input) {
      let committed = false;
      try {
        if (!enabled()) return rewardsDenied("FEATURE_DISABLED");
        const parsed = requestSchema.safeParse(input);
        if (!parsed.success) return rewardsDenied("INVALID_REQUEST");
        if (!mappings || typeof historyAdapter?.auditHistory !== "function") stop("UNAVAILABLE");
        const mapping = mappings.find(value => value.bindingId === parsed.data.bindingId);
        if (!mapping) stop("FORBIDDEN");
        completed.delete(mapping.stripe.shopperId);
        const local = await fixture(db), actor = await operator(db), started = at();
        await bound(db, mapping);
        await operator(db, actor);
        const result = await historyAdapter.auditHistory({ binding: { ...mapping.stripe }, through: parsed.data.through });
        await fixture(db, local); await operator(db, actor);
        if (!result?.ok || result.coverage !== "TEST_REHEARSAL_COMPLETE") stop("UNAVAILABLE");
        const evidence = result.evidence;
        if (!await revalidateShopperStripeHistoryEvidence(evidence)) stop("UNAVAILABLE");
        await fixture(db, local); await operator(db, actor);
        const proof = verified(evidence, mapping, parsed.data.through, local), expected = snapshot(proof), finished = at();
        if (finished < started || finished - started > 120_000) stop("UNAVAILABLE");
        const ledger = createShopperPaymentLedgerService({ db, env, clock,
          loadOperator: async client => {
            try {
              await fixture(client, local);
              const access = await operator(client, actor);
              verified(evidence, mapping, parsed.data.through, local);
              return access;
            }
            catch (error) { return rewardsDenied(error instanceof Abort ? error.code : "UNAVAILABLE"); }
          },
          loadRehearsalSnapshot: async (client, bindingId) => {
            await fixture(client, local);
            if (bindingId !== mapping.bindingId) stop("FORBIDDEN");
            await bound(client, mapping);
            const fresh = snapshot(verified(evidence, mapping, parsed.data.through, local));
            if (!equal(fresh, expected)) stop("UNAVAILABLE");
            return fresh;
          } });
        const reconciled = await ledger.reconcileRehearsalHistory({ bindingId: mapping.bindingId });
        if (!reconciled.ok) return { ...reconciled, reconciliationCreated: false };
        committed = true;
        await fixture(db, local); await operator(db, actor);
        verified(evidence, mapping, parsed.data.through, local);
        completed.set(mapping.stripe.shopperId, { mapping, evidence, local, manifest: expected.manifest, ledgerVersion: reconciled.ledgerVersion });
        return { ok: true, scope: "LOCAL_TEST_REHEARSAL", coverage: "TEST_REHEARSAL_COMPLETE",
          through: proof.through, recordedEvents: reconciled.recordedEvents, replayedEvents: reconciled.replayedEvents,
          ledgerVersion: reconciled.ledgerVersion, reconciliationCreated: !reconciled.replayed, reconciliationReplayed: reconciled.replayed };
      } catch (error) {
        return { ...rewardsDenied(error instanceof Abort ? error.code : "UNAVAILABLE"), reconciliationCommitted: committed };
      }
    },
    async inspectSavings() {
      try {
        if (!enabled()) return rewardsDenied("FEATURE_DISABLED");
        const local = await fixture(db);
        let usedEvidence = null;
        const service = createShopperPaymentSavingsService({ db, env, clock,
          loadShopper: async client => {
            try {
              await fixture(client, local);
              if (typeof loadShopper !== "function") return rewardsDenied("UNAUTHENTICATED");
              const access = await loadShopper(client);
              if (!enabled()) return rewardsDenied("FEATURE_DISABLED");
              if (usedEvidence) verified(usedEvidence.evidence, usedEvidence.mapping, usedEvidence.manifest.through, local);
              return access;
            } catch (error) { return rewardsDenied(error instanceof Abort ? error.code : "UNAVAILABLE"); }
          },
          loadVerifiedCoverage: async (client, selection) => {
            await fixture(client, local);
            const saved = completed.get(selection.shopperId);
            if (!saved || !equal(saved.local, local)) return null;
            const proof = verified(saved.evidence, saved.mapping, saved.manifest.through, local);
            const expected = { ...snapshot(proof).manifest, bindingId: saved.mapping.bindingId,
              shopperId: saved.mapping.stripe.shopperId, ledgerVersion: saved.ledgerVersion };
            if (!Object.keys(expected).every(key => expected[key] === selection[key])) return null;
            usedEvidence = saved;
            return { ...expected, complete: true };
          } });
        const result = await service.inspect();
        if (!result.ok) return result;
        return { ...result, scope: "LOCAL_TEST_REHEARSAL",
          paymentEvidence: result.paymentEvidence === "VERIFIED_COMPLETE" ? "TEST_REHEARSAL_COMPLETE" : "UNAVAILABLE" };
      } catch (error) { return rewardsDenied(error instanceof Abort ? error.code : "UNAVAILABLE"); }
    }
  });
}
