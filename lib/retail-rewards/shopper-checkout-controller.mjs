import { parseShopperStripeCheckoutUrl } from "./shopper-stripe-checkout-url.mjs";

// Browser-only Checkout state. No credentials, amounts, customer IDs or return
// URLs are supplied by the shopper. Recovery comes from the authenticated
// overview, never localStorage or the browser's return query.
const OVERVIEW = "/api/rewards/billing/stripe/overview";
const CHECKOUT = "/api/rewards/billing/stripe/checkout";
const statuses = new Set(["CREATING", "OPEN", "COMPLETE", "EXPIRED", "REVIEW_REQUIRED", "CLOSED_NO_SESSION"]);
const payments = new Set([null, "paid", "unpaid", "no_payment_required"]);
const denied = new Set(["UNAUTHENTICATED", "FORBIDDEN", "NOT_ENTITLED", "FEATURE_DISABLED"]);
const id = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,190}$/.test(value);
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const exact = (value, keys) => value !== null && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const copy = value => JSON.parse(JSON.stringify(value));
function parseAttempt(value, includeKey) {
  const keys = ["id", "status", "paymentStatus", "expiresAt", "membershipChanged", ...(includeKey ? ["requestKey"] : [])];
  if (!exact(value, keys) || !id(value.id) || !statuses.has(value.status) || !payments.has(value.paymentStatus) ||
      value.membershipChanged !== false || typeof value.expiresAt !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.expiresAt) ||
      !Number.isFinite(Date.parse(value.expiresAt)) || new Date(value.expiresAt).toISOString() !== value.expiresAt || (includeKey && !uuid(value.requestKey))) return null;
  return copy(value);
}
const planFields = ["currency", "unitAmountMinor", "interval", "testMode"];
const validPlan = plan => exact(plan, planFields) && ["EUR", "USD", "GBP"].includes(plan.currency) &&
  ["month", "year"].includes(plan.interval) && plan.testMode === true && Number.isSafeInteger(plan.unitAmountMinor) &&
  plan.unitAmountMinor > 0 && plan.unitAmountMinor <= 100_000_000;
const samePlan = (plan, other) => planFields.every(key => plan[key] === other?.[key]);
const findPlan = (overview, interval) => (overview.plans || [overview.plan]).find(plan => plan.interval === interval);
const fresh = overview => !overview.attempt || ["EXPIRED", "CLOSED_NO_SESSION"].includes(overview.attempt.status);
export function parseShopperCheckoutOverview(value) {
  const dual = Object.hasOwn(value || {}, "plans");
  if (!exact(value, ["ok", "plan", "attempt", ...(dual ? ["plans", "catalogVersion"] : [])]) || value.ok !== true || !validPlan(value.plan)) return null;
  if (dual) {
    const plans = value.plans;
    if (typeof value.catalogVersion !== "string" || !/^[0-9a-f]{64}$/.test(value.catalogVersion) ||
        !Array.isArray(plans) || plans.length !== 2 || !validPlan(plans[0]) || !validPlan(plans[1]) ||
        plans[0].interval !== "month" || plans[1].interval !== "year" || plans.some(plan => plan.currency !== "EUR") ||
        !samePlan(value.plan, findPlan(value, value.plan.interval)) || (!value.attempt && value.plan.interval !== "month")) return null;
  } else if (value.plan.interval !== "month") return null;
  const attempt = value.attempt === null ? null : parseAttempt(value.attempt, true);
  if (value.attempt !== null && !attempt) return null;
  return { ok: true, plan: copy(value.plan), attempt, ...(dual ? { plans: copy(value.plans), catalogVersion: value.catalogVersion } : {}) };
}
function checkoutReply(value, now) {
  if (!exact(value, Object.hasOwn(value || {}, "checkoutUrl") ? ["ok", "attempt", "checkoutUrl"] : ["ok", "attempt"]) || value.ok !== true) return null;
  const attempt = parseAttempt(value.attempt, false); if (!attempt) return null;
  if (value.checkoutUrl === undefined) return { attempt, url: null };
  const url = parseShopperStripeCheckoutUrl(value.checkoutUrl);
  if (url === null || attempt.status !== "OPEN" || Date.parse(attempt.expiresAt) <= now) return null;
  return { attempt, url };
}
class Problem extends Error { constructor(code) { super(code); this.code = code; } }
const fail = code => { throw new Problem(code); };
async function responseJson(response) {
  if (response?.status === 401 || response?.status === 403) fail("ACCESS_UNAVAILABLE");
  if (response?.status === 429) fail("RATE_LIMITED");
  if (response?.redirected || !response?.headers?.get("content-type")?.toLowerCase().includes("application/json")) fail("UNAVAILABLE");
  const reader = response.body?.getReader(); if (!reader) fail("UNAVAILABLE");
  const chunks = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > 16 * 1024) { void reader.cancel().catch(() => {}); fail("UNAVAILABLE"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let result; try { result = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { fail("UNAVAILABLE"); }
  if (result?.ok === false && denied.has(result.code)) fail("ACCESS_UNAVAILABLE");
  if (response.status === 409 || result?.code === "CONFLICT") fail("CONFLICT");
  if (!response.ok || result?.ok !== true) fail("UNAVAILABLE");
  return result;
}

export function createShopperCheckoutController({ initialData, fetchImpl = (...args) => fetch(...args),
  makeRequestKey = () => crypto.randomUUID(), navigate = url => window.location.assign(url),
  onChange = () => {}, clock = () => Date.now(), timeoutMs = 15000 } = {}) {
  let overview = parseShopperCheckoutOverview(initialData), disposed = false, accessLost = false, generation = 0, pending = null;
  // Keep the key and its chosen price together until a possibly lost POST is resolved.
  let uncertain = null, requireChoice = false;
  const display = (value, selectedPlan = value?.plan || null) => ({
    overview: value, selectedPlan, canChoosePlan: Boolean(value?.plans && fresh(value) && !uncertain)
  });
  let state = { ...display(overview), busy: false, action: "idle", error: overview ? null : "UNAVAILABLE" };
  const snapshot = () => copy(state);
  const emit = patch => { if (!disposed) { state = { ...state, ...patch }; onChange(snapshot()); } };
  const timeout = Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 15000 ? timeoutMs : 15000;
  function cancel() { generation++; pending?.abort(); pending = null; }
  async function run(action, operation) {
    if (disposed || accessLost) return false;
    cancel(); const epoch = generation, controller = new AbortController(); pending = controller;
    let timedOut = false;
    const priorUncertain = uncertain;
    const current = () => !disposed && !accessLost && !timedOut && generation === epoch;
    emit({ busy: true, action, error: null });
    let timer;
    try {
      const request = async (path, body) => {
        const response = await fetchImpl(path, { method: body === undefined ? "GET" : "POST", credentials: "same-origin",
          cache: "no-store", redirect: "error", signal: controller.signal,
          headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        if (!current()) return null;
        // A rejected new POST did not accept our choice. A rate limit on a
        // retry still leaves the earlier lost reply unresolved.
        if (body && (response?.status === 409 || (!priorUncertain && [400, 429].includes(response?.status)))) {
          uncertain = null;
          requireChoice = true;
        }
        const result = await responseJson(response); return current() ? result : null;
      };
      const limit = new Promise((_, reject) => { timer = setTimeout(() => { timedOut = true; controller.abort(); reject(new Problem("UNAVAILABLE")); }, timeout); });
      await Promise.race([operation({ request, current }), limit]);
      return current();
    } catch (error) {
      if (!disposed && !accessLost && generation === epoch) {
        const code = error instanceof Problem ? error.code : "UNAVAILABLE";
        if (code === "ACCESS_UNAVAILABLE") { accessLost = true; uncertain = null; }
        // A failed read clears the displayed choice. Do not silently select
        // monthly when the shopper next recovers a two-price overview.
        if (state.canChoosePlan && !uncertain) requireChoice = true;
        overview = null; emit({ ...display(null), busy: false, action: "idle", error: code });
      }
      return false;
    } finally {
      clearTimeout(timer);
      if (!disposed && generation === epoch) { pending = null; if (state.action !== "redirect") emit({ busy: false, action: "idle" }); }
    }
  }
  async function read(request, current) {
    const result = await request(OVERVIEW); if (!current()) return null;
    const value = parseShopperCheckoutOverview(result); if (!value) fail("UNAVAILABLE");
    return value;
  }
  function show(value) {
    const previous = uncertain || overview, choice = uncertain?.plan || state.selectedPlan;
    const available = fresh(value), selected = available ? findPlan(value, choice?.interval) : value.plan;
    const revised = (previous && previous.catalogVersion !== value.catalogVersion) || (choice && !samePlan(choice, selected));
    // A saved attempt always wins. Never retry a lost POST against revised
    // terms. A fresh choice gets a new key and another preflight read.
    if (uncertain && (!available || value.attempt?.requestKey === uncertain.requestKey || revised)) uncertain = null;
    requireChoice = Boolean(available && value.plans && (requireChoice || revised));
    overview = value;
    emit(display(value, requireChoice ? null : selected || value.plan));
  }
  return Object.freeze({ snapshot,
    selectInterval: interval => {
      if (disposed || accessLost || state.busy || state.error || !state.canChoosePlan) return false;
      const selectedPlan = findPlan(overview, interval);
      if (!selectedPlan) return false;
      requireChoice = false;
      emit({ selectedPlan });
      return true;
    },
    refresh: () => run("refresh", async ({ request, current }) => {
      const value = await read(request, current); if (!current()) return;
      show(value);
    }),
    continueCheckout: async () => {
      if (disposed || accessLost || state.busy || state.error || !overview || !state.selectedPlan || ["COMPLETE", "REVIEW_REQUIRED"].includes(overview.attempt?.status)) return false;
      const displayed = overview, selected = state.selectedPlan;
      return run("checkout", async ({ request, current }) => {
        // A click first checks the current saved state and price. A changed
        // plan/attempt is shown for review before another explicit click.
        const latest = await read(request, current); if (!current()) return;
        show(latest);
        if (displayed.catalogVersion !== latest.catalogVersion || !samePlan(selected, state.selectedPlan) || !samePlan(displayed.plan, latest.plan) ||
            displayed.attempt?.id !== latest.attempt?.id || displayed.attempt?.requestKey !== latest.attempt?.requestKey ||
            ["EXPIRED", "CLOSED_NO_SESSION"].includes(latest.attempt?.status) && latest.attempt?.status !== displayed.attempt?.status) { emit({ error: "CONFLICT" }); return; }
        if (["COMPLETE", "REVIEW_REQUIRED"].includes(latest.attempt?.status)) return;
        const retry = latest.attempt && ["CREATING", "OPEN"].includes(latest.attempt.status);
        const key = retry ? latest.attempt.requestKey : uncertain?.requestKey ?? makeRequestKey();
        if (!uuid(key) || !retry && key === latest.attempt?.requestKey) fail("UNAVAILABLE");
        uncertain = { requestKey: key, plan: selected, catalogVersion: latest.catalogVersion };
        const body = { requestKey: key, ...(latest.plans ? { interval: selected.interval, catalogVersion: latest.catalogVersion } : {}) };
        const raw = await request(CHECKOUT, body); if (!current()) return;
        const now = clock(); if (!Number.isFinite(now)) fail("UNAVAILABLE");
        const result = checkoutReply(raw, now); if (!result || (retry && result.attempt.id !== latest.attempt.id)) fail("UNAVAILABLE");
        show({ ...latest, plan: selected, attempt: { ...result.attempt, requestKey: key } });
        if (result.url && current()) { emit({ busy: true, action: "redirect" }); navigate(result.url); }
      });
    },
    dispose() { disposed = true; cancel(); overview = null; uncertain = null; state = { ...display(null), busy: false, action: "idle", error: null }; }
  });
}
