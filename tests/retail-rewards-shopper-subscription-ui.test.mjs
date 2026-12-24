import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import * as billingPolicy from "../lib/retail-rewards/shopper-stripe-billing-contracts.mjs";
import * as authPolicy from "../lib/retail-rewards/shopper-auth-contracts.mjs";
import * as checkoutController from "../lib/retail-rewards/shopper-checkout-controller.mjs";

const require = createRequire(import.meta.url), React = require("react"), babel = require("next/dist/compiled/babel/core");
const css = { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) };
function compile(file) {
  return babel.transformSync(readFileSync(new URL(`../app/rewards/${file}`, import.meta.url), "utf8")
    .replace(/await import\(("[^"\n]+")\)/g, "require($1)"), {
    filename: file, babelrc: false, configFile: false, envName: "test", presets: [require.resolve("next/babel")]
  }).code;
}
const componentCode = compile("ShopperSubscriptionClient.js"), pageCode = compile("subscription/page.js");
const forbidden = () => { throw new Error("REAL_BROWSER_OR_NETWORK_ACCESS_FORBIDDEN"); };
function evaluate(code, mocks, env = {}, browser = new Proxy({}, { get: forbidden })) {
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, Intl, process: { env }, fetch: forbidden,
    window: browser,
    require(name) {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name.startsWith("react/jsx-")) return require(name);
      if (name.startsWith("@babel/runtime/")) return require(`next/dist/compiled/${name}`);
      throw new Error(`Unexpected UI dependency: ${name}`);
    }
  });
  return module.exports;
}
const key = "11111111-1111-4111-8111-111111111111";
function fixture(status = null, amount = 999) {
  return { ok: true, plan: { currency: "EUR", unitAmountMinor: amount, interval: "month", testMode: true },
    attempt: status ? { id: "checkout-one", status, paymentStatus: status === "COMPLETE" ? "paid" : null,
      expiresAt: "2035-12-02T18:00:00.000Z", membershipChanged: false, requestKey: key } : null };
}
function dual(status = null) {
  const data = fixture(status);
  const year = { ...data.plan, interval: "year", unitAmountMinor: 9900 };
  return { ...data, plans: [data.plan, year], catalogVersion: "a".repeat(64), plan: status ? year : data.plan };
}
function children(tree) { return tree && typeof tree.type === "function" ? tree.type(tree.props) : tree?.props?.children; }
function nodes(tree) { return Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" && tree.props ? [tree, ...nodes(children(tree))] : []; }
function text(tree) { return Array.isArray(tree) ? tree.map(text).join("") : tree && typeof tree === "object" ? text(children(tree)) : typeof tree === "string" || typeof tree === "number" ? String(tree) : ""; }

function mount({ initialData = fixture(), handler, ...extra } = {}) {
  const cells = [], effects = [], requests = [], navigations = [];
  const pageShowListeners = new Set();
  const browser = {
    addEventListener(name, callback) { assert.equal(name, "pageshow"); pageShowListeners.add(callback); },
    removeEventListener(name, callback) { assert.equal(name, "pageshow"); pageShowListeners.delete(callback); }
  };
  let cursor = 0, tree, unmounted = false, writesAfterUnmount = 0, madeKeys = 0;
  const hooks = { ...React,
    useState(initial) { const i = cursor++; if (!(i in cells)) cells[i] = typeof initial === "function" ? initial() : initial;
      return [cells[i], value => { if (unmounted) writesAfterUnmount++; cells[i] = typeof value === "function" ? value(cells[i]) : value; }]; },
    useRef(initial) { const i = cursor++; if (!(i in cells)) cells[i] = { current: initial }; return cells[i]; },
    useEffect(fn, deps) { const i = cursor++, old = cells[i];
      if (!old || deps.some((value, n) => !Object.is(value, old.deps[n]))) effects.push(() => {
        old?.cleanup?.(); cells[i] = { deps, fn, cleanup: fn() };
      }); }
  };
  const Component = evaluate(componentCode, { react: hooks,
    "@/lib/retail-rewards/shopper-checkout-controller.mjs": checkoutController,
    "./ShopperChrome": { ShopperIcon: () => null }, "./shopper-subscription.module.css": css }, {}, browser).default;
  const props = { initialData, ...extra,
    fetchImpl: async (path, options) => { const request = { path, ...options }; requests.push(request); return handler ? handler(request, requests) : Response.json(initialData); },
    makeRequestKey: () => { madeKeys++; return key; }, navigate: url => navigations.push(url) };
  const render = () => { cursor = 0; tree = Component(props); while (effects.length) effects.shift()(); return tree; };
  function button(label) { const result = nodes(tree).find(n => n.type === "button" && text(n) === label); assert.ok(result, `Expected button ${label}`); return result; }
  async function click(label) { const control = button(label); assert.notEqual(control.props.disabled, true); const pending = control.props.onClick(); render(); await pending; render(); }
  function replayEffects() { for (const cell of cells) if (cell?.fn) cell.cleanup?.(); for (const cell of cells) if (cell?.fn) cell.cleanup = cell.fn(); render(); }
  function unmount() { unmounted = true; for (const cell of cells) cell?.cleanup?.(); }
  async function pageShow(persisted) {
    const pending = [...pageShowListeners].map(listener => listener({ persisted }));
    if (!unmounted) render(); await Promise.all(pending); if (!unmounted) render();
  }
  render(); render();
  return { render, props, button, click, replayEffects, unmount, pageShow, requests, navigations,
    get pageShowListenerCount() { return pageShowListeners.size; },
    get tree() { return tree; }, get madeKeys() { return madeKeys; }, get writesAfterUnmount() { return writesAfterUnmount; } };
}
const paymentButtons = tree => nodes(tree).filter(n => n.type === "button" && /^(Start|Continue).*test checkout$/.test(text(n)));
function environment() { return { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED: "true" }; }
function page(env, result = fixture()) {
  let imports = 0, loads = 0; const closed = new Error("NOT_FOUND");
  const mocks = { react: React, "next/navigation": { notFound() { throw closed; } },
    "@/lib/retail-rewards/shopper-stripe-billing-contracts.mjs": billingPolicy,
    "@/lib/retail-rewards/shopper-auth-contracts.mjs": authPolicy,
    "../shopper-subscription.module.css": css, "../ShopperSubscriptionClient": () => null };
  Object.defineProperty(mocks, "@/lib/retail-rewards/shopper-stripe-billing-server", { get() {
    imports++; return { loadShopperStripeBillingOverviewPage: async () => { loads++; return result; } };
  } });
  return { Page: evaluate(pageCode, mocks, env).default, closed, get imports() { return imports; }, get loads() { return loads; } };
}

test("subscription page closes before importing a server loader for every disabled parent or malformed flag", async () => {
  const variants = [{}, ...Object.keys(environment()).filter(name => !name.includes("AUTH")).flatMap(name => ["false", "TRUE", undefined].map(value => ({ ...environment(), [name]: value })))];
  for (const env of variants) {
    const h = page(env);
    await assert.rejects(h.Page({ searchParams: Promise.resolve({ billing: "return" }) }), error => error === h.closed);
    assert.equal(h.imports, 0); assert.equal(h.loads, 0);
  }
});

test("missing shopper access renders generic safe guidance and a separately gated sign-in link", async () => {
  for (const authFlag of ["true", "false", undefined]) {
    const h = page({ ...environment(), RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: authFlag },
      { ok: false, code: "UNAUTHENTICATED", error: "PRIVATE_DATABASE_DETAIL", email: "private@example.invalid" });
    const tree = await h.Page({ searchParams: Promise.resolve({ billing: "return" }) });
    assert.match(text(tree), /Test checkout is unavailable/);
    assert.doesNotMatch(text(tree), /PRIVATE_DATABASE_DETAIL|private@example|€|payment confirmed/i);
    assert.equal(nodes(tree).some(n => n.type === "a" && n.props.href === "/rewards/sign-in"), authFlag === "true");
    assert.equal(nodes(tree).some(n => n.props.href === "/register"), false);
    assert.equal(h.loads, 1);
  }
});

test("server return and cancel queries are whitelisted informational props, never payment authority", async () => {
  for (const billing of ["return", "cancel", "paid", "https://bad.invalid", ["return", "cancel"], undefined]) {
    const saved = fixture("OPEN"), h = page(environment(), saved);
    const element = await h.Page({ searchParams: Promise.resolve({ billing, session_id: "private_provider_id" }) });
    assert.equal(element.props.returnKind, billing === "return" || billing === "cancel" ? billing : null);
    assert.equal(JSON.stringify(element.props.initialData), JSON.stringify(saved));
    assert.equal(h.loads, 1); assert.doesNotMatch(JSON.stringify(element.props), /private_provider_id|bad\.invalid/);
  }
});

test("mount, StrictMode effect replay and return pages never send a request or open Stripe", () => {
  for (const returnKind of [null, "return", "cancel"]) {
    const h = mount({ returnKind, previewOnly: true });
    h.replayEffects(); h.render();
    assert.equal(h.requests.length, 0); assert.equal(h.navigations.length, 0); assert.equal(h.madeKeys, 0);
    assert.match(text(h.tree), /LOCAL PREVIEW/); assert.match(text(h.tree), /€9\.99/);
    assert.equal(paymentButtons(h.tree).length, 1);
    if (returnKind === "return") assert.match(text(h.tree), /Returning from Stripe does not confirm payment/);
    if (returnKind === "cancel") assert.match(text(h.tree), /does not cancel a subscription or confirm a payment/);
    h.unmount();
  }
});

test("completed and review-required attempts have no payment action even on the return page", () => {
  for (const status of ["COMPLETE", "REVIEW_REQUIRED"]) {
    const h = mount({ initialData: fixture(status), returnKind: "return" });
    assert.equal(paymentButtons(h.tree).length, 0); assert.equal(h.requests.length, 0); assert.equal(h.navigations.length, 0);
    assert.match(text(h.tree), status === "COMPLETE" ? /Membership access is verified separately from Checkout/ : /contact Ruvanas support before trying another checkout/);
    assert.equal(h.button("Refresh status").props.disabled, false);
  }
});

test("valid server price renders exactly and malformed or private projections hide the price and checkout action", () => {
  assert.match(text(mount({ initialData: fixture(null, 1575) }).tree), /€15\.75/);
  for (const alter of [v => { v.plan.unitAmountMinor = -1; }, v => { v.plan.testMode = false; },
    v => { v.plan.currency = "BTC"; }, v => { v.secret = "PRIVATE_SECRET"; },
    v => { v.attempt = { status: "COMPLETE", membershipChanged: true }; }]) {
    const value = fixture(); alter(value); const h = mount({ initialData: value });
    assert.equal(paymentButtons(h.tree).length, 0);
    assert.doesNotMatch(text(h.tree), /€9\.99|PRIVATE_SECRET|membership activated/i);
    assert.ok(nodes(h.tree).some(n => n.props.role === "alert"));
  }
});

test("a manual refresh is a private read and lost access removes every payment choice", async () => {
  const h = mount({ initialData: fixture("OPEN"), handler: request => {
    assert.equal(request.path, "/api/rewards/billing/stripe/overview"); assert.equal(request.method, "GET");
    assert.equal(request.credentials, "same-origin"); assert.equal(request.cache, "no-store"); assert.equal(request.body, undefined);
    return Response.json({ ok: false, code: "FORBIDDEN", error: "PRIVATE_AUTH_DETAIL" }, { status: 403 });
  } });
  await h.click("Refresh status");
  assert.equal(h.requests.length, 1); assert.equal(h.navigations.length, 0); assert.equal(paymentButtons(h.tree).length, 0);
  assert.doesNotMatch(text(h.tree), /€9\.99|PRIVATE_AUTH_DETAIL/);
  assert.match(text(h.tree), /Please sign in again/);
  assert.equal(h.button("Refresh status").props.disabled, true);
  assert.ok(nodes(h.tree).some(n => n.type === "a" && n.props.href === "/rewards/sign-in"));
});

test("one explicit Continue click rechecks the saved intent then posts only its request key", async () => {
  const saved = fixture("OPEN"), h = mount({ initialData: saved, returnKind: "cancel", handler: request => {
    if (request.method === "GET") return Response.json(saved);
    assert.equal(request.path, "/api/rewards/billing/stripe/checkout"); assert.deepEqual(JSON.parse(request.body), { requestKey: key });
    const { requestKey: ignored, ...attempt } = saved.attempt;
    return Response.json({ ok: true, attempt, checkoutUrl: "https://checkout.stripe.com/c/pay/cs_test_fixture" });
  } });
  await h.click("Continue test checkout");
  assert.equal(h.requests.length, 2); assert.equal(h.madeKeys, 0);
  assert.deepEqual(h.navigations, ["https://checkout.stripe.com/c/pay/cs_test_fixture"]);
  assert.match(text(h.tree), /Opening Stripe/);
  assert.equal(h.button("Refresh status").props.disabled, true);
});

test("only a restored page rechecks status, with one listener after StrictMode and none after unmount", async () => {
  const h = mount(); h.replayEffects();
  assert.equal(h.pageShowListenerCount, 1);
  await h.pageShow(false); await h.pageShow(undefined);
  assert.equal(h.requests.length, 0);
  await h.pageShow(true);
  assert.deepEqual(h.requests.map(row => row.method), ["GET"]);
  assert.equal(h.navigations.length, 0); assert.equal(h.madeKeys, 0);
  h.unmount(); assert.equal(h.pageShowListenerCount, 0); await h.pageShow(true);
  assert.equal(h.requests.length, 1); assert.equal(h.writesAfterUnmount, 0);
});

test("browser restoration releases redirect state using saved status without another payment or navigation", async () => {
  let saved = fixture("OPEN");
  const h = mount({ initialData: saved, handler: request => {
    if (request.method === "GET") return Response.json(saved);
    const { requestKey: ignored, ...attempt } = saved.attempt;
    return Response.json({ ok: true, attempt, checkoutUrl: "https://checkout.stripe.com/c/pay/cs_test_fixture" });
  } });
  await h.click("Continue test checkout");
  assert.equal(h.button("Refresh status").props.disabled, true);
  saved = fixture("COMPLETE"); await h.pageShow(true);
  assert.deepEqual(h.requests.map(row => row.method), ["GET", "POST", "GET"]);
  assert.equal(h.navigations.length, 1); assert.equal(h.madeKeys, 0);
  assert.equal(h.button("Refresh status").props.disabled, false);
  assert.match(text(h.tree), /Your test checkout completed/);
  assert.doesNotMatch(text(h.tree), /Opening Stripe/);
  assert.equal(paymentButtons(h.tree).length, 0);
});

test("lost access during browser restoration clears old payment data and choices", async () => {
  const h = mount({ initialData: fixture("OPEN"), handler: () => Response.json({ ok: false, code: "UNAUTHENTICATED" }, { status: 401 }) });
  await h.pageShow(true);
  assert.deepEqual(h.requests.map(row => row.method), ["GET"]);
  assert.equal(h.navigations.length, 0); assert.equal(h.madeKeys, 0);
  assert.match(text(h.tree), /Please sign in again/);
  assert.doesNotMatch(text(h.tree), /€9\.99/); assert.equal(paymentButtons(h.tree).length, 0);
  assert.equal(h.button("Refresh status").props.disabled, true);
});

test("changing the theme is local UI state and creates no checkout request", () => {
  const h = mount();
  assert.equal(h.tree.props["data-theme"], "dark");
  nodes(h.tree).find(n => n.props["aria-label"] === "Switch to light mode").props.onClick(); h.render();
  assert.equal(h.tree.props["data-theme"], "light");
  nodes(h.tree).find(n => n.props["aria-label"] === "Switch to dark mode").props.onClick(); h.render();
  assert.equal(h.tree.props["data-theme"], "dark"); assert.equal(h.requests.length, 0);
});

test("unmount aborts a pending refresh and late results cannot write into the retired screen", async () => {
  let release; const h = mount({ handler: () => new Promise(resolve => { release = resolve; }) });
  const pending = h.button("Refresh status").props.onClick(); h.render(); h.unmount();
  assert.equal(h.requests[0].signal.aborted, true);
  release(Response.json(fixture("COMPLETE"))); await pending;
  assert.equal(h.writesAfterUnmount, 0); assert.equal(h.navigations.length, 0);
});

const radios = tree => nodes(tree).filter(n => n.type === "input" && n.props.type === "radio");
test("monthly and yearly choices display test totals, update locally and submit the selected interval", async () => {
  const initialData = dual();
  const h = mount({ initialData, handler: request => {
    if (request.method === "GET") return Response.json(initialData);
    const { requestKey: _, ...attempt } = fixture("OPEN").attempt;
    return Response.json({ ok: true, attempt, checkoutUrl: "https://checkout.stripe.com/c/pay/cs_test_fixture" });
  } });
  assert.match(text(h.tree), /No real payment is taken/);
  assert.match(text(h.tree), /Monthly€9\.99Yearly€99\.00/);
  assert.match(text(h.tree), /€9\.99 each month/);
  assert.ok(nodes(h.tree).some(n => n.type === "fieldset" && n.props["aria-labelledby"] === "membership-plan-heading"));
  assert.deepEqual(radios(h.tree).map(n => [n.props.value, n.props.checked]), [["month", true], ["year", false]]);
  radios(h.tree)[1].props.onChange(); h.render();
  assert.match(text(h.tree), /€99\.00 each year/);
  assert.deepEqual(radios(h.tree).map(n => n.props.checked), [false, true]);
  assert.equal(h.requests.length, 0);
  await h.click("Start test checkout");
  assert.deepEqual(JSON.parse(h.requests.at(-1).body), { requestKey: key, interval: "year", catalogVersion: initialData.catalogVersion });
  assert.deepEqual(h.navigations, ["https://checkout.stripe.com/c/pay/cs_test_fixture"]);
});

test("a stale checkout shows the revised totals and requires a fresh selection before continuing", async () => {
  const updated = { ...dual(), catalogVersion: "b".repeat(64) };
  updated.plans[1].unitAmountMinor = 11900;
  const h = mount({ initialData: dual(), handler: () => Response.json(updated) });
  radios(h.tree)[1].props.onChange(); h.render();
  await h.click("Start test checkout");
  assert.match(text(h.tree), /Your checkout changed/);
  assert.equal(paymentButtons(h.tree).length, 0);
  await h.click("Refresh status");
  assert.match(text(h.tree), /Yearly€119\.00/);
  assert.match(text(h.tree), /Choose a billing cycle to confirm the current price/);
  assert.deepEqual(radios(h.tree).map(n => n.props.checked), [false, false]);
  assert.equal(paymentButtons(h.tree).length, 0);
  radios(h.tree)[1].props.onChange(); h.render();
  assert.match(text(h.tree), /€119\.00 each year/);
  assert.equal(paymentButtons(h.tree).length, 1);
  assert.deepEqual(h.requests.map(r => r.method), ["GET", "GET"]);
  assert.equal(h.navigations.length, 0);
  assert.equal(h.madeKeys, 0);
});

test("a saved annual checkout shows the full yearly price, with no switch on resume or completion", async () => {
  for (const status of ["OPEN", "CREATING", "COMPLETE", "REVIEW_REQUIRED", "EXPIRED", "CLOSED_NO_SESSION"]) {
    const h = mount({ initialData: dual(status), returnKind: "return" });
    assert.equal(h.requests.length, 0);
    assert.match(text(h.tree), /Returning from Stripe does not confirm payment/);
    if (["EXPIRED", "CLOSED_NO_SESSION"].includes(status)) {
      assert.equal(radios(h.tree).length, 2);
      assert.equal(radios(h.tree)[1].props.checked, true);
    } else {
      assert.match(text(h.tree), /€99\.00per year/);
      assert.doesNotMatch(text(h.tree), /€9\.99|per month/);
      assert.equal(radios(h.tree).length, 0);
    }
  }
});

test("annual choices and amounts disappear when private shopper access is lost", async () => {
  const h = mount({ initialData: dual(), handler: () => new Response(null, { status: 403 }) });
  radios(h.tree)[1].props.onChange(); h.render();
  await h.click("Refresh status");
  assert.equal(radios(h.tree).length, 0);
  assert.doesNotMatch(text(h.tree), /€|Yearly|Monthly/);
  assert.equal(paymentButtons(h.tree).length, 0);
});
