import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import { checkoutAmountMinor, checkoutAttempt, checkoutMessage, checkoutRequest } from "../lib/retail-rewards/checkout-ui.mjs";
import * as checkoutUi from "../lib/retail-rewards/checkout-ui.mjs";
import * as shopperUi from "../lib/retail-rewards/shopper-ui.mjs";
import * as offerUi from "../lib/retail-rewards/offer-ui.mjs";
import * as reversalUi from "../lib/retail-rewards/reversal-ui.mjs";
import { createShopperMobilePreview } from "./fixtures/shopper-mobile-preview.mjs";

test("checkout amounts use exact integer cents and reject ambiguous purchase input", () => {
  for (const [input, expected] of [["0", 0], ["50", 5000], [" 50.10 ", 5010], ["0.01", 1], ["1000000.00", 100000000]]) assert.equal(checkoutAmountMinor(input), expected);
  for (const input of ["", ".5", "1e3", "-5", "50,00", "00.50", "12.345", "Infinity", "1000000.01", "9007199254740992", 50]) assert.equal(checkoutAmountMinor(input), null);
});
test("retry retains one ephemeral key for identical payload and creates another for changed payload", () => {
  let n = 0; const key = () => `sample-key-${++n}`;
  const first = checkoutAttempt(null, { shopSlug: "sample", expectedRevision: 1 }, key);
  assert.equal(checkoutAttempt(first, { shopSlug: "sample", expectedRevision: 1 }, key), first);
  const changed = checkoutAttempt(first, { shopSlug: "sample", expectedRevision: 2 }, key);
  assert.notEqual(changed.key, first.key); assert.equal(n, 2);
});
test("request errors use fixed messages rather than service text or secrets", async () => {
  await assert.rejects(checkoutRequest(async () => ({ ok: false, code: "LIMIT_REACHED", error: "private-token-here" }), "/api/rewards/claims"), error => error.code === "LIMIT_REACHED" && !error.message.includes("private-token"));
  assert.equal(checkoutMessage("PRIVATE-TOKEN"), checkoutMessage(undefined));
});
test("write adapter keeps token in JSON with same-origin credentials and no query authority", async () => {
  const calls = [];
  const result = await checkoutRequest(async (path, options) => { calls.push({ path, options }); return { ok: true }; }, "/api/retail-rewards/checkout/validate", { method: "POST", body: { token: "a".repeat(64), locationId: "sample-location" } });
  assert.equal(result.ok, true); assert.equal(calls[0].path.includes("?"), false); assert.equal(calls[0].options.credentials, "same-origin");
  assert.equal(calls[0].options.headers["Content-Type"], "application/json"); assert.equal(JSON.parse(calls[0].options.body).token.length, 64);
});

test("an aborted credential request rejects a late successful response even when transport ignores cancellation", async () => {
  const controller = new AbortController(); let resolveResponse, observedSignal;
  const pending = checkoutRequest(async (_path, options) => {
    observedSignal = options.signal;
    return new Promise(resolve => { resolveResponse = resolve; });
  }, "/api/rewards/claims/synthetic-claim/credential", { method: "POST", body: {}, signal: controller.signal });
  const rejected = assert.rejects(pending, { message: "Request cancelled" });
  controller.abort();
  assert.equal(observedSignal.aborted, true);
  resolveResponse(Response.json({ ok: true, token: "a".repeat(64), tokenExpiresAt: "2099-01-01T00:05:00.000Z" }));
  await rejected;
});

test("cancellation while a response body is pending also prevents late credential delivery", async () => {
  const controller = new AbortController(); let resolveBody;
  const pending = checkoutRequest(async () => ({ ok: true, json: () => new Promise(resolve => { resolveBody = resolve; }) }),
    "/api/rewards/claims/synthetic-claim/credential", { method: "POST", body: {}, signal: controller.signal });
  const rejected = assert.rejects(pending, { message: "Request cancelled" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof resolveBody, "function"); controller.abort();
  resolveBody({ ok: true, token: "b".repeat(64) });
  await rejected;
});

for (const [status, body] of [[401, JSON.stringify({ error: "Rewards pilot sign-in required." })], [401, null], [403, null], [403, "{invalid-json"]]) {
  test(`checkout requests normalize native HTTP ${status} without reading an ${body === null ? "empty" : "unexpected"} body`, async () => {
    const response = new Response(body, { status });
    await assert.rejects(checkoutRequest(async () => response, "/api/retail-rewards/checkout/redeem"), error => error.code === (status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN"));
    assert.equal(response.bodyUsed, false);
  });
}

test("checkout temporary failures retain their nonterminal code and retry payload", async () => {
  const payload = { token: "a".repeat(64), locationId: "synthetic-shop", idempotencyKey: "synthetic-attempt" }, calls = [];
  let retry = false;
  const transport = async (_path, options) => { calls.push(options.body); return retry ? Response.json({ ok: true }) : Response.json({ ok: false, code: "UNAVAILABLE" }, { status: 503 }); };
  await assert.rejects(checkoutRequest(transport, "/api/retail-rewards/checkout/redeem", { method: "POST", body: payload }), error => error.code === "UNAVAILABLE");
  retry = true; await checkoutRequest(transport, "/api/retail-rewards/checkout/redeem", { method: "POST", body: payload });
  assert.equal(calls[0], calls[1]);
});

// Real standalone /rewards/wallet parent, with synthetic hooks/transport. The
// separate offline-browser acceptance checks actual React child unmount/DOM.
const require = createRequire(import.meta.url), React = require("react"), babel = require("next/dist/compiled/babel/core");
const claimsCode = babel.transformSync(readFileSync(new URL("../app/rewards/ShopperClaimsClient.js", import.meta.url), "utf8"), {
  filename: "ShopperClaimsClient.js", babelrc: false, configFile: false, envName: "test", presets: [require.resolve("next/babel")]
}).code;
function mountIssuedWallet(transport, { qrTestOnly = false, reviewOnly = false, offer = null, schedule = setTimeout, hasMore = false, initialCode } = {}) {
  const fixture = createShopperMobilePreview({ clock: () => new Date("2031-04-16T07:30:00Z"), delayMs: 0 }); fixture.loadSampleWallet();
  const initialData = fixture.initialWallet(), cells = [], effects = []; let cursor = 0, tree;
  initialData.hasMore = hasMore;
  if (initialCode) Object.assign(initialData, { ok: false, code: initialCode });
  if (qrTestOnly) initialData.qrTestOnly = true;
  if (reviewOnly) initialData.reviewOnly = true;
  const document = new EventTarget(), window = new EventTarget();
  const hooks = { ...React,
    useState(initial) { const i = cursor++; if (!(i in cells)) cells[i] = typeof initial === "function" ? initial() : initial; return [cells[i], value => { cells[i] = typeof value === "function" ? value(cells[i]) : value; }]; },
    useRef(value) { const i = cursor++; if (!(i in cells)) cells[i] = { current: value }; return cells[i]; },
    useEffect(fn, deps) { const i = cursor++, previous = cells[i]; if (!previous || deps.some((value, at) => !Object.is(value, previous.deps[at]))) effects.push(() => { previous?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; }); }
  };
  const css = { __esModule: true, default: new Proxy({}, { get: (_, name) => String(name) }) };
  const mocks = { react: hooks, "@/lib/retail-rewards/shopper-ui.mjs": shopperUi, "@/lib/retail-rewards/offer-ui.mjs": offerUi,
    "./useVoucherClock": { useVoucherClock() {} },
    "@/lib/retail-rewards/checkout-ui.mjs": checkoutUi, "@/lib/retail-rewards/reversal-ui.mjs": reversalUi,
    "@/lib/retail-rewards/checkout-qr.mjs": { renderCheckoutQr() {} }, "./ShopperChrome": { ShopperHeader: () => null, ShopperNav: () => null },
    "./shopper-claims.module.css": css, "./shopper-discovery.module.css": css };
  const module = { exports: {} };
  vm.runInNewContext(claimsCode, { module, exports: module.exports, document, window, AbortController, setTimeout: schedule, clearTimeout,
    crypto: { randomUUID: () => "123e4567-e89b-42d3-a456-426614174000" },
    require(name) { if (Object.hasOwn(mocks, name)) return mocks[name]; if (name.startsWith("react/jsx-")) return require(name); if (name.startsWith("@babel/runtime/")) return require(`next/dist/compiled/${name}`); throw new Error(`Unexpected dependency ${name}`); } });
  const render = () => {
    cursor = 0;
    tree = offer ? module.exports.ClaimOfferAction({ offer, shopSlug: "urban-edit", qrTestOnly, reviewOnly, transport })
      : module.exports.default({ initialData, reviewOnly, transport });
    while (effects.length) effects.shift()();
  };
  const nodes = (root = tree) => { const found = []; function visit(value) { if (Array.isArray(value)) return value.forEach(visit); if (!value || typeof value !== "object") return; found.push(value); visit(value.props?.children); } visit(root); return found; };
  render(); render();
  return { initialData, render, document, window, unmount() { for (const cell of cells) cell?.cleanup?.(); },
    getCoupon: () => nodes().find(node => node.type === "button" && node.props.children === "Get test coupon"),
    detail() {
      render();
      const child = this.issued();
      if (!child) return [];
      const detail = child.type(child.props);
      while (effects.length) effects.shift()();
      return nodes(detail);
    },
    nodes,
    cards: () => nodes().filter(node => node.type?.name === "WalletClaimCard"),
    issued: () => nodes().find(node => node.type?.name === "IssuedClaim"),
    back: () => nodes().find(node => node.type === "button" && node.props.children === "← Back to my vouchers"),
    refresh: () => nodes().find(node => node.type === "button" && node.props.children === "Refresh vouchers"),
    signIn: () => nodes().find(node => node.type === "a" && node.props.href === "/rewards/sign-in"),
    open() { const card = this.cards()[0]; card.props.onOpen(card.props.claim); render(); return this.issued(); } };
}

test("issued page search and receipt filters stay local, preserve the current page and never request a code", async t => {
  const paths = [];
  const h = mountIssuedWallet(async (path, options) => {
    paths.push([path, options.method]);
    return Response.json({ ...h.initialData, page: 2, hasMore: false, claims: h.initialData.claims.slice(4) });
  }, { hasMore: true });
  t.after(() => h.unmount());
  const button = name => h.nodes().find(n => n.type === "button" &&
    (Array.isArray(n.props.children) ? n.props.children[0] : n.props.children) === name);
  const search = () => h.nodes().find(n => n.type === "input" && n.props.type === "search");
  const states = () => h.cards().map(n => n.props.state);
  assert.deepEqual(states(), ["READY", "READY", "REDEEMED", "REVERSED", "EXPIRED", "UNAVAILABLE"]);
  search().props.onChange({ target: { value: "  HOME  " } }); h.render();
  assert.deepEqual(states(), ["REVERSED", "UNAVAILABLE"]);
  button("Receipts").props.onClick(); h.render();
  assert.deepEqual(states(), ["REVERSED"]);
  assert.equal(button("Receipts").props["aria-pressed"], true);
  assert.deepEqual(paths, []);
  assert.equal(button("Next →").props.disabled, false);
  await button("Next →").props.onClick(); h.render();
  assert.equal(search().props.value, "  HOME  ");
  assert.deepEqual(states(), ["REVERSED"]);
  h.open();
  assert.ok(h.detail().some(n => n.type?.name === "Receipt"));
  assert.ok(!h.detail().some(n => n.type === "button" && n.props.children === "Show checkout code"));
  await h.back().props.onClick(); h.render();
  assert.deepEqual(states(), ["REVERSED"]);
  button("Clear filters").props.onClick(); h.render();
  assert.equal(search().props.value, "");
  assert.deepEqual(states(), ["REVERSED", "UNAVAILABLE"]);
  assert.deepEqual(paths, [["/api/rewards/claims?page=2", "GET"], ["/api/rewards/claims?page=2", "GET"]]);
});

test("a receipt keeps its original benefit and weekdays, and shows the separate allowance after a correction", t => {
  const h = mountIssuedWallet(() => assert.fail("receipt details must not request credentials"));
  t.after(() => h.unmount());
  const fixture = createShopperMobilePreview({ clock: () => new Date("2026-10-25T00:55:00Z"), delayMs: 0 });
  const original = fixture.loadSampleWallet().claims[0];
  assert.equal(original.usage.remaining, 7);
  assert.ok(fixture.redeemLatest());
  const redeemed = fixture.initialWallet().claims[0];
  assert.ok(fixture.reverseLatest());
  const reversed = fixture.initialWallet().claims[0];
  reversed.receipt.reversal.reversedAt = "2026-10-25T01:05:00Z";
  const text = node => React.isValidElement(node) ? text(node.props.children)
    : Array.isArray(node) ? node.map(text).join("") : typeof node === "string" ? node : "";
  const select = h.cards()[0].props.onOpen;
  function detail(claim) {
    select(claim);
    const nodes = h.detail();
    assert.ok(!nodes.some(n => n.type?.name === "ClaimUsage" || n.type?.name === "CheckoutQr" || n.props.children === "Show checkout code"));
    const receipt = nodes.find(n => n.type?.name === "Receipt");
    const content = receipt.type(receipt.props);
    const explore = h.nodes(content).some(n => n.type?.name === "ExploreOffers");
    return { html: text(content), explore };
  }
  const confirmed = detail(redeemed);
  assert.match(confirmed.html, /6 of 10 uses left/);
  const corrected = detail(reversed);
  assert.match(corrected.html, /7 of 10 uses left/);
  assert.match(corrected.html, /02:55 GMT\+2.*02:05 GMT\+1/);
  assert.match(corrected.html, /old code stays used/);
  assert.equal(corrected.explore, true);
  const manual = h.initialData.claims.find(c => c.status === "REDEEMED");
  manual.receipt.offerTitle = "Lunch special";
  manual.receipt.discountMinor = null;
  Object.assign(manual.terms, { title: "Lunch special", type: "BOGO", buyQuantity: 2, getQuantity: 1, percentBps: null, eligibleWeekdays: [1, 3] });
  const exhausted = detail(manual);
  assert.match(exhausted.html, /Buy 2, get 1 free.*Mon, Wed.*Applied manually by the shop.*0 of 10 uses left/);
  assert.doesNotMatch(exhausted.html, /Not valid today|new voucher/);
  assert.equal(exhausted.explore, false);
  const unknown = detail({ ...manual, usage: undefined });
  assert.match(unknown.html, /Refresh My vouchers/);
  assert.doesNotMatch(unknown.html, /0 of 10 uses/);
  assert.equal(unknown.explore, false);
});

test("a denied page read clears the issued search, results and filters", async t => {
  const h = mountIssuedWallet(async () => new Response(null, { status: 403 }));
  t.after(() => h.unmount());
  const input = h.nodes().find(n => n.type === "input" && n.props.type === "search");
  input.props.onChange({ target: { value: "urban edit" } }); h.render();
  assert.equal(h.cards().length, 2);
  await h.refresh().props.onClick(); h.render();
  assert.ok(h.signIn());
  assert.equal(h.cards().length, 0);
  assert.equal(h.nodes().some(n => n.type === "input" || n.props?.["aria-pressed"] !== undefined), false);
});

test("an initial expired session immediately hides the list and links to sign-in", async t => {
  const h = mountIssuedWallet(() => assert.fail("no request after denial"), { initialCode: "UNAUTHENTICATED" });
  t.after(() => h.unmount());
  assert.ok(h.signIn());
  assert.ok(h.refresh().props.disabled);
  assert.equal(h.cards().length, 0);
  assert.equal(h.nodes().some(n => n.props.type === "search"), false);
  await h.refresh().props.onClick();
});

test("refresh releases a stuck read after 15 seconds and ignores its late list", async t => {
  let release, timeout, count = 0;
  const h = mountIssuedWallet(() => ++count === 1 ? new Promise(resolve => { release = resolve; })
    : { ...h.initialData, claims: h.initialData.claims.slice(0, 1) },
  { schedule(fn, delay) { assert.equal(delay, 15000); timeout = fn; } });
  t.after(() => h.unmount());
  const first = h.refresh().props.onClick(); h.render();
  assert.ok(h.refresh().props.disabled);
  timeout(); await first; h.render();
  assert.equal(h.refresh().props.disabled, false);
  assert.ok(h.nodes().some(n => n.props.role === "alert" && /timed out/.test(n.props.children)));
  await h.refresh().props.onClick(); h.render();
  assert.equal(h.cards().length, 1);
  release(h.initialData); await new Promise(resolve => setImmediate(resolve)); h.render();
  assert.equal(h.cards().length, 1);
});

test("returning from an issued voucher reads the current claim status instead of restoring the old list", async t => {
  const h = mountIssuedWallet(async (path, options) => {
    assert.equal(path, "/api/rewards/claims?page=1"); assert.equal(options.method, "GET");
    assert.equal(options.cache, "no-store"); assert.equal(options.credentials, "same-origin");
    return Response.json({ ...h.initialData, claims: [h.initialData.claims.find(claim => claim.status === "REDEEMED")] });
  });
  t.after(() => h.unmount());
  h.open(); await h.back().props.onClick(); h.render();
  assert.equal(h.issued(), undefined); assert.equal(h.cards().length, 1);
  assert.equal(h.cards()[0].props.claim.status, "REDEEMED");
});

for (const [status, code] of [[401, "UNAUTHENTICATED"], [403, "FORBIDDEN"], [403, "NOT_ENTITLED"], [404, "FEATURE_DISABLED"]]) {
  test(`standalone issued wallet clears every private claim after credential denial ${code}`, async t => {
    let calls = 0;
    const h = mountIssuedWallet(async () => { calls++; return Response.json({ ok: false, code }, { status }); }); t.after(() => h.unmount());
    assert.equal(h.cards().length, 6); const issued = h.open();
    await assert.rejects(issued.props.transport("/api/rewards/claims/synthetic/credential", { method: "POST" }), /Request cancelled/); h.render();
    assert.equal(h.issued(), undefined); assert.equal(h.cards().length, 0);
    assert.equal(h.refresh().props.disabled, true); assert.ok(h.signIn());
    issued.props.onUpdate(h.initialData.claims[0]); h.render(); assert.equal(h.issued(), undefined);
    await h.refresh().props.onClick(); assert.equal(calls, 1);
  });
}

for (const [label, response] of [
  ["middleware JSON without an envelope", () => Response.json({ error: "Rewards pilot sign-in required." }, { status: 401 })],
  ["empty 401", () => new Response(null, { status: 401 })],
  ["empty 403", () => new Response(null, { status: 403 })],
  ["malformed 403 JSON", () => new Response("{not-json", { status: 403, headers: { "Content-Type": "application/json" } })]
]) {
  test(`standalone issued wallet fails closed for ${label}`, async t => {
    const h = mountIssuedWallet(async () => response()); t.after(() => h.unmount());
    const issued = h.open();
    await assert.rejects(issued.props.transport("/api/rewards/claims/synthetic/credential", { method: "POST" }), /Request cancelled/); h.render();
    assert.equal(h.issued(), undefined); assert.equal(h.cards().length, 0); assert.equal(h.refresh().props.disabled, true); assert.ok(h.signIn());
  });
}

test("standalone denial from an in-flight credential invalidates a pending wallet list", async t => {
  let releaseCredential, releaseWallet;
  const h = mountIssuedWallet(path => new Promise(resolve => { if (path.endsWith("/credential")) releaseCredential = resolve; else releaseWallet = resolve; })); t.after(() => h.unmount());
  const issued = h.open();
  const credential = assert.rejects(issued.props.transport("/api/rewards/claims/synthetic/credential", { method: "POST" }), /Request cancelled/);
  const wallet = h.refresh().props.onClick(); h.render();
  releaseCredential(Response.json({ ok: false, code: "FORBIDDEN" }, { status: 403 })); await credential; h.render();
  releaseWallet(Response.json(h.initialData)); await wallet; h.render();
  assert.equal(h.cards().length, 0); assert.equal(h.issued(), undefined); assert.equal(h.refresh().props.disabled, true); assert.ok(h.signIn());
});

test("standalone denied wallet refresh rejects a credential success arriving afterward", async t => {
  let releaseCredential;
  const h = mountIssuedWallet(path => path.endsWith("/credential") ? new Promise(resolve => { releaseCredential = resolve; })
    : Response.json({ ok: false, code: "UNAUTHENTICATED" }, { status: 401 })); t.after(() => h.unmount());
  const issued = h.open();
  const credential = assert.rejects(issued.props.transport("/api/rewards/claims/synthetic/credential", { method: "POST" }), /Request cancelled/);
  await h.refresh().props.onClick(); h.render();
  releaseCredential(Response.json({ ok: true, claim: h.initialData.claims[0], token: "c".repeat(64) })); await credential;
  issued.props.onUpdate(h.initialData.claims[0]); h.render();
  assert.equal(h.cards().length, 0); assert.equal(h.issued(), undefined); assert.ok(h.signIn());
});

test("temporary issued-wallet outages do not permanently invalidate access", async t => {
  let unavailable = true;
  const h = mountIssuedWallet(() => unavailable ? Response.json({ ok: false, code: "UNAVAILABLE" }, { status: 503 }) : Response.json(h.initialData)); t.after(() => h.unmount());
  const issued = h.open();
  await assert.rejects(checkoutRequest(issued.props.transport, "/api/rewards/claims/synthetic/credential", { method: "POST" }), error => error.code === "UNAVAILABLE"); h.render();
  assert.ok(h.issued()); assert.equal(h.signIn(), undefined); assert.equal(h.refresh().props.disabled, false);
  await h.refresh().props.onClick(); h.render(); assert.equal(h.refresh().props.disabled, false);
  unavailable = false; await h.refresh().props.onClick(); h.render();
  assert.equal(h.cards().length, 6); assert.equal(h.signIn(), undefined);
});

// Drive the actual wallet and issued-coupon handlers. These are synthetic
// credentials only. The scanner/decoder tests exercise QR pixels separately.
const version = (left, right) => left.repeat(64) + "." + right.repeat(64);
const firstVersion = version("c", "e"), replacementVersion = version("d", "f");
function qrWallet(t, next, qrTestOnly = true, schedule) {
  const paths = [], expires = new Date(Date.now() + 60_000).toISOString();
  const wallet = mountIssuedWallet(async (path, options) => {
    assert.equal(options.headers["X-Ruvanas-QR-Test"], qrTestOnly ? "2" : undefined);
    paths.push(path);
    const body = { ok: true, claim: wallet.initialData.claims[0], token: (paths.length === 1 ? "a" : "b").repeat(64),
      tokenExpiresAt: expires, ...(qrTestOnly && { qrTestOnly: true, qrVersion: paths.length === 1 ? firstVersion : replacementVersion }) };
    return next?.(paths.length, body, options) ?? body;
  }, { qrTestOnly, schedule });
  t.after(() => wallet.unmount());
  wallet.open(); wallet.detail();
  return { wallet, paths,
    button: text => wallet.detail().find(n => n.type === "button" && n.props.children === text),
    prompts: () => wallet.detail().filter(n => n.type === "p").map(n => React.Children.toArray(n.props.children).join("")).join(" "),
    current: () => wallet.detail().find(n => n.type?.name === "CheckoutQr")?.props.token,
    heading: () => wallet.detail().find(n => n.type === "h4")?.props.children };
}

test("the shopper offer opens a test coupon only for a matching checkout mode", async t => {
  for (const qrTestOnly of [true, false]) {
    const calls = [];
    const action = mountIssuedWallet(async (path, options) => {
      assert.equal(options.headers["X-Ruvanas-QR-Test"], "2");
      calls.push([path, options.method]);
      return { ok: true, qrTestOnly, claim: action.initialData.claims[0] };
    }, { offer: { slug: "urban-edit-ten", revision: 1 }, qrTestOnly: true });
    t.after(() => action.unmount());
    await action.getCoupon().props.onClick(); action.render();
    assert.deepEqual(calls, [["/api/rewards/claims", "POST"]]);
    if (qrTestOnly) assert.equal(action.issued().props.qrTestOnly, true);
    else assert.equal(action.issued(), undefined);
  }
});

test("shopper waits for first-scan acceptance and shows the replacement for one cashier scan, including after a retry", async t => {
  const h = qrWallet(t, n => { if (n === 2) throw new TypeError(); });
  assert.match(h.prompts(), /Scan first QR.*Keep both screens open/);
  await h.button("Show first QR").props.onClick();
  assert.match(h.prompts(), /Wait for “First QR accepted”.*“Get a fresh code” once/);
  assert.doesNotMatch(h.prompts(), /Scan replacement|Check original again/);
  await h.button("Get a fresh code").props.onClick();
  assert.match(h.prompts(), /Keep both screens open.*Replacement QR ready/);
  assert.doesNotMatch(h.prompts(), /Scan replacement|Check original again|Tap “Retry replacement”/);
  await h.button("Retry replacement").props.onClick();
  assert.match(h.prompts(), /Scan replacement.*Keep it visible.*result/);
  assert.doesNotMatch(h.prompts(), /Check original again|Get a fresh code|QR test passed/);
});

test("shopper QR check rotates once, hides checkout actions and leaves voucher usage untouched", async t => {
  const h = qrWallet(t), before = structuredClone(h.wallet.issued().props.claim.usage);
  assert.equal(h.button("Show checkout code"), undefined);
  await h.button("Show first QR").props.onClick();
  assert.equal(h.heading(), "First QR ready");
  assert.equal(h.current(), "a".repeat(64));
  const rotate = h.button("Get a fresh code").props.onClick;
  await Promise.all([rotate(), rotate()]);
  assert.equal(h.heading(), "Replacement QR ready");
  assert.match(h.prompts(), /Scan replacement/);
  assert.equal(h.current(), "b".repeat(64));
  assert.equal(h.button("Get a fresh code"), undefined);
  assert.deepEqual(h.paths, Array(2).fill(`/api/rewards/claims/${h.wallet.initialData.claims[0].id}/credential`));
  assert.deepEqual(h.wallet.issued().props.claim.usage, before);
  assert.equal(h.wallet.issued().props.claim.receipt, null);
  h.button("Hide code").props.onClick();
  assert.equal(h.current(), undefined);
  assert.ok(h.button("Show first QR"));
  assert.match(h.prompts(), /cashier.*“Start again”/);
});

for (const [label, invalidVersion] of [
  ["legacy", "c".repeat(64)],
  ["uppercase", version("C", "e")],
  ["short", firstVersion.slice(0, -1)],
  ["extra segment", firstVersion + "." + "a".repeat(64)],
  ["wrong separator", firstVersion.replace(".", ":")],
  ["non-string", [firstVersion]]
]) {
  test(`shopper rejects a ${label} first test version without showing or replacing the QR`, async t => {
    const h = qrWallet(t, (n, body) => ({ ...body, qrVersion: invalidVersion }));
    await h.button("Show first QR").props.onClick();
    assert.equal(h.current(), undefined);
    assert.equal(h.button("Get a fresh code"), undefined);
    assert.equal(h.button("Retry replacement"), undefined);
    assert.match(qrAlert(h), /did not match/);
    assert.equal(h.paths.length, 1);
  });
}

for (const [label, change] of [
  ["the same code", { token: "a".repeat(64) }],
  ["a normal checkout response", { qrTestOnly: false }],
  ["an expired code", { tokenExpiresAt: "2001-01-01T00:00:00.000Z" }],
  ["an unexpected extension", { tokenExpiresAt: "2099-01-01T00:00:00.000Z" }],
  ["a repeated version", { qrVersion: firstVersion }],
  ["a legacy replacement version", { qrVersion: "d".repeat(64) }],
  ["a malformed replacement version", { qrVersion: version("d", "G") }],
  ["a missing test version", { qrVersion: undefined }]
]) {
  test(`shopper QR check never labels ${label} as a replacement`, async t => {
    const h = qrWallet(t, (n, body) => n === 2 ? { ...body, ...change } : body);
    await h.button("Show first QR").props.onClick();
    await h.button("Get a fresh code").props.onClick();
    assert.equal(h.current(), undefined);
    assert.notEqual(h.heading(), "Replacement QR ready");
    assert.ok(h.wallet.detail().some(n => n.props.role === "alert"));
  });
}

test("hiding the shopper screen discards the original code and a late replacement", async t => {
  let release, signal;
  const h = qrWallet(t, (n, body, options) => n === 1 ? body : new Promise(resolve => {
    signal = options.signal; release = () => resolve(body);
  }));
  await h.button("Show first QR").props.onClick();
  const rotate = h.button("Get a fresh code").props.onClick();
  assert.equal(h.current(), undefined);
  const { document } = h.wallet;
  document.hidden = true; document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(signal.aborted, true);
  document.hidden = false; release(); await rotate;
  assert.equal(h.current(), undefined);
  assert.ok(h.button("Show first QR"));
  assert.match(h.prompts(), /cashier.*“Start again”/);
});

for (const action of ["Hide code", "pagehide", "visibilitychange"]) {
  test(`shopper sees cashier restart guidance after ${action} clears the first QR`, async t => {
    const h = qrWallet(t);
    await h.button("Show first QR").props.onClick();
    if (action === "Hide code") h.button("Hide code").props.onClick();
    if (action === "pagehide") h.wallet.window.dispatchEvent(new Event("pagehide"));
    if (action === "visibilitychange") {
      h.wallet.document.hidden = true;
      h.wallet.document.dispatchEvent(new Event("visibilitychange"));
      h.wallet.document.hidden = false;
    }
    assert.equal(h.current(), undefined);
    assert.match(h.prompts(), /cashier.*“Start again”/);
    assert.ok(h.button("Show first QR"));
    assert.equal(h.paths.length, 1);
  });
}

const qrAlert = h => h.wallet.detail().find(n => n.props.role === "alert")?.props.children;
for (const [label, failure, message] of [
  ["lost response", () => { throw new TypeError("private-debug-value"); }, /connection/],
  ["unavailable service", () => Response.json({ ok: false, code: "UNAVAILABLE" }, { status: 503 }), /temporarily unavailable/],
  ["non-JSON response", () => new Response("<html>private-debug-value</html>"), /unreadable/],
  ["bad projection", () => Response.json({ ok: true, claim: null }), /unreadable/],
  ...["shop", "terms", "expiresAt"].map(field => [`missing voucher ${field}`, body =>
    Response.json({ ...body, claim: { ...body.claim, [field]: undefined } }), /unreadable/]),
  ["inconsistent voucher terms", body => Response.json({ ...body, claim: { ...body.claim,
    terms: { ...body.claim.terms, timezone: "Invalid/Zone" } } }), /unreadable/]
]) {
  test(`shopper recovers the same replacement after ${label} without creating a claim`, async t => {
    const sent = [];
    const h = qrWallet(t, (n, body, options) => {
      sent.push(JSON.parse(options.body));
      return n === 2 ? failure(body) : Response.json(body);
    });
    await h.button("Show first QR").props.onClick();
    await h.button("Get a fresh code").props.onClick();
    assert.equal(h.heading(), "Replacement not confirmed");
    assert.match(qrAlert(h), message);
    assert.doesNotMatch(qrAlert(h), /private-debug-value|[a-f0-9]{64}|couldn’t confirm the result/);
    assert.equal(h.current(), undefined);
    assert.equal(h.button("Show first QR"), undefined);
    await h.button("Retry replacement").props.onClick();
    assert.equal(h.heading(), "Replacement QR ready");
    assert.deepEqual(sent, [{}, { replaceVersion: firstVersion }, { replaceVersion: firstVersion }]);
    assert.ok(h.paths.every(p => p === h.paths[0] && p.endsWith("/credential")));
    assert.equal(qrAlert(h), undefined);
    assert.equal(h.wallet.issued().props.claim.receipt, null);
  });
}

test("a repeated QR with a different version cannot appear as a recovered replacement", async t => {
  const h = qrWallet(t, (n, body) => {
    if (n === 2) throw new TypeError();
    return { ...body, token: "a".repeat(64) };
  });
  await h.button("Show first QR").props.onClick();
  await h.button("Get a fresh code").props.onClick();
  await h.button("Retry replacement").props.onClick();
  assert.equal(h.current(), undefined);
  assert.match(qrAlert(h), /did not match/);
  assert.equal(h.button("Retry replacement"), undefined);
});

for (const [status, code, message, canRetry] of [
  [404, "CLAIM_UNAVAILABLE", /Refresh My vouchers/, false],
  [409, "CONFLICT", /Start again on both devices/, false],
  [429, "RATE_LIMITED", /Wait a minute/, true]
]) {
  test(`shopper QR replacement gives appropriate recovery instructions for ${code}`, async t => {
    const h = qrWallet(t, (n, body) => n === 2 ? Response.json({ ok: false, code }, { status }) : body);
    await h.button("Show first QR").props.onClick();
    await h.button("Get a fresh code").props.onClick();
    assert.match(qrAlert(h), message);
    if (status === 429) assert.doesNotMatch(h.prompts(), /Tap “Retry replacement”/);
    assert.equal(h.current(), undefined);
    assert.equal(Boolean(h.button("Retry replacement")), canRetry);
    assert.equal(Boolean(h.button("Show first QR")), !canRetry && code !== "CLAIM_UNAVAILABLE");
    assert.equal(h.paths.length, 2);
  });
}

test("a native shopper QR response needs only one body read and no stream clone", async t => {
  let reads = 0;
  const h = qrWallet(t, (n, body) => ({
    ok: true, status: 200, json: async () => { reads++; return body; },
    clone() { throw new Error("Cannot clone this stream"); }
  }));
  await h.button("Show first QR").props.onClick();
  await h.button("Get a fresh code").props.onClick();
  assert.equal(h.heading(), "Replacement QR ready");
  assert.equal(reads, 2);
});

test("timeout releases the shopper even if the request ignores abort, and its late reply cannot affect a pending retry", async t => {
  let timeout, first, retry;
  const h = qrWallet(t, (n, body) => {
    if (n === 1) return body;
    return new Promise(resolve => {
      if (n === 2) first = () => resolve({ ...body, token: "e".repeat(64) });
      else retry = () => resolve(body);
    });
  }, true, (fn, delay) => { if (delay === 15000) timeout = fn; });
  await h.button("Show first QR").props.onClick();
  const pending = h.button("Get a fresh code").props.onClick();
  assert.equal(h.heading(), "Preparing QR…");
  assert.doesNotMatch(h.prompts(), /Retry replacement|Replacement QR ready/);
  assert.equal(h.button("Retry replacement"), undefined);
  assert.equal(h.button("Start again on both devices"), undefined);
  timeout();
  assert.match(qrAlert(h), /timed out/);
  const again = h.button("Retry replacement").props.onClick();
  first(); await pending;
  assert.equal(h.heading(), "Preparing QR…");
  assert.equal(h.button("Retry replacement"), undefined);
  assert.doesNotMatch(h.prompts(), /Retry replacement|Replacement QR ready/);
  assert.equal(h.current(), undefined);
  retry(); await again;
  assert.equal(h.current(), "b".repeat(64));
  assert.equal(h.heading(), "Replacement QR ready");
});

for (const action of ["hidden", "expired", "restart"]) {
  test(`the shopper forgets an unconfirmed replacement on ${action}`, async t => {
    let expire;
    const h = qrWallet(t, n => { if (n === 2) throw new TypeError(); },
      true, (fn, delay) => { if (delay > 15000) expire = fn; });
    await h.button("Show first QR").props.onClick();
    await h.button("Get a fresh code").props.onClick();
    assert.ok(h.button("Retry replacement"));
    if (action === "hidden") {
      h.wallet.document.hidden = true;
      h.wallet.document.dispatchEvent(new Event("visibilitychange"));
      h.wallet.document.hidden = false;
    } else if (action === "expired") expire();
    else h.button("Start again on both devices").props.onClick();
    assert.equal(h.button("Retry replacement"), undefined);
    assert.ok(h.button("Show first QR"));
    assert.equal(h.current(), undefined);
    assert.equal(h.paths.length, 2);
  });
}

test("session loss during QR replacement clears the entire issued wallet", async t => {
  const h = qrWallet(t, (n, body) => n === 1 ? body : new Response(null, { status: 403 }));
  await h.button("Show first QR").props.onClick();
  await h.button("Get a fresh code").props.onClick();
  assert.equal(h.current(), undefined);
  assert.equal(h.wallet.issued(), undefined);
  assert.equal(h.wallet.cards().length, 0);
  assert.ok(h.wallet.signIn());
});

test("a replacement is removed on its expiry timer", async t => {
  let expire;
  const h = qrWallet(t, undefined, true, (fn, delay) => {
    if (delay > 15_000) expire = fn;
    else return setTimeout(fn, delay);
  });
  await h.button("Show first QR").props.onClick();
  await h.button("Get a fresh code").props.onClick();
  assert.equal(h.heading(), "Replacement QR ready");
  expire();
  assert.equal(h.current(), undefined);
  assert.ok(h.button("Show first QR"));
});

test("review-only shopper gets a test coupon and shows one code for both checks without replacement controls", async t => {
  const calls = [];
  const h = mountIssuedWallet(async (path, options) => {
    calls.push({ path, options });
    const claim = h.initialData.claims[0];
    const credential = { token: "a".repeat(64), tokenExpiresAt: new Date(Date.now() + 60_000).toISOString() };
    return Response.json({ ok: true, reviewOnly: true, claim, ...(path.endsWith("/credential") ? credential : {}) });
  }, { offer: { slug: "urban-edit-ten", revision: 1 }, reviewOnly: true });
  t.after(() => h.unmount());
  await h.getCoupon().props.onClick();
  const detail = h.detail();
  assert.equal(h.issued().props.reviewOnly, true);
  assert.equal(detail.find(node => node.type === "h4").props.children, "Review only · Redemption disabled");
  await detail.find(node => node.props.children === "Show checkout code").props.onClick();
  const issued = h.detail();
  assert.deepEqual(calls.map(call => call.path), ["/api/rewards/claims", `/api/rewards/claims/${h.issued().props.claim.id}/credential`]);
  for (const { options } of calls) {
    assert.equal(options.method, "POST");
    assert.equal(options.headers["X-Ruvanas-Review-Only"], "1");
    assert.equal(options.headers["X-Ruvanas-QR-Test"], undefined);
  }
  assert.deepEqual(JSON.parse(calls[1].options.body), {});
  assert.equal(issued.find(node => node.type?.name === "CheckoutQr").props.token, "a".repeat(64));
  assert.deepEqual(issued.filter(node => node.type === "button").map(node => node.props.children), ["Hide code"]);
  h.window.dispatchEvent(new Event("pagehide"));
  assert.equal(h.detail().find(node => node.type?.name === "CheckoutQr"), undefined);
});

for (const action of ["Hide code", "pagehide", "visibilitychange"]) {
  test(`review-only ${action} clears the code and warns before an explicit restart`, async t => {
    let requests = 0;
    const h = mountIssuedWallet(async () => Response.json({
      ok: true, reviewOnly: true, claim: h.initialData.claims[0], token: (++requests === 1 ? "a" : "b").repeat(64),
      tokenExpiresAt: new Date(Date.now() + 60_000).toISOString()
    }), { reviewOnly: true });
    t.after(() => h.unmount());
    h.open();
    const find = label => h.detail().find(node => node.props.children === label);
    await find("Show checkout code").props.onClick();
    assert.ok(find("Hide code"));
    if (action === "Hide code") find(action).props.onClick();
    else if (action === "pagehide") h.window.dispatchEvent(new Event(action));
    else {
      h.document.hidden = true;
      h.document.dispatchEvent(new Event(action));
      h.window.dispatchEvent(new Event("pagehide"));
      h.document.hidden = false;
      h.document.dispatchEvent(new Event(action));
    }
    assert.equal(requests, 1);
    const nodes = h.detail();
    assert.equal(nodes.some(node => node.type?.name === "CheckoutQr" || node.type === "output"), false);
    assert.match(nodes.find(node => node.props.role === "status").props.children, /cashier.*Clear review.*new code replaces/i);
    assert.equal(find("Show checkout code"), undefined);
    await find("Restart with a new code").props.onClick();
    assert.equal(requests, 2);
    assert.equal(h.detail().find(node => node.type?.name === "CheckoutQr").props.token, "b".repeat(64));
  });
}

test("review-only issued wallet refresh keeps the test and refuses an ordinary checkout code", async t => {
  const h = mountIssuedWallet(async path => {
    if (path === "/api/rewards/claims?page=1") return Response.json(h.initialData);
    return Response.json({ ok: true, claim: h.initialData.claims[0], token: "b".repeat(64),
      tokenExpiresAt: new Date(Date.now() + 60_000).toISOString() });
  }, { reviewOnly: true });
  t.after(() => h.unmount());
  await h.refresh().props.onClick(); h.render();
  assert.equal(h.open().props.reviewOnly, true);
  await h.detail().find(node => node.props.children === "Show checkout code").props.onClick();
  assert.equal(h.detail().find(node => node.type?.name === "CheckoutQr"), undefined);
  assert.ok(h.detail().find(node => node.props.role === "alert"));
});

for (const [label, mode] of [["ordinary", {}], ["review only", { reviewOnly: true }], ["QR test", { qrTestOnly: true }]]) {
  for (const reason of ["ALREADY_REDEEMED", "CLAIM_EXPIRED", "CLAIM_UNAVAILABLE", "no remaining uses"]) {
    test(`${label} stops offering codes when a fresh check reports ${reason}`, async t => {
      const h = mountIssuedWallet(async () => {
        if (reason !== "no remaining uses") return Response.json({ ok: false, code: reason }, { status: reason === "CLAIM_UNAVAILABLE" ? 404 : 409 });
        const claim = structuredClone(h.initialData.claims[0]);
        claim.usage = { ...claim.usage, used: claim.usage.limit, remaining: 0 };
        return { ok: true, claim, ...mode, token: "a".repeat(64), tokenExpiresAt: new Date(Date.now() + 60_000).toISOString(),
          ...(mode.qrTestOnly ? { qrVersion: firstVersion } : {}) };
      }, mode);
      t.after(() => h.unmount());
      h.open(); h.detail();
      const show = mode.qrTestOnly ? "Show first QR" : "Show checkout code";
      await h.detail().find(n => n.props.children === show).props.onClick();
      for (const hidden of [false, true, false]) {
        h.document.hidden = hidden;
        if (hidden) h.document.dispatchEvent(new Event("visibilitychange"));
        const nodes = h.detail();
        assert.ok(nodes.some(n => n.props.role === "alert"));
        assert.ok(nodes.every(n => n.type?.name !== "CheckoutQr" && n.type?.name !== "ClaimUsage" &&
          n.props.children !== show && n.props.children !== "Ready for checkout" && n.type !== "output"));
      }
    });
  }
}

test("a temporary failure still lets the shopper retry an ordinary code", async t => {
  const h = qrWallet(t, (n, body) => n === 1 ? { ok: false, code: "UNAVAILABLE" } : body, false);
  await h.button("Show checkout code").props.onClick();
  assert.equal(h.current(), undefined);
  await h.button("Show checkout code").props.onClick();
  assert.ok(h.current());
});

test("ordinary shoppers keep normal checkout with no test controls", async t => {
  const h = qrWallet(t, undefined, false);
  assert.equal(h.button("Show first QR"), undefined);
  await h.button("Show checkout code").props.onClick();
  assert.ok(h.button("Copy code"));
  assert.ok(h.button("Get a fresh code"));
  assert.equal(h.heading(), "Show this at the shop");
  assert.doesNotMatch(h.prompts(), /First QR accepted|Scan replacement/);
});
