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
export function parseShopperCheckoutOverview(value) {
  if (!exact(value, ["ok", "plan", "attempt"]) || value.ok !== true ||
      !exact(value.plan, ["currency", "unitAmountMinor", "interval", "testMode"]) ||
      !["EUR", "USD", "GBP"].includes(value.plan.currency) || value.plan.interval !== "month" || value.plan.testMode !== true ||
      !Number.isSafeInteger(value.plan.unitAmountMinor) || value.plan.unitAmountMinor < 1 || value.plan.unitAmountMinor > 100_000_000) return null;
  const attempt = value.attempt === null ? null : parseAttempt(value.attempt, true);
  if (value.attempt !== null && !attempt) return null;
  return { ok: true, plan: copy(value.plan), attempt };
}
function checkoutReply(value, now) {
  if (!exact(value, Object.hasOwn(value || {}, "checkoutUrl") ? ["ok", "attempt", "checkoutUrl"] : ["ok", "attempt"]) || value.ok !== true) return null;
  const attempt = parseAttempt(value.attempt, false); if (!attempt) return null;
  if (value.checkoutUrl === undefined) return { attempt, url: null };
  try {
    const url = new URL(value.checkoutUrl);
    if (typeof value.checkoutUrl !== "string" || value.checkoutUrl.length > 8192 || url.protocol !== "https:" ||
        url.hostname !== "checkout.stripe.com" || url.port || url.username || url.password || url.search ||
        !/^\/c\/pay\/cs_test_[A-Za-z0-9]+$/.test(url.pathname) || attempt.status !== "OPEN" || Date.parse(attempt.expiresAt) <= now) return null;
    return { attempt, url: url.href };
  } catch { return null; }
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
  let overview = parseShopperCheckoutOverview(initialData), disposed = false, accessLost = false, generation = 0, pending = null, requestKey = null;
  let state = { overview, busy: false, action: "idle", error: overview ? null : "UNAVAILABLE" };
  const snapshot = () => copy(state);
  const emit = patch => { if (!disposed) { state = { ...state, ...patch }; onChange(snapshot()); } };
  const timeout = Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 15000 ? timeoutMs : 15000;
  function cancel() { generation++; pending?.abort(); pending = null; }
  async function run(action, operation) {
    if (disposed || accessLost) return false;
    cancel(); const epoch = generation, controller = new AbortController(); pending = controller;
    let timedOut = false;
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
        const result = await responseJson(response); return current() ? result : null;
      };
      const limit = new Promise((_, reject) => { timer = setTimeout(() => { timedOut = true; controller.abort(); reject(new Problem("UNAVAILABLE")); }, timeout); });
      await Promise.race([operation({ request, current }), limit]);
      return current();
    } catch (error) {
      if (!disposed && !accessLost && generation === epoch) {
        const code = error instanceof Problem ? error.code : "UNAVAILABLE";
        if (code === "ACCESS_UNAVAILABLE") accessLost = true;
        overview = null; emit({ overview: null, busy: false, action: "idle", error: code });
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
  return Object.freeze({ snapshot,
    refresh: () => run("refresh", async ({ request, current }) => {
      const value = await read(request, current); if (!current()) return;
      overview = value; emit({ overview });
    }),
    continueCheckout: async () => {
      if (disposed || accessLost || state.busy || !overview || ["COMPLETE", "REVIEW_REQUIRED"].includes(overview.attempt?.status)) return false;
      const displayed = overview;
      return run("checkout", async ({ request, current }) => {
        // A click first checks the current saved state and price. A changed
        // plan/attempt is shown for review before another explicit click.
        const latest = await read(request, current); if (!current()) return;
        overview = latest; emit({ overview });
        const samePlan = ["currency", "unitAmountMinor", "interval", "testMode"].every(key => displayed.plan[key] === latest.plan[key]);
        if (!samePlan || displayed.attempt?.id !== latest.attempt?.id ||
            ["EXPIRED", "CLOSED_NO_SESSION"].includes(latest.attempt?.status) && latest.attempt?.status !== displayed.attempt?.status) { emit({ error: "CONFLICT" }); return; }
        if (["COMPLETE", "REVIEW_REQUIRED"].includes(latest.attempt?.status)) return;
        const retry = latest.attempt && ["CREATING", "OPEN"].includes(latest.attempt.status);
        if (retry) requestKey = latest.attempt.requestKey;
        else if (!requestKey || latest.attempt?.requestKey === requestKey) requestKey = makeRequestKey();
        if (!uuid(requestKey)) fail("UNAVAILABLE");
        const key = requestKey;
        const raw = await request(CHECKOUT, { requestKey: key }); if (!current()) return;
        const now = clock(); if (!Number.isFinite(now)) fail("UNAVAILABLE");
        const result = checkoutReply(raw, now); if (!result || (retry && result.attempt.id !== latest.attempt.id)) fail("UNAVAILABLE");
        overview = { ...latest, attempt: { ...result.attempt, requestKey: key } }; emit({ overview });
        if (result.url && current()) { emit({ busy: true, action: "redirect" }); navigate(result.url); }
      });
    },
    dispose() { disposed = true; cancel(); overview = null; requestKey = null; state = { overview: null, busy: false, action: "idle", error: null }; }
  });
}
