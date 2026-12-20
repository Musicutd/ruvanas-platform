import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const babel = require("next/dist/compiled/babel/core");
const file = "app/BusinessSignOutButton.js";
const source = babel.transformSync(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), {
  filename: file, babelrc: false, configFile: false, envName: "test", presets: [require.resolve("next/babel")]
}).code;
const forbidden = () => { throw new Error("UNEXPECTED_TEST_SIDE_EFFECT"); };
function loadButton({ react = React, fetch = forbidden, replace = forbidden } = {}) {
  const module = { exports: {} };
  vm.runInNewContext(source, {
    module, exports: module.exports, process: { env: { NODE_ENV: "test" } },
    fetch, window: { location: { replace } }, AbortController, setTimeout, clearTimeout,
    require(name) {
      if (name === "react") return react;
      if (name === "react/jsx-runtime" || name === "react/jsx-dev-runtime") return require(name);
      if (name === "./business-sign-out.module.css") return { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) };
      if (name.startsWith("@babel/runtime/")) return require(`next/dist/compiled/${name}`);
      throw new Error(`UNEXPECTED_UI_DEPENDENCY:${name}`);
    }
  });
  return module.exports;
}
const { default: Button, requestBusinessSignOut } = loadButton();

// Drive the actual button handler with local hooks, without a DOM or a network.
function mountButton(props, fetch, replace) {
  const cells = [], cleanups = [];
  let index;
  const react = { ...React,
    useState(initial) {
      const key = index++;
      if (!(key in cells)) cells[key] = initial;
      return [cells[key], value => { cells[key] = value; }];
    },
    useRef(initial) { return cells[index++] ??= { current: initial }; },
    useEffect(effect, deps) {
      const key = index++;
      if (!cells[key] || deps.some((item, i) => item !== cells[key][i])) {
        cells[key] = deps;
        const cleanup = effect();
        if (cleanup) cleanups.push(cleanup);
      }
    }
  };
  const Component = loadButton({ react, fetch, replace }).default;
  const render = () => { index = 0; return Component(props); };
  render();
  return {
    button: () => render().props.children[0].props,
    html: () => renderToStaticMarkup(render()),
    unmount: () => cleanups.forEach(cleanup => cleanup())
  };
}

test("the ordinary admin header uses business logout even on no-referrer Rewards pages", () => {
  const read = path => readFileSync(new URL("../app/admin/" + path, import.meta.url), "utf8");
  const layout = read("layout.js");
  assert.match(layout, /import BusinessSignOutButton from "\.\.\/BusinessSignOutButton"/);
  assert.match(layout, /<BusinessSignOutButton className=\{styles\.signOut\} \/>/);
  assert.doesNotMatch(layout, /action="\/api\/auth\/logout"/);
  for (const route of ["merchants", "merchants/shopper-renewal", "pilot", "preparation", "preparation/cashier", "preparation/unpaid-shopper"]) {
    assert.match(read("retail-rewards/" + route + "/page.js"), /referrer: "no-referrer"/, route);
  }
});

test("business sign-out is hydration-disabled and cannot submit a native form", () => {
  const html = renderToStaticMarkup(React.createElement(Button));
  assert.match(html, /<button type="button" disabled="">Sign out<\/button>/);
  assert.doesNotMatch(html, /<form|action=|href=|Signed out|role="alert"/);
});

test("business sign-out posts only to the existing same-origin endpoint without following redirects", async () => {
  const controller = new AbortController(); let requests = 0;
  await requestBusinessSignOut(controller.signal, async (path, options) => {
    requests++;
    assert.equal(path, "/api/auth/logout");
    assert.equal(options.method, "POST"); assert.equal(options.mode, "same-origin");
    assert.equal(options.credentials, "same-origin"); assert.equal(options.cache, "no-store");
    assert.equal(options.referrerPolicy, "no-referrer");
    assert.equal(options.redirect, "manual"); assert.equal(options.signal, controller.signal);
    assert.equal(options.body, "{}");
    assert.deepEqual(Object.entries(options.headers), [["Content-Type", "application/json"]]);
    // Browser-owned Origin and cookies must not be fabricated by the client.
    assert.equal(Object.hasOwn(options.headers, "Origin"), false);
    assert.equal(Object.hasOwn(options.headers, "Cookie"), false);
    return { type: "opaqueredirect", status: 0 };
  });
  assert.equal(requests, 1);
});

test("only an opaque manual redirect confirms the existing logout response", async () => {
  for (const response of [null, {}, { type: "basic", status: 200 }, { type: "basic", status: 303 },
    { type: "basic", status: 401 }, { type: "basic", status: 403 }, { type: "basic", status: 500 },
    { type: "opaque", status: 0 }, { type: "opaqueredirect", status: 303 }]) {
    await assert.rejects(requestBusinessSignOut(new AbortController().signal, async () => response), /SIGN_OUT_UNCONFIRMED/);
  }
});

test("logout does not read or follow a response body or destination", async () => {
  const response = { type: "opaqueredirect", status: 0,
    get url() { return forbidden(); }, get headers() { return forbidden(); }, json: forbidden, text: forbidden };
  await requestBusinessSignOut(new AbortController().signal, async () => response);
});

test("already cancelled and late aborted responses cannot confirm sign-out", async () => {
  const before = new AbortController(); before.abort();
  await assert.rejects(requestBusinessSignOut(before.signal, forbidden), /SIGN_OUT_UNCONFIRMED/);
  const during = new AbortController();
  await assert.rejects(requestBusinessSignOut(during.signal, async () => {
    during.abort(); return { type: "opaqueredirect", status: 0 };
  }), /SIGN_OUT_UNCONFIRMED/);
});

test("network and timeout failures reject rather than confirming sign-out", async () => {
  for (const problem of [new Error("Synthetic network failure"), new DOMException("Synthetic timeout", "AbortError")]) {
    await assert.rejects(requestBusinessSignOut(new AbortController().signal, async () => { throw problem; }), error => error === problem);
  }
});

test("admin and pilot sign-out submit once and keep a working sign-in link if navigation is blocked", async () => {
  for (const [props, path] of [[{}, "/login"], [{ pilot: true }, "/rewards/pilot-sign-in"]]) {
    const destinations = [];
    let requests = 0, finish;
    const screen = mountButton(props, () => {
      requests++;
      return new Promise(resolve => { finish = resolve; });
    }, url => {
      destinations.push(url);
      throw new Error("Navigation blocked");
    });
    const click = screen.button().onClick;
    const pending = click();
    await click();
    assert.equal(screen.button().disabled, true);
    assert.deepEqual(destinations, []);
    finish({ type: "opaqueredirect", status: 0 });
    await pending;
    await click();
    assert.equal(requests, 1);
    assert.deepEqual(destinations, [path]);
    assert.equal(screen.button().disabled, true);
    const html = screen.html();
    assert.match(html, /role="status">Signed out/);
    assert.doesNotMatch(html, /role="alert"|session may still be active/);
    assert.ok(html.includes('href="' + path + '"'));
    screen.unmount();
  }
});

test("rejection allows a retry and leaving the page cancels that retry without navigation", async () => {
  let signal, finish;
  const destinations = [];
  const screen = mountButton({}, async (_path, options) => {
    if (!signal) { signal = options.signal; return { type: "basic", status: 403 }; }
    signal = options.signal;
    return new Promise(resolve => { finish = resolve; });
  }, url => destinations.push(url));
  await screen.button().onClick();
  assert.match(screen.html(), /role="alert".*session may still be active/);
  assert.equal(screen.button().disabled, false);
  const retry = screen.button().onClick();
  assert.doesNotMatch(screen.html(), /role="alert"/);
  screen.unmount();
  assert.equal(signal.aborted, true);
  finish({ type: "opaqueredirect", status: 0 });
  await retry;
  assert.deepEqual(destinations, []);
});
