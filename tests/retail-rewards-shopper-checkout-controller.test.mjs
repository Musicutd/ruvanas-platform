import test from "node:test";
import assert from "node:assert/strict";
import { createShopperCheckoutController, parseShopperCheckoutOverview } from "../lib/retail-rewards/shopper-checkout-controller.mjs";
const NOW = Date.parse("2026-12-02T12:00:00.000Z"), expiry = new Date(NOW + 3600000).toISOString();
const KEY = "60000000-0000-4000-8000-000000000001", OLD = "60000000-0000-4000-8000-000000000002";
const URL = "https://checkout.stripe.com/c/pay/cs_test_example#fixture";
const OVERVIEW = "/api/rewards/billing/stripe/overview", CHECKOUT = "/api/rewards/billing/stripe/checkout";
const attempt = (status = "OPEN", more = {}) => ({ id: "attempt1", status, paymentStatus: "unpaid", expiresAt: expiry, membershipChanged: false, requestKey: OLD, ...more });
const overview = (value = null, plan = {}) => ({ ok: true, plan: { currency: "EUR", unitAmountMinor: 500, interval: "month", testMode: true, ...plan }, attempt: value });
const catalogVersion = "ac".repeat(32), revisedVersion = "bd".repeat(32);
const choices = (saved = null, interval = "month") => {
  const plans = [overview().plan, overview(null, { interval: "year", unitAmountMinor: 4900 }).plan];
  return { ok: true, plan: { ...plans.find(p => p.interval === interval) }, plans, catalogVersion, attempt: saved };
};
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

test("the dual plan projection must contain exactly two matched, ordered EUR test amounts", () => {
  for (const change of [
    v => { delete v.catalogVersion; }, v => { v.catalogVersion = null; }, v => { v.catalogVersion = [catalogVersion]; },
    v => { v.catalogVersion = "g".repeat(64); }, v => { v.catalogVersion = "A".repeat(64); },
    v => { v.catalogVersion = "a".repeat(63); }, v => { v.catalogVersion = "a".repeat(65); },
    v => { v.plans = null; }, v => { v.plans.reverse(); }, v => { v.plans.pop(); },
    v => { v.plans.push(v.plans[0]); }, v => { v.plans[1].interval = "month"; },
    v => { v.plans[1].currency = "USD"; }, v => { v.plans[1].testMode = false; },
    v => { v.plans[1].unitAmountMinor = 0; }, v => { v.plans[1].priceId = "price_private"; },
    v => { v.plan.unitAmountMinor += 1; }, v => { v.plan = v.plans[1]; }
  ]) {
    const data = choices(); change(data);
    assert.equal(parseShopperCheckoutOverview(data), null);
  }
  assert.equal(parseShopperCheckoutOverview(overview(null, { interval: "year" })), null);
  assert.equal(parseShopperCheckoutOverview({ ...overview(), catalogVersion }), null);
  assert.deepEqual(parseShopperCheckoutOverview(choices(attempt(), "year")), choices(attempt(), "year"));
});

test("month and year send the request key, interval and server catalog version", async () => {
  for (const interval of ["month", "year"]) {
    const f = fixture(choices());
    assert.equal(f.controller.selectInterval("week"), false);
    assert.equal(f.controller.selectInterval(interval), true);
    assert.equal(f.requests.length, 0);
    await f.controller.refresh();
    assert.equal(f.controller.snapshot().selectedPlan.interval, interval);
    const post = f.controller.continueCheckout();
    assert.equal(f.controller.selectInterval(interval === "year" ? "month" : "year"), false);
    await post;
    assert.deepEqual(JSON.parse(f.requests.at(-1).body), { requestKey: KEY, interval, catalogVersion });
    assert.equal(f.controller.snapshot().overview.plan.interval, interval);
    assert.deepEqual(f.navigations, [URL]);
  }
});

test("changed or removed yearly offer, changed saved interval or new attempt blocks POST", async () => {
  const changed = choices(); changed.plans[1].unitAmountMinor += 50;
  for (const [before, after] of [
    [choices(), changed], [choices(), overview()], [choices(), choices(attempt())],
    [choices(attempt(), "year"), choices(attempt(), "month")],
    [choices(attempt(), "year"), choices(attempt("OPEN", { requestKey: KEY }), "year")]
  ]) {
    const f = fixture(before, () => Response.json(after));
    if (!before.attempt) f.controller.selectInterval("year");
    await f.controller.continueCheckout();
    assert.equal(f.controller.snapshot().error, "CONFLICT");
    assert.deepEqual(f.requests.map(r => r.method), ["GET"]);
    assert.equal(f.navigations.length, 0);
  }
});

test("a new catalog version blocks a click even when the displayed amounts are unchanged", async () => {
  for (const before of [choices(), overview(), choices(attempt("OPEN"), "year")]) {
    const after = { ...choices(before.attempt, before.plan.interval), catalogVersion: revisedVersion };
    const f = fixture(before, r => Response.json(r.path === OVERVIEW ? after : reply()));
    await f.controller.continueCheckout();
    assert.equal(f.controller.snapshot().error, "CONFLICT");
    assert.deepEqual(f.requests.map(r => r.method), ["GET"]);
    assert.equal(f.generated, 0);
    await f.controller.refresh();
    if (before.attempt) {
      assert.equal(f.controller.selectInterval("month"), false);
      assert.equal(f.controller.snapshot().selectedPlan.interval, "year");
    } else {
      assert.equal(f.controller.snapshot().selectedPlan, null);
      assert.equal(await f.controller.continueCheckout(), false);
      assert.equal(f.controller.selectInterval("year"), true);
    }
    await f.controller.continueCheckout();
    assert.deepEqual(JSON.parse(f.requests.at(-1).body),
      { requestKey: before.attempt ? OLD : KEY, interval: "year", catalogVersion: revisedVersion });
    assert.deepEqual(f.navigations, [URL]);
  }
});

test("a rejected new checkout releases its choice after a fresh read without replaying the rejected key", async () => {
  for (const status of [400, 409, 429]) {
    let rejected = false, keys = [KEY, OLD];
    const f = fixture(choices(), r => {
      if (r.path === OVERVIEW) return Response.json(choices());
      if (rejected) return Response.json(reply());
      rejected = true;
      return Response.json({ ok: false, code: status === 409 ? "CONFLICT" : status === 429 ? "RATE_LIMITED" : "INVALID_REQUEST" }, { status });
    }, { makeRequestKey: () => keys.shift() });
    f.controller.selectInterval("year");
    await f.controller.continueCheckout();
    assert.equal(f.controller.snapshot().overview, null);
    assert.equal(f.navigations.length, 0);
    await f.controller.refresh();
    assert.equal(f.controller.snapshot().selectedPlan, null);
    assert.equal(await f.controller.continueCheckout(), false);
    assert.equal(f.controller.selectInterval("month"), true);
    await f.controller.continueCheckout();
    assert.deepEqual(f.requests.filter(r => r.body).map(r => JSON.parse(r.body)), [
      { requestKey: KEY, interval: "year", catalogVersion }, { requestKey: OLD, interval: "month", catalogVersion }
    ]);
    assert.deepEqual(f.navigations, [URL]);
  }
});

test("a failed yearly preflight never replaces the choice with a monthly default", async () => {
  const f = fixture(choices(), (_, requests) => requests.length === 1
    ? new Response(null, { status: 503 }) : Response.json(choices()));
  f.controller.selectInterval("year");
  await f.controller.continueCheckout();
  await f.controller.refresh();
  assert.equal(f.controller.snapshot().selectedPlan, null);
  assert.equal(await f.controller.continueCheckout(), false);
  assert.equal(f.controller.selectInterval("year"), true);
  assert.deepEqual(f.requests.map(r => r.method), ["GET", "GET"]);
});

test("after a conflict the other tab's saved checkout wins over a rejected choice", async () => {
  let latest = choices();
  const f = fixture(latest, r => {
    if (r.path === OVERVIEW) return Response.json(latest);
    if (latest.attempt) return Response.json(reply());
    latest = choices(attempt("OPEN"), "month");
    return Response.json({ ok: false, code: "CONFLICT" }, { status: 409 });
  });
  f.controller.selectInterval("year");
  await f.controller.continueCheckout();
  await f.controller.refresh();
  assert.equal(f.controller.selectInterval("year"), false);
  assert.equal(f.controller.snapshot().selectedPlan.interval, "month");
  assert.equal(f.navigations.length, 0);
  await f.controller.continueCheckout();
  assert.deepEqual(JSON.parse(f.requests.at(-1).body), { requestKey: OLD, interval: "month", catalogVersion });
  assert.equal(f.generated, 1);
});

test("a rate-limited retry cannot clear an earlier lost yearly POST", async () => {
  let posts = 0;
  const f = fixture(choices(), r => {
    if (r.path === OVERVIEW) return Response.json(choices());
    if (++posts === 1) throw Error("offline");
    if (posts === 2) return new Response(null, { status: 429 });
    return Response.json(reply());
  });
  f.controller.selectInterval("year");
  for (const error of ["UNAVAILABLE", "RATE_LIMITED"]) {
    await f.controller.continueCheckout();
    assert.equal(f.controller.snapshot().error, error);
    await f.controller.refresh();
    assert.equal(f.controller.selectInterval("month"), false);
  }
  await f.controller.continueCheckout();
  assert.equal(f.generated, 1);
  assert.deepEqual(f.requests.filter(r => r.body).map(r => JSON.parse(r.body)),
    Array(3).fill({ requestKey: KEY, interval: "year", catalogVersion }));
  assert.deepEqual(f.navigations, [URL]);
});

test("a lost yearly reply cannot be retried under a revised quote", async () => {
  let latest = choices(), keys = [KEY, OLD];
  const f = fixture(latest, r => {
    if (r.path === OVERVIEW) return Response.json(latest);
    if (latest.catalogVersion !== catalogVersion) return Response.json(reply());
    throw new Error("offline");
  }, { makeRequestKey: () => keys.shift() });
  f.controller.selectInterval("year");
  await f.controller.continueCheckout();
  latest = { ...choices(), catalogVersion: revisedVersion };
  await f.controller.refresh();
  assert.equal(f.controller.snapshot().selectedPlan, null);
  assert.equal(await f.controller.continueCheckout(), false);
  assert.equal(f.navigations.length, 0);
  f.controller.selectInterval("year");
  await f.controller.continueCheckout();
  assert.deepEqual(f.requests.filter(r => r.body).map(r => JSON.parse(r.body)), [
    { requestKey: KEY, interval: "year", catalogVersion },
    { requestKey: OLD, interval: "year", catalogVersion: revisedVersion }
  ]);
  assert.deepEqual(f.navigations, [URL]);
});

test("saved yearly checkout locks the plan and key until an expired or closed disposition", async () => {
  for (const status of ["OPEN", "CREATING", "COMPLETE", "REVIEW_REQUIRED", "EXPIRED", "CLOSED_NO_SESSION"]) {
    const f = fixture(choices(attempt(status), "year"));
    const fresh = ["EXPIRED", "CLOSED_NO_SESSION"].includes(status);
    assert.equal(f.controller.snapshot().canChoosePlan, fresh);
    assert.equal(f.controller.selectInterval("month"), fresh);
    await f.controller.continueCheckout();
    if (["COMPLETE", "REVIEW_REQUIRED"].includes(status)) assert.equal(f.requests.length, 0);
    else assert.deepEqual(JSON.parse(f.requests.at(-1).body), fresh ?
      { requestKey: KEY, interval: "month", catalogVersion } : { requestKey: OLD, interval: "year", catalogVersion });
  }
});

test("lost yearly replies pin the interval even before the saved attempt is visible", async () => {
  for (const persisted of [false, true]) {
    let response = choices(), lost = false;
    const f = fixture(response, request => {
      if (request.method === "GET") return Response.json(response);
      if (!lost) {
        lost = true;
        if (persisted) response = choices(attempt("CREATING", { requestKey: KEY }), "year");
        throw Error("offline");
      }
      return Response.json(reply());
    });
    f.controller.selectInterval("year");
    await f.controller.continueCheckout();
    assert.equal(f.controller.snapshot().selectedPlan, null);
    await f.controller.refresh();
    assert.equal(f.controller.snapshot().selectedPlan.interval, "year");
    assert.equal(f.controller.selectInterval("month"), false);
    await f.controller.continueCheckout();
    assert.equal(f.generated, 1);
    assert.deepEqual(f.requests.filter(r => r.body).map(r => JSON.parse(r.body)),
      Array(2).fill({ requestKey: KEY, interval: "year", catalogVersion }));
    assert.deepEqual(f.navigations, [URL]);
  }
});
