import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { rewardsDenied } from "./errors.mjs";
import { runSerializableTransaction, isRetryableTransactionError } from "../transaction-retry.mjs";
import { readShopperStripeMembershipPolicy,
  SHOPPER_STRIPE_MEMBERSHIP_EVENTS, SHOPPER_STRIPE_MEMBERSHIP_SOURCE } from "./shopper-stripe-membership-contracts.mjs";
import { shopperStripeCatalogConfig, stripePlanForAttempt } from "./shopper-stripe-plans.mjs";
import { readVerifiedShopperStripeMembership } from "./shopper-stripe-membership-provider.mjs";
import { hasNoCommittedShopperMembership, readPreparedShopperCheckoutAdmission,
  readShopperCheckoutAdmissionPolicy } from "./shopper-checkout-admission.mjs";
import { pilotPreviewShopperAllowed } from "./pilot-preview-shopper.mjs";

const finite = value => value instanceof Date && Number.isFinite(value.getTime());
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const minimum = (...values) => new Date(Math.min(...values.filter(finite).map(value => value.getTime())));
const permanent = new Set(["canceled", "incomplete_expired"]);
class Denied extends Error { constructor(code) { super("Membership unavailable."); this.code = code; } }
class StateChanged extends Denied { constructor() { super("CONFLICT"); } }
const deny = code => { throw new Denied(code); };

// Pure projection only. The service below accepts exclusively provider-issued
// capabilities and stored, signed webhook receipts before using this result.
export function planShopperStripeMembership({ current, membership, snapshot, now }) {
  if (!finite(now) || !snapshot || !finite(snapshot.observedAt) || snapshot.observedAt > now) deny("UNAVAILABLE");
  const paid = snapshot.paidInvoice;
  if (!current) {
    if (membership) deny("FORBIDDEN");
    if (snapshot.restrictionOnly === true) return null;
    if (snapshot.status !== "active" || !paid || paid.periodStart > now || paid.periodEnd <= now) return null;
    const expiresAt = minimum(paid.periodEnd, snapshot.cancelAt,
      snapshot.cancelAtPeriodEnd ? snapshot.periodEnd : null);
    if (expiresAt <= now || expiresAt <= paid.periodStart) return null;
    return { effect: "ACTIVATED", paidFrom: paid.periodStart, paidThrough: paid.periodEnd,
      startsAt: paid.periodStart, expiresAt, status: "ACTIVE", revokedAt: null, providerStatus: snapshot.status };
  }
  if (!membership || membership.source !== SHOPPER_STRIPE_MEMBERSHIP_SOURCE || membership.id !== current.membershipId ||
    membership.shopperId !== current.shopperId || !finite(current.paidFrom) || !finite(current.paidThrough) ||
    current.paidFrom >= current.paidThrough || !finite(membership.startsAt) || !finite(membership.expiresAt)) deny("CONFLICT");
  // A canceled subscription can never be resurrected by a late invoice or a
  // response fetched before cancellation. New subscriptions need new design.
  if (permanent.has(current.status)) return { effect: "TERMINAL_IGNORED", paidFrom: current.paidFrom,
    paidThrough: current.paidThrough, startsAt: membership.startsAt, expiresAt: membership.expiresAt,
    status: membership.status, revokedAt: membership.revokedAt, providerStatus: current.status };
  if (membership.revokedAt) deny("FORBIDDEN");
  if (snapshot.restrictionOnly === true) {
    // A verified stop/cap is independent of payment eligibility. It cannot
    // create access, resume a disabled member or lengthen any saved interval.
    if (paid) deny("UNAVAILABLE");
    const stopped = !["active", "past_due"].includes(snapshot.status);
    if (!stopped && !finite(snapshot.cancelAt) && !(snapshot.cancelAtPeriodEnd && finite(snapshot.periodEnd))) deny("UNAVAILABLE");
    let expiresAt = minimum(membership.expiresAt, snapshot.cancelAt,
      snapshot.cancelAtPeriodEnd ? snapshot.periodEnd : null, stopped ? now : null,
      stopped ? snapshot.endedAt : null);
    if (expiresAt <= membership.startsAt) expiresAt = new Date(membership.startsAt.getTime() + 1);
    return { effect: stopped ? "ENDED" : "CANCEL_SCHEDULED", paidFrom: current.paidFrom, paidThrough: current.paidThrough,
      startsAt: membership.startsAt, expiresAt,
      status: !stopped && membership.status === "ACTIVE" && membership.startsAt <= now && expiresAt > now ? "ACTIVE" : "DISABLED",
      revokedAt: permanent.has(snapshot.status) ? minimum(snapshot.endedAt, now) : null,
      providerStatus: !stopped && !["active", "past_due"].includes(current.status) ? current.status : snapshot.status };
  }
  // A stopped subscription needs a current paid invoice before access can
  // resume, even when an older paid-through value remains in its history.
  const resuming = !["active", "past_due"].includes(current.status) && ["active", "past_due"].includes(snapshot.status);
  if (resuming && (snapshot.status !== "active" || !paid || paid.periodStart > now || paid.periodEnd <= now)) {
    return { effect: "PAYMENT_PENDING", paidFrom: current.paidFrom, paidThrough: current.paidThrough,
      startsAt: membership.startsAt, expiresAt: membership.expiresAt, status: "DISABLED", revokedAt: null,
      providerStatus: current.status };
  }
  let paidThrough = current.paidThrough, startsAt = membership.startsAt, effect = "NO_CHANGE";
  if (snapshot.status === "active" && paid && paid.periodStart <= now && paid.periodEnd > now && paid.periodEnd > paidThrough) {
    if (paid.periodStart > paidThrough) startsAt = paid.periodStart;
    paidThrough = paid.periodEnd; effect = "RENEWED";
  }
  let expiresAt = minimum(paidThrough, snapshot.cancelAt, snapshot.cancelAtPeriodEnd ? snapshot.periodEnd : null);
  let revokedAt = null;
  const stopped = !["active", "past_due"].includes(snapshot.status);
  if (stopped) {
    expiresAt = minimum(expiresAt, snapshot.endedAt, now); effect = "ENDED";
    if (permanent.has(snapshot.status)) revokedAt = minimum(snapshot.endedAt, now);
  } else if (effect !== "RENEWED" && (snapshot.cancelAtPeriodEnd || snapshot.cancelAt)) effect = "CANCEL_SCHEDULED";
  else if (!paid) effect = "PAYMENT_PENDING";
  // Keep the database's positive interval while status/revocation enforces an
  // immediate stop at the very first instant of a paid interval.
  if (expiresAt <= startsAt) expiresAt = new Date(startsAt.getTime() + 1);
  const status = !stopped && startsAt <= now && expiresAt > now ? "ACTIVE" : "DISABLED";
  return { effect, paidFrom: current.paidFrom, paidThrough, startsAt, expiresAt, status, revokedAt, providerStatus: snapshot.status };
}

/** Local test-mode membership lifecycle. No charge, refund, provider write,
 * account creation, registration, business role or manual membership change.
 * Provider reads happen outside transactions. A concurrent state change gets
 * a bounded retry with a new provider proof, never a replay of stale authority.
 * Exhausted retries leave the signed receipt pending for Stripe redelivery. */
export function createShopperStripeMembershipService({ db, env = {}, config, provider, providerForPlan, clock = () => new Date() } = {}) {
  const enabled = () => readShopperStripeMembershipPolicy(env).enabled;
  const now = () => { const at = clock(); if (!finite(at)) deny("UNAVAILABLE"); return new Date(at); };
  function settings() { const parsed = shopperStripeCatalogConfig.safeParse(config); if (!parsed.success) deny("UNAVAILABLE"); return parsed.data; }
  function check(cfg) { if (!enabled()) deny("FEATURE_DISABLED"); if (!same(cfg, settings())) deny("CONFLICT"); }
  const exact = (rows, key, value) => { if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.[key] !== value) deny("CONFLICT"); };
  async function safe(operation) {
    if (!enabled()) return rewardsDenied("FEATURE_DISABLED");
    try { const cfg = settings(); const result = await operation(cfg); check(cfg); return result; }
    catch (error) { return rewardsDenied(error instanceof Denied ? error.code : isRetryableTransactionError(error) ||
      ["P2002", "P2003", "P2004"].includes(error?.code) ? "CONFLICT" : "UNAVAILABLE"); }
  }
  function planForIntent(attempt, binding, cfg) {
    if (!attempt || attempt.bindingId !== binding.id || attempt.shopperId !== binding.shopperId ||
      attempt.status !== "COMPLETE" || !attempt.subscriptionId) deny("CONFLICT");
    const plan = stripePlanForAttempt(cfg, attempt);
    if (!plan) deny("CONFLICT");
    return Object.freeze(plan);
  }
  async function finish(tx, event, cfg, reasonCode, attemptId = null, status = "PROCESSED") {
    check(cfg);
    const updated = await tx.rewardShopperStripeWebhookEvent.updateMany({ where: { id: event.id, status: "PENDING" },
      data: { status, reasonCode, attemptId, processedAt: now() } });
    if (updated.count !== 1) deny("CONFLICT"); check(cfg);
    return { ok: true, processed: true };
  }
  async function processOnce(input, cfg, checkpoint) {
    const transact = operation => runSerializableTransaction(db, async tx => {
      checkpoint();
      const result = await operation(tx);
      checkpoint();
      return result;
    }, { maxAttempts: 1 });
    const parsed = z.object({ eventId: rewardIdSchema }).strict().safeParse(input); if (!parsed.success) deny("INVALID_REQUEST");
    const event = await db.rewardShopperStripeWebhookEvent.findFirst({ where: { id: parsed.data.eventId, accountId: cfg.accountId } });
    if (!event || !SHOPPER_STRIPE_MEMBERSHIP_EVENTS.has(event.eventType)) deny("INVALID_REQUEST");
    if (event.status !== "PENDING") return { ok: true, processed: true };
    const binding = event.customerId ? await db.rewardShopperStripeCustomerBinding.findUnique({
      where: { accountId_customerId: { accountId: cfg.accountId, customerId: event.customerId } } }) : null;
    if (!binding) return transact(tx => finish(tx, event, cfg, "UNMAPPED_CUSTOMER", null, "IGNORED"));
    const attempt = await db.rewardShopperStripeCheckoutAttempt.findFirst({ where: { bindingId: binding.id, status: "COMPLETE", subscriptionId: { not: null } } });
    // Invoice delivery may precede the Checkout receipt. Preserve PENDING and
    // request a retry, rather than losing the only initial payment event.
    const selectedPlan = planForIntent(attempt, binding, cfg);
    if (event.eventType.startsWith("customer.subscription.") && event.objectId !== attempt.subscriptionId) {
      return transact(tx => finish(tx, event, cfg, "UNMAPPED_SUBSCRIPTION", null, "IGNORED"));
    }
    const initial = await db.rewardShopperStripeMembership.findUnique({ where: { bindingId: binding.id } });
    checkpoint();
    // The immutable Checkout attempt selects the price and billing period on
    // every delivery, including renewals received long after the browser closed.
    if (!providerForPlan && selectedPlan.interval !== "month") deny("UNAVAILABLE");
    const source = providerForPlan ? providerForPlan(selectedPlan) : provider;
    const proof = await source.inspectSubscription({ subscriptionId: attempt.subscriptionId, customerId: binding.customerId });
    const evidence = () => { checkpoint(); const snapshot = readVerifiedShopperStripeMembership(proof, { config: selectedPlan,
      customerId: binding.customerId, subscriptionId: attempt.subscriptionId, clock });
      if (!snapshot) deny("UNAVAILABLE"); return snapshot; };
    evidence();
    return transact(async tx => {
      const start = now(); checkpoint();
      exact(await tx.$queryRaw`SELECT "id" FROM "RewardShopper" WHERE "id" = ${binding.shopperId} FOR UPDATE`, "id", binding.shopperId);
      exact(await tx.$queryRaw`SELECT "id" FROM "RewardShopperStripeCustomerBinding" WHERE "id" = ${binding.id} FOR UPDATE`, "id", binding.id);
      exact(await tx.$queryRaw`SELECT "id" FROM "RewardShopperStripeCheckoutAttempt" WHERE "id" = ${attempt.id} FOR UPDATE`, "id", attempt.id);
      await tx.$queryRaw`SELECT "id" FROM "RewardShopperMembership" WHERE "shopperId" = ${binding.shopperId} FOR UPDATE`;
      await tx.$queryRaw`SELECT "id" FROM "RewardShopperStripeMembership" WHERE "bindingId" = ${binding.id} FOR UPDATE`;
      exact(await tx.$queryRaw`SELECT "id" FROM "RewardShopperStripeWebhookEvent" WHERE "id" = ${event.id} FOR UPDATE`, "id", event.id);
      const currentEvent = await tx.rewardShopperStripeWebhookEvent.findUnique({ where: { id: event.id } });
      if (!currentEvent || currentEvent.accountId !== cfg.accountId || currentEvent.payloadDigest !== event.payloadDigest) deny("CONFLICT");
      if (currentEvent.status !== "PENDING") return { ok: true, processed: true };
      const savedBinding = await tx.rewardShopperStripeCustomerBinding.findUnique({ where: { id: binding.id } });
      if (!savedBinding || !same(savedBinding, binding)) deny("CONFLICT");
      const savedAttempt = await tx.rewardShopperStripeCheckoutAttempt.findUnique({ where: { id: attempt.id } });
      if (!same(planForIntent(savedAttempt, binding, cfg), selectedPlan) || savedAttempt.subscriptionId !== attempt.subscriptionId) deny("CONFLICT");
      const current = await tx.rewardShopperStripeMembership.findUnique({ where: { bindingId: binding.id } });
      if ((current?.id ?? null) !== (initial?.id ?? null) || (current?.version ?? null) !== (initial?.version ?? null)) throw new StateChanged();
      const member = await tx.rewardShopperMembership.findUnique({ where: { shopperId: binding.shopperId } });
      const shopper = await tx.rewardShopper.findUnique({ where: { id: binding.shopperId }, select: { id: true, status: true, authVersion: true } });
      if (!shopper || shopper.status !== "ACTIVE" || !await pilotPreviewShopperAllowed({ db: tx, env, shopperId: shopper.id })) deny("FORBIDDEN");
      let prepared = null;
      if (!current) {
        if (member || !await hasNoCommittedShopperMembership({ db, shopperId: shopper.id })) deny("FORBIDDEN");
        await tx.$queryRaw`SELECT "id" FROM "RewardShopperInvitation" WHERE "shopperId" = ${shopper.id} FOR SHARE`;
        await tx.$queryRaw`SELECT "shopperId" FROM "RewardShopperCredential" WHERE "shopperId" = ${shopper.id} FOR SHARE`;
        await tx.$queryRaw`SELECT "shopperId" FROM "RewardPilotShopperEnrollment" WHERE "shopperId" = ${shopper.id} FOR SHARE`;
        prepared = await readPreparedShopperCheckoutAdmission({ db: tx, env, shopperId: shopper.id, authVersion: shopper.authVersion, clock });
        if (!prepared || prepared.bindingId !== binding.id) deny("FORBIDDEN");
      } else if (current.shopperId !== shopper.id || current.bindingId !== binding.id || current.attemptId !== attempt.id ||
        current.accountId !== cfg.accountId || current.customerId !== binding.customerId || current.subscriptionId !== attempt.subscriptionId) deny("CONFLICT");
      const snapshot = evidence(), at = now();
      if (current && snapshot.observedAt < current.providerObservedAt) throw new StateChanged();
      const plan = planShopperStripeMembership({ current, membership: member, snapshot, now: at });
      if (!plan) return finish(tx, event, cfg, "NO_PAID_MEMBERSHIP", attempt.id);
      const membershipData = { startsAt: plan.startsAt, expiresAt: plan.expiresAt, status: plan.status, revokedAt: plan.revokedAt, updatedAt: at };
      const savedMember = member ? await tx.rewardShopperMembership.update({ where: { id: member.id },
        data: { ...membershipData, version: { increment: 1 } } }) : await tx.rewardShopperMembership.create({ data: {
          shopperId: shopper.id, source: SHOPPER_STRIPE_MEMBERSHIP_SOURCE, ...membershipData, version: 1, createdAt: at } });
      const terminal = plan.effect === "TERMINAL_IGNORED";
      const stateData = { status: plan.providerStatus, paidFrom: plan.paidFrom, paidThrough: plan.paidThrough,
        cancelAtPeriodEnd: terminal ? current.cancelAtPeriodEnd : snapshot.cancelAtPeriodEnd,
        cancelAt: terminal ? current.cancelAt : snapshot.cancelAt, canceledAt: terminal ? current.canceledAt : snapshot.canceledAt,
        endedAt: terminal ? current.endedAt : snapshot.endedAt, providerObservedAt: snapshot.observedAt, updatedAt: at };
      const state = current ? await tx.rewardShopperStripeMembership.update({ where: { id: current.id }, data: { ...stateData, version: { increment: 1 } } }) :
        await tx.rewardShopperStripeMembership.create({ data: { bindingId: binding.id, shopperId: shopper.id, attemptId: attempt.id,
          membershipId: savedMember.id, accountId: cfg.accountId, customerId: binding.customerId, subscriptionId: attempt.subscriptionId,
          ...stateData, version: 0, createdAt: at } });
      await tx.rewardShopperStripeMembershipEvent.create({ data: { stateId: state.id, webhookEventId: event.id,
        eventType: event.eventType, invoiceId: snapshot.paidInvoice?.id ?? null, snapshotDigest: snapshot.digest,
        effect: plan.effect, previousVersion: current?.version ?? -1, nextVersion: state.version, observedAt: snapshot.observedAt,
        accessStartsAt: savedMember.startsAt, accessExpiresAt: savedMember.expiresAt, createdAt: at } });
      const result = await finish(tx, event, cfg, "MEMBERSHIP_TEST_APPLIED", attempt.id);
      if (!await pilotPreviewShopperAllowed({ db: tx, env, shopperId: shopper.id })) deny("FORBIDDEN");
      evidence(); if (prepared && !readShopperCheckoutAdmissionPolicy(env).enabled) deny("FEATURE_DISABLED");
      const end = now(); if (end < start || end - start > 20_000) deny("UNAVAILABLE");
      return result;
    });
  }
  // The optional guard is a trusted caller's additional deadline/closure check,
  // not request JSON or payment authority. It is checked inside the transaction
  // as well, so an expired catch-up budget rolls back instead of committing late.
  return Object.freeze({ processWebhook: (input, assertActive = () => {}) => safe(async cfg => {
    if (typeof assertActive !== "function") deny("INVALID_REQUEST");
    const started = performance.now();
    const checkpoint = () => {
      check(cfg); assertActive();
      if (performance.now() - started >= 30_000) deny("UNAVAILABLE");
    };
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      checkpoint();
      try { return await processOnce(input, cfg, checkpoint); }
      catch (error) {
        // Only a state race or database serialization/uniqueness conflict is
        // retryable here. Identity, policy and payment-proof failures stay shut.
        if (attempt === 3 || !(error instanceof StateChanged || isRetryableTransactionError(error))) throw error;
      }
    }
  }) });
}
