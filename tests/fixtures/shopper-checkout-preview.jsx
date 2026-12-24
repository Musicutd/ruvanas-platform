import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import ShopperSubscriptionClient from "../../app/rewards/ShopperSubscriptionClient";

// Isolated browser fixture. Responses are created in memory; no request is
// sent to a website, database or Stripe. Navigation is recorded, never followed.
const OVERVIEW = "/api/rewards/billing/stripe/overview", CHECKOUT = "/api/rewards/billing/stripe/checkout";
const SAVED_KEY = "70000000-0000-4000-8000-000000000001";
const clone = value => JSON.parse(JSON.stringify(value));
const plan = Object.freeze({ currency: "EUR", unitAmountMinor: 999, interval: "month", testMode: true });
// Synthetic test totals only. These are unrelated to the shop’s participation.
const testPlans = [{ ...plan, unitAmountMinor: 1500 }, { ...plan, interval: "year", unitAmountMinor: 15000 }];
let state, resetUi, serial = 0;
function attempt(status = "OPEN", requestKey = SAVED_KEY) {
  return { id: "checkoutpreview0001", status, paymentStatus: status === "COMPLETE" ? "paid" : status === "CREATING" ? null : "unpaid",
    expiresAt: new Date(Date.now() + (status === "EXPIRED" ? -60000 : 3600000)).toISOString(), membershipChanged: false, requestKey };
}
function reset(mode = "ready", returnKind = null) {
  const statuses = { open: "OPEN", creating: "CREATING", complete: "COMPLETE", expired: "EXPIRED", review: "REVIEW_REQUIRED" };
  const prices = ["ready", "yearly-lost"].includes(mode)
    ? { plan: clone(testPlans[0]), plans: clone(testPlans), catalogVersion: "a".repeat(64) }
    : { plan: clone(plan) };
  state = { overview: { ok: true, ...prices, attempt: statuses[mode] ? attempt(statuses[mode]) : null },
    mode, returnKind, requests: [], navigations: [], generatedKeys: [], failure: null, lostReplyUsed: false };
  const props = { key: ++serial, initialData: clone(state.overview), returnKind };
  resetUi?.(props); return props;
}
const fetchImpl = async (path, options = {}) => {
  if (![OVERVIEW, CHECKOUT].includes(path)) throw new Error("Only fixture Checkout routes are available.");
  const method = options.method || "GET", body = options.body === undefined ? undefined : JSON.parse(options.body);
  state.requests.push({ path, method, ...(body ? { body } : {}), credentials: options.credentials, cache: options.cache });
  if (state.failure === "deny") return Response.json({ ok: false, code: "UNAUTHENTICATED", error: "PRIVATE_FIXTURE_DETAIL" }, { status: 401 });
  if (state.failure === "unavailable") { state.failure = null; return Response.json({ ok: false, code: "UNAVAILABLE", error: "PRIVATE_FIXTURE_DETAIL" }, { status: 503 }); }
  if (path === OVERVIEW && method === "GET" && body === undefined) return Response.json(clone(state.overview));
  const { plans, attempt: saved } = state.overview;
  if (path !== CHECKOUT || method !== "POST" || !body ||
      Object.keys(body).sort().join() !== (plans ? "catalogVersion,interval,requestKey" : "requestKey")) throw new Error("Invalid synthetic Checkout request.");
  if (state.failure === "reprice" && plans && !saved) {
    state.failure = null;
    state.overview.catalogVersion = "b".repeat(64);
    plans[1].unitAmountMinor = 16500;
  }
  if (plans && body.catalogVersion !== state.overview.catalogVersion) {
    return Response.json({ ok: false, code: "CONFLICT" }, { status: 409 });
  }
  const selected = plans ? plans.find(p => p.interval === body.interval) : plan;
  if (!selected) throw new Error("Unknown synthetic plan.");
  if (saved && ["CREATING", "OPEN"].includes(saved.status) &&
      (body.requestKey !== saved.requestKey || selected.interval !== state.overview.plan.interval)) throw new Error("A retry must use its saved key and plan.");
  if (saved && ["COMPLETE", "REVIEW_REQUIRED"].includes(saved.status)) throw new Error("Terminal fixture cannot start Checkout.");
  state.overview.plan = clone(selected);
  if (["lost-reply", "yearly-lost"].includes(state.mode) && !state.lostReplyUsed) {
    state.lostReplyUsed = true; state.overview.attempt = attempt("CREATING", body.requestKey);
    return Response.json({ ok: false, code: "UNAVAILABLE", error: "PRIVATE_FIXTURE_DETAIL" }, { status: 503 });
  }
  state.overview.attempt = attempt("OPEN", body.requestKey);
  const projected = clone(state.overview.attempt); delete projected.requestKey;
  return Response.json({ ok: true, attempt: projected, checkoutUrl: "https://checkout.stripe.com/c/pay/cs_test_SyntheticOnly" });
};
const makeRequestKey = () => {
  const key = `80000000-0000-4000-8000-${String(state.generatedKeys.length + 1).padStart(12, "0")}`;
  state.generatedKeys.push(key); return key;
};
const navigate = url => { state.navigations.push(url); };
function Preview() {
  const [props, setProps] = useState(() => reset()); resetUi = setProps;
  return <ShopperSubscriptionClient {...props} fetchImpl={fetchImpl} makeRequestKey={makeRequestKey} navigate={navigate} previewOnly />;
}
window.checkoutPreview = Object.freeze({
  reset, inspect: () => clone(state),
  failNext: kind => { if (!["deny", "unavailable", "reprice"].includes(kind)) throw new Error("Unknown fixture failure."); state.failure = kind; },
  complete: () => { state.overview.attempt = attempt("COMPLETE", state.overview.attempt?.requestKey || SAVED_KEY); }
});
createRoot(document.getElementById("root")).render(<Preview />);
