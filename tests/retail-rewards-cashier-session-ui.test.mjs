import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import * as checkoutUi from "../lib/retail-rewards/checkout-ui.mjs";
import * as shopperUi from "../lib/retail-rewards/shopper-ui.mjs";
import * as offerUi from "../lib/retail-rewards/offer-ui.mjs";
import * as reversalUi from "../lib/retail-rewards/reversal-ui.mjs";
import * as checkoutQr from "../lib/retail-rewards/checkout-qr.mjs";

const require = createRequire(import.meta.url), React = require("react"), babel = require("next/dist/compiled/babel/core");
const source = readFileSync(new URL("../app/dashboard/retail/rewards/redeem/CheckoutClient.js", import.meta.url), "utf8");
const componentCode = babel.transformSync(source, { filename: "CheckoutClient.js", babelrc: false, configFile: false,
  envName: "test", presets: [require.resolve("next/babel")] }).code;
const CODE = "a".repeat(64);
const REVIEW = { offerTitle: "Synthetic private coupon", shopName: "Synthetic shop", revision: 1,
  tokenExpiresAt: "2026-11-30T12:00:00.000Z", claimExpiresAt: "2026-11-30T12:00:00.000Z",
  terms: { type: "PERCENT_OFF", percentBps: 1000, currency: "EUR", minimumSpendMinor: 5000,
    usage: "REUSABLE", perShopperLimit: 2, perShopperDailyLimit: 1,
    startsAt: "2026-11-01T00:00:00.000Z", endsAt: "2026-11-30T12:00:00.000Z", timezone: "Europe/Malta",
    legalTerms: "Synthetic private purchase conditions", exclusions: "Synthetic exclusions", combinable: false,
    pausedClaimsPolicy: "HONOUR_ISSUED" } };

function mountCashier({ status = 401, initialData = { ok: true, locations: [{ id: "shop-one", name: "Synthetic shop" }], page: 1, hasMore: false } } = {}) {
  const calls = [], cells = [], effects = [], camera = { stops: 0, disposes: 0, callbacks: null }; let cursor = 0, tree, keys = 0;
  const hooks = { ...React,
    useState(initial) { const index = cursor++; if (!(index in cells)) cells[index] = typeof initial === "function" ? initial() : initial;
      return [cells[index], value => { cells[index] = typeof value === "function" ? value(cells[index]) : value; }]; },
    useRef(value) { const index = cursor++; if (!(index in cells)) cells[index] = { current: value }; return cells[index]; },
    useEffect(fn, deps) { const index = cursor++, previous = cells[index];
      if (!previous || deps.some((value, at) => !Object.is(value, previous.deps[at]))) effects.push(() => { previous?.cleanup?.(); cells[index] = { deps, cleanup: fn() }; }); }
  };
  const css = { __esModule: true, default: new Proxy({}, { get: (_, name) => String(name) }) };
  const scannerFactory = callbacks => { camera.callbacks = callbacks; return {
    start() { callbacks.onState("SCANNING"); return true; },
    stop() { camera.stops++; callbacks.onState("CANCELLED"); },
    dispose() { camera.disposes++; callbacks.onState("CANCELLED"); }
  }; };
  const transport = async (path, options) => {
    calls.push({ path, body: options.body ? JSON.parse(options.body) : null });
    if (path.endsWith("/validate")) return Response.json({ ok: true, review: REVIEW });
    if (path.endsWith("/redeem")) return status === 401 ? new Response(null, { status }) :
      status === 403 ? new Response("{invalid-json", { status }) : Response.json({ ok: false, code: "UNAVAILABLE" }, { status });
    throw new Error("Unexpected synthetic route");
  };
  const mocks = { react: hooks, "@/lib/retail-rewards/checkout-ui.mjs": checkoutUi,
    "@/lib/retail-rewards/shopper-ui.mjs": shopperUi, "@/lib/retail-rewards/offer-ui.mjs": offerUi,
    "@/lib/retail-rewards/reversal-ui.mjs": reversalUi, "@/lib/retail-rewards/checkout-qr.mjs": checkoutQr,
    "@/lib/retail-rewards/checkout-scanner.mjs": { createCheckoutScanner() { throw new Error("Real camera adapter must not run"); }, scannerStatusMessage: () => "Synthetic scan" },
    "./checkout.module.css": css };
  const module = { exports: {} };
  vm.runInNewContext(componentCode, { module, exports: module.exports, AbortController, Response, setTimeout, clearTimeout,
    document: { hidden: false }, crypto: { randomUUID: () => `00000000-0000-4000-8000-${String(++keys).padStart(12, "0")}` },
    require(name) { if (Object.hasOwn(mocks, name)) return mocks[name]; if (name.startsWith("react/jsx-")) return require(name);
      if (name.startsWith("@babel/runtime/")) return require(`next/dist/compiled/${name}`); throw new Error(`Unexpected dependency ${name}`); } });
  const render = () => { cursor = 0; tree = module.exports.default({ initialData, transport, scannerFactory }); while (effects.length) effects.shift()(); };
  const nodes = () => { const found = []; const visit = value => { if (Array.isArray(value)) return value.forEach(visit); if (!value || typeof value !== "object") return;
    found.push(value); visit(value.props?.children); }; visit(tree); return found; };
  const find = predicate => nodes().find(predicate);
  render(); render();
  return { camera, calls, render, nodes, find, unmount() { for (const cell of cells) cell?.cleanup?.(); },
    codeField: () => find(node => node.type === "input" && node.props.name === "checkoutCode"),
    reviewPanel: () => find(node => node.type === "section" && node.props["aria-label"] === "Review coupon before redemption"),
    signIn: () => find(node => node.type === "a" && node.props.href === "/dashboard/retail/rewards" && node.props.children === "Return to Rewards"),
    async beginRedemption() {
      find(node => node.type === "select").props.onChange({ target: { value: "shop-one" } }); render();
      find(node => node.type === "button" && node.props.children === "Start camera").props.onClick(); render();
      this.codeField().props.onChange({ target: { value: CODE } }); render();
      await nodes().filter(node => node.type === "form")[0].props.onSubmit({ preventDefault() {} }); render();
      assert.ok(this.reviewPanel(), "Expected synthetic coupon review");
      find(node => node.type === "input" && node.props.type === "text").props.onChange({ target: { value: "50.00" } }); render();
      find(node => node.type === "input" && node.props.type === "checkbox").props.onChange({ target: { checked: true } }); render();
      this.redeemHandler = nodes().filter(node => node.type === "form")[1].props.onSubmit;
      await this.redeemHandler({ preventDefault() {} }); render();
    }
  };
}

for (const status of [401, 403]) test(`cashier clears private review after native ${status} and rejects late scan callbacks`, async t => {
  const h = mountCashier({ status }); t.after(() => h.unmount());
  await h.beginRedemption();
  assert.equal(h.reviewPanel(), undefined); assert.equal(h.codeField(), undefined);
  assert.equal(h.nodes().some(node => node.type === "input" && node.props.type === "text"), false);
  assert.equal(h.nodes().some(node => node.type === "select"), false);
  assert.ok(h.signIn()); assert.ok(h.camera.disposes > 0);
  const before = h.calls.length; h.camera.callbacks.onToken(CODE); h.render();
  await h.redeemHandler({ preventDefault() {} }); h.render();
  assert.equal(h.codeField(), undefined); assert.equal(h.calls.length, before);
});

test("temporary checkout failure retains review, purchase and one retry key", async t => {
  const h = mountCashier({ status: 503 }); t.after(() => h.unmount());
  await h.beginRedemption(); assert.ok(h.reviewPanel()); assert.equal(h.codeField().props.value, CODE); assert.equal(h.signIn(), undefined);
  await h.nodes().filter(node => node.type === "form")[1].props.onSubmit({ preventDefault() {} }); h.render();
  const attempts = h.calls.filter(row => row.path.endsWith("/redeem"));
  assert.equal(attempts.length, 2); assert.deepEqual(attempts[0].body, attempts[1].body);
});

test("initial denied access never mounts private shop choices", t => {
  const h = mountCashier({ initialData: { ok: false, code: "UNAUTHENTICATED", locations: [{ id: "private", name: "Private shop" }] } }); t.after(() => h.unmount());
  assert.equal(h.nodes().some(node => node.type === "select"), false); assert.ok(h.signIn());
});
