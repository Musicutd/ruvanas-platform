import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifyShopperStripeWebhook, readVerifiedShopperStripeWebhook, SHOPPER_STRIPE_WEBHOOK_API_VERSION,
  SHOPPER_STRIPE_WEBHOOK_MAX_BYTES } from "../lib/retail-rewards/shopper-stripe-webhook-verifier.mjs";

const NOW = new Date("2026-11-30T12:00:00.000Z"), AT = NOW.getTime() / 1000;
const SECRET = `whsec_${"s".repeat(32)}`;
function event(type = "checkout.session.completed") {
  return { id: "evt_One", object: "event", type, livemode: false, api_version: SHOPPER_STRIPE_WEBHOOK_API_VERSION,
    created: AT - 30, pending_webhooks: 1, data: { object: { id: "cs_test_One", object: "checkout.session", customer: "cus_One",
      livemode: false, mode: "subscription", customer_details: { email: "never-persist@example.test" } } } };
}
const bytes = value => Buffer.from(JSON.stringify(value));
function signature(raw, at = AT, secret = SECRET) {
  return `t=${at},v1=${createHmac("sha256", secret).update(String(at)).update(".").update(raw).digest("hex")}`;
}
function verify(value = event(), options = {}) {
  const rawBody = value instanceof Uint8Array ? value : bytes(value);
  return verifyShopperStripeWebhook({ rawBody, signature: signature(rawBody), secret: SECRET, clock: () => new Date(NOW), ...options });
}

test("valid snapshot signature produces an opaque short-lived minimal capability", () => {
  const proof = verify(), result = readVerifiedShopperStripeWebhook(proof);
  assert.ok(proof); assert.equal(Object.keys(proof).length, 0); assert.equal(Object.isFrozen(proof), true);
  assert.equal(result.id, "evt_One"); assert.equal(result.type, "checkout.session.completed");
  assert.equal(result.objectId, "cs_test_One"); assert.equal(result.customerId, "cus_One"); assert.equal(result.supported, true);
  assert.equal(result.created.toISOString(), new Date((AT - 30) * 1000).toISOString());
  assert.equal(result.apiVersion, SHOPPER_STRIPE_WEBHOOK_API_VERSION); assert.match(result.payloadDigest, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(result), /email|never-persist|customer_details|secret|whsec|signature/);
  assert.equal(Object.isFrozen(result), true); assert.equal(readVerifiedShopperStripeWebhook({ ...proof }), null);
  assert.equal(readVerifiedShopperStripeWebhook(JSON.parse(JSON.stringify(result))), null);
});

test("all requested Checkout eventtypes work and unsupported types have no scopedobjectidentity", () => {
  for (const type of ["checkout.session.completed", "checkout.session.expired", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed"]) {
    const result = readVerifiedShopperStripeWebhook(verify(event(type))); assert.equal(result.supported, true); assert.equal(result.type, type);
  }
  const e = event("invoice.created"); e.data.object = { id: "in_One", object: "invoice" };
  const result = readVerifiedShopperStripeWebhook(verify(e)); assert.equal(result.supported, false); assert.equal(result.objectId, null); assert.equal(result.customerId, null);
});

test("lifecycle snapshots retain exact signed object and customer identities without treating them as payment proof", () => {
  for (const type of ["invoice.paid", "invoice.payment_failed", "invoice.payment_action_required",
    "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted",
    "customer.subscription.paused", "customer.subscription.resumed"]) {
    const e = event(type), invoice = type.startsWith("invoice.");
    e.data.object = { id: invoice ? "in_One" : "sub_One", object: invoice ? "invoice" : "subscription",
      livemode: false, customer: "cus_One" };
    const result = readVerifiedShopperStripeWebhook(verify(e));
    assert.equal(result.supported, true); assert.equal(result.objectId, e.data.object.id); assert.equal(result.customerId, "cus_One");
    assert.equal(result.paid, undefined); assert.equal(result.membershipId, undefined);
    for (const patch of [{ livemode: true }, { customer: null }, { id: "cs_test_Wrong" }, { object: "checkout.session" }]) {
      assert.equal(verify({ ...e, data: { object: { ...e.data.object, ...patch } } }), null);
    }
  }
});

test("raw bytes, not parsed/reformatted JSON, define signature verification", () => {
  const raw = bytes(event()), formatted = Buffer.from(JSON.stringify(event(), null, 2));
  assert.equal(verify(formatted, { signature: signature(raw) }), null);
  const changed = Buffer.from(raw); changed[changed.length - 5] ^= 1; assert.equal(verify(changed, { signature: signature(raw) }), null);
  assert.ok(verify(formatted));
});

test("wrong secret, malformed and missing signature versions fail closed", () => {
  const raw = bytes(event()), valid = signature(raw);
  for (const header of ["", `v1=${"a".repeat(64)}`, valid.replace("v1=", "v0="), valid + `,t=${AT}`,
    valid + ",v1=short", valid.replace(`t=${AT}`, "t=NaN"), valid.replace(`t=${AT}`, "t=0001"),
    "x".repeat(4097), valid + ",invalid", `t=${AT},` + Array(11).fill(`v1=${"a".repeat(64)}`).join(",")]) {
    assert.equal(verify(raw, { signature: header }), null, header.slice(0,30));
  }
  assert.equal(verify(raw, { secret: `whsec_${"w".repeat(32)}` }), null);
  assert.equal(verify(raw, { secret: "weak" }), null);
  assert.equal(verify(raw, { signature: valid.replace(/.$/, "0") }), null);
});

test("multiple v1 signatures support signing-secret rotation", () => {
  const raw = bytes(event());
  assert.ok(verify(raw, { signature: signature(raw) + `,v1=${"0".repeat(64)}` }));
  assert.ok(verify(raw, { signature: `t=${AT},v1=${"0".repeat(64)},` + signature(raw).split(",")[1] }));
});

test("old or future signed timestamps beyond five minutes are rejected", () => {
  const raw = bytes(event());
  for (const delta of [-301, 301, -86400, 86400]) assert.equal(verify(raw, { signature: signature(raw, AT + delta) }), null);
  for (const delta of [-299, 299]) assert.ok(verify(raw, { signature: signature(raw, AT + delta) }));
});

test("proof expires, never revives after expiry, and copied Date cannot alter evidence", () => {
  let time = new Date(NOW); const proof = verify(event(), { clock: () => time });
  const first = readVerifiedShopperStripeWebhook(proof); first.created.setUTCFullYear(1900);
  assert.equal(readVerifiedShopperStripeWebhook(proof).created.getUTCFullYear(), 2026);
  time = new Date(NOW.getTime() + 30_000); assert.equal(readVerifiedShopperStripeWebhook(proof), null);
  time = new Date(NOW); assert.equal(readVerifiedShopperStripeWebhook(proof), null);
  const next = verify(event(), { clock: () => time }); time = new Date(NOW.getTime() - 1);
  assert.equal(readVerifiedShopperStripeWebhook(next), null);
});

test("live mode, Connect context and changed snapshot API versions are rejected", () => {
  for (const mutate of [e => e.livemode = true, e => e.account = "acct_One", e => e.context = "ctx_One",
    e => e.api_version = "2026-08-26.dahlia", e => e.api_version = null, e => e.data.object.livemode = true,
    e => e.data.object.customer = { id: "cus_One" }, e => e.data.object.customer = null,
    e => e.data.object.id = "cs_live_One", e => e.data.object.mode = "payment", e => e.data.object.object = "invoice"]) {
    const e = event(); mutate(e); assert.equal(verify(e), null);
  }
});

test("signed malformed envelopes and invalidUTF8 have no capability", () => {
  for (const mutate of [e => e.id = "bad", e => e.object = "not-event", e => e.created = AT + 301,
    e => e.created = -1, e => e.created = 1.1, e => e.type = "", e => e.type = "../../anything",
    e => e.data = {}, e => e.data.object = [], e => e.data.object.id = "cs_test_One/other"]) {
    const e = event(); mutate(e); assert.equal(verify(e), null);
  }
  for (const raw of [Buffer.from("{"), Buffer.from([255]), Buffer.alloc(0), Buffer.alloc(SHOPPER_STRIPE_WEBHOOK_MAX_BYTES + 1, 120)]) assert.equal(verify(raw), null);
  assert.equal(verifyShopperStripeWebhook({ rawBody: "{}", signature: "t=1,v1=bad", secret: SECRET }), null);
  assert.equal(verify(event(), { clock: () => new Date("invalid") }), null);
});

test("event replay identity ignores delivery counters and key ordering but detects changed snapshot", () => {
  const first = event(), second = event(); second.pending_webhooks = 0; second.request = { id: "req_One" };
  second.data.object = Object.fromEntries(Object.entries(second.data.object).reverse());
  assert.equal(readVerifiedShopperStripeWebhook(verify(first)).payloadDigest, readVerifiedShopperStripeWebhook(verify(second)).payloadDigest);
  second.data.object.customer = "cus_Other";
  assert.notEqual(readVerifiedShopperStripeWebhook(verify(first)).payloadDigest, readVerifiedShopperStripeWebhook(verify(second)).payloadDigest);
});
