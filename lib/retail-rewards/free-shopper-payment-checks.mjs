export const freeShopperPaymentModels = Object.freeze([
  "rewardShopperStripeCustomerBinding", "rewardShopperStripeCheckoutAttempt",
  "rewardShopperStripeMembership", "rewardShopperBillingBinding", "rewardShopperPaymentEvent"
]);

// Hold the shopper FOR UPDATE before calling. The lock blocks later FK inserts,
// but rows committed while waiting can be absent from the Serializable snapshot.
// A separate root-client read can only veto an otherwise eligible operation.
export async function committedVeto(read) {
  let timer;
  try {
    return await Promise.race([read(),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), 2000); })]);
  } catch { return false; } finally { clearTimeout(timer); }
}

export function noCommittedPaymentAuthority(db, shopperId) {
  return committedVeto(async () => {
    const counts = await Promise.all(freeShopperPaymentModels.map(model => db[model].count({ where: { shopperId } })));
    return counts.every(count => count === 0);
  });
}
