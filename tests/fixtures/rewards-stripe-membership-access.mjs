export const STRIPE_MEMBER_ENV = {
  RUVANAS_RETAIL_REWARDS_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_SHOPPER_AUTH_ENABLED: "true", RUVANAS_RETAIL_REWARDS_SHOPPER_PAYMENT_LEDGER_ENABLED: "true",
  RUVANAS_RETAIL_REWARDS_STRIPE_BILLING_TEST_ENABLED: "true", RUVANAS_RETAIL_REWARDS_STRIPE_MEMBERSHIP_TEST_ENABLED: "true",
  RUVANAS_REWARDS_STRIPE_TEST_ACCOUNT_ID: "acct_Sandbox", RUVANAS_REWARDS_STRIPE_TEST_PRICE_ID: "price_Monthly",
  RUVANAS_REWARDS_STRIPE_TEST_PRODUCT_ID: "prod_Membership", RUVANAS_REWARDS_STRIPE_TEST_CURRENCY: "EUR",
  RUVANAS_REWARDS_STRIPE_TEST_UNIT_AMOUNT_MINOR: "1500"
};
export function stripeMemberRecords(membership, now) {
  return {
    state: { id: "stripe-member-one", bindingId: "binding-one", shopperId: membership.shopperId,
      attemptId: "attempt-one", membershipId: membership.id, accountId: "acct_Sandbox", customerId: "cus_Prepared",
      subscriptionId: "sub_Monthly", status: "active", paidFrom: membership.startsAt, paidThrough: membership.expiresAt,
      cancelAtPeriodEnd: false, cancelAt: null, canceledAt: null, endedAt: null, providerObservedAt: now, version: 0 },
    binding: { id: "binding-one", shopperId: membership.shopperId, accountId: "acct_Sandbox", customerId: "cus_Prepared" },
    attempt: { id: "attempt-one", bindingId: "binding-one", shopperId: membership.shopperId, priceId: "price_Monthly",
      productId: "prod_Membership", currency: "EUR", unitAmountMinor: 1500, subscriptionId: "sub_Monthly",
      providerSessionId: "cs_test_Prepared", status: "COMPLETE" }
  };
}
