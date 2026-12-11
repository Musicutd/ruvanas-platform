import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
import * as navigation from "../lib/retail-rewards/free-merchant-navigation.mjs";
import * as merchantAuthority from "../lib/retail-rewards/merchant-authority.mjs";
import { FREE_MERCHANT_SETUP_LIMITS } from "../lib/retail-rewards/free-merchant-setup-contracts.mjs";
const require = createRequire(import.meta.url), React = require("react");
const { renderToStaticMarkup } = require("react-dom/server"), babel = require("next/dist/compiled/babel/core");
const h = React.createElement;
function renderModule(file, context) {
  const unavailable = () => { throw new Error("Unexpected media or database access in free shop home"); };
  const mocked = {
    "@/lib/auth": { getActiveOrganisationContext: async () => context },
    "@/lib/retail-rewards/free-merchant-navigation.mjs": navigation,
    "@/lib/retail-rewards/merchant-authority.mjs": merchantAuthority,
    "@/lib/prisma": { prisma: new Proxy({}, { get: unavailable }) },
    "next/navigation": { redirect: unavailable, useRouter: () => ({ refresh: unavailable }) },
    "next/link": ({ children, ...props }) => h("a", props, children)
  };
  const module = { exports: {} };
  const code = babel.transformSync(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), {
    filename: file, babelrc: false, configFile: false, envName: "test", presets: [require.resolve("next/babel")]
  }).code;
  vm.runInNewContext(code, { module, exports: module.exports, console,
    process: { env: { NODE_ENV: "test", RUVANAS_RETAIL_REWARDS_ENABLED: "true" } },
    require(name) {
      if (Object.hasOwn(mocked, name)) return mocked[name];
      if (name === "./FreeRewardsMerchantShell") return renderModule("app/dashboard/FreeRewardsMerchantShell.js", context);
      if (name === "./OrganisationSwitcher") return renderModule("app/dashboard/OrganisationSwitcher.js", context);
      if (name.endsWith(".module.css")) return { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) };
      if (name.startsWith("@/") || name.startsWith("./")) return {};
      return require(name.startsWith("@babel/runtime/") ? `next/dist/compiled/${name}` : name);
    }
  });
  return module.exports;
}
function context(subscription = null, multiple = true) {
  const organisation = { id: "free-shop", name: "Free Test Shop", subscription,
    rewardProgram: { organisationId: "free-shop", status: "ACTIVE" }, rewardMerchantParticipation: {
      id: "free-participation", organisationId: "free-shop", status: "ACTIVE", policyVersion: 1, version: 2,
      startsAt: new Date("2026-01-01T00:00:00Z"), expiresAt: null, revokedAt: null, ...FREE_MERCHANT_SETUP_LIMITS
    } };
  const membership = { userId: "owner-1", role: "OWNER", organisationId: "free-shop", organisation };
  return { user: { id: "owner-1", role: "OWNER" }, membership,
    memberships: [membership, ...(multiple ? [{ userId: "owner-1", role: "OWNER", organisationId: "paid-shop", organisation: { id: "paid-shop", name: "Other Paid Shop" } }] : [])] };
}
test("free home retains the existing workspace switcher and only the authenticated memberships", async () => {
  const page = renderModule("app/dashboard/page.js", context()).default;
  const html = renderToStaticMarkup(await page());
  assert.match(html, /Active organisation/);
  assert.match(html, /<option value="free-shop" selected="">Free Test Shop<\/option>/);
  assert.match(html, /<option value="paid-shop">Other Paid Shop<\/option>/);
  assert.match(html, /Open your Rewards dashboard/);
  assert.doesNotMatch(html, /Service access|Review your service access|Audio &amp; playout/);
});
test("saved cancelled media subscription still renders the independent free-shop dashboard", async () => {
  const page = renderModule("app/dashboard/page.js", context({ id: "old-radio", status: "CANCELLED", billingContract: null,
    plan: { code: "RETAIL_START", active: true, productFamily: "RETAIL", retailRadioEnabled: true } }, false)).default;
  const html = renderToStaticMarkup(await page());
  assert.match(html, /Open your Rewards dashboard/); assert.doesNotMatch(html, /Active organisation|service-activation/);
});
