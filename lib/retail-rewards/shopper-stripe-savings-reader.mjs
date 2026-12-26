import { shopperMembershipAuthorityKey } from "./shopper-membership-access.mjs";
import { readShopperStripeCatalog, stripePlanForAttempt } from "./shopper-stripe-plans.mjs";
import { createShopperStripeTestReadClient } from "./shopper-stripe-test-adapter.mjs";
import { readShopperStripeHistoryTestPolicy, readStripeTestStatement } from "./shopper-stripe-history-adapter.mjs";

// Only membership decisions that advanced the paid period identify bills.
// Retry deliveries, status changes and scheduled cancellations add no fees.
const select = {
  id: true, membershipId: true, shopperId: true, accountId: true, customerId: true, subscriptionId: true,
  bindingId: true, attemptId: true, status: true, paidFrom: true, paidThrough: true, endedAt: true, version: true,
  binding: { select: { id: true, shopperId: true, accountId: true, customerId: true } },
  attempt: { select: { id: true, shopperId: true, bindingId: true, subscriptionId: true, status: true,
    providerSessionId: true, productId: true, currency: true, priceId: true, unitAmountMinor: true } },
  events: { where: { effect: { in: ["ACTIVATED", "RENEWED"] } }, orderBy: { nextVersion: "asc" }, take: 101,
    select: { invoiceId: true, effect: true, nextVersion: true } }
};

function matchesScope(state, access, catalog, at) {
  if (!state || state.membershipId !== access.membershipId || state.shopperId !== access.shopperId ||
    state.accountId !== catalog.accountId || state.endedAt !== null || !["active", "past_due"].includes(state.status) ||
    !(state.paidFrom.getTime() <= at && at < state.paidThrough.getTime())) return false;
  const { binding, attempt, events } = state;
  return binding.id === state.bindingId && binding.shopperId === state.shopperId && binding.accountId === state.accountId &&
    binding.customerId === state.customerId && attempt.id === state.attemptId && attempt.shopperId === state.shopperId &&
    attempt.bindingId === binding.id && attempt.subscriptionId === state.subscriptionId && attempt.status === "COMPLETE" &&
    /^cs_test_[A-Za-z0-9]+$/.test(attempt.providerSessionId) && events.length > 0 && events.length <= 100 &&
    new Set(events.map(event => event.invoiceId)).size === events.length &&
    events.every((event, index) => event.invoiceId && event.nextVersion <= state.version &&
      (index === 0 ? event.effect === "ACTIVATED" && event.nextVersion === 0 :
        event.effect === "RENEWED" && event.nextVersion > events[index - 1].nextVersion));
}

const none = value => value == null || (Array.isArray(value) && value.length === 0);
function matchesPrice(price, plan) {
  return price?.object === "price" && price.livemode === false && price.id === plan.priceId &&
    price.product === plan.productId && price.unit_amount === plan.unitAmountMinor && price.currency === plan.currency.toLowerCase() &&
    price.type === "recurring" && price.billing_scheme === "per_unit" && price.recurring?.interval === plan.interval &&
    price.recurring.interval_count === 1 && price.recurring.usage_type === "licensed" && price.recurring.trial_period_days == null &&
    price.custom_unit_amount == null && price.transform_quantity == null && price.tiers_mode == null &&
    ["unspecified", "exclusive"].includes(price.tax_behavior) &&
    (price.unit_amount_decimal == null || price.unit_amount_decimal === String(plan.unitAmountMinor));
}

// Require the same single subscription and each applied invoice on both
// enumerations. Extra unpaid, unrelated or missing bills invalidate the view.
function matchesStatement(state, plan, { customer, subscription, price, invoices }) {
  const { events, subscriptionId } = state;
  if (customer.test_clock != null || (customer.currency != null && customer.currency !== plan.currency.toLowerCase()) ||
    !none(customer.discount) || !none(customer.discounts) ||
    subscription.test_clock != null || subscription.ended_at != null || subscription.currency !== plan.currency.toLowerCase() ||
    subscription.automatic_tax?.enabled !== false || !none(subscription.discounts) || !none(subscription.default_tax_rates) ||
    subscription.pending_update != null || subscription.schedule != null || subscription.pause_collection != null ||
    subscription.trial_start != null || subscription.trial_end != null ||
    subscription.customer !== state.customerId || subscription.status !== state.status ||
    subscription.collection_method !== "charge_automatically" || subscription.latest_invoice !== events.at(-1).invoiceId ||
    subscription.items?.object !== "list" || subscription.items.has_more !== false ||
    (subscription.items.total_count !== undefined && subscription.items.total_count !== 1) ||
    subscription.items.data?.length !== 1 || !matchesPrice(price, plan) || invoices.length !== events.length) return false;
  const item = subscription.items.data[0];
  if (item.object !== "subscription_item" || !/^si_[A-Za-z0-9]+$/.test(item.id) || item.subscription !== subscriptionId ||
    !none(item.tax_rates) || !none(item.discounts) || item.current_trial != null ||
    item.quantity !== 1 || !matchesPrice(item.price, plan)) return false;
  const byId = new Map(invoices.map(invoice => [invoice.id, invoice]));
  let start, end = state.paidFrom.getTime() / 1000;
  for (const [index, event] of events.entries()) {
    const invoice = byId.get(event.invoiceId);
    if (!invoice || invoice.test_clock != null || invoice.billing_reason !== (index ? "subscription_cycle" : "subscription_create") ||
      invoice.subtotal !== plan.unitAmountMinor || invoice.paid_out_of_band === true || !none(invoice.discounts) ||
      invoice.automatic_tax?.enabled !== false) return false;
    if (invoice.lines?.total_count !== undefined && invoice.lines.total_count !== 1) return false;
    const line = invoice.lines?.data?.[0], period = line?.period;
    if (line?.parent?.subscription_item_details?.subscription_item !== item.id ||
      line.parent.subscription_item_details.subscription !== subscriptionId ||
      !none(line.discounts) || !none(line.discount_amounts) || !none(line.pretax_credit_amounts) || !none(line.taxes) ||
      !Number.isSafeInteger(period?.start) ||
      !Number.isSafeInteger(period.end) || period.start !== end || period.end <= period.start) return false;
    ({ start, end } = period);
    const days = (end - start) / 86400;
    if (plan.interval === "year" ? ![365, 366].includes(days) : days > 35) return false;
  }
  return end * 1000 === state.paidThrough.getTime() && item.current_period_start === start && item.current_period_end === end;
}

/** Internal, read-only test statement. All identifiers come from the
 * authenticated membership. Neither the browser nor merchant supplies them.
 * The caller must reauthorize the shopper before releasing the result. */
export function createShopperStripeSavingsReader({ db, env = {}, clock = () => new Date(), readClient, allowRead } = {}) {
  return async function readStripeHistory({ access, through }) {
    try {
      if (!readShopperStripeHistoryTestPolicy(env).enabled) return null;
      const authority = shopperMembershipAuthorityKey(env, "STRIPE_TEST");
      if (!authority) return null;
      const catalog = readShopperStripeCatalog(env), key = env.RUVANAS_REWARDS_STRIPE_TEST_SECRET_KEY;
      const at = Date.parse(through), signal = AbortSignal.timeout(12000);
      const current = () => !signal.aborted && clock().getTime() - at <= 12000 &&
        readShopperStripeHistoryTestPolicy(env).enabled && env.RUVANAS_REWARDS_STRIPE_TEST_SECRET_KEY === key &&
        shopperMembershipAuthorityKey(env, "STRIPE_TEST") === authority;
      const readState = () => db.rewardShopperStripeMembership.findUnique({ where: { membershipId: access.membershipId }, select });
      const state = await readState();
      if (!matchesScope(state, access, catalog, at) || !current()) return null;
      const saved = JSON.stringify(state), plan = stripePlanForAttempt(catalog, state.attempt);
      if (!plan || (allowRead && !(await allowRead(access))) || !current()) return null;
      const result = await readStripeTestStatement({
        env, clock, current, readClient: readClient ?? createShopperStripeTestReadClient({ secretKey: key, signal }),
        validate: resources => matchesStatement(state, plan, resources),
        input: { through, binding: { shopperId: access.shopperId, stripeAccountId: plan.accountId,
          customerId: state.customerId, subscriptionId: state.subscriptionId, priceId: plan.priceId,
          // A pre-created customer can predate its local binding. Enumerate without a date filter.
          productId: plan.productId, historyStartsAt: new Date(0).toISOString() } }
      });
      if (!result.ok || !current() || JSON.stringify(await readState()) !== saved || !current()) return null;
      const history = { currency: plan.currency, interval: plan.interval, entries: result.entries };
      return () => current() ? history : null;
    } catch { return null; }
  };
}
