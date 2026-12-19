import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import * as checkoutUi from "../lib/retail-rewards/checkout-ui.mjs";
import * as reversalDtos from "../lib/retail-rewards/reversal-dtos.mjs";
import * as reversalUi from "../lib/retail-rewards/reversal-ui.mjs";
import * as shopperUi from "../lib/retail-rewards/shopper-ui.mjs";
import * as offerUi from "../lib/retail-rewards/offer-ui.mjs";
const { REVERSAL_REASON_OPTIONS, reversalMessage, reversalReasonLabel, reversalWindowOpen } = reversalUi;

test("correction reasons are fixed labels, never arbitrary input", () => {
  assert.deepEqual(REVERSAL_REASON_OPTIONS.map(option => option.value), ["WRONG_COUPON", "PURCHASE_CANCELLED", "DUPLICATE_CHECKOUT"]);
  assert.equal(reversalReasonLabel("WRONG_COUPON"), "Wrong coupon was used");
  assert.equal(reversalReasonLabel("<script>private</script>"), "Correction recorded");
});
test("local correction affordance requires server eligibility and closes at the exact deadline", () => {
  const now = Date.parse("2026-11-14T12:00:00Z"), review = { canReverse: true, receipt: { reversal: null }, deadline: new Date(now + 1).toISOString() };
  assert.equal(reversalWindowOpen(review, now), true);
  assert.equal(reversalWindowOpen(review, now + 1), false);
  assert.equal(reversalWindowOpen({ ...review, canReverse: false }, now), false);
  assert.equal(reversalWindowOpen({ ...review, receipt: { reversal: { id: "existing" } } }, now), false);
  assert.equal(reversalWindowOpen({ ...review, deadline: "invalid" }, now), false);
});
test("correction errors are fixed messages with no service detail exposure", () => {
  assert.match(reversalMessage("REVERSAL_WINDOW_CLOSED"), /24-hour correction window/);
  assert.match(reversalMessage("ALREADY_REVERSED"), /already been corrected/);
  assert.match(reversalMessage("FORBIDDEN"), /permission/);
  assert.doesNotMatch(reversalMessage("private-secret"), /private-secret/);
});

// Exercise the real component and response parser with an isolated transport.
const require = createRequire(import.meta.url), React = require("react"), babel = require("next/dist/compiled/babel/core");
const source = readFileSync(new URL("../app/dashboard/retail/rewards/corrections/CorrectionClient.js", import.meta.url), "utf8");
const componentCode = babel.transformSync(source, { filename: "CorrectionClient.js", babelrc: false, configFile: false,
  envName: "test", presets: [require.resolve("next/babel")] }).code;
const at = Date.now() - 60_000;
const original = { id: "receipt-one", redeemedAt: new Date(at).toISOString(), shopName: "Demo shop", offerTitle: "Sample offer",
  revision: 1, currency: "EUR", eligibleSpendMinor: 6000, discountMinor: 600, reversal: null };
const review = { ok: true, receipt: original, canReverse: true, deadline: new Date(at + 86_400_000).toISOString() };
const correction = { id: "correction-one", reason: "PURCHASE_CANCELLED", reversedAt: new Date(at + 1000).toISOString() };
const corrected = { ...original, reversal: correction };
const event = { preventDefault() {} };
function mountOwner(reverse, inspect = review) {
  const cells = [], calls = [], paths = [], module = { exports: {} };
  let cursor = 0, tree;
  const hooks = { ...React,
    useState(initial) { const i = cursor++; if (!(i in cells)) cells[i] = initial;
      return [cells[i], value => { cells[i] = typeof value === "function" ? value(cells[i]) : value; }]; },
    useRef(value) { const i = cursor++; return cells[i] ??= { current: value }; },
    useEffect() {} // No DOM, focus or clock ticks in this synchronous renderer.
  };
  const mocks = { react: hooks, "./corrections.module.css": {},
    "@/lib/retail-rewards/checkout-ui.mjs": checkoutUi, "@/lib/retail-rewards/reversal-dtos.mjs": reversalDtos,
    "@/lib/retail-rewards/reversal-ui.mjs": reversalUi, "@/lib/retail-rewards/shopper-ui.mjs": shopperUi,
    "@/lib/retail-rewards/offer-ui.mjs": offerUi };
  vm.runInNewContext(componentCode, { module, exports: module.exports, AbortController, setTimeout, clearTimeout,
    require(name) { if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name.startsWith("react/jsx-")) return require(name);
      if (name.startsWith("@babel/runtime/")) return require(`next/dist/compiled/${name}`);
      throw new Error(`Unexpected dependency ${name}`); } });
  const initialData = { ok: true, locations: [{ id: "shop", name: original.shopName }], page: 2, hasMore: true };
  async function transport(path, options) {
    paths.push(path);
    if (path === "/api/retail-rewards/reversals/inspect") return Response.json(inspect);
    if (path !== "/api/retail-rewards/reversals/reverse") throw new Error("Unexpected route");
    calls.push(JSON.parse(options.body)); return reverse(calls.length);
  }
  function render() { cursor = 0; tree = module.exports.default({ initialData, transport }); }
  function nodes(el) { return Array.isArray(el) ? el.flatMap(nodes) : el?.props ? [el, ...nodes(el.props.children)] : []; }
  const get = (type, index = 0) => nodes(tree).filter(el => el.type === type)[index]?.props;
  const change = (type, index, target) => { get(type, index).onChange({ target }); render(); };
  render();
  const button = label => nodes(tree).find(el => el.type === "button" && el.props.children === label)?.props;
  return { calls, paths, render, get, button, text: () => nodes(tree).flatMap(el => React.Children.toArray(el.props.children))
      .filter(v => typeof v === "string").join(" "),
    async inspect() {
      change("select", 0, { value: "shop" }); change("input", 0, { value: original.id });
      await get("form").onSubmit(event); render();
    },
    async prepare() {
      await this.inspect();
      change("select", 1, { value: correction.reason }); change("input", 1, { checked: true });
      return get("form", 1).onSubmit;
    }
  };
}

test("owner retry after a lost response keeps the original correction key and accepts the replay only once", async () => {
  const h = mountOwner(count => {
    if (count === 1) throw new Error("Response lost after commit");
    return Response.json({ ok: true, receipt: corrected });
  });
  const submit = await h.prepare();
  const [shop, id, reason, confirm] = [h.get("select"), h.get("input"), h.get("select", 1), h.get("input", 1)];
  const inspect = h.get("form").onSubmit, nextPage = h.button("More shops").onClick;
  await Promise.all([submit(event), submit(event)]); h.render();
  assert.equal(h.calls.length, 1);
  for (const control of [h.get("select"), h.get("input"), h.get("select", 1), h.get("input", 1),
    h.button("More shops"), h.button("Previous shops"), h.button("Review receipt")]) assert.equal(control.disabled, true);
  shop.onChange({ target: { value: "other-shop" } }); id.onChange({ target: { value: "other-receipt" } });
  reason.onChange({ target: { value: "WRONG_COUPON" } }); confirm.onChange({ target: { checked: false } });
  await nextPage(); await inspect(event); await submit(event); h.render();
  assert.equal(h.paths.length, 2);
  assert.equal(h.get("select").value, "shop");
  assert.equal(h.get("input").value, original.id);
  assert.match(h.text(), /Retry the same correction/);
  await h.get("form", 1).onSubmit(event); h.render();
  assert.ok(h.calls[0].idempotencyKey);
  assert.deepEqual(h.calls[1], h.calls[0]);
  assert.match(h.text(), /Correction recorded/);
  assert.match(h.text(), /correction-one/);
  assert.equal(h.get("form", 1), undefined);
  await submit(event);
  assert.equal(h.calls.length, 2);
});

test("clearing an unconfirmed correction after checking the report releases the receipt and retry key", async () => {
  const h = mountOwner(() => Response.json({ ok: true }));
  const submit = await h.prepare();
  assert.equal(h.button("Clear after checking report"), undefined);
  await submit(event); h.render();
  const retry = h.get("form", 1).onSubmit;
  h.button("Clear after checking report").onClick(); h.render();
  assert.equal(h.get("input").value, "");
  assert.equal(h.button("Review receipt").disabled, false);
  assert.equal(h.get("form", 1), undefined);
  assert.doesNotMatch(h.text(), /Sample offer|Awaiting confirmation|Clear after checking report/);
  await retry(event);
  assert.equal(h.paths.length, 2);
  const fresh = await h.prepare();
  await fresh(event);
  assert.notEqual(h.calls[1].idempotencyKey, h.calls[0].idempotencyKey);
});

test("inspection rejects a correction timestamp at the exclusive deadline", async () => {
  const h = mountOwner(null, { ...review, canReverse: false,
    receipt: { ...original, reversal: { ...correction, reversedAt: review.deadline } } });
  await h.inspect();
  assert.doesNotMatch(h.text(), /Sample offer|Redemption reversed|Correction recorded/);
  assert.equal(h.get("form", 1), undefined);
});

test("inspect refuses another receipt and already corrected receipts have no reverse action", async () => {
  const wrong = mountOwner(null, { ...review, receipt: { ...original, id: "other" } });
  await wrong.inspect();
  assert.equal(wrong.get("form", 1), undefined);
  assert.doesNotMatch(wrong.text(), /Sample offer/);
  const done = mountOwner(null, { ...review, receipt: corrected, canReverse: false });
  await done.inspect();
  assert.match(done.text(), /Redemption reversed/);
  assert.equal(done.get("form", 1), undefined);
});

test("missing and mismatched correction replies never replace the reviewed receipt or retry key", async () => {
  const replies = [undefined, original, { ...corrected, id: "other" }, { ...corrected, discountMinor: 1 },
    { ...corrected, reversal: { ...correction, reason: "WRONG_COUPON" } },
    { ...corrected, reversal: { ...correction, reversedAt: review.deadline } }];
  const h = mountOwner(count => Response.json({ ok: true, receipt: replies[count - 1] }));
  await h.prepare();
  for (const _ of replies) {
    await h.get("form", 1).onSubmit(event); h.render();
    assert.match(h.text(), /Retry the same correction/);
    assert.doesNotMatch(h.text(), /Correction recorded/);
    assert.deepEqual(h.calls.at(-1), h.calls[0]);
  }
});

for (const [status, code] of [[401, "UNAUTHENTICATED"], [403, "FORBIDDEN"], [404, "LOCATION_UNAVAILABLE"],
  [409, "ALREADY_REVERSED"], [409, "REVERSAL_WINDOW_CLOSED"]]) {
  test(`owner clears obsolete correction and disables stale submission on ${code}`, async () => {
    const h = mountOwner(() => Response.json({ ok: false, code }, { status }));
    const submit = await h.prepare();
    await submit(event); h.render();
    assert.doesNotMatch(h.text(), /Eligible for correction|Sample offer|Retry the same correction/);
    assert.equal(h.get("form", 1), undefined);
    if (status !== 409) {
      assert.match(h.text(), /Correction access ended/);
      assert.equal(h.get("input"), undefined);
      assert.doesNotMatch(h.text(), /Demo shop/);
    } else assert.ok(h.get("form"));
    await submit(event);
    assert.equal(h.calls.length, 1);
  });
}
