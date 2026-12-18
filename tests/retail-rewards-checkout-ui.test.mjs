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
function mountIssuedWallet(transport) {
  const fixture = createShopperMobilePreview({ clock: () => new Date("2031-04-16T07:30:00Z"), delayMs: 0 }); fixture.loadSampleWallet();
  const initialData = fixture.initialWallet(), cells = [], effects = []; let cursor = 0, tree;
  const hooks = { ...React,
    useState(initial) { const i = cursor++; if (!(i in cells)) cells[i] = typeof initial === "function" ? initial() : initial; return [cells[i], value => { cells[i] = typeof value === "function" ? value(cells[i]) : value; }]; },
    useRef(value) { const i = cursor++; if (!(i in cells)) cells[i] = { current: value }; return cells[i]; },
    useEffect(fn, deps) { const i = cursor++, previous = cells[i]; if (!previous || deps.some((value, at) => !Object.is(value, previous.deps[at]))) effects.push(() => { previous?.cleanup?.(); cells[i] = { deps, cleanup: fn() }; }); }
  };
  const css = { __esModule: true, default: new Proxy({}, { get: (_, name) => String(name) }) };
  const mocks = { react: hooks, "@/lib/retail-rewards/shopper-ui.mjs": shopperUi, "@/lib/retail-rewards/offer-ui.mjs": offerUi,
    "@/lib/retail-rewards/checkout-ui.mjs": checkoutUi, "@/lib/retail-rewards/reversal-ui.mjs": reversalUi,
    "@/lib/retail-rewards/checkout-qr.mjs": { renderCheckoutQr() {} }, "./ShopperChrome": { ShopperHeader: () => null, ShopperNav: () => null },
    "./shopper-claims.module.css": css, "./shopper-discovery.module.css": css };
  const module = { exports: {} };
  vm.runInNewContext(claimsCode, { module, exports: module.exports, AbortController, setTimeout, clearTimeout,
    require(name) { if (Object.hasOwn(mocks, name)) return mocks[name]; if (name.startsWith("react/jsx-")) return require(name); if (name.startsWith("@babel/runtime/")) return require(`next/dist/compiled/${name}`); throw new Error(`Unexpected dependency ${name}`); } });
  const render = () => { cursor = 0; tree = module.exports.default({ initialData, transport }); while (effects.length) effects.shift()(); };
  const nodes = () => { const found = []; function visit(value) { if (Array.isArray(value)) return value.forEach(visit); if (!value || typeof value !== "object") return; found.push(value); visit(value.props?.children); } visit(tree); return found; };
  render(); render();
  return { initialData, render, unmount() { for (const cell of cells) cell?.cleanup?.(); },
    cards: () => nodes().filter(node => node.type?.name === "WalletClaimCard"),
    issued: () => nodes().find(node => node.type?.name === "IssuedClaim"),
    back: () => nodes().find(node => node.type === "button" && node.props.children === "← Back to my vouchers"),
    refresh: () => nodes().find(node => node.type === "button" && node.props.children === "Refresh vouchers"),
    signIn: () => nodes().find(node => node.type === "a" && node.props.href === "/rewards/sign-in"),
    open() { const card = this.cards()[0]; card.props.onOpen(card.props.claim); render(); return this.issued(); } };
}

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
