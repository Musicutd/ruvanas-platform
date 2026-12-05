import test from "node:test";
import assert from "node:assert/strict";
import { createShopperCheckoutController, parseShopperCheckoutOverview } from "../lib/retail-rewards/shopper-checkout-controller.mjs";
const NOW = Date.parse("2026-12-02T12:00:00.000Z"), expiry = new Date(NOW + 3600000).toISOString();
const KEY = "60000000-0000-4000-8000-000000000001", OLD = "60000000-0000-4000-8000-000000000002";
const URL = "https://checkout.stripe.com/c/pay/cs_test_example#fixture";
const OVERVIEW = "/api/rewards/billing/stripe/overview", CHECKOUT = "/api/rewards/billing/stripe/checkout";
const attempt = (status = "OPEN", more = {}) => ({ id: "attempt1", status, paymentStatus: "unpaid", expiresAt: expiry, membershipChanged: false, requestKey: OLD, ...more });
const overview = (value = null, plan = {}) => ({ ok: true, plan: { currency: "EUR", unitAmountMinor: 500, interval: "month", testMode: true, ...plan }, attempt: value });
const reply = (value = attempt(), url = URL) => { const { requestKey, ...row } = value; return { ok: true, attempt: row, ...(url ? { checkoutUrl: url } : {}) }; };
const deferred = () => { let resolve; const promise = new Promise(r => resolve = r); return { promise, resolve }; };
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
function fixture(initialData = overview(), handler, extra = {}) {
  const requests = [], changes = [], navigations = []; let generated = 0;
  const controller = createShopperCheckoutController({ initialData, clock: () => NOW,
    makeRequestKey: () => { generated++; return KEY; }, onChange: state => changes.push(state), navigate: url => navigations.push(url),
    fetchImpl: async (path, options) => { requests.push({ path, ...options }); return handler ? handler(requests.at(-1), requests) : Response.json(path === OVERVIEW ? initialData : reply()); }, ...extra });
  return { controller, requests, changes, navigations, get generated() { return generated; } };
}
test("reconciled no-session attempt needs an explicit new click and never reuses its key", async () => {
  const initial=overview(attempt("CLOSED_NO_SESSION",{paymentStatus:null}));
  const f=fixture(initial,r=>Response.json(r.path===OVERVIEW?initial:reply(attempt("OPEN",{id:"fresh-attempt"}))));
  await f.controller.refresh();assert.equal(f.requests.length,1);assert.equal(f.generated,0);assert.equal(f.navigations.length,0);
  await f.controller.continueCheckout();assert.equal(JSON.parse(f.requests.at(-1).body).requestKey,KEY);assert.equal(f.generated,1);
});
test("a disposition changing while clicking forces a review before a fresh checkout", async () => {
  const f=fixture(overview(attempt("CREATING")),()=>Response.json(overview(attempt("CLOSED_NO_SESSION",{paymentStatus:null}))));
  await f.controller.continueCheckout();assert.equal(f.requests.length,1);assert.equal(f.generated,0);assert.equal(f.controller.snapshot().error,"CONFLICT");
});
test("construction is read-only and strict projections reject foreign fields or invented money", () => {
  const f = fixture(); assert.deepEqual(f.controller.snapshot().overview, overview()); assert.equal(f.requests.length, 0); assert.equal(f.generated, 0);
  const malformed = [null, { ...overview(), customerId: "cus_other" }, overview(null, { testMode: false }), overview(null, { unitAmountMinor: 1.1 }),
    overview(attempt("OPEN", { secret: "private" })), overview(attempt("OPEN", { membershipChanged: true })), overview(attempt("OPEN", { expiresAt: "2026-02-31T12:00:00.000Z" }))];
  for (const data of malformed) assert.equal(parseShopperCheckoutOverview(data), null);
  const mutable = f.controller.snapshot(); mutable.overview.plan.unitAmountMinor = 1; assert.equal(f.controller.snapshot().overview.plan.unitAmountMinor, 500);
});
test("explicit start rechecks current price then posts only one request key to same origin", async () => {
  const f = fixture(); await f.controller.continueCheckout();
  assert.deepEqual(f.requests.map(r => [r.path, r.method]), [[OVERVIEW, "GET"], [CHECKOUT, "POST"]]);
  assert.deepEqual(JSON.parse(f.requests[1].body), { requestKey: KEY });
  for (const r of f.requests) { assert.equal(r.credentials, "same-origin"); assert.equal(r.cache, "no-store"); assert.equal(r.redirect, "error"); }
  assert.deepEqual(f.navigations, [URL]); assert.equal(f.controller.snapshot().action, "redirect"); assert.equal(f.generated, 1);
});

test("g/pay navigation uses one explicit request and preserves the saved retry identity", async () => {
  const url = "https://checkout.stripe.com/g/pay/cs_test_example#fixture";
  const initial = overview(attempt("CREATING"));
  const f = fixture(initial, r => Response.json(r.path === OVERVIEW ? initial : reply(attempt(), url)));
  assert.equal(await f.controller.continueCheckout(), true);
  assert.deepEqual(f.navigations, [url]);
  assert.deepEqual(f.requests.filter(r => r.method === "POST").map(r => JSON.parse(r.body)), [{ requestKey: OLD }]);
  assert.equal(f.generated, 0);
  assert.equal(f.controller.snapshot().overview.attempt.membershipChanged, false);
});
test("double clicks cannot issue parallel requests", async () => {
  const read = deferred(), f = fixture(overview(), r => r.path === OVERVIEW ? read.promise : Response.json(reply()));
  const first = f.controller.continueCheckout(); assert.equal(await f.controller.continueCheckout(), false); assert.equal(f.requests.length, 1);
  read.resolve(Response.json(overview())); await first; assert.equal(f.requests.length, 2);
});
test("saved OPEN and CREATING attempts reuse their saved key without generating another", async () => {
  for (const status of ["OPEN", "CREATING"]) { const f = fixture(overview(attempt(status))); await f.controller.continueCheckout();
    assert.deepEqual(JSON.parse(f.requests[1].body), { requestKey: OLD }); assert.equal(f.generated, 0); }
});
test("known expired attempt starts a fresh intent only on its explicit click", async () => {
  const initial = overview(attempt("EXPIRED")), f = fixture(initial, r => Response.json(r.path === OVERVIEW ? initial : reply(attempt("OPEN", { id: "attempt2" }))));
  await f.controller.continueCheckout(); assert.equal(JSON.parse(f.requests[1].body).requestKey, KEY); assert.equal(f.generated, 1);
});
test("completed and review-required attempts cannot start another payment", async () => {
  for (const status of ["COMPLETE", "REVIEW_REQUIRED"]) { const f = fixture(overview(attempt(status))); assert.equal(await f.controller.continueCheckout(), false); assert.equal(f.requests.length, 0); }
});
test("return or cancellation refresh is read-only and preserves saved completion authority", async () => {
  const f = fixture(overview(), () => Response.json(overview(attempt("COMPLETE", { paymentStatus: "paid" }))));
  await f.controller.refresh(); assert.equal(f.controller.snapshot().overview.attempt.status, "COMPLETE");
  assert.deepEqual(f.requests.map(r => r.method), ["GET"]); assert.equal(f.navigations.length, 0); assert.equal(f.generated, 0);
});
test("changed price or newly expired existing checkout requires review without POST", async () => {
  for (const [before, after] of [[overview(), overview(null, { unitAmountMinor: 600 })],
    [overview(attempt("OPEN")), overview(attempt("EXPIRED"))], [overview(), overview(attempt())]]) {
    const f = fixture(before, () => Response.json(after)); await f.controller.continueCheckout();
    assert.equal(f.requests.length, 1); assert.equal(f.controller.snapshot().error, "CONFLICT"); assert.deepEqual(f.controller.snapshot().overview, after); assert.equal(f.navigations.length, 0);
  }
});
test("preflight completion suppresses POST and shows the new saved result", async () => {
  const f = fixture(overview(attempt()), () => Response.json(overview(attempt("COMPLETE")))); await f.controller.continueCheckout();
  assert.equal(f.requests.length, 1); assert.equal(f.controller.snapshot().overview.attempt.status, "COMPLETE");
});
test("a lost POST reply recovers from server overview and reuses the saved request", async () => {
  let saved = null, failPost = true;
  const f = fixture(overview(), r => { if (r.path === OVERVIEW) return Response.json(overview(saved)); saved = attempt("CREATING", { requestKey: KEY });
    if (failPost) { failPost = false; throw Error("sensitive network error"); } return Response.json(reply()); });
  await f.controller.continueCheckout(); assert.equal(f.controller.snapshot().overview, null); assert.equal(f.controller.snapshot().error, "UNAVAILABLE");
  await f.controller.refresh(); await f.controller.continueCheckout();
  assert.deepEqual(f.requests.filter(r => r.method === "POST").map(r => JSON.parse(r.body).requestKey), [KEY, KEY]); assert.equal(f.generated, 1);
});
test("lost request before persistence keeps the same in-memory retry key", async () => {
  let tries = 0; const f = fixture(overview(), r => { if (r.path === OVERVIEW) return Response.json(overview()); if (++tries === 1) throw Error("offline"); return Response.json(reply()); });
  await f.controller.continueCheckout(); await f.controller.refresh(); await f.controller.continueCheckout();
  assert.equal(f.generated, 1); assert.deepEqual(f.requests.filter(r => r.body).map(r => JSON.parse(r.body)), [{ requestKey: KEY }, { requestKey: KEY }]);
});
test("401, 403 and feature closure clear private projections and latch access loss", async () => {
  for (const response of [new Response(null, { status: 401 }), new Response("<h1>Denied</h1>", { status: 403 }), Response.json({ ok: false, code: "FEATURE_DISABLED" })]) {
    const f = fixture(overview(attempt()), () => response); await f.controller.refresh();
    assert.equal(f.controller.snapshot().error, "ACCESS_UNAVAILABLE"); assert.equal(f.controller.snapshot().overview, null);
    await f.controller.refresh(); await f.controller.continueCheckout(); assert.equal(f.requests.length, 1); assert.equal(f.navigations.length, 0);
  }
});
test("invalid or external Checkout URLs are rejected before navigation", async () => {
  for (const url of ["https://checkout.stripe.com.evil.example/c/pay/cs_test_example", "http://checkout.stripe.com/c/pay/cs_test_example",
    "https://secret@checkout.stripe.com/c/pay/cs_test_example", "https://checkout.stripe.com/c/pay/cs_live_example", "https://checkout.stripe.com/c/pay/cs_test_example?token=private",
    "javascript:alert(1)", "https://checkout.stripe.com/c/pay/cs_test_example/extra"]) {
    const f = fixture(overview(), r => Response.json(r.path === OVERVIEW ? overview() : reply(attempt(), url))); await f.controller.continueCheckout();
    assert.equal(f.navigations.length, 0); assert.equal(f.controller.snapshot().overview, null); assert.equal(f.controller.snapshot().error, "UNAVAILABLE");
  }
});
test("wrong attempt, expired URL or paid-access assertion cannot be accepted", async () => {
  for (const value of [reply(attempt("OPEN", { id: "foreign" })), reply(attempt("OPEN", { expiresAt: new Date(NOW - 1).toISOString() })), reply(attempt("OPEN", { membershipChanged: true }))]) {
    const f = fixture(overview(attempt()), r => Response.json(r.path === OVERVIEW ? overview(attempt()) : value)); await f.controller.continueCheckout(); assert.equal(f.navigations.length, 0); assert.equal(f.controller.snapshot().error, "UNAVAILABLE");
  }
});
test("timeout invalidates a late successful POST even if transport ignores abort", async () => {
  const delayed = deferred(), f = fixture(overview(), r => r.path === OVERVIEW ? Response.json(overview()) : delayed.promise, { timeoutMs: 20 });
  await f.controller.continueCheckout(); assert.equal(f.controller.snapshot().error, "UNAVAILABLE"); assert.equal(f.requests.at(-1).signal.aborted, true);
  delayed.resolve(Response.json(reply())); await tick(); assert.equal(f.navigations.length, 0); assert.equal(f.controller.snapshot().overview, null);
});
test("read refresh cancels stale checkout navigation and keeps its fresher result", async () => {
  const delayed = deferred(); let reads = 0;
  const f = fixture(overview(), r => r.path === OVERVIEW ? Response.json(++reads === 1 ? overview() : overview(attempt("COMPLETE"))) : delayed.promise);
  const first = f.controller.continueCheckout(); while (f.requests.length < 2) await tick();
  await f.controller.refresh(); delayed.resolve(Response.json(reply())); await first;
  assert.equal(f.navigations.length, 0); assert.equal(f.controller.snapshot().overview.attempt.status, "COMPLETE"); assert.equal(f.requests[1].signal.aborted, true);
});
test("unmount suppresses stale callbacks, requests and navigation", async () => {
  const delayed = deferred(), f = fixture(overview(), r => r.path === OVERVIEW ? Response.json(overview()) : delayed.promise);
  const first = f.controller.continueCheckout(); while (f.requests.length < 2) await tick();
  f.controller.dispose(); const before = f.changes.length; delayed.resolve(Response.json(reply())); await first;
  await f.controller.refresh(); await f.controller.continueCheckout(); assert.equal(f.navigations.length, 0); assert.equal(f.changes.length, before); assert.equal(f.requests.length, 2);
});
test("navigation failure is redacted and leaves a recoverable non-busy screen", async () => {
  const f = fixture(overview(), null, { navigate() { throw Error("private navigation failure"); } }); await f.controller.continueCheckout();
  assert.equal(f.controller.snapshot().busy, false); assert.equal(f.controller.snapshot().action, "idle"); assert.equal(f.controller.snapshot().error, "UNAVAILABLE");
});
test("oversized, non-JSON and rate-limited replies clear stale price and checkout data", async () => {
  for (const response of [Response.json({ ok: true, value: "x".repeat(17000) }), new Response("<html>login</html>"), new Response(null, { status: 429 })]) {
    const f = fixture(overview(), () => response); await f.controller.refresh(); assert.equal(f.controller.snapshot().overview, null); assert.equal(f.navigations.length, 0);
  }
});
