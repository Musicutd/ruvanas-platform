import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import * as contracts from "../lib/retail-rewards/shopper-auth-contracts.mjs";

const require = createRequire(import.meta.url), React = require("react"), babel = require("next/dist/compiled/babel/core");
const code = babel.transformSync(readFileSync(new URL("../app/rewards/ShopperAuthClient.js", import.meta.url), "utf8"), {
  filename: "ShopperAuthClient.js", babelrc: false, configFile: false, envName: "test", presets: [require.resolve("next/babel")]
}).code;
const css = { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) };
const forbidden = () => { throw new Error("REAL_NETWORK_OR_STORAGE_FORBIDDEN"); };
function children(tree) { return tree && typeof tree.type === "function" ? tree.type(tree.props) : tree?.props?.children; }
function nodes(tree) { return Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === "object" && tree.props ? [tree, ...nodes(children(tree))] : []; }
function text(tree) { return Array.isArray(tree) ? tree.map(text).join("") : tree && typeof tree === "object" ? text(children(tree)) : typeof tree === "string" || typeof tree === "number" ? String(tree) : ""; }

function mount(result, { mode = "login", callback = false } = {}) {
  const cells = [], effects = [], requests = [], navigations = [], successes = [];
  let cursor = 0, tree;
  const hooks = { ...React,
    useState(initial) { const i = cursor++; if (!(i in cells)) cells[i] = initial;
      return [cells[i], value => { cells[i] = typeof value === "function" ? value(cells[i]) : value; }]; },
    useRef(initial) { const i = cursor++; if (!(i in cells)) cells[i] = { current: initial }; return cells[i]; },
    useEffect(fn, deps) { const i = cursor++, old = cells[i];
      if (!old || deps.some((v, n) => !Object.is(v, old.deps[n]))) effects.push(() => {
        old?.cleanup?.(); cells[i] = { deps, cleanup: fn() };
      }); }
  };
  const module = { exports: {} };
  vm.runInNewContext(code, { module, exports: module.exports, AbortController, setTimeout, clearTimeout,
    fetch: forbidden, localStorage: new Proxy({}, { get: forbidden }), sessionStorage: new Proxy({}, { get: forbidden }),
    window: { location: { replace: path => navigations.push(path) } },
    require(name) {
      if (name === "react") return hooks;
      if (name === "@/lib/retail-rewards/shopper-auth-contracts.mjs") return contracts;
      if (name === "./shopper-auth.module.css") return css;
      if (name.startsWith("react/jsx-")) return require(name);
      if (name.startsWith("@babel/runtime/")) return require(`next/dist/compiled/${name}`);
      throw new Error(`Unexpected dependency: ${name}`);
    }
  });
  const Component = module.exports.default;
  const props = { mode, ...(callback ? { onSuccess: value => successes.push(value) } : {}),
    transport: async (path, options) => { requests.push({ path, ...options }); return Response.json(result); } };
  const render = () => { cursor = 0; tree = Component(props); while (effects.length) effects.shift()(); return tree; };
  function change(name, value) { const input = nodes(tree).find(n => n.type === "input" && n.props.name === name);
    assert.ok(input, name); input.props.onChange({ target: { value } }); render(); }
  async function submit() { const pending = nodes(tree).find(n => n.type === "form").props.onSubmit({ preventDefault() {} }); render(); await pending; render(); }
  render();
  if (mode === "invitation") { change("invitationCode", "a".repeat(64)); change("confirmPassword", "Synthetic local password 12345"); }
  else change("email", "shopper@example.invalid");
  change("password", "Synthetic local password 12345");
  return { submit, render, requests, navigations, successes, get tree() { return tree; } };
}

test("shopper forms follow only the fixed member or Checkout-only destination", async () => {
  for (const mode of ["login", "invitation"]) for (const callback of [false, true]) for (const next of [undefined, "/rewards", "/rewards/subscription"]) {
    const h = mount({ ok: true, ...(next === undefined ? {} : { next }), shopperId: "private-id" }, { mode, callback });
    assert.equal(h.requests.length, 0, "Mount never signs in or starts payment");
    await h.submit();
    const expected = next || "/rewards";
    assert.deepEqual(h.navigations, callback ? [] : [expected]);
    assert.equal(JSON.stringify(h.successes), JSON.stringify(callback ? [{ next: expected }] : []));
    assert.match(text(h.tree), expected === "/rewards/subscription" ? /Opening test checkout/ : /Opening Rewards/);
    assert.equal(h.requests.length, 1);
    assert.equal(h.requests[0].path, `/api/rewards/auth/${mode === "invitation" ? "invitation" : "login"}`);
    assert.equal(h.requests[0].credentials, "same-origin");
    assert.equal(h.requests[0].cache, "no-store");
    assert.ok(nodes(h.tree).filter(n => n.type === "input" && ["password", "confirmPassword", "invitationCode"].includes(n.props.name)).every(n => n.props.value === ""));
    assert.doesNotMatch(JSON.stringify(h.successes), /private-id|Synthetic|aaaa/);
  }
});

test("unapproved destinations and failed authentication never navigate or expose server text", async () => {
  for (const next of [null, "https://foreign.invalid", "//foreign.invalid", "/admin", "/rewards?paid=true",
    "/rewards/subscription?paid=true", "/rewards/subscription/", ["/rewards/subscription"], {}]) {
    const h = mount({ ok: true, next }); await h.submit();
    assert.deepEqual(h.navigations, []); assert.deepEqual(h.successes, []);
    assert.match(text(h.tree), /couldn’t complete this request/);
    assert.equal(nodes(h.tree).some(n => n.props.role === "alert"), true);
  }
  const failed = mount({ ok: false, code: "AUTH_FAILED", next: "/rewards/subscription", error: "PRIVATE_SERVER_DETAIL" });
  await failed.submit(); assert.deepEqual(failed.navigations, []);
  assert.doesNotMatch(text(failed.tree), /PRIVATE_SERVER_DETAIL/);
});
