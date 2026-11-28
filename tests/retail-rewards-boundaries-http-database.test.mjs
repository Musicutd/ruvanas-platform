import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { openSavedWalletDatabase, fixture, shopperFixture, NOW, END, ENV } from "./fixtures/shopper-saved-wallet-database.mjs";
import { createRewardsContextLoader } from "../lib/retail-rewards/context-loader.mjs";
import { requireRetailRewardsAccess } from "../lib/retail-rewards/access.mjs";
import { createRewardsDatabaseAdapter } from "../lib/retail-rewards/database-adapter.mjs";
import { requireRewardShopperAccess } from "../lib/retail-rewards/shopper-access.mjs";
import { createRewardCheckoutService } from "../lib/retail-rewards/checkout-service.mjs";
import { createCheckoutHttp } from "../lib/retail-rewards/checkout-http.mjs";
import { createRewardReportingService } from "../lib/retail-rewards/reporting-service.mjs";
import { createReportingHttp } from "../lib/retail-rewards/reporting-http.mjs";
import { createShopperSavedWalletService } from "../lib/retail-rewards/shopper-saved-wallet-service.mjs";
import { createShopperSavedWalletHttp } from "../lib/retail-rewards/shopper-saved-wallet-http.mjs";

const requested = process.env.RUVANAS_REWARDS_SAVED_WALLET_LOCAL_TEST !== undefined || process.env.RUVANAS_REWARDS_CI_TEST !== undefined;
const hash = value => createHash("sha256").update(value).digest("hex");
const pair = f => ({ shopSlug: f.profile.publicSlug, offerSlug: f.listing.publicSlug });
const claimInput = f => ({ ...pair(f), expectedRevision: 1, idempotencyKey: randomUUID() });
const redeemInput = (f, token) => ({ token, locationId: f.location.id, idempotencyKey: randomUUID(), eligibleSpendMinor: 5000, currency: "EUR", termsConfirmed: true });
const reportInput = f => ({ locationId: f.location.id, fromDate: "2026-11-14", toDate: "2026-11-14", view: "REDEMPTIONS" });
const success = result => { assert.equal(result.status, 200); assert.equal(result.body.ok, true); return result.body; };
function denial(result, codes) {
  assert.ok([401, 403, 404, 409].includes(result.status));
  assert.equal(result.body.ok, false);
  assert.ok(codes.includes(result.body.code), `Unexpected safe denial: ${result.body.code}`);
  assert.deepEqual(Object.keys(result.body).sort(), ["code", "error", "ok", "status"]);
  return result.body;
}

async function businessCookie(db, f) {
  const token = randomBytes(32).toString("hex");
  await db.session.update({ where: { id: f.session.id }, data: { tokenHash: hash(token) } });
  return token;
}
async function cashier(db, f) {
  const user = await db.user.create({ data: { email: `${randomUUID()}@example.invalid`, passwordHash: "synthetic-not-password", role: "VIEWER" } });
  const member = await db.organisationMember.create({ data: { organisationId: f.organisation.id, userId: user.id, role: "VIEWER" } });
  const session = await db.session.create({ data: { userId: user.id, activeOrganisationId: f.organisation.id,
    tokenHash: randomBytes(32).toString("hex"), expiresAt: END, authMethod: "PASSWORD" } });
  await db.rewardStaffGrant.create({ data: { organisationId: f.organisation.id, organisationMemberId: member.id,
    scope: "LOCATIONS", locationId: f.location.id, capabilities: ["REDEEM"], startsAt: new Date("2026-01-01"), expiresAt: END } });
  const value = { ...f, user, member, session };
  return { ...value, token: await businessCookie(db, value) };
}

// Real HTTP over loopback, production HTTP factories, policy and services, and
// PostgreSQL. The synthetic business-session lookup replaces password sign-in;
// this does not claim coverage of Next middleware, browser cookies or login UI.
async function bridge(db) {
  const clock = () => NOW;
  let origin;
  const server = createServer(async (incoming, outgoing) => {
    try {
      assert.equal(incoming.headers.host, new URL(origin).host);
      const buffers = []; let length = 0;
      for await (const chunk of incoming) { length += chunk.length; assert.ok(length <= 8192); buffers.push(chunk); }
      const request = new Request(origin + incoming.url, { method: incoming.method, headers: incoming.headers,
        ...(!["GET", "HEAD"].includes(incoming.method) ? { body: Buffer.concat(buffers) } : {}) });
      const cookie = key => (incoming.headers.cookie || "").split(";").map(value => value.trim()).find(value => value.startsWith(key + "="))?.slice(key.length + 1);
      const env = { ...ENV, NODE_ENV: "test", RUVANAS_PUBLIC_URL: origin, RUVANAS_RETAIL_REWARDS_REPORTS_ENABLED: "true" };
      const loadShopper = (tx = db) => requireRewardShopperAccess({ db: tx, env, token: cookie("shopper"), clock });
      const loadContext = createRewardsContextLoader({ db, env, clock, token: cookie("business"),
        authenticate: async (token, { db: tx }) => /^[a-f0-9]{64}$/.test(token || "") ? tx.session.findUnique({ where: { tokenHash: hash(token) } }) : null });
      const authorize = (action, locationId) => requireRetailRewardsAccess({ action, ...(locationId ? { locationId } : {}) },
        { env, clock, loadContext, ...createRewardsDatabaseAdapter(db) });
      const rateLimit = async () => ({ allowed: true });
      const checkout = createCheckoutHttp({ env, authorizeShopper: loadShopper, authorizeStaff: id => authorize("REDEEM", id), rateLimit,
        loadService: async () => createRewardCheckoutService({ db, env, clock, loadShopper, loadContext }) });
      const reporting = createReportingHttp({ env, authorizeStaff: (_, id) => authorize("VIEW_INSIGHTS", id), rateLimit,
        loadService: async () => createRewardReportingService({ db, env, clock, loadContext }) });
      const wallet = createShopperSavedWalletHttp({ env, authorize: loadShopper, rateLimit,
        loadService: async () => createShopperSavedWalletService({ db, env, clock, loadShopper }) });
      const pathname = new URL(request.url).pathname;
      let response;
      if (pathname === "/claim") response = await checkout.claim(request);
      else if (pathname.startsWith("/credential/")) response = await checkout.credential(request, pathname.slice(12));
      else if (pathname === "/validate") response = await checkout.validate(request);
      else if (pathname === "/redeem") response = await checkout.redeem(request);
      else if (pathname === "/receipts") response = await checkout.wallet(request);
      else if (pathname === "/report") response = await reporting.report(request);
      else if (pathname === "/saved" && incoming.method === "GET") response = await wallet.list(request);
      else if (pathname === "/saved") response = await wallet.save(request);
      else if (pathname.startsWith("/saved/")) response = await wallet.remove(request, pathname.slice(7));
      else response = new Response(null, { status: 404 });
      outgoing.writeHead(response.status, Object.fromEntries(response.headers)); outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch { outgoing.writeHead(500); outgoing.end("Synthetic bridge failure"); }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  return {
    close: () => new Promise((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); server.closeAllConnections(); }),
    async request(pathname, { shopper, business, body, method = body === undefined ? "GET" : "POST" } = {}) {
      const cookie = [shopper && `shopper=${shopper}`, business && `business=${business}`].filter(Boolean).join("; ");
      const response = await fetch(origin + pathname, { method, redirect: "error", signal: AbortSignal.timeout(15000),
        headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      assert.match(response.headers.get("cache-control"), /private, no-store/);
      assert.equal(response.headers.get("vary"), "Cookie");
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      return { status: response.status, body: await response.json() };
    }
  };
}

async function issue(api, f, shopper = f.shopper) {
  const claim = success(await api.request("/claim", { shopper: shopper.token, body: claimInput(f) })).claim;
  const code = success(await api.request(`/credential/${claim.id}`, { shopper: shopper.token, body: {} }));
  return { claim, code };
}
async function state(db) {
  const models = ["rewardClaim", "rewardClaimRequest", "rewardClaimToken", "rewardRedemption", "rewardRedemptionReversal", "rewardSavedVoucher"];
  return Object.fromEntries(await Promise.all(models.map(async model => [model, hash(JSON.stringify((await db[model].findMany()).map(row => JSON.stringify(row)).sort()))])));
}

test("PostgreSQL16 HTTP boundaries isolate shops, wallets and expired sessions", {
  skip: !requested && "Requires the owned wallet PostgreSQL16 fixture."
}, async t => {
  const { db } = await openSavedWalletDatabase(process.env);
  let api;
  try {
    const a = await fixture(db), b = await fixture(db), stranger = await shopperFixture(db);
    const ownerA = await businessCookie(db, a), ownerB = await businessCookie(db, b), cash = await cashier(db, a);
    const sibling = await db.location.create({ data: { organisationId: a.organisation.id, name: "Synthetic sibling shop", slug: "sibling", status: "ACTIVE" } });
    api = await bridge(db);
    const own = await issue(api, a), foreign = await issue(api, b);

    await t.test("redeem-only cashier cannot validate or redeem another shop's voucher; own voucher succeeds", async () => {
      const before = await state(db);
      for (const locationId of [b.location.id, sibling.id]) {
        for (const route of ["/validate", "/redeem"]) {
          const body = route === "/validate" ? { token: foreign.code.token, locationId } : { ...redeemInput(b, foreign.code.token), locationId };
          denial(await api.request(route, { business: cash.token, body }), ["FORBIDDEN", "LOCATION_UNAVAILABLE"]);
        }
      }
      // Even replacing the foreign location with the cashier's own allowed ID
      // must not make the foreign credential usable or reveal its offer.
      denial(await api.request("/validate", { business: cash.token, body: { token: foreign.code.token, locationId: a.location.id } }), ["CLAIM_UNAVAILABLE"]);
      denial(await api.request("/redeem", { business: cash.token, body: redeemInput(a, foreign.code.token) }), ["CLAIM_UNAVAILABLE"]);
      denial(await api.request("/report", { business: cash.token, body: reportInput(a) }), ["FORBIDDEN"]);
      assert.deepEqual(await state(db), before, "Denied foreign actions must not mutate checkout or saved-wallet state");
      success(await api.request("/validate", { business: cash.token, body: { token: own.code.token, locationId: a.location.id } }));
      const result = success(await api.request("/redeem", { business: cash.token, body: redeemInput(a, own.code.token) }));
      assert.equal(result.receipt.discountMinor, 500);
      const row = await db.rewardRedemption.findUnique({ where: { id: result.receipt.id } });
      assert.equal(row.organisationId, a.organisation.id); assert.equal(row.locationId, a.location.id);
      assert.equal(row.actorUserId, cash.user.id);
    });

    await t.test("shop owners and shoppers see only their own receipt history", async () => {
      const receiptB = success(await api.request("/redeem", { business: ownerB, body: redeemInput(b, foreign.code.token) })).receipt;
      const before = await state(db);
      denial(await api.request("/report", { business: ownerA, body: reportInput(b) }), ["LOCATION_UNAVAILABLE", "FORBIDDEN"]);
      denial(await api.request("/report", { business: ownerB, body: reportInput(a) }), ["LOCATION_UNAVAILABLE", "FORBIDDEN"]);
      const reportA = success(await api.request("/report", { business: ownerA, body: reportInput(a) }));
      const reportB = success(await api.request("/report", { business: ownerB, body: reportInput(b) }));
      assert.equal(reportA.summary.successfulUses, 1); assert.equal(reportB.summary.successfulUses, 1);
      assert.equal(reportA.receipts.length, 1); assert.equal(reportB.receipts.length, 1);
      assert.ok(!JSON.stringify(reportA).includes(receiptB.id));
      const walletA = success(await api.request("/receipts", { shopper: a.shopper.token }));
      assert.equal(walletA.claims.length, 1); assert.equal(walletA.claims[0].id, own.claim.id);
      assert.ok(!JSON.stringify(walletA).includes(receiptB.id));
      assert.deepEqual(success(await api.request("/receipts", { shopper: stranger.token })).claims, []);
      denial(await api.request(`/credential/${own.claim.id}`, { shopper: stranger.token, body: {} }), ["CLAIM_UNAVAILABLE"]);
      assert.deepEqual(await state(db), before);
    });

    await t.test("another shopper cannot remove or discover a saved voucher by its private ID", async () => {
      const saved = success(await api.request("/saved", { shopper: a.shopper.token, body: pair(a) })).item;
      const before = await state(db);
      const absent = success(await api.request("/saved", { shopper: stranger.token }));
      assert.equal(absent.savedCount, 0); assert.deepEqual(absent.items, []);
      // Removal intentionally returns the same idempotent success for a foreign
      // or missing ID. No foreign existence is disclosed and no row is removed.
      const foreignResult = success(await api.request(`/saved/${saved.id}`, { shopper: stranger.token, method: "DELETE", body: {} }));
      const missingResult = success(await api.request(`/saved/${randomUUID()}`, { shopper: stranger.token, method: "DELETE", body: {} }));
      assert.deepEqual(foreignResult, missingResult);
      assert.deepEqual(await state(db), before);
      assert.equal((await db.rewardSavedVoucher.findUnique({ where: { id: saved.id } })).shopperId, a.shopper.shopper.id);
      success(await api.request(`/saved/${saved.id}`, { shopper: a.shopper.token, method: "DELETE", body: {} }));
      assert.equal(await db.rewardSavedVoucher.findUnique({ where: { id: saved.id } }), null);
    });

    await t.test("expired and revoked shopper or staff sessions reject the next HTTP request without mutations", async () => {
      for (const kind of ["expired", "revoked"]) {
        const f = await fixture(db), staff = await businessCookie(db, f), issued = await issue(api, f);
        success(await api.request("/saved", { shopper: f.shopper.token, body: pair(f) }));
        success(await api.request("/saved", { shopper: f.shopper.token }));
        success(await api.request("/report", { business: staff, body: reportInput(f) }));
        const patch = kind === "expired" ? { expiresAt: NOW } : { revokedAt: NOW };
        await db.rewardShopperSession.update({ where: { id: f.shopper.session.id }, data: patch });
        await db.session.update({ where: { id: f.session.id }, data: patch });
        const before = await state(db);
        denial(await api.request("/saved", { shopper: f.shopper.token }), ["UNAUTHENTICATED"]);
        denial(await api.request("/receipts", { shopper: f.shopper.token }), ["UNAUTHENTICATED"]);
        denial(await api.request(`/credential/${issued.claim.id}`, { shopper: f.shopper.token, body: {} }), ["UNAUTHENTICATED"]);
        denial(await api.request("/report", { business: staff, body: reportInput(f) }), ["UNAUTHENTICATED"]);
        denial(await api.request("/redeem", { business: staff, body: redeemInput(f, issued.code.token) }), ["UNAUTHENTICATED"]);
        assert.deepEqual(await state(db), before);
      }
    });
  } finally { if (api) await api.close(); await db.$disconnect(); }
});
