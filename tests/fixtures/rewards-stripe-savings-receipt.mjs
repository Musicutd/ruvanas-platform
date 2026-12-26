import { randomBytes, randomUUID } from "node:crypto";

// A synthetic coupon receipt without any merchant subscription or payment.
export async function createStripeSavingsReceipt(db, { shopper, user, createdAt, expiresAt, occurredAt, discountMinor = 2500 }) {
  const org = await db.organisation.create({ data: { name: "Synthetic Stripe test shop", slug: `stripe-${randomUUID()}` } });
  const location = await db.location.create({ data: { organisationId: org.id, name: "Synthetic location", slug: "fixture", status: "ACTIVE" } });
  const program = await db.rewardProgram.create({ data: { organisationId: org.id, status: "DISABLED" } });
  const terms = { schemaVersion: 1, title: "Synthetic payment savings coupon", description: "Owned local integration only",
    category: "HOME", type: "PERCENT_OFF", percentBps: 2500, amountMinor: null, buyQuantity: null, getQuantity: null,
    currency: "EUR", minimumSpendMinor: 0, exclusions: "None", legalTerms: "Synthetic; no voucher value", combinable: false,
    startsAt: createdAt.toISOString(), endsAt: expiresAt.toISOString(), timezone: "Europe/Malta", locationIds: [location.id],
    usage: "REUSABLE", totalLimit: 20, perShopperLimit: 2, perShopperDailyLimit: 2, pausedClaimsPolicy: "HONOUR_ISSUED" };
  const offer = await db.rewardOffer.create({ data: { organisationId: org.id, programId: program.id, draft: terms, createdByUserId: user.id, updatedByUserId: user.id } });
  await db.rewardOfferRevision.create({ data: { organisationId: org.id, offerId: offer.id, revision: 1, terms, actorUserId: user.id } });
  await db.rewardOfferUsagePolicy.create({ data: { offerId: offer.id, organisationId: org.id, timezone: "Europe/Malta" } });
  const claim = await db.rewardClaim.create({ data: { organisationId: org.id, offerId: offer.id, revision: 1, shopperId: shopper.id,
    shopperAuthVersion: 1, locationId: location.id, publicShopName: "Synthetic", publicShopSlug: "synthetic", createdAt, expiresAt } });
  return db.rewardRedemption.create({ data: { organisationId: org.id, offerId: offer.id, shopperId: shopper.id,
    locationId: location.id, claimId: claim.id, actorUserId: user.id, actorOrganisationMemberId: "synthetic-actor",
    idempotencyKeyHash: randomBytes(32).toString("hex"), requestHash: randomBytes(32).toString("hex"),
    eligibleSpendMinor: 10000, currency: "EUR", discountMinor, occurredAt } });
}
