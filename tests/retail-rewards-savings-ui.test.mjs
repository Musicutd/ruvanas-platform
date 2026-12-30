import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import * as contracts from "../lib/retail-rewards/shopper-savings-contracts.mjs";
import * as shopper from "../lib/retail-rewards/shopper-ui.mjs";
import * as checkout from "../lib/retail-rewards/checkout-ui.mjs";
import * as checkoutPolicy from "../lib/retail-rewards/checkout-contracts.mjs";
import * as shopperPolicy from "../lib/retail-rewards/shopper-contracts.mjs";
import { createShopperMobilePreview } from "./fixtures/shopper-mobile-preview.mjs";

const require = createRequire(import.meta.url), React = require("react"), babel = require("next/dist/compiled/babel/core");
const css = { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) };
function compile(file) { return babel.transformSync(readFileSync(new URL(`../app/rewards/${file}`, import.meta.url), "utf8")
  .replace(/await import\(("[^"\n]+")\)/g, "require($1)"), {
  filename: file, babelrc: false, configFile: false, envName: "test", presets: [require.resolve("next/babel")]
}).code; }
const chromeCode = compile("ShopperChrome.js"), componentCode = compile("ShopperSavingsClient.js");
function evaluate(code, mocks, env = {}, browser = {}) {
  const module = { exports: {} };
  vm.runInNewContext(code, { ...browser, module, exports: module.exports, Intl, AbortController, setTimeout, clearTimeout, process: { env },
    require(name) { if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name.startsWith("react/jsx-")) return require(name);
      if (name.startsWith("@babel/runtime/")) return require(`next/dist/compiled/${name}`);
      throw new Error(`Unexpected UI dependency ${name}`); },
    fetch() { throw new Error("No network allowed in UI tests"); }
  }); return module.exports;
}
const chrome = evaluate(chromeCode, { react: React, "./shopper-discovery.module.css": css });
const mocks = { "@/lib/retail-rewards/shopper-savings-contracts.mjs": contracts,
  "@/lib/retail-rewards/shopper-ui.mjs": shopper, "@/lib/retail-rewards/checkout-ui.mjs": checkout,
  "./ShopperChrome": chrome, "./shopper-discovery.module.css": css, "./shopper-savings.module.css": css };
const NOW = "2026-11-22T12:00:00.000Z";
function fixture(mode = "positive") {
  const preview = createShopperMobilePreview({ clock: () => new Date(NOW), delayMs: 0 });
  preview.state.savingsMode = mode; return preview.initialSavings();
}
function stripeFixture(interval = "month") {
  const amountMinor = interval === "month" ? 1500 : 15000;
  const initial = fixture();
  const payment = { kind: "PAYMENT", amountMinor, occurredAt: "2026-10-20T13:15:00.000Z" };
  return { ...initial, paymentEvidence: "STRIPE_TEST_SUBSCRIPTION",
    history: { currency: "EUR", interval, entries: [payment] },
    currencies: [{ ...initial.currencies[0], subscriptionPaidMinor: amountMinor, netBenefitMinor: 2500 - amountMinor }]
  };
}
function children(tree) { return tree && typeof tree.type === "function" ? tree.type(tree.props) : tree?.props?.children; }
function nodes(tree) { return Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" && tree.props ? [tree, ...nodes(children(tree))] : []; }
function text(tree) { return Array.isArray(tree) ? tree.map(text).join("") : tree && typeof tree === "object" ? text(children(tree)) : typeof tree === "string" || typeof tree === "number" ? String(tree) : ""; }
function mount({ initialData = fixture(), handler, browser, ...extra } = {}) {
  const cells = [], effects = [], requests = []; let cursor = 0, tree, unmounted = false, afterUnmount = 0;
  const hooks = { ...React,
    useState(initial) { const i = cursor++; if (!(i in cells)) cells[i] = typeof initial === "function" ? initial() : initial;
      return [cells[i], value => { if (unmounted) afterUnmount++; cells[i] = typeof value === "function" ? value(cells[i]) : value; }]; },
    useRef(value) { const i = cursor++; if (!(i in cells)) cells[i] = { current: value }; return cells[i]; },
    useEffect(fn, deps) { const i = cursor++, old = cells[i]; if (!old || deps.some((v, n) => !Object.is(v, old.deps[n]))) effects.push(() => { old?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; }); }
  };
  const Component = evaluate(componentCode, { ...mocks, react: hooks }, {}, browser).default;
  const props = { initialData, ...extra, transport: async (path, options) => { requests.push({ path, ...options }); return handler ? handler(requests.at(-1), requests) : Response.json(fixture()); } };
  const render = () => { cursor = 0; tree = Component(props); while (effects.length) effects.shift()(); return tree; };
  const button = () => nodes(tree).find(n => n.type === "button" && /^(Refresh savings|Checking…)$/.test(text(n)));
  const refresh = async () => { const pending = button().props.onClick(); render(); await pending; render(); };
  const unmount = () => { unmounted = true; for (const cell of cells) cell?.cleanup?.(); };
  render(); render(); return { props, render, button, refresh, unmount, requests, get tree() { return tree; }, get afterUnmount() { return afterUnmount; } };
}

function complimentaryFixture(discounts = []) {
  const checkedAt = "2028-02-29T12:00:00.000Z";
  const receipts = discounts.map((discountMinor, i) => ({ id: "receipt-" + i, currency: "EUR", discountMinor,
    shopperId: "free-member", occurredAt: checkedAt, reversedAt: null }));
  return contracts.withComplimentarySavings(contracts.projectShopperSavings({ shopperId: "free-member", checkedAt, receipts }));
}

test("complimentary members see the last Malta day and no fee before using a voucher", () => {
  const h = mount({ initialData: complimentaryFixture() });
  const content = text(h.tree);
  for (const phrase of ["Complimentary membership", "Valid through 20 March 2028 (Malta time)", "No automatic renewal",
    "No membership fee", "Your savings start here", "Explore vouchers"]) assert.ok(content.includes(phrase), phrase);
  assert.doesNotMatch(content, /not available|settled subscription|payment history|Stripe|€0\.00/i);
  assert.equal(h.requests.length, 0);
  h.unmount();
});

test("complimentary members see their net benefit and zero fee until access is denied", async () => {
  const h = mount({ initialData: complimentaryFixture([600, 650]), handler: () => Response.json({ ok: false, code: "FORBIDDEN" }, { status: 403 }) });
  const content = text(h.tree);
  for (const label of ["Coupon savings€12.50", "Membership fee€0.00", "+€12.50", "an extra €12.50 in your pocket",
    "Your membership is free"]) assert.ok(content.includes(label), label);
  assert.doesNotMatch(content, /payment history|subscription paid|not available/i);
  await h.refresh();
  assert.doesNotMatch(text(h.tree), /Complimentary|membership fee|€12\.50|20 March 2028/i);
  assert.match(text(h.tree), /access could not be confirmed/);
  h.unmount();
});

test("complimentary membership keeps the fee visible but does not claim incomplete net savings", () => {
  const h = mount({ initialData: complimentaryFixture([600, null]) });
  assert.match(text(h.tree), /Your net benefitNot available yet/);
  assert.match(text(h.tree), /Coupon savings€6\.00/);
  assert.match(text(h.tree), /Membership fee€0\.00/);
  assert.doesNotMatch(text(h.tree), /extra €|payment total is not available/);
  h.unmount();
});

test("savings renders the requested example and separate shopper navigation without a request", () => {
  const h = mount({ previewOnly: true }), content = text(h.tree);
  for (const expected of ["My savings", "Subscription paid€15.00", "Coupon savings€25.00", "+€10.00", "With Ruvanas, you have an extra €10.00 in your pocket so far.", "LOCAL PREVIEW"]) assert.ok(content.includes(expected), expected);
  assert.equal(h.requests.length, 0);
  assert.deepEqual(nodes(h.tree).filter(n => n.props["aria-current"] === "page").map(text), ["My savings"]);
  assert.equal(nodes(h.tree).filter(n => n.type === "form" || n.type === "input").length, 0);
});

test("monthly Stripe history shows each settled fee and refund in Malta time, with the verified net benefit", () => {
  const initialData = stripeFixture();
  initialData.history.entries.unshift(
    { kind: "REFUND", amountMinor: 500, occurredAt: "2026-11-21T11:10:00.000Z" },
    { kind: "PAYMENT", amountMinor: 1500, occurredAt: "2026-11-20T13:15:00.000Z" }
  );
  Object.assign(initialData.currencies[0], { subscriptionPaidMinor: 2500, netBenefitMinor: 0 });
  const h = mount({ initialData }), content = text(h.tree);
  assert.match(content, /Stripe test mode.*No real money moved/);
  assert.match(content, /Monthly membership · EUR/);
  assert.match(content, /Subscription paid€25\.00Payments after refunds/);
  assert.match(content, /Your net benefit€0\.00.*have covered your subscription/);
  const entries = nodes(h.tree).filter(n => n.type === "li" && n.props["data-kind"]);
  assert.deepEqual(entries.map(row => nodes(row).find(n => n.type === "time").props.dateTime),
    initialData.history.entries.map(item => item.occurredAt));
  assert.match(text(entries[0]), /Refund21 Nov 2026.*12:10−€5\.00/);
  assert.match(text(entries[1]), /Payment20 Nov 2026.*14:15€15\.00/);
  assert.match(text(entries[2]), /Payment20 Oct 2026.*15:15€15\.00/);
  assert.equal(h.requests.length, 0);
});

test("yearly membership appears in the savings currency only, with no implied benefit for another currency", () => {
  const initialData = stripeFixture("year");
  initialData.currencies.push({ ...initialData.currencies[0], currency: "USD", subscriptionPaidMinor: null, netBenefitMinor: null });
  const h = mount({ initialData });
  assert.match(text(h.tree), /Yearly membership · EUR/);
  const currencyText = currency => text(nodes(h.tree).find(n => n.props["aria-label"] === `${currency} savings`));
  assert.match(currencyText("EUR"), /Your net benefit−€125\.00.*Coupon savings€25\.00.*Subscription paid€150\.00/);
  assert.match(currencyText("USD"), /Your net benefitNot available yet.*Only savings in EUR.*Billed in EUR/);
  assert.doesNotMatch(currencyText("USD"), /€150|Subscription paid\$/);
  assert.equal(nodes(h.tree).filter(n => n.props.id === "payment-history").length, 1);
});

test("refresh includes the full membership history, then clears it on a denial or missing evidence", async () => {
  const initialData = stripeFixture();
  const extended = stripeFixture();
  extended.history.entries = Array.from({ length: 7 }, (_, index) => ({
    ...initialData.history.entries[0], occurredAt: new Date(Date.UTC(2026, 9 - index, 20, 13, 15)).toISOString()
  }));
  Object.assign(extended.currencies[0], { subscriptionPaidMinor: 10500, netBenefitMinor: -8000 });
  const responses = [Response.json(extended), new Response(null, { status: 401 }), Response.json(fixture("unavailable"))];
  const h = mount({ initialData, handler: () => responses.shift() });
  assert.match(text(h.tree), /Your net benefit\+€10\.00/);
  await h.refresh();
  assert.match(text(h.tree), /Subscription paid€105\.00/);
  assert.match(text(h.tree), /Earlier transactions \(2\)/);
  assert.equal(nodes(h.tree).filter(n => n.props["data-kind"] === "PAYMENT").length, 7);
  const pending = h.button().props.onClick(); h.render();
  assert.doesNotMatch(text(h.tree), /Stripe test mode|Payment history|€15|€105/);
  await pending; h.render();
  assert.match(text(h.tree), /Sign in with your shopper account/);
  assert.doesNotMatch(text(h.tree), /Payment history|€15|€105/);
  await h.refresh();
  assert.match(text(h.tree), /Subscription paidNot available/);
  assert.doesNotMatch(text(h.tree), /Payment history|Stripe test mode|€15|€105/);
});

function browserLifecycle(hidden = false) {
  const document = Object.assign(new EventTarget(), { hidden }), window = new EventTarget();
  return {
    browser: { document, window },
    visibility(next) { document.hidden = next; document.dispatchEvent(new Event("visibilitychange")); },
    leave() { window.dispatchEvent(new Event("pagehide")); },
    show(persisted) { window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted })); }
  };
}

test("a hidden statement stays private on return until the shopper explicitly refreshes", async () => {
  const tab = browserLifecycle();
  const h = mount({ browser: tab.browser, initialData: stripeFixture(), handler: () => Response.json(stripeFixture("year")) });
  tab.show(false); h.render();
  assert.match(text(h.tree), /Monthly membership/);
  tab.visibility(true); h.render();
  assert.doesNotMatch(text(h.tree), /€|Payment history|Monthly membership/);
  await h.refresh();
  h.props.initialData = stripeFixture(); h.render(); h.render();
  tab.visibility(false); h.render();
  assert.match(text(h.tree), /payment history are hidden.*Refresh savings/);
  assert.doesNotMatch(text(h.tree), /€|Monthly membership/);
  assert.equal(h.requests.length, 0);
  await h.refresh();
  assert.equal(h.requests.length, 1);
  assert.match(text(h.tree), /Yearly membership/);
  h.unmount(); tab.visibility(true); tab.leave(); tab.show(true);
  assert.equal(h.afterUnmount, 0);
});

test("pagehide and Back discard a pending private read even if its late response ignores abort", async () => {
  const tab = browserLifecycle();
  let release;
  const h = mount({ browser: tab.browser, initialData: stripeFixture(), handler: (_, calls) =>
    calls.length === 1 ? new Promise(resolve => { release = resolve; }) : new Response(null, { status: 401 }) });
  const pending = h.button().props.onClick(); h.render();
  tab.leave(); h.render();
  assert.equal(h.requests[0].signal.aborted, true);
  assert.equal(h.button().props.disabled, false);
  tab.show(true); h.render();
  release(Response.json(stripeFixture("year"))); await pending; h.render();
  assert.equal(h.requests.length, 1);
  assert.match(text(h.tree), /payment history are hidden/);
  assert.doesNotMatch(text(h.tree), /€|Yearly membership/);
  await h.refresh();
  assert.match(text(h.tree), /Sign in with your shopper account/);
  assert.doesNotMatch(text(h.tree), /€|Stripe test mode/);
});

test("a hidden initial load or restored document alone never reuses a saved statement", () => {
  for (const hidden of [true, false]) {
    const tab = browserLifecycle(hidden);
    const h = mount({ browser: tab.browser, initialData: stripeFixture() });
    if (hidden) tab.visibility(false);
    else tab.show(true);
    h.render();
    assert.match(text(h.tree), /payment history are hidden/);
    assert.doesNotMatch(text(h.tree), /€|Stripe test mode/);
    assert.equal(h.requests.length, 0);
  }
});

test("the savings screen refuses private or inconsistent payment history", () => {
  for (const change of [{ paymentId: "PRIVATE_ID" }, { amountMinor: 9999 }]) {
    const initialData = stripeFixture();
    Object.assign(initialData.history.entries[0], change);
    const content = text(mount({ initialData }).tree);
    assert.match(content, /couldn’t verify your savings/);
    assert.doesNotMatch(content, /PRIVATE_ID|Payment history|€15|€25/);
  }
});

test("savings has no issued-voucher link when checkout is off or unspecified", () => {
  for (const enableClaims of [undefined, false]) {
    const h = mount({ enableClaims });
    const control = nodes(h.tree).find(n => ["a", "button"].includes(n.type) && text(n) === "My vouchers");
    assert.equal(control.type, "button");
    assert.equal(control.props.disabled, true);
    assert.equal(nodes(h.tree).some(n => n.props.href === "/rewards/wallet"), false);
    assert.ok(nodes(h.tree).some(n => n.props.href === "/rewards"));
    assert.ok(nodes(h.tree).some(n => n.props.href === "/rewards#account"));
    assert.match(text(h.tree), /Coupon savings€25\.00/);
    assert.equal(h.requests.length, 0);
  }
});

test("savings retains issued-voucher navigation only when checkout is explicitly enabled", () => {
  const live = mount({ enableClaims: true });
  assert.ok(nodes(live.tree).some(n => n.type === "a" && n.props.href === "/rewards/wallet" && text(n) === "My vouchers"));
  let opened = 0;
  const preview = mount({ enableClaims: true, onWallet: () => opened++ });
  const control = nodes(preview.tree).find(n => n.type === "button" && text(n) === "My vouchers");
  assert.equal(control.props.disabled, false); control.props.onClick(); assert.equal(opened, 1);
});

test("savings page uses the same effective checkout policy as the issued-voucher route", async () => {
  const code = compile("savings/page.js"), closed = new Error("NOT_FOUND");
  for (const flag of [undefined, "false", "TRUE", "true"]) {
    let loads = 0;
    const env = { RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
      RUVANAS_RETAIL_REWARDS_CHECKOUT_ENABLED: flag };
    const Page = evaluate(code, {
      react: React,
      "next/navigation": { notFound() { throw closed; } },
      "@/lib/retail-rewards/shopper-contracts.mjs": shopperPolicy,
      "@/lib/retail-rewards/checkout-contracts.mjs": checkoutPolicy,
      "@/lib/retail-rewards/shopper-savings-server": { loadShopperSavingsPage: async () => { loads++; return fixture(); } },
      "../ShopperSavingsClient": () => null
    }, env).default;
    const element = await Page(), ui = mount(element.props);
    assert.equal(nodes(ui.tree).some(n => n.props.href === "/rewards/wallet"), flag === "true");
    assert.equal(loads, 1);
    env.RUVANAS_RETAIL_REWARDS_ENABLED = "false";
    await assert.rejects(Page(), error => error === closed);
    assert.equal(loads, 1, "closed Rewards must not load shopper data");
  }
});

test("zero and negative benefits use honest copy rather than a positive savings message", () => {
  const zero = text(mount({ initialData: fixture("zero") }).tree);
  assert.match(zero, /have covered your subscription/); assert.doesNotMatch(zero, /extra .*in your pocket/);
  const negative = text(mount({ initialData: fixture("negative") }).tree);
  assert.match(negative, /−€10\.00/); assert.match(negative, /€10\.00 away from covering/); assert.doesNotMatch(negative, /extra .*in your pocket/);
});

test("unavailable subscription evidence leaves paid and net unknown while displaying recorded coupon savings", () => {
  const h = mount({ initialData: fixture("unavailable") }), content = text(h.tree);
  assert.match(content, /Subscription paidNot available/); assert.match(content, /Coupon savings€25\.00/);
  assert.match(content, /Your net benefitNot available yet/); assert.doesNotMatch(content, /extra .*in your pocket|Subscription paid€0/);
});

test("unvalued discounts do not produce a claimed net benefit and currencies stay separate", () => {
  const unknown = text(mount({ initialData: fixture("unknown") }).tree);
  assert.match(unknown, /1 redeemed offer has no recorded money value/); assert.match(unknown, /cannot be calculated yet/);
  assert.doesNotMatch(unknown, /extra .*in your pocket/);
  const multi = mount({ initialData: fixture("multiple") });
  assert.equal(nodes(multi.tree).filter(n => n.props["aria-label"] === "EUR savings").length, 1);
  assert.equal(nodes(multi.tree).filter(n => n.props["aria-label"] === "USD savings").length, 1);
  assert.doesNotMatch(text(multi.tree), /converted|exchange rate/i);
});

test("no recorded activity does not invent zero subscription payments", () => {
  const h = mount({ initialData: fixture("empty") });
  assert.match(text(h.tree), /No coupon savings have been recorded/);
  assert.match(text(h.tree), /subscription payment total is not available/);
  assert.doesNotMatch(text(h.tree), /€0|extra .*in your pocket/);
  const verified = fixture("empty"); verified.paymentEvidence = "VERIFIED_COMPLETE";
  const checked = text(mount({ initialData: verified }).tree);
  assert.match(checked, /No settled subscription payments/i);
  assert.doesNotMatch(checked, /payment total is not available/);
});

test("refresh makes one private GET with no identity supplied and renders the validated new snapshot", async () => {
  const h = mount({ handler(request) { assert.equal(request.path, "/api/rewards/savings"); assert.equal(request.method, "GET");
    assert.equal(request.credentials, "same-origin"); assert.equal(request.cache, "no-store"); assert.equal(request.body, undefined);
    const result = fixture(); result.checkedAt = result.period.through = "2026-11-22T12:05:00.000Z"; return Response.json(result); } });
  await h.refresh(); assert.equal(h.requests.length, 1); assert.equal(h.button().props.disabled, false);
  assert.ok(nodes(h.tree).some(n => n.type === "time" && n.props.dateTime === "2026-11-22T12:05:00.000Z"));
});

test("pending and failed refreshes hide previous totals and raw server details", async () => {
  let release;
  const h = mount({ handler: () => new Promise(resolve => { release = resolve; }) });
  const pending = h.button().props.onClick(); h.render();
  assert.equal(h.button().props.disabled, true); assert.doesNotMatch(text(h.tree), /€25|€15|extra .*in your pocket/);
  release(Response.json({ ok: false, code: "UNAVAILABLE", error: "PRIVATE_DATABASE_DETAIL" }, { status: 503 }));
  await pending; h.render(); assert.match(text(h.tree), /couldn’t verify your savings/);
  assert.doesNotMatch(text(h.tree), /PRIVATE_DATABASE_DETAIL|€25|€15/);
  assert.ok(nodes(h.tree).some(n => n.props.role === "alert" && n.props.tabIndex === -1));
});

test("malformed or inconsistent snapshots and extra private fields fail closed", async () => {
  for (const alter of [v => { v.secret = "DO_NOT_DISPLAY"; }, v => { v.currencies[0].netBenefitMinor = 99999; },
    v => { v.currencies[0].currency = "BAD"; }, v => { v.checkedAt = "invalid"; },
    v => { v.paymentEvidence = "UNAVAILABLE"; }, v => { v.currencies[0].shopperEmail = "private@example.invalid"; }]) {
    const invalid = fixture(); alter(invalid);
    const h = mount({ handler: () => Response.json(invalid) }); await h.refresh();
    assert.match(text(h.tree), /couldn’t verify your savings/); assert.doesNotMatch(text(h.tree), /DO_NOT_DISPLAY|private@example|€25|€15/);
    const initial = mount({ initialData: invalid }); assert.doesNotMatch(text(initial.tree), /DO_NOT_DISPLAY|private@example|€25|€15/);
  }
});

test("late refresh results cannot overwrite a newer snapshot", async () => {
  const pending = [];
  const h = mount({ handler: () => new Promise(resolve => pending.push(resolve)) });
  const first = h.button().props.onClick(); h.render(); const second = h.button().props.onClick(); h.render();
  assert.equal(h.requests[0].signal.aborted, true);
  pending[1](Response.json(fixture("negative"))); await second; h.render();
  pending[0](Response.json(fixture())); await first; h.render();
  assert.match(text(h.tree), /−€10\.00/); assert.doesNotMatch(text(h.tree), /extra .*in your pocket/);
});

test("unmount aborts in-flight reads and prevents retired component writes", async () => {
  let release;
  const h = mount({ handler: () => new Promise(resolve => { release = resolve; }) });
  const pending = h.button().props.onClick(); h.unmount(); assert.equal(h.requests[0].signal.aborted, true);
  release(Response.json(fixture())); await pending; assert.equal(h.afterUnmount, 0);
});

test("a changed server snapshot cancels old refresh and never accepts its late result", async () => {
  let release;
  const h = mount({ handler: () => new Promise(resolve => { release = resolve; }) });
  const pending = h.button().props.onClick(); h.render();
  h.props.initialData = fixture("unavailable"); h.render(); h.render();
  assert.equal(h.requests[0].signal.aborted, true);
  release(Response.json(fixture())); await pending; h.render();
  assert.match(text(h.tree), /Subscription paidNot available/); assert.doesNotMatch(text(h.tree), /extra .*in your pocket/);
});

test("auth and closed-feature errors expose only safe shopper guidance", async () => {
  // Native denials take precedence over a possibly missing or misleading body.
  // A feature-off HTTP 403 deliberately receives the same safe access guidance.
  for (const [status, code, expected] of [
    [401, "UNAUTHENTICATED", /Sign in with your shopper account/],
    [403, "FORBIDDEN", /Sign in again before checking your savings/],
    [403, "FEATURE_DISABLED", /Sign in again before checking your savings/],
    [429, "RATE_LIMITED", /wait a moment/]
  ]) {
    const h = mount({ handler: () => Response.json({ ok: false, code, error: "PRIVATE_DETAIL" }, { status }) });
    await h.refresh(); assert.match(text(h.tree), expected); assert.doesNotMatch(text(h.tree), /PRIVATE_DETAIL|€25|€15/);
  }
});

test("savings clears private totals on native denials without parsing the body", async () => {
  for (const [status, body, expected] of [
    [401, null, /Sign in with your shopper account/],
    [403, "{PRIVATE_DETAIL", /Sign in again before checking your savings/],
    [403, JSON.stringify(fixture()), /Sign in again before checking your savings/]
  ]) {
    const response = new Response(body, { status });
    const h = mount({ handler: () => response });
    await h.refresh();
    assert.match(text(h.tree), expected);
    assert.doesNotMatch(text(h.tree), /PRIVATE_DETAIL|€25|€15|extra .*in your pocket/);
    assert.equal(response.bodyUsed, false);
  }
});

test("a server-supplied feature-off snapshot retains its specific safe guidance", () => {
  const h = mount({ initialData: { ok: false, code: "FEATURE_DISABLED", error: "PRIVATE_DETAIL" } });
  assert.match(text(h.tree), /not available right now/);
  assert.doesNotMatch(text(h.tree), /PRIVATE_DETAIL|€25|€15/);
  assert.equal(h.requests.length, 0);
});

test("all synthetic savings scenarios satisfy the same strict production DTO", async () => {
  const preview = createShopperMobilePreview({ clock: () => new Date(NOW), delayMs: 0 });
  for (const mode of ["positive", "unavailable", "negative", "zero", "unknown", "multiple", "empty"]) {
    preview.state.savingsMode = mode;
    assert.ok(contracts.safeShopperSavingsSnapshot(preview.initialSavings()), mode);
    assert.ok(contracts.safeShopperSavingsSnapshot(await preview.transport("/api/rewards/savings")), mode);
  }
  assert.equal(preview.requests.every(row => row.method === "GET" && row.path === "/api/rewards/savings"), true);
});
