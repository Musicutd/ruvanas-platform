import { createHash } from "node:crypto";
import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { rewardsDenied } from "./errors.mjs";
import { runSerializableTransaction, isRetryableTransactionError } from "../transaction-retry.mjs";
import { readShopperStripeBillingPolicy, stripeCustomerBindingInput,
  stripeCheckoutInput, stripeCheckoutStatusInput, STRIPE_CHECKOUT_ATTEMPT_MS } from "./shopper-stripe-billing-contracts.mjs";
import { readVerifiedShopperStripeWebhook } from "./shopper-stripe-webhook-verifier.mjs";
import { shopperCheckoutOnlyAccessSchema, readShopperCheckoutAdmissionPolicy } from "./shopper-checkout-admission.mjs";
import { readShopperStripeMembershipPolicy, SHOPPER_STRIPE_MEMBERSHIP_EVENTS } from "./shopper-stripe-membership-contracts.mjs";

import { shopperStripeCatalogConfig, stripePlans, stripePlanForAttempt } from "./shopper-stripe-plans.mjs";

const publicPlan = ({ interval, currency, unitAmountMinor }) => ({ currency, unitAmountMinor, interval, testMode: true });
// A change detector across requests, never authority to supply prices. Only
// the server's normalized configuration determines the amount sent to Stripe.
const catalogVersion = cfg => createHash("sha256").update(JSON.stringify(stripePlans(cfg))).digest("hex");
const shopperAccess = z.union([
  z.object({ ok: z.literal(true), shopperId: rewardIdSchema, sessionId: rewardIdSchema, membershipId: rewardIdSchema }).strict(),
  shopperCheckoutOnlyAccessSchema
]);
const operatorAccess = z.object({ ok: z.literal(true), userId: rewardIdSchema, sessionId: rewardIdSchema, role: z.literal("SUPER_ADMIN") }).strict();
const supported = new Set(["checkout.session.completed", "checkout.session.expired", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed"]);
const active = ["CREATING", "OPEN", "COMPLETE", "REVIEW_REQUIRED"];
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
class Denied extends Error { constructor(code) { super(code); this.code = code; } }
const deny = code => { throw new Denied(code); };
const projection = row => ({ id: row.id, status: row.status, paymentStatus: row.paymentStatus,
  expiresAt: row.expiresAt.toISOString(), membershipChanged: false });

/** Durable sandbox Checkout and webhook receipt processing. No membership,
 * payment-ledger, organisation, registration or encoder writes occur here.
 * Provider/config and authority loaders are trusted server dependencies, never
 * shopper JSON. Unknown outcomes reuse the saved request and Stripe key.
 */
export function createShopperStripeBillingService({ db, env = {}, loadShopper, loadOperator, provider, providerForPlan, config, membershipService,
  clock = () => new Date() } = {}) {
  const enabled = () => readShopperStripeBillingPolicy(env).enabled;
  const now = () => { const at = clock(); if (!(at instanceof Date) || !Number.isFinite(at.getTime())) deny("UNAVAILABLE"); return new Date(at); };
  const settings = () => { const p = shopperStripeCatalogConfig.safeParse(config); if (!p.success) deny("UNAVAILABLE"); return p.data; };
  function checkoutProvider(plan) {
    if (providerForPlan) return providerForPlan(Object.freeze(plan));
    if (plan.interval !== "month" || !provider) deny("UNAVAILABLE");
    return provider;
  }
  async function safe(operation) {
    if (!enabled()) return rewardsDenied("FEATURE_DISABLED");
    try {
      const cfg = settings(), result = await operation(cfg);
      if (!enabled()) deny("FEATURE_DISABLED");
      if (!equal(cfg, settings())) deny("CONFLICT");
      return result;
    }
    catch (e) { return rewardsDenied(e instanceof Denied ? e.code : isRetryableTransactionError(e) || ["P2003", "P2004"].includes(e?.code) ? "CONFLICT" : "UNAVAILABLE"); }
  }
  async function guard(client, kind, expected) {
    if (!enabled()) deny("FEATURE_DISABLED");
    const loader = kind === "operator" ? loadOperator : loadShopper;
    if (typeof loader !== "function") deny("UNAUTHENTICATED");
    const value = await loader(client), p = (kind === "operator" ? operatorAccess : shopperAccess).safeParse(value);
    if (!enabled()) deny("FEATURE_DISABLED");
    if (!p.success) deny(value?.ok === false && ["FORBIDDEN", "FEATURE_DISABLED", "UNAUTHENTICATED"].includes(value.code) ? value.code : "UNAUTHENTICATED");
    if (p.data.scope === "STRIPE_TEST_CHECKOUT" && !readShopperCheckoutAdmissionPolicy(env).enabled) deny("FEATURE_DISABLED");
    if (expected && !equal(expected, p.data)) deny("UNAUTHENTICATED");
    return p.data;
  }
  async function authenticatedTx(kind, access, operation) {
    return runSerializableTransaction(db, async tx => {
      const current = await guard(tx, kind, access), at = now();
      const value = await operation(tx, current, at);
      await guard(tx, kind, access);
      const end = now(); if (end < at || end - at > 20_000) deny("UNAVAILABLE");
      return value;
    });
  }
  async function lockBinding(tx, bindingId) {
    const rows = await tx.$queryRaw`SELECT "id" FROM "RewardShopperStripeCustomerBinding" WHERE "id" = ${bindingId} FOR UPDATE`;
    if (rows.length !== 1 || rows[0].id !== bindingId) deny("CONFLICT");
  }
  function validateBinding(binding, cfg, shopperId) {
    if (!binding || binding.accountId !== cfg.accountId || (shopperId && binding.shopperId !== shopperId)) deny("FORBIDDEN");
  }
  function validateIntent(row, cfg, binding, expectedPlan) {
    validateBinding(binding, cfg, row.shopperId);
    const plan = stripePlanForAttempt(cfg, row);
    if (row.bindingId !== binding.id || !plan || expectedPlan && plan.interval !== expectedPlan.interval) deny("CONFLICT");
    return plan;
  }
  function providerState(value, row, binding) {
    if (!value || !/^cs_test_[A-Za-z0-9]+$/.test(value.sessionId || "") || value.customerId !== binding.customerId ||
        !(value.expiresAt instanceof Date) || value.expiresAt.getTime() !== row.expiresAt.getTime() ||
        !["open", "complete", "expired"].includes(value.status) || !["paid", "unpaid", "no_payment_required"].includes(value.paymentStatus) ||
        (value.subscriptionId !== null && !/^sub_[A-Za-z0-9]+$/.test(value.subscriptionId || "")) ||
        (value.status === "complete" && !value.subscriptionId) ||
        (row.providerSessionId && row.providerSessionId !== value.sessionId) ||
        (row.subscriptionId && value.subscriptionId && row.subscriptionId !== value.subscriptionId)) deny("CONFLICT");
    return { providerSessionId: value.sessionId, subscriptionId: value.subscriptionId,
      status: value.status.toUpperCase(), paymentStatus: value.paymentStatus };
  }
  async function applyCurrentState(tx, row, binding, value) {
    const next = providerState(value, row, binding);
    // Delivery order and provider-read completion order are not authority to
    // undo a terminal state. These states never authorize payment or access.
    if (["REVIEW_REQUIRED", "EXPIRED", "CLOSED_NO_SESSION"].includes(row.status)) return row;
    if (row.status === "COMPLETE" && (next.status !== "COMPLETE" || row.paymentStatus === "paid" && next.paymentStatus !== "paid")) return row;
    if (Object.entries(next).every(([key, v]) => row[key] === v)) return row;
    return tx.rewardShopperStripeCheckoutAttempt.update({ where: { id: row.id },
      data: { ...next, version: { increment: 1 }, updatedAt: now() } });
  }
  async function catchUpCompletedCheckout(eventId, cfg) {
    const trigger = await db.rewardShopperStripeWebhookEvent.findFirst({ where: { id: eventId, accountId: cfg.accountId } });
    if (!trigger || trigger.status !== "PROCESSED" || trigger.reasonCode !== "CHECKOUT_STATE_ONLY" ||
      !["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(trigger.eventType) || !trigger.attemptId) return;
    const started = now(), wallStarted = performance.now();
    const check = (requireMembership = true) => {
      if (!enabled() || requireMembership && !readShopperStripeMembershipPolicy(env).enabled) deny("FEATURE_DISABLED");
      if (!equal(cfg, settings())) deny("CONFLICT");
      const current = now();
      if (current < started || current - started >= 30_000 || performance.now() - wallStarted >= 30_000) deny("UNAVAILABLE");
    };
    const attempt = await db.rewardShopperStripeCheckoutAttempt.findUnique({ where: { id: trigger.attemptId } });
    const binding = attempt ? await db.rewardShopperStripeCustomerBinding.findUnique({ where: { id: attempt.bindingId } }) : null;
    const scope = async (requireMembership = true) => {
      check(requireMembership);
      const saved = await db.rewardShopperStripeCheckoutAttempt.findUnique({ where: { id: attempt?.id || "" } });
      const currentBinding = binding ? await db.rewardShopperStripeCustomerBinding.findUnique({ where: { id: binding.id } }) : null;
      if (!saved || !currentBinding || !equal(currentBinding, binding)) deny("CONFLICT");
      validateIntent(saved, cfg, currentBinding);
      if (saved.status !== "COMPLETE" || !saved.subscriptionId || saved.subscriptionId !== attempt.subscriptionId ||
        saved.providerSessionId !== trigger.objectId ||
        currentBinding.customerId !== trigger.customerId || saved.shopperId !== binding.shopperId ||
        !equal(saved.createdAt, attempt.createdAt)) deny("CONFLICT");
      return saved;
    };
    if (!attempt || !binding) deny("CONFLICT");
    // The signed delivery is a refresh hint; only the saved provider-verified
    // state can make catch-up eligible. A still-open/expired attempt grants none.
    if (attempt.status !== "COMPLETE") return;
    if (!attempt.subscriptionId) deny("CONFLICT");
    await scope(false);
    const pendingWhere = { accountId: cfg.accountId, customerId: binding.customerId, status: "PENDING",
      receivedAt: { gte: attempt.createdAt }, OR: [
        { eventType: { in: [...SHOPPER_STRIPE_MEMBERSHIP_EVENTS].filter(type => type.startsWith("invoice.")) } },
        { eventType: { in: [...SHOPPER_STRIPE_MEMBERSHIP_EVENTS].filter(type => type.startsWith("customer.subscription.")) }, objectId: attempt.subscriptionId }
      ] };
    const pending = await db.rewardShopperStripeWebhookEvent.findMany({ where: pendingWhere,
      orderBy: [{ receivedAt: "asc" }, { id: "asc" }], take: 3, select: { id: true } });
    // Payment-only/manual Checkout still succeeds with no lifecycle backlog.
    // A known pending sibling prevents acknowledgement while the lifecycle gate
    // is off, preserving Checkout redelivery as a bounded recovery opportunity.
    if (pending.length === 0) return;
    check();
    for (const candidate of pending) {
      await scope();
      if (typeof membershipService?.processWebhook !== "function") deny("UNAVAILABLE");
      // An invoice receipt is a signed same-customer wake-up, not payment or
      // subscription authority. The lifecycle service independently retrieves
      // this exact saved subscription and current paid invoice, and its audit
      // records that verified invoice ID; it never trusts the event invoice ID.
      const result = await membershipService.processWebhook({ eventId: candidate.id }, check);
      check();
      if (!result?.ok || result.processed !== true) deny("UNAVAILABLE");
      const receipt = await db.rewardShopperStripeWebhookEvent.findUnique({ where: { id: candidate.id } });
      if (!receipt || receipt.status !== "PROCESSED" || receipt.attemptId !== attempt.id ||
        receipt.accountId !== cfg.accountId || receipt.customerId !== binding.customerId) deny("CONFLICT");
    }
    await scope();
    // The completed Checkout receipt remains durable. Redelivery of that same
    // receipt resumes the bounded backlog; unresolved siblings are never acked.
    if (await db.rewardShopperStripeWebhookEvent.findFirst({ where: pendingWhere, select: { id: true } })) deny("CONFLICT");
  }
  const service = {
    bindCustomer: input => safe(async cfg => {
      const parsed = stripeCustomerBindingInput.safeParse(input); if (!parsed.success) deny("INVALID_REQUEST");
      const access = await guard(db, "operator");
      const saved = await db.rewardShopperStripeCustomerBinding.findUnique({ where: { shopperId: parsed.data.shopperId } });
      if (saved && (saved.accountId !== cfg.accountId || saved.customerId !== parsed.data.customerId)) deny("CONFLICT");
      if (!saved) for (const plan of stripePlans(cfg)) {
        await checkoutProvider(plan).preflightCustomer({ customerId: parsed.data.customerId });
      }
      return authenticatedTx("operator", access, async (tx, actor, at) => {
        const rows = await tx.$queryRaw`SELECT "id" FROM "RewardShopper" WHERE "id" = ${parsed.data.shopperId} FOR SHARE`;
        if (rows.length !== 1) deny("FORBIDDEN");
        const existing = await tx.rewardShopperStripeCustomerBinding.findUnique({ where: { shopperId: parsed.data.shopperId } });
        if (existing) {
          if (existing.accountId !== cfg.accountId || existing.customerId !== parsed.data.customerId) deny("CONFLICT");
          return { ok: true, bindingId: existing.id, replayed: true };
        }
        const row = await tx.rewardShopperStripeCustomerBinding.create({ data: { ...parsed.data,
          accountId: cfg.accountId, createdByUserId: actor.userId, createdAt: at } });
        return { ok: true, bindingId: row.id, replayed: false };
      });
    }),
    createCheckout: input => safe(async cfg => {
      const parsed = stripeCheckoutInput.safeParse(input); if (!parsed.success) deny("INVALID_REQUEST");
      if (parsed.data.catalogVersion && (!cfg.yearly || parsed.data.catalogVersion !== catalogVersion(cfg))) deny("CONFLICT");
      const interval = parsed.data.interval ?? (cfg.yearly ? null : "month");
      const plan = stripePlans(cfg).find(p => p.interval === interval);
      if (!plan) deny("INVALID_REQUEST");
      const access = await guard(db, "shopper");
      const binding = await db.rewardShopperStripeCustomerBinding.findUnique({ where: { shopperId: access.shopperId } });
      validateBinding(binding, cfg, access.shopperId);
      let existing = await db.rewardShopperStripeCheckoutAttempt.findUnique({ where: { bindingId_requestKey: { bindingId: binding.id, requestKey: parsed.data.requestKey } } });
      if (existing) validateIntent(existing, cfg, binding, plan);
      else {
        // A different tab may already have started a different interval.
        // Recheck under the binding lock before recording any new attempt.
        const pending = await db.rewardShopperStripeCheckoutAttempt.findFirst({ where: { bindingId: binding.id, status: { in: active } } });
        if (pending && pending.requestKey !== parsed.data.requestKey) deny("CONFLICT");
        if (pending) validateIntent(pending, cfg, binding, plan);
        else await checkoutProvider(plan).preflightCustomer({ customerId: binding.customerId });
      }
      if (!equal(cfg, settings())) deny("CONFLICT");
      const attempt = await authenticatedTx("shopper", access, async (tx, actor, at) => {
        await lockBinding(tx, binding.id);
        existing = await tx.rewardShopperStripeCheckoutAttempt.findUnique({ where: { bindingId_requestKey: { bindingId: binding.id, requestKey: parsed.data.requestKey } } });
        if (existing) { validateIntent(existing, cfg, binding, plan); return existing; }
        if (await tx.rewardShopperStripeCheckoutAttempt.findFirst({ where: { bindingId: binding.id, status: { in: active } } })) deny("CONFLICT");
        return tx.rewardShopperStripeCheckoutAttempt.create({ data: { bindingId: binding.id, shopperId: actor.shopperId,
          requestKey: parsed.data.requestKey, priceId: plan.priceId, productId: plan.productId, currency: plan.currency,
          unitAmountMinor: plan.unitAmountMinor, createdAt: at, updatedAt: at,
          expiresAt: new Date(Math.floor((at.getTime() + STRIPE_CHECKOUT_ATTEMPT_MS) / 1000) * 1000),
          status: "CREATING", version: 0 } });
      });
      if (["COMPLETE", "EXPIRED", "REVIEW_REQUIRED", "CLOSED_NO_SESSION"].includes(attempt.status)) return { ok: true, attempt: projection(attempt) };
      if (attempt.status === "CREATING" && attempt.expiresAt <= now()) {
        // The provider may have accepted an earlier request whose reply was lost.
        // Do not recycle its idempotency key or create another subscription.
        return authenticatedTx("shopper", access, async tx => {
          await lockBinding(tx, binding.id);
          const current = await tx.rewardShopperStripeCheckoutAttempt.findUnique({ where: { id: attempt.id } });
          const row = current.status === "CREATING" ? await tx.rewardShopperStripeCheckoutAttempt.update({ where: { id: current.id },
            data: { status: "REVIEW_REQUIRED", version: { increment: 1 }, updatedAt: now() } }) : current;
          return { ok: true, attempt: projection(row) };
        });
      }
      await guard(db, "shopper", access);
      if (!equal(cfg, settings())) deny("CONFLICT");
      const selected = checkoutProvider(validateIntent(attempt, cfg, binding, plan));
      const value = attempt.providerSessionId ? await selected.retrieveSession({ sessionId: attempt.providerSessionId,
        customerId: binding.customerId, attemptId: attempt.id }) : await selected.createSession({ attemptId: attempt.id,
        customerId: binding.customerId, idempotencyKey: `ruvanas-checkout:v1:${attempt.id}`, expiresAt: attempt.expiresAt });
      return authenticatedTx("shopper", access, async tx => {
        await lockBinding(tx, binding.id);
        const current = await tx.rewardShopperStripeCheckoutAttempt.findUnique({ where: { id: attempt.id } });
        validateIntent(current, cfg, binding, plan);
        const row = await applyCurrentState(tx, current, binding, value);
        const reply = { ok: true, attempt: projection(row) };
        if (row.status === "OPEN" && row.expiresAt > now() && value.status === "open") {
          let url; try { url = new URL(value.url); } catch { deny("UNAVAILABLE"); }
          if (url.protocol !== "https:" || url.hostname !== "checkout.stripe.com" || url.port || url.username || url.password) deny("UNAVAILABLE");
          reply.checkoutUrl = url.href;
        }
        return reply;
      });
    }),
    checkoutOverview: input => safe(async cfg => {
      if (input !== undefined && !z.object({}).strict().safeParse(input).success) deny("INVALID_REQUEST");
      const access = await guard(db, "shopper");
      return authenticatedTx("shopper", access, async (tx, actor) => {
        const binding = await tx.rewardShopperStripeCustomerBinding.findUnique({ where: { shopperId: actor.shopperId } });
        // An unprepared shopper gets no customer, price or cross-account hint.
        if (!binding || binding.accountId !== cfg.accountId || binding.shopperId !== actor.shopperId) deny("UNAVAILABLE");
        const where = { bindingId: binding.id, shopperId: actor.shopperId };
        const pending = await tx.rewardShopperStripeCheckoutAttempt.findFirst({ where: { ...where, status: { in: active } } });
        const latest = pending || await tx.rewardShopperStripeCheckoutAttempt.findFirst({ where,
          orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
        // A retired price can appear in closed history. Never reuse that
        // attempt, or discard an open, complete or unresolved one.
        const retired = !pending && latest && latest.bindingId === binding.id && latest.shopperId === actor.shopperId &&
          ["EXPIRED", "CLOSED_NO_SESSION"].includes(latest.status) && !stripePlanForAttempt(cfg, latest);
        const row = retired ? null : latest;
        const plans = stripePlans(cfg);
        const selected = row ? validateIntent(row, cfg, binding) : plans[0];
        if (row && !stripeCheckoutInput.safeParse({ requestKey: row.requestKey }).success) deny("UNAVAILABLE");
        // This read does not contact Stripe, create an attempt, expire an
        // ambiguous outcome or infer payment from a browser return query.
        return { ok: true, plan: publicPlan(selected),
          ...(cfg.yearly ? { plans: plans.map(publicPlan), catalogVersion: catalogVersion(cfg) } : {}),
          attempt: row ? { ...projection(row), requestKey: row.requestKey } : null };
      });
    }),
    checkoutStatus: input => safe(async cfg => {
      const parsed = stripeCheckoutStatusInput.safeParse(input); if (!parsed.success) deny("INVALID_REQUEST");
      const access = await guard(db, "shopper");
      return authenticatedTx("shopper", access, async tx => {
        const row = await tx.rewardShopperStripeCheckoutAttempt.findFirst({ where: { id: parsed.data.attemptId, shopperId: access.shopperId } });
        if (!row) deny("FORBIDDEN");
        const binding = await tx.rewardShopperStripeCustomerBinding.findUnique({ where: { id: row.bindingId } });
        validateIntent(row, cfg, binding);
        return { ok: true, attempt: projection(row) };
      });
    }),
    ingestWebhook: proof => safe(async cfg => {
      const event = readVerifiedShopperStripeWebhook(proof); if (!event) deny("INVALID_REQUEST");
      return runSerializableTransaction(db, async tx => {
        if (!enabled() || !readVerifiedShopperStripeWebhook(proof)) deny("FEATURE_DISABLED");
        const previous = await tx.rewardShopperStripeWebhookEvent.findUnique({ where: { accountId_eventId: { accountId: cfg.accountId, eventId: event.id } } });
        if (previous) {
          if (previous.payloadDigest !== event.payloadDigest || previous.eventType !== event.type || previous.objectId !== event.objectId || previous.customerId !== event.customerId) deny("CONFLICT");
          return { ok: true, eventId: previous.id, replayed: true };
        }
        const row = await tx.rewardShopperStripeWebhookEvent.create({ data: { accountId: cfg.accountId, eventId: event.id,
          eventType: event.type, objectId: event.objectId, customerId: event.customerId, payloadDigest: event.payloadDigest,
          providerCreatedAt: event.created, receivedAt: now(), status: "PENDING" } });
        if (!enabled() || !readVerifiedShopperStripeWebhook(proof)) deny("FEATURE_DISABLED");
        return { ok: true, eventId: row.id, replayed: false };
      });
    }),
    processWebhook: input => safe(async cfg => {
      const parsed = z.object({ eventId: rewardIdSchema }).strict().safeParse(input); if (!parsed.success) deny("INVALID_REQUEST");
      const event = await db.rewardShopperStripeWebhookEvent.findFirst({ where: { id: parsed.data.eventId, accountId: cfg.accountId } });
      if (!event) deny("FORBIDDEN");
      if (event.status !== "PENDING") return { ok: true, processed: true };
      if (SHOPPER_STRIPE_MEMBERSHIP_EVENTS.has(event.eventType)) {
        // A temporary kill switch must not acknowledge and discard a known
        // cancellation or renewal. Keep its durable receipt pending for retry.
        if (!readShopperStripeMembershipPolicy(env).enabled) deny("FEATURE_DISABLED");
        if (typeof membershipService?.processWebhook !== "function") deny("UNAVAILABLE");
        return membershipService.processWebhook({ eventId: event.id });
      }
      const finish = async (tx, status, reasonCode, attemptId = null) => {
        if (!enabled()) deny("FEATURE_DISABLED");
        await tx.rewardShopperStripeWebhookEvent.updateMany({ where: { id: event.id, status: "PENDING" },
          data: { status, reasonCode, attemptId, processedAt: now() } });
        if (!enabled()) deny("FEATURE_DISABLED");
        return { ok: true, processed: true };
      };
      if (!supported.has(event.eventType)) return runSerializableTransaction(db, tx => finish(tx, "IGNORED", "UNSUPPORTED_EVENT"));
      const binding = event.customerId ? await db.rewardShopperStripeCustomerBinding.findUnique({ where: { accountId_customerId: { accountId: cfg.accountId, customerId: event.customerId } } }) : null;
      if (!binding) return runSerializableTransaction(db, tx => finish(tx, "IGNORED", "UNMAPPED_CUSTOMER"));
      const exactAttempt = await db.rewardShopperStripeCheckoutAttempt.findFirst({ where: { bindingId: binding.id, providerSessionId: event.objectId } });
      const attempt = exactAttempt || await db.rewardShopperStripeCheckoutAttempt.findFirst({ where: {
        bindingId: binding.id, providerSessionId: null, status: "CREATING" } });
      if (!attempt) return runSerializableTransaction(db, tx => finish(tx, "IGNORED", "UNMAPPED_SESSION"));
      const plan = validateIntent(attempt, cfg, binding);
      // Fetch current provider state, never apply arrival timestamps or trust
      // payment_status from the delivery snapshot. This also handles delivery
      // before the create-session response was saved.
      const value = await checkoutProvider(plan).retrieveSession({ sessionId: event.objectId, customerId: binding.customerId, attemptId: attempt.id });
      return runSerializableTransaction(db, async tx => {
        if (!enabled()) deny("FEATURE_DISABLED");
        await lockBinding(tx, binding.id);
        const currentEvent = await tx.rewardShopperStripeWebhookEvent.findUnique({ where: { id: event.id } });
        if (currentEvent.status !== "PENDING") return { ok: true, processed: true };
        const current = await tx.rewardShopperStripeCheckoutAttempt.findUnique({ where: { id: attempt.id } });
        validateIntent(current, cfg, binding, plan);
        await applyCurrentState(tx, current, binding, value);
        return finish(tx, "PROCESSED", "CHECKOUT_STATE_ONLY", current.id);
      });
    })
  };
  return Object.freeze({ ...service, processWebhook: input => safe(async cfg => {
    const result = await service.processWebhook(input);
    if (!result?.ok || result.processed !== true) return result;
    await catchUpCompletedCheckout(input.eventId, cfg);
    return result;
  }) });
}
