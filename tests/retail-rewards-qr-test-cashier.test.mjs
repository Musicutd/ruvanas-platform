import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import * as checkoutUi from "../lib/retail-rewards/checkout-ui.mjs";
import * as qrTestUi from "../lib/retail-rewards/qr-test-ui.mjs";
import { checkoutQrPayload } from "../lib/retail-rewards/checkout-qr.mjs";

const require = createRequire(import.meta.url);
const React = require("react"), babel = require("next/dist/compiled/babel/core");
const source = readFileSync(new URL("../app/dashboard/retail/rewards/redeem/QrTestCheckout.js", import.meta.url), "utf8");
const code = babel.transformSync(source, { filename: "QrTestCheckout.js", babelrc: false,
  configFile: false, envName: "test", presets: [require.resolve("next/babel")] }).code;
const first = "a".repeat(64), fresh = "b".repeat(64), other = "c".repeat(64);
const one = { id: "shop-one", name: "Test shop" }, two = { id: "shop-two", name: "Other shop" };
const initial = { ok: true, qrTestOnly: true, locations: [one], page: 1, hasMore: false };
const accepted = (pairId = "d".repeat(64), scanId = "1".repeat(64)) => Response.json({
  ok: true, qrTestOnly: true, review: { tokenExpiresAt: "2026-12-18T16:05:00.000Z",
    qrTest: { pairId, scanId, issuedAt: "2026-12-18T16:00:00.000Z", checkedAt: "2026-12-18T16:00:00.000Z" } }
});
const replacement = () => accepted(undefined, "2".repeat(64));
const rejected = () => Response.json({ ok: false, code: "CLAIM_UNAVAILABLE", qrTestOnly: true,
  qrTest: { scanId: "1".repeat(64), missingAt: "2026-12-18T16:00:00.000Z" } }, { status: 404 });

// Use the real cashier component, QR state transitions and checkout HTTP client.
// Only browser hooks, camera events, time and the HTTP responses are synthetic.
function cashier(t, responses, initialData = initial) {
  const cells = [], effects = [], timers = new Map(), calls = [];
  const document = Object.assign(new EventTarget(), { hidden: false }), window = new EventTarget();
  let cursor, tree, camera;
  const hooks = { ...React,
    useState(value) {
      const i = cursor++;
      if (!(i in cells)) cells[i] = typeof value === "function" ? value() : value;
      return [cells[i], next => { cells[i] = typeof next === "function" ? next(cells[i]) : next; }];
    },
    useRef(value) { const i = cursor++; return cells[i] ??= { current: value }; },
    useEffect(fn, deps) {
      const i = cursor++, prior = cells[i];
      if (!prior || deps.some((d, j) => !Object.is(d, prior.deps[j]))) effects.push(() => {
        prior?.cleanup?.(); cells[i] = { deps, cleanup: fn() };
      });
    }
  };
  const css = { __esModule: true, default: {} };
  const mocks = { react: hooks, "./checkout.module.css": css, "./qr-test.module.css": css,
    "@/lib/retail-rewards/checkout-ui.mjs": checkoutUi, "@/lib/retail-rewards/qr-test-ui.mjs": qrTestUi,
    "@/lib/retail-rewards/checkout-scanner.mjs": { scannerStatusMessage: state => state } };
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, document, window, AbortController,
    setTimeout(fn, delay) { timers.set(fn, delay); return fn; }, clearTimeout: fn => timers.delete(fn),
    require(name) {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name.startsWith("react/jsx-")) return require(name);
      if (name.startsWith("@babel/runtime/")) return require(`next/dist/compiled/${name}`);
      throw new Error(`Unexpected dependency ${name}`);
    }
  });
  function scannerFactory(callbacks) {
    camera = { ...callbacks, disposed: false,
      start() { callbacks.onState("SCANNING"); },
      stop() { callbacks.onState("CANCELLED"); },
      dispose() { this.disposed = true; }
    };
    return camera;
  }
  const transport = async (path, options) => {
    calls.push({ path, method: options.method, body: JSON.parse(options.body), signal: options.signal });
    return responses.shift();
  };
  const nodes = () => {
    const result = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (React.isValidElement(node)) { result.push(node); visit(node.props.children); }
    }
    visit(tree); return result;
  };
  const find = type => nodes().find(node => node.type === type);
  const button = name => nodes().find(node => node.type === "button" && node.props.children === name);
  function render() {
    cursor = 0;
    tree = module.exports.default({ initialData, scannerFactory, transport });
    while (effects.length) effects.shift()();
    const field = find("input");
    if (field) field.ref.current ??= { value: "" };
    if (find("h2")?.props.children === "QR test passed") {
      assert.ok(!nodes().some(n => n.props.children === "Checking…"));
    }
    assert.ok(nodes().every(n => n.type !== "input" || n.props.type === "password"));
    assert.ok(nodes().every(n => !/Confirm redemption|Retry the same redemption|Qualifying purchase amount|[a-f0-9]{64}/.test(
      typeof n.props.children === "string" ? n.props.children : "")));
  }
  render();
  t.after(() => {
    for (const cell of cells) cell?.cleanup?.();
    assert.equal(timers.size, 0);
    for (const call of calls) {
      assert.equal(call.path, "/api/retail-rewards/checkout/validate");
      assert.equal(call.method, "POST");
      assert.deepEqual(Object.keys(call.body).sort(), ["locationId", "token"]);
    }
  });
  return {
    render, calls, find, button, document, window, get camera() { return camera; },
    heading() { return find("h2")?.props.children; },
    alert() { return nodes().find(n => n.props.role === "alert")?.props.children; },
    async click(label) {
      const b = button(label); assert.ok(b && !b.props.disabled, label);
      await b.props.onClick(); render();
    },
    async scan(label, token) { await this.click(label); await camera.onToken(token); render(); },
    async enter(value) {
      const field = find("input"); assert.ok(field && !field.props.disabled);
      const input = field.ref.current; input.value = value;
      await find("form").props.onSubmit({ preventDefault() {} });
      assert.equal(input.value, ""); render();
    },
    select(id) { find("select").props.onChange({ target: { value: id } }); render(); },
    expire() { const timer = [...timers].find(([, ms]) => ms === 300_000); assert.ok(timer); timer[0](); render(); }
  };
}

test("guided cashier checks the retained original, then accepts only a different matching replacement", async t => {
  const h = cashier(t, [accepted(), accepted(), rejected(), accepted("e".repeat(64)), replacement()]);
  assert.equal(h.heading(), "Scan the first QR");
  await h.scan("Scan first QR", first);
  assert.equal(h.heading(), "First QR accepted");
  assert.equal(h.find("input"), undefined);
  assert.equal(h.find("select"), undefined);
  await h.click("Check original again");
  assert.match(h.alert(), /original still works/);
  assert.equal(h.heading(), "First QR accepted");
  await h.click("Check original again");
  assert.equal(h.heading(), "Original QR rejected");
  await h.scan("Scan replacement", first);
  assert.match(h.alert(), /first QR/);
  assert.equal(h.calls.length, 3);
  await h.scan("Scan replacement", other);
  assert.match(h.alert(), /don’t match/);
  assert.equal(h.heading(), "Original QR rejected");
  await h.scan("Scan replacement", fresh);
  assert.equal(h.heading(), "QR test passed");
  assert.equal(h.find("form"), undefined);
  assert.equal(h.find("video"), undefined);
  assert.deepEqual(h.calls.map(c => c.body), [first, first, first, other, fresh].map(token => ({ token, locationId: one.id })));
  await h.click("Start again");
  assert.equal(h.heading(), "Scan the first QR");
});

test("a first scan at the wrong shop cannot pass, and private manual entry works at the right shop", async t => {
  const h = cashier(t, [rejected(), accepted(), rejected(), replacement()], { ...initial, locations: [one, two] });
  assert.equal(h.button("Scan first QR").props.disabled, true);
  h.select(two.id);
  await h.enter(first);
  assert.match(h.alert(), /not available/);
  assert.equal(h.heading(), "Scan the first QR");
  h.select(one.id);
  await h.enter("incomplete");
  assert.equal(h.calls.length, 1);
  await h.enter(checkoutQrPayload(first));
  await h.click("Check original again");
  await h.enter(fresh);
  assert.equal(h.heading(), "QR test passed");
  assert.deepEqual(h.calls.map(c => c.body.locationId), [two.id, one.id, one.id, one.id]);
});

test("cancelled and hidden camera callbacks cannot send a stale scan", async t => {
  const h = cashier(t, []);
  await h.click("Scan first QR");
  const cancelled = h.camera;
  await h.click("Cancel scanning");
  await cancelled.onToken(first); h.render();
  assert.equal(h.calls.length, 0);
  await h.click("Scan first QR");
  const hidden = h.camera;
  h.document.hidden = true; h.document.dispatchEvent(new Event("visibilitychange")); h.render();
  assert.equal(hidden.disposed, true);
  h.document.hidden = false;
  await hidden.onToken(first); h.render();
  assert.equal(h.calls.length, 0);
  assert.equal(h.heading(), "Scan the first QR");
});

test("leaving the page aborts pending rechecks and ignores a late rejection", async t => {
  let finish;
  const h = cashier(t, [accepted(), new Promise(resolve => { finish = resolve; })]);
  await h.scan("Scan first QR", first);
  const pending = h.click("Check original again");
  h.render(); assert.equal(h.button("Check original again").props.disabled, true);
  h.window.dispatchEvent(new Event("pagehide")); h.render();
  assert.equal(h.calls[1].signal.aborted, true);
  finish(rejected()); await pending;
  assert.equal(h.heading(), "Scan the first QR");
  assert.equal(h.button("Scan replacement"), undefined);
});

for (const status of [401, 403]) test(`session denial ${status} clears the cashier test and blocks late scans`, async t => {
  const h = cashier(t, [accepted(), new Response(null, { status })]);
  await h.scan("Scan first QR", first);
  await h.click("Check original again");
  assert.equal(h.heading(), "QR test unavailable");
  assert.equal(h.find("select"), undefined);
  assert.equal(h.find("button"), undefined);
  await h.camera.onToken(fresh); h.render();
  assert.equal(h.calls.length, 2);
});

test("temporary failure cannot advance a check and expiry clears the original", async t => {
  const h = cashier(t, [accepted(), new Response(null, { status: 503 })]);
  await h.scan("Scan first QR", first);
  await h.click("Check original again");
  assert.equal(h.heading(), "First QR accepted");
  assert.match(h.alert(), /try again/);
  h.expire();
  assert.equal(h.heading(), "Scan the first QR");
  assert.match(h.alert(), /Time ran out/);
});

test("missing test mode never displays a checkout form or exposes shops", t => {
  const h = cashier(t, [], { ...initial, qrTestOnly: false });
  assert.equal(h.heading(), "QR test unavailable");
  assert.equal(h.find("form"), undefined);
  assert.equal(h.find("select"), undefined);
});
