import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import * as ui from "../lib/retail-rewards/pilot-cashier-ui.mjs";
import * as contracts from "../lib/retail-rewards/contracts.mjs";

const require = createRequire(import.meta.url), React = require("react");
const { transformSync } = require("next/dist/build/swc"), { renderToStaticMarkup } = require("react-dom/server");
const folder = "app/admin/retail-rewards/preparation/cashier/";
const cssPath = "@/app/admin/organisations/new-client-admin/client-admin.module.css";
const css = { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) };
function compile(file) {
  return transformSync(readFileSync(new URL(`../${folder}${file}`, import.meta.url), "utf8"), {
    filename: file, jsc: { parser: { syntax: "ecmascript", jsx: true }, target: "es2022", transform: { react: { runtime: "automatic" } } },
    module: { type: "commonjs" }
  }).code;
}
const formCode = compile("PilotCashierForm.js"), pageCode = compile("page.js");
const inspection = (id = "org-one") => ({ ok: true, organisation: { id, name: "Synthetic Test Shop" }, cashiers: [] });
const input = { name: "Synthetic cashier", email: "cashier@example.invalid", password: "synthetic test password only", confirmPassword: "synthetic test password only", confirmCreate: "on" };
const cashier = { id: "member-new", userId: "user-new", name: input.name, email: input.email, role: "VIEWER" };
const result = { ok: true, organisation: inspection().organisation, cashier, accessGranted: false };
const mocks = { "@/lib/retail-rewards/pilot-cashier-ui.mjs": ui, "@/lib/retail-rewards/contracts.mjs": contracts, [cssPath]: css };
function evaluate(code, extra = {}, globals = {}) {
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, AbortController, TextEncoder, setTimeout, clearTimeout,
    require(name) { if (name in extra) return extra[name]; if (name in mocks) return mocks[name];
      if (["react", "react/jsx-runtime", "react/jsx-dev-runtime"].includes(name)) return require(name);
      throw new Error(`Unexpected dependency:${name}`); },
    fetch() { throw Error("No real network allowed"); }, ...globals });
  return module.exports;
}
function nodes(tree) { return Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" && tree.props ? [tree, ...nodes(tree.props.children)] : []; }
function text(tree) { return Array.isArray(tree) ? tree.map(text).join("") : tree && typeof tree === "object" ? text(tree.props?.children) : typeof tree === "string" || typeof tree === "number" ? String(tree) : ""; }
function mount({ handler, values = input, snapshot = inspection() } = {}) {
  const cells = [], effects = [], calls = []; let cursor = 0, tree, unmounted = false, writesAfterUnmount = 0;
  const hooks = { ...React,
    useState(initial) { const i = cursor++; if (!(i in cells)) cells[i] = typeof initial === "function" ? initial() : initial;
      return [cells[i], value => { if (unmounted) writesAfterUnmount++; cells[i] = typeof value === "function" ? value(cells[i]) : value; }]; },
    useRef(initial) { const i = cursor++; if (!(i in cells)) cells[i] = { current: initial }; return cells[i]; },
    useEffect(fn) { const i = cursor++; if (!(i in cells)) { cells[i] = { cleanup: null }; effects.push(() => { cells[i].cleanup = fn(); }); } }
  };
  const form = { values: { ...values }, elements: { namedItem(name) { return { get value() { return form.values[name]; }, set value(value) { form.values[name] = value; } }; } }, reset() { for (const key of Object.keys(form.values)) form.values[key] = ""; } };
  const Component = evaluate(formCode, { react: hooks }, { FormData: class { constructor(source) { this.values = { ...source.values }; } get(name) { return this.values[name] ?? null; } } }).default;
  const props = { organisationId: "org-one", initialSnapshot: snapshot, request: async (path, options) => {
    calls.push({ path, ...options }); return handler ? handler(calls.at(-1)) : Response.json(result, { status: 201 });
  } };
  const render = () => { cursor = 0; tree = Component(props); const node = nodes(tree).find(n => n.type === "form"); if (node) node.ref.current = form;
    while (effects.length) effects.shift()(); return tree; };
  const submit = async () => { const pending = nodes(tree).find(n => n.type === "form").props.onSubmit({ preventDefault() {} }); render(); await pending; render(); };
  render();
  return { calls, cells, form, props, render, submit, get tree() { return tree; }, get writesAfterUnmount() { return writesAfterUnmount; },
    unmount() { unmounted = true; for (const cell of cells) if (cell?.cleanup) cell.cleanup(); } };
}
test("cashier form renders masked credentials, unchecked confirmation and only the verified shop", () => {
  const Form = evaluate(formCode).default;
  const html = renderToStaticMarkup(React.createElement(Form, { organisationId: "org-one", initialSnapshot: inspection() }));
  assert.match(html, /method="post" action="\/api\/admin\/retail-rewards\/preparation\/cashier"/);
  assert.equal([...html.matchAll(/type="password"/g)].length, 2); assert.equal([...html.matchAll(/autoComplete="new-password"/g)].length, 2);
  assert.match(html, /Cashier name/); assert.match(html, /Synthetic Test Shop/); assert.match(html, /No pilot cashiers have been prepared here/);
  assert.doesNotMatch(html, /checked=|value=".*password|type="hidden"|<select/);
  assert.match(html, /<noscript>Enable JavaScript/);
});
test("cashier submission pins organisation and sends no role or access input; passwords are cleared", async () => {
  const h = mount(); await h.submit(); assert.equal(h.calls.length, 1);
  const req = h.calls[0]; assert.equal(req.path, "/api/admin/retail-rewards/preparation/cashier");
  assert.equal(req.method, "POST"); assert.equal(req.credentials, "same-origin"); assert.equal(req.redirect, "error");
  assert.deepEqual(JSON.parse(req.body), { organisationId: "org-one", name: input.name, email: input.email, password: input.password, confirmCreate: true });
  assert.equal(h.form.values.password, ""); assert.equal(h.form.values.confirmPassword, "");
  assert.match(text(h.tree), /Pilot cashier prepared/); assert.match(text(h.tree), /No checkout access was granted/);
  assert.equal(nodes(h.tree).some(n => n.type === "form"), false);
  assert.doesNotMatch(JSON.stringify(h.cells), /synthetic test password only/);
});
test("only a verified free shop gets the free-shop return link, with the same Viewer-only submission", async () => {
  const h = mount({ snapshot: { ...inspection(), freeMerchant: true } });
  assert.match(text(h.tree), /No Retail Radio subscription is required/);
  assert.ok(nodes(h.tree).some(node => node.props.href === "/admin/retail-rewards/merchants"));
  assert.ok(!nodes(h.tree).some(node => node.props.href?.includes("/preparation?")));
  await h.submit();
  assert.equal(Object.hasOwn(JSON.parse(h.calls[0].body), "freeMerchant"), false);
  assert.match(text(h.tree), /No checkout access was granted/);
  assert.ok(nodes(h.tree).some(node => node.props.href === "/admin/retail-rewards/merchants"));
  assert.equal(ui.safePilotCashierInspection({ ...inspection(), freeMerchant: "true" }, "org-one"), null);
  assert.ok(nodes(mount().tree).some(node => node.props.href === "/admin/retail-rewards/preparation?organisationId=org-one"));
});
test("cashier invalid passwords are cleared without a request", async () => {
  for (const values of [{ ...input, confirmPassword: "different" }, { ...input, password: "short", confirmPassword: "short" },
    { ...input, password: "€".repeat(25), confirmPassword: "€".repeat(25) }]) {
    const h = mount({ values }); await h.submit(); assert.equal(h.calls.length, 0);
    assert.equal(h.form.values.password, ""); assert.equal(h.form.values.confirmPassword, ""); assert.ok(nodes(h.tree).some(n => n.props.role === "alert"));
  }
});
test("cashier duplicate clicks are suppressed and uncertain writes require saved-state review", async () => {
  let fail; const h = mount({ handler: () => new Promise((_resolve, reject) => { fail = reject; }) });
  const submit = nodes(h.tree).find(n => n.type === "form").props.onSubmit;
  const pending = submit({ preventDefault() {} }); await submit({ preventDefault() {} }); assert.equal(h.calls.length, 1);
  fail(Error("PRIVATE_DETAIL")); await pending; h.render();
  assert.match(text(h.tree), /Refresh the saved cashier accounts before trying again/); assert.doesNotMatch(text(h.tree), /PRIVATE_DETAIL/);
  assert.equal(nodes(h.tree).find(n => n.type === "fieldset").props.disabled, true);
  await h.submit(); assert.equal(h.calls.length, 1); assert.equal(h.form.values.password, "");
});
test("cashier auth denial clears private data without reading an error body", async () => {
  for (const status of [401, 403]) {
    const response = new Response("PRIVATE_DETAIL", { status }); const h = mount({ handler: () => response });
    await h.submit(); assert.equal(response.bodyUsed, false); assert.doesNotMatch(text(h.tree), /Synthetic Test Shop|PRIVATE_DETAIL/);
    assert.equal(nodes(h.tree).some(n => n.type === "form"), false); assert.equal(h.form.values.password, "");
  }
});
test("access loss clears the cashier roster but keeps the verified free-shop return link", async () => {
  for (const status of [401, 403, 409]) {
    const h = mount({ snapshot: { ...inspection(), freeMerchant: true, cashiers: [cashier] },
      handler: () => Response.json({ ok: false, code: "PREPARATION_UNAVAILABLE" }, { status }) });
    await h.submit();
    assert.doesNotMatch(text(h.tree), /Synthetic Test Shop|Synthetic cashier|cashier@example/);
    assert.ok(!nodes(h.tree).some(node => node.type === "form" || node.props.href?.includes("/preparation?")));
    assert.ok(nodes(h.tree).some(node => node.props.href === "/admin/retail-rewards/merchants"));
  }
});
test("cashier upstream role, target and access mismatches cannot become success", async () => {
  for (const body of [{ ...result, accessGranted: true }, { ...result, organisation: { id: "foreign", name: "Private foreign shop" } },
    { ...result, cashier: { ...cashier, role: "OWNER" } }, { ...result, cashier: { ...cashier, email: "private@example.invalid" } }]) {
    const h = mount({ handler: () => Response.json(body) }); await h.submit();
    assert.doesNotMatch(text(h.tree), /Pilot cashier prepared|Private foreign shop|private@example/);
    assert.equal(nodes(h.tree).find(n => n.type === "fieldset").props.disabled, true);
  }
});
test("saved pilot accounts are escaped, verified and do not imply active checkout", () => {
  const h = mount({ snapshot: { ...inspection(), cashiers: [{ ...cashier, name: "<script>alert(1)</script>" }] } });
  assert.match(text(h.tree), /do not prove an active session or checkout access/);
  const Form = evaluate(formCode).default;
  const html = renderToStaticMarkup(React.createElement(Form, { organisationId: "org-one", initialSnapshot: { ...inspection(), cashiers: [{ ...cashier, name: "<script>alert(1)</script>" }] } }));
  assert.match(html, /&lt;script&gt;/); assert.doesNotMatch(html, /<script>/);
  assert.equal(nodes(mount({ snapshot: inspection("foreign") }).tree).some(n => n.type === "form"), false);
});
test("cashier unmount aborts the request and clears credentials without late state writes", async () => {
  let release; const h = mount({ handler: () => new Promise(resolve => { release = resolve; }) });
  const pending = nodes(h.tree).find(n => n.type === "form").props.onSubmit({ preventDefault() {} }); h.unmount();
  assert.equal(h.calls[0].signal.aborted, true); assert.equal(h.form.values.password, "");
  release(Response.json(result)); await pending; assert.equal(h.writesAfterUnmount, 0);
});
function page(loader) { return evaluate(pageCode, {
  "@/lib/retail-rewards/pilot-cashier-server": { loadPilotCashierPage: loader },
  "./PilotCashierForm": { __esModule: true, default: () => null }
}); }
test("cashier page requires one exact target and guards it before exposing a form", async () => {
  let calls = 0; const mod = page(async id => { calls++; assert.equal(id, "org-one"); return inspection(); });
  for (const query of [{}, { organisationId: ["org-one", "foreign"] }, { organisationId: "../other" }, { organisationId: "org-one", password: "private" }]) {
    assert.match(text(await mod.default({ searchParams: query })), /Choose the prepared test shop/);
  }
  assert.equal(calls, 0);
  const tree = await mod.default({ searchParams: Promise.resolve({ organisationId: "org-one" }) });
  assert.equal(calls, 1); assert.equal(tree.props.organisationId, "org-one"); assert.equal(tree.props.initialSnapshot.organisation.id, "org-one");
  assert.equal(mod.dynamic, "force-dynamic"); assert.equal(mod.metadata.robots.index, false); assert.equal(mod.metadata.referrer, "no-referrer");
  for (const result of [inspection("foreign"), { ok: false, code: "AUTH_REQUIRED", error: "PRIVATE_DETAIL" }]) {
    const tree = await page(async () => result).default({ searchParams: { organisationId: "org-one" } });
    assert.match(text(tree), /Cashier preparation unavailable/); assert.doesNotMatch(text(tree), /PRIVATE_DETAIL/);
  }
});
