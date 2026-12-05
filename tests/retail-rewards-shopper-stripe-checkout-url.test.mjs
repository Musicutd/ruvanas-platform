import test from "node:test";
import assert from "node:assert/strict";
import { parseShopperStripeCheckoutUrl } from "../lib/retail-rewards/shopper-stripe-checkout-url.mjs";

test("both verified hosted path forms preserve the fragment and exact provider session binding", () => {
  for (const prefix of ["c", "g"]) {
    const url = `https://checkout.stripe.com/${prefix}/pay/cs_test_Fixture#signed-fixture`;
    assert.equal(parseShopperStripeCheckoutUrl(url), url);
    assert.equal(parseShopperStripeCheckoutUrl(url, "cs_test_Fixture"), url);
    assert.equal(parseShopperStripeCheckoutUrl(url, "cs_test_Other"), null);
    assert.equal(parseShopperStripeCheckoutUrl(url, "cs_live_Fixture"), null);
  }
});

test("the added path has the same host, protocol, credential, session and query restrictions", () => {
  for (const prefix of ["c", "g"]) {
    for (const url of [
      `http://checkout.stripe.com/${prefix}/pay/cs_test_Fixture`,
      `https://checkout.stripe.com.attacker.invalid/${prefix}/pay/cs_test_Fixture`,
      `https://user:pass@checkout.stripe.com/${prefix}/pay/cs_test_Fixture`,
      `https://checkout.stripe.com:444/${prefix}/pay/cs_test_Fixture`,
      `https://checkout.stripe.com/${prefix}/pay/cs_live_Fixture`,
      `https://checkout.stripe.com/${prefix}/pay/cs_test_Fixture?redirect=private`,
      `https://checkout.stripe.com/${prefix}/pay/cs_test_Fixture/extra`,
      `https://checkout.stripe.com/${prefix}/pay/cs_test_Fixture/`,
      `https://checkout.stripe.com/${prefix}/pay/cs_test_%46ixture`,
      `https://checkout.stripe.com/${prefix}/other/cs_test_Fixture`
    ]) assert.equal(parseShopperStripeCheckoutUrl(url), null);
  }
  for (const value of [null, {}, 123, "javascript:alert(1)",
    "https://checkout.stripe.com/pay/cs_test_Fixture",
    "https://checkout.stripe.com/x/pay/cs_test_Fixture",
    "https://checkout.stripe.com/g/pay/cs_test_Fixture#" + "x".repeat(8192)]) {
    assert.equal(parseShopperStripeCheckoutUrl(value), null);
  }
});
