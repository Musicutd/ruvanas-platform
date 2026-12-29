import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { pilotPreviewOrganisationAllowed, pilotPreviewOrganisationWhere } from "./pilot-preview-policy.mjs";
import { pilotPreviewShopperAllowed } from "./pilot-preview-shopper.mjs";
import { readCheckoutPolicy, checkoutAllowsSales, sameCheckoutMode, createClaimSchema, walletQuerySchema, staffValidateSchema, staffRedeemSchema, qrTestVersionSchema } from "./checkout-contracts.mjs";
import { rewardIdSchema } from "./contracts.mjs";
import { rewardsAccessDeadlineMs } from "./feature-policy.mjs";
import { offerTermsSchema } from "./offer-contracts.mjs";
import { isOfferWeekday, limitCodeExpiryToOfferDay } from "./offer-weekdays.mjs";
import { shopperOfferTerms } from "./shopper-contracts.mjs";
import { createShopperDiscoveryService } from "./shopper-discovery-service.mjs";
import { createRewardsDatabaseAdapter } from "./database-adapter.mjs";
import { rewardsMerchantAuthority, sameRewardsMerchantAuthority, lockRewardsMerchantAuthority } from "./merchant-authority.mjs";
import { requireRetailRewardsAccess } from "./access.mjs";
import { resolveRewardsEntitlements } from "./entitlements.mjs";
import { rewardsDenied } from "./errors.mjs";
import { REVERSAL_REASONS } from "./reversal-contracts.mjs";
import { couponDiscountMinor } from "./receipt-contracts.mjs";
import { runSerializableTransaction, isRetryableTransactionError } from "../transaction-retry.mjs";
import { readCurrentShopperMembership, shopperMembershipAuthorityKey } from "./shopper-membership-access.mjs";

const PAGE = 25, DAY = 86_400_000, TOKEN_LIFETIME = 300_000;
const TOKEN = /^[a-f0-9]{64}$/;
const accessSchema = z.object({ ok: z.literal(true), shopperId: rewardIdSchema, sessionId: rewardIdSchema, membershipId: rewardIdSchema }).strict();
const claimInclude = Object.freeze({ publishedSnapshot: { select: { organisationId: true, offerId: true, revision: true, terms: true } },
  redemption: { include: { reversal: true } }, usagePolicy: true });
class CheckoutAbort extends Error { constructor(result) { super(result.code); this.result = result; } }
const abort = code => { throw new CheckoutAbort(rewardsDenied(code)); };
const requireOfferWeekday = (terms, at) => { if (!isOfferWeekday(terms, at)) abort("CLAIM_UNAVAILABLE"); };
const requireAllowed = result => { if (!result?.ok) throw new CheckoutAbort(rewardsDenied(result?.code)); return result; };
const finiteDate = value => value instanceof Date && Number.isFinite(value.getTime());
const iso = value => { if (!finiteDate(value)) abort("UNAVAILABLE"); return value.toISOString(); };
const sameShopper = (a, b) => a.shopperId === b.shopperId && a.sessionId === b.sessionId && a.membershipId === b.membershipId;
const sameStaff = (a, b) => a.organisationId === b.organisationId && a.userId === b.userId &&
  a.organisationMemberId === b.organisationMemberId && a.authority.sessionId === b.authority.sessionId &&
  sameRewardsMerchantAuthority(a.authority.merchant, b.authority.merchant) && a.authority.role === b.authority.role;
const fingerprint = fields => createHash("sha256").update(JSON.stringify(fields)).digest("hex");

function mac(value, secret, domain) {
  if (typeof secret !== "string" || secret.length < 32) throw new Error("Checkout configuration unavailable.");
  return createHmac("sha256", secret).update(`${domain}${value}`).digest("hex");
}
export function hashRewardCheckoutToken(token, secret) {
  if (typeof token !== "string" || !TOKEN.test(token)) throw new Error("Invalid checkout code.");
  return mac(token, secret, "ruvanas-rewards-checkout:v1:");
}
// A test scan can name its one permitted successor without knowing the
// shopper session. Only the authenticated shopper gets the session proof
// needed to issue that successor. Neither value is sent to the cashier.
function testReference(claim, hash, pilot, secret) {
  return mac(JSON.stringify([pilot, claim.organisationId, claim.locationId, claim.id, hash]),
    secret, "ruvanas-rewards-qr-reference:v2:");
}
function testReplacement(reference, secret) {
  return mac(reference, secret, "ruvanas-rewards-qr-replace:v2:");
}
function termsFor(claim) {
  const snapshot = claim?.publishedSnapshot;
  if (!claim || !snapshot || snapshot.organisationId !== claim.organisationId || snapshot.offerId !== claim.offerId || snapshot.revision !== claim.revision) abort("CLAIM_UNAVAILABLE");
  const parsed = offerTermsSchema.safeParse(snapshot.terms);
  if (!parsed.success || !parsed.data.locationIds.includes(claim.locationId) ||
    !finiteDate(claim.createdAt) || !finiteDate(claim.expiresAt) || claim.createdAt >= claim.expiresAt || claim.expiresAt - claim.createdAt > DAY ||
    claim.expiresAt.getTime() > Date.parse(parsed.data.endsAt) || claim.createdAt.getTime() < Date.parse(parsed.data.startsAt) ||
    !claim.usagePolicy || claim.usagePolicy.offerId !== claim.offerId || claim.usagePolicy.organisationId !== claim.organisationId ||
    claim.usagePolicy.timezone !== parsed.data.timezone) abort("CLAIM_UNAVAILABLE");
  return parsed.data;
}
function receiptView(receipt, claim, terms) {
  if (!receipt || receipt.claimId !== claim.id || receipt.organisationId !== claim.organisationId || receipt.offerId !== claim.offerId ||
    receipt.shopperId !== claim.shopperId || receipt.locationId !== claim.locationId) abort("CLAIM_UNAVAILABLE");
  const reversal = receipt.reversal;
  if (reversal && (reversal.redemptionId !== receipt.id || reversal.organisationId !== receipt.organisationId ||
    !REVERSAL_REASONS.includes(reversal.reason) || !finiteDate(reversal.occurredAt) || reversal.occurredAt < receipt.occurredAt)) abort("CLAIM_UNAVAILABLE");
  return { id: receipt.id, redeemedAt: iso(receipt.occurredAt), shopName: claim.publicShopName, offerTitle: terms.title,
    revision: claim.revision, currency: receipt.currency, eligibleSpendMinor: receipt.eligibleSpendMinor, discountMinor: receipt.discountMinor,
    reversal: reversal ? { id: reversal.id, reversedAt: iso(reversal.occurredAt), reason: reversal.reason } : null };
}
function claimView(claim, terms, now, available = true, usage) {
  return { id: claim.id, status: claim.redemption?.reversal ? "REVERSED" : claim.redemption ? "REDEEMED" : claim.expiresAt <= now ? "EXPIRED" : available ? "READY" : "UNAVAILABLE",
    shop: { slug: claim.publicShopSlug, name: claim.publicShopName }, revision: claim.revision, terms: shopperOfferTerms(terms),
    createdAt: iso(claim.createdAt), expiresAt: iso(claim.expiresAt), receipt: claim.redemption ? receiptView(claim.redemption, claim, terms) : null, usage };
}

/** Private, default-off checkout. Every write serializes against the tenant's
 * existing programme and rechecks exact authority under locks. Codes are short
 * lived bearer secrets; claim IDs and read-only validation reserve nothing. */
export function createRewardCheckoutService({ db, env = {}, loadShopper, loadContext, clock = () => new Date() } = {}) {
  const enabled = () => readCheckoutPolicy(env).enabled;
  function requireSaleMode() {
    if (!checkoutAllowsSales(readCheckoutPolicy(env))) abort("FEATURE_DISABLED");
  }
  // Keep the wire format and scanner unchanged. A test QR cannot authorize
  // a purchase even on a stale normal instance or after the mode is turned off.
  function codeHash(value, secret, mode, pilot) {
    if (mode.reviewOnly) return mac(JSON.stringify([pilot, value]), secret, "ruvanas-rewards-review-only:v1:");
    return mode.qrTestOnly ? mac(value, secret, "ruvanas-rewards-qr-test:v1:") : hashRewardCheckoutToken(value, secret);
  }
  function requireSameCodeContext(mode, pilot, secret) {
    if (env.SESSION_SECRET !== secret || !sameCheckoutMode(mode, readCheckoutPolicy(env)) ||
        ((mode.qrTestOnly || mode.reviewOnly) && pilot !== env.RUVANAS_RETAIL_REWARDS_PILOT_STARTS_AT)) abort("UNAVAILABLE");
  }
  function nowAt(earliest) {
    const now = clock();
    if (!finiteDate(now) || (earliest && now < earliest)) abort("UNAVAILABLE");
    return new Date(now.getTime());
  }
  function checkTime(earliest) { if (!enabled()) abort("FEATURE_DISABLED"); return nowAt(earliest); }
  // The last token or staff read can cross local midnight while the QR is still valid.
  function checkCredentialTime(terms, expiresAt, earliest) {
    const at = checkTime(earliest);
    if (expiresAt <= at) abort("CLAIM_EXPIRED");
    requireOfferWeekday(terms, at);
    return at;
  }
  async function safely(operation) {
    if (!enabled()) return rewardsDenied("FEATURE_DISABLED");
    try { return await operation(); }
    catch (error) { return error instanceof CheckoutAbort ? error.result : rewardsDenied(isRetryableTransactionError(error) ? "CONFLICT" : "UNAVAILABLE"); }
  }
  async function shopperGuard(client, previous) {
    if (!enabled()) abort("FEATURE_DISABLED");
    if (typeof loadShopper !== "function") abort("UNAUTHENTICATED");
    const result = requireAllowed(await loadShopper(client)), parsed = accessSchema.safeParse(result);
    if (!parsed.success || (previous && !sameShopper(previous, parsed.data))) abort("UNAUTHENTICATED");
    return parsed.data;
  }
  async function staffGuard(client, locationId, previous) {
    let context, state;
    const adapter = createRewardsDatabaseAdapter(client);
    const access = requireAllowed(await requireRetailRewardsAccess({ action: "REDEEM", locationId }, {
      env, clock, loadContext: async () => { context = await loadContext(client); return context; }, ...adapter,
      loadRewardsState: async input => { state = await adapter.loadRewardsState(input); return state; } }));
    const merchant = rewardsMerchantAuthority(context, state);
    if (!merchant) abort("NOT_ENTITLED");
    const value = { ...access, authority: { sessionId: context.session.id, merchant,
      role: context.membership.role } };
    if (previous && !sameStaff(previous, value)) abort("FORBIDDEN");
    return value;
  }
  async function lockProgramOffer(tx, organisationId, offerId) {
    const program = await tx.$queryRaw`SELECT "id" FROM "RewardProgram" WHERE "organisationId" = ${organisationId} FOR UPDATE`;
    if (!Array.isArray(program) || program.length !== 1) abort("CLAIM_UNAVAILABLE");
    const offer = await tx.$queryRaw`SELECT "id" FROM "RewardOffer" WHERE "organisationId" = ${organisationId} AND "id" = ${offerId} FOR UPDATE`;
    if (!Array.isArray(offer) || offer.length !== 1 || offer[0].id !== offerId) abort("CLAIM_UNAVAILABLE");
  }
  async function lockMerchant(tx, organisationId) {
    const organisation = await tx.organisation.findUnique({ where: { id: organisationId },
      select: { id: true, subscription: { include: { plan: true, billingContract: true } } } });
    if (organisation?.id !== organisationId) abort("CLAIM_UNAVAILABLE");
    const state = await createRewardsDatabaseAdapter(tx).loadRewardsState({ organisationId, subscriptionId: organisation.subscription?.id ?? null });
    const authority = rewardsMerchantAuthority({ membership: { organisationId, organisation } }, state);
    if (!authority || !await lockRewardsMerchantAuthority(tx, { organisationId, authority })) abort("CLAIM_UNAVAILABLE");
    await tx.$queryRaw`SELECT "id" FROM "EnterpriseSecurityPolicy" WHERE "organisationId" = ${organisationId} FOR SHARE`;
  }
  async function lockStaff(tx, access) {
    const rows = await tx.$queryRaw`SELECT s."id" FROM "Session" s
      JOIN "User" u ON u."id" = s."userId"
      JOIN "OrganisationMember" m ON m."userId" = u."id" AND m."id" = ${access.organisationMemberId}
      WHERE s."id" = ${access.authority.sessionId} AND s."activeOrganisationId" = ${access.organisationId}
        AND u."id" = ${access.userId} AND m."organisationId" = ${access.organisationId} FOR SHARE OF s, u, m`;
    if (!Array.isArray(rows) || rows.length !== 1) abort("FORBIDDEN");
    if (access.authority.role !== "OWNER") {
      const staff = await tx.$queryRaw`SELECT "id" FROM "RewardStaffGrant" WHERE "organisationId" = ${access.organisationId}
        AND "organisationMemberId" = ${access.organisationMemberId} ORDER BY "id" LIMIT 1001 FOR SHARE`;
      if (!Array.isArray(staff) || staff.length < 1 || staff.length > 1000) abort("FORBIDDEN");
    }
  }
  async function lockShopper(tx, shopperId, access) {
    const rows = await tx.$queryRaw`SELECT "id" FROM "RewardShopper" WHERE "id" = ${shopperId} FOR UPDATE`;
    if (!Array.isArray(rows) || rows.length !== 1) abort("CLAIM_UNAVAILABLE");
    const members = await tx.$queryRaw`SELECT "id" FROM "RewardShopperMembership" WHERE "shopperId" = ${shopperId} FOR SHARE`;
    if (!Array.isArray(members) || members.length !== 1) abort("CLAIM_UNAVAILABLE");
    if (access) {
      const sessions = await tx.$queryRaw`SELECT "id" FROM "RewardShopperSession" WHERE "id" = ${access.sessionId} AND "shopperId" = ${shopperId} FOR SHARE`;
      if (!Array.isArray(sessions) || sessions.length !== 1 || members[0].id !== access.membershipId) abort("UNAUTHENTICATED");
    }
  }
  async function lockLocation(tx, organisationId, locationId) {
    const rows = await tx.$queryRaw`SELECT "id" FROM "Location" WHERE "id" = ${locationId} AND "organisationId" = ${organisationId} FOR SHARE`;
    if (!Array.isArray(rows) || rows.length !== 1) abort("CLAIM_UNAVAILABLE");
  }
  async function shopperState(client, shopperId, now, authVersion) {
    const shopper = await client.rewardShopper.findUnique({ where: { id: shopperId }, select: { id: true, status: true, authVersion: true,
      membership: { select: { id: true, shopperId: true, status: true, source: true, startsAt: true, expiresAt: true, revokedAt: true, version: true } } } });
    const m = shopper?.membership;
    const authorityKey = shopperMembershipAuthorityKey(env, m?.source);
    if (!shopper || shopper.id !== shopperId || shopper.status !== "ACTIVE" || !Number.isSafeInteger(shopper.authVersion) || shopper.authVersion < 1 ||
      (authVersion !== undefined && shopper.authVersion !== authVersion) ||
      !authorityKey || !await pilotPreviewShopperAllowed({ db: client, env, shopperId }) ||
      !await readCurrentShopperMembership({ db: client, env, membership: m, shopperId, now, clock,
        lock: client !== db && m.source === "COMPLIMENTARY" })) abort("CLAIM_UNAVAILABLE");
    if (shopperMembershipAuthorityKey(env, m.source) !== authorityKey) abort("CLAIM_UNAVAILABLE");
    return shopper;
  }
  async function merchantState(client, organisationId, now) {
    if (!pilotPreviewOrganisationAllowed(env, organisationId)) abort("CLAIM_UNAVAILABLE");
    const organisation = await client.organisation.findUnique({ where: { id: organisationId },
      select: { id: true, subscription: { include: { plan: true, billingContract: true } } } });
    if (organisation?.id !== organisationId || organisation.subscription && organisation.subscription.organisationId !== organisationId) abort("CLAIM_UNAVAILABLE");
    const state = await createRewardsDatabaseAdapter(client).loadRewardsState({ organisationId, subscriptionId: organisation.subscription?.id ?? null });
    const result = resolveRewardsEntitlements({ organisationId, subscription: organisation.subscription ?? null, grant: state.grant, participation: state.participation,
      program: state.program, action: "REDEEM", now });
    if (!result.allowed) abort("CLAIM_UNAVAILABLE");
    return { ...state, limits: result.limits };
  }
  async function issuedEligibility(client, claim, now, { consumed = false } = {}) {
    const terms = termsFor(claim);
    if (!consumed && claim.redemption) abort("ALREADY_REDEEMED");
    if (claim.expiresAt <= now || now.getTime() >= Date.parse(terms.endsAt)) abort("CLAIM_EXPIRED");
    if (claim.createdAt > now || now.getTime() < Date.parse(terms.startsAt)) abort("CLAIM_UNAVAILABLE");
    requireOfferWeekday(terms, now);
    const shopper = await shopperState(client, claim.shopperId, now, claim.shopperAuthVersion);
    const authorityKey = shopperMembershipAuthorityKey(env, shopper.membership.source);
    if (!authorityKey) abort("CLAIM_UNAVAILABLE");
    const merchant = await merchantState(client, claim.organisationId, now);
    const location = await client.location.findFirst({ where: { id: claim.locationId, organisationId: claim.organisationId, status: "ACTIVE" }, select: { id: true } });
    const offer = await client.rewardOffer.findFirst({ where: { id: claim.offerId, organisationId: claim.organisationId },
      select: { id: true, programId: true, state: true } });
    if (!location || !offer || offer.programId !== merchant.program.id ||
      !(offer.state === "PUBLISHED" || (offer.state === "PAUSED" && terms.pausedClaimsPolicy === "HONOUR_ISSUED"))) abort("CLAIM_UNAVAILABLE");
    // Merchant/location reads above must not outlive shopper policy or the
    // paid interval checked earlier. No further await follows this boundary.
    const final = checkTime(now);
    if (shopperMembershipAuthorityKey(env, shopper.membership.source) !== authorityKey) abort("CLAIM_UNAVAILABLE");
    if (shopper.membership.expiresAt <= final || claim.expiresAt <= final || final.getTime() >= Date.parse(terms.endsAt)) abort("CLAIM_EXPIRED");
    requireOfferWeekday(terms, final);
    return { terms, shopper, merchant };
  }
  async function capacity(client, organisationId, offerId, shopperId, terms, timezone, limits, now) {
    // SQL calendar conversion handles 23/25-hour local days without resetting
    // usage at a revision boundary. The timezone was pinned at first issuance.
    const rows = await client.$queryRaw`SELECT count(*)::bigint AS total,
      count(*) FILTER (WHERE "shopperId" = ${shopperId})::bigint AS personal,
      count(*) FILTER (WHERE "shopperId" = ${shopperId} AND
        ("occurredAt" AT TIME ZONE ${timezone})::date = (${now}::timestamptz AT TIME ZONE ${timezone})::date)::bigint AS daily
      FROM "RewardRedemption" receipt WHERE "offerId" = ${offerId} AND "organisationId" = ${organisationId}
        AND NOT EXISTS (SELECT 1 FROM "RewardRedemptionReversal" correction
          WHERE correction."redemptionId" = receipt."id" AND correction."organisationId" = receipt."organisationId")`;
    const usage = rows?.[0];
    for (const field of ["total", "personal", "daily"]) if (!usage || !Number.isSafeInteger(Number(usage[field])) || Number(usage[field]) < 0) abort("UNAVAILABLE");
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const monthly = await client.rewardRedemption.count({ where: { organisationId, occurredAt: { gte: start, lt: end } } });
    if (!Number.isSafeInteger(monthly) || monthly < 0) abort("UNAVAILABLE");
    if (Number(usage.total) >= terms.totalLimit || Number(usage.personal) >= terms.perShopperLimit ||
      Number(usage.daily) >= terms.perShopperDailyLimit || monthly >= limits.monthlyRedemptions) abort("LIMIT_REACHED");
  }
  async function ownClaim(client, id, shopperId) {
    const row = await client.rewardClaim.findFirst({ where: { id, shopperId, ...pilotPreviewOrganisationWhere(env) }, include: claimInclude });
    if (!row || row.shopperId !== shopperId || !pilotPreviewOrganisationAllowed(env, row.organisationId)) abort("CLAIM_UNAVAILABLE");
    termsFor(row); return row;
  }
  async function tokenClaim(client, tokenHash, access, now, { checkExpiry = true, allowMissing = false } = {}) {
    const token = await client.rewardClaimToken.findFirst({ where: { tokenHash,
      claim: { organisationId: access.organisationId, locationId: access.locationId } }, include: { claim: { include: claimInclude } } });
    if (allowMissing && token === null) return null;
    if (!token || token.tokenHash !== tokenHash || token.claim?.organisationId !== access.organisationId || token.claim.locationId !== access.locationId || token.claim.id !== token.claimId) abort("CLAIM_UNAVAILABLE");
    if (!finiteDate(token.createdAt) || !finiteDate(token.expiresAt) || token.createdAt >= token.expiresAt || token.expiresAt - token.createdAt > TOKEN_LIFETIME ||
      token.createdAt > now || token.expiresAt > token.claim.expiresAt) abort("CLAIM_UNAVAILABLE");
    if (checkExpiry && token.expiresAt <= now) abort("CLAIM_EXPIRED");
    return token;
  }
  async function personalUsage(client, row, terms, now, counts) {
    // Stable offer identity spans revisions and locations. Claims and checkout
    // codes reserve nothing; only this shopper's non-reversed receipts use the
    // issued allowance. Cache only within this one bounded wallet response.
    const key = JSON.stringify([row.organisationId, row.offerId, row.shopperId]);
    let observation = counts?.get(key);
    if (!observation) {
      const used = await client.rewardRedemption.count({ where: { organisationId: row.organisationId,
        offerId: row.offerId, shopperId: row.shopperId, reversal: null } });
      if (!Number.isSafeInteger(used) || used < 0) abort("UNAVAILABLE");
      observation = { used, asOf: iso(checkTime(now)) };
      counts?.set(key, observation);
    }
    checkTime(now);
    const limit = terms.perShopperLimit;
    return { ...observation, limit, remaining: Math.max(0, limit - observation.used) };
  }
  async function prepareOwnView(client, row, now, counts) {
    if (!row || !pilotPreviewOrganisationAllowed(env, row.organisationId)) abort("CLAIM_UNAVAILABLE");
    const terms = termsFor(row); let available = true;
    if (!row.redemption && row.expiresAt > now) {
      try { await issuedEligibility(client, row, now); }
      catch (error) { if (!(error instanceof CheckoutAbort) || !["CLAIM_UNAVAILABLE", "CLAIM_EXPIRED"].includes(error.result.code)) throw error; available = false; }
    }
    const usage = await personalUsage(client, row, terms, now, counts);
    return { row, terms, available, usage, checkedAt: checkTime(now) };
  }
  // Usage, other wallet rows and the final session read can cross midnight.
  // Finalise the whole response at one instant without reopening a denied claim.
  function presentOwn({ row, terms, available, usage, checkedAt }, at) {
    if (at < checkedAt) abort("UNAVAILABLE");
    return claimView(row, terms, at, available && isOfferWeekday(terms, at), usage);
  }

  return Object.freeze({
    claim(input) { return safely(async () => {
      const mode = readCheckoutPolicy(env), pilot = env.RUVANAS_RETAIL_REWARDS_PILOT_STARTS_AT, secret = env.SESSION_SECRET;
      const parsed = createClaimSchema.safeParse(input); if (!parsed.success) abort("INVALID_REQUEST");
      const values = parsed.data, initial = await shopperGuard(db), started = nowAt();
      const keyHash = mac(values.idempotencyKey, secret, "ruvanas-rewards-claim-request:v1:");
      const requestHash = fingerprint([values.shopSlug, values.offerSlug, values.expectedRevision]);
      // Completed retry mappings are checked before discovery: a withdrawn
      // listing does not create a second coupon or erase the original result.
      const previous = await db.rewardClaimRequest.findUnique({ where: { shopperId_idempotencyKeyHash: { shopperId: initial.shopperId, idempotencyKeyHash: keyHash } }, include: { claim: { include: claimInclude } } });
      if (previous) {
        if (previous.requestHash !== requestHash) abort("CONFLICT");
        await shopperGuard(db, initial); if (previous.claim?.shopperId !== initial.shopperId) abort("CLAIM_UNAVAILABLE");
        const view = await prepareOwnView(db, previous.claim, checkTime(started));
        await shopperGuard(db, initial); const final = checkTime(started);
        requireSameCodeContext(mode, pilot, secret);
        return { ok: true, claim: presentOwn(view, final) };
      }
      const profile = await db.rewardPublicShopProfile.findUnique({ where: { publicSlug: values.shopSlug }, select: { id: true, organisationId: true, locationId: true } });
      const listing = await db.rewardOfferDiscovery.findUnique({ where: { publicSlug: values.offerSlug }, select: { id: true, organisationId: true, offerId: true } });
      if (!profile || !listing || profile.organisationId !== listing.organisationId || !pilotPreviewOrganisationAllowed(env, profile.organisationId)) abort("CLAIM_UNAVAILABLE");
      return runSerializableTransaction(db, async tx => {
        await lockProgramOffer(tx, profile.organisationId, listing.offerId); await lockMerchant(tx, profile.organisationId);
        await lockShopper(tx, initial.shopperId, initial); await shopperGuard(tx, initial);
        const retry = await tx.rewardClaimRequest.findUnique({ where: { shopperId_idempotencyKeyHash: { shopperId: initial.shopperId, idempotencyKeyHash: keyHash } }, include: { claim: { include: claimInclude } } });
        if (retry) {
          if (retry.requestHash !== requestHash) abort("CONFLICT");
          if (retry.claim?.shopperId !== initial.shopperId) abort("CLAIM_UNAVAILABLE");
          const view = await prepareOwnView(tx, retry.claim, checkTime(started));
          await shopperGuard(tx, initial); const final = checkTime(started);
          requireSameCodeContext(mode, pilot, secret);
          return { ok: true, claim: presentOwn(view, final) };
        }
        await lockLocation(tx, profile.organisationId, profile.locationId);
        const profiles = await tx.$queryRaw`SELECT "id" FROM "RewardPublicShopProfile" WHERE "id" = ${profile.id} AND "organisationId" = ${profile.organisationId} FOR SHARE`;
        const listings = await tx.$queryRaw`SELECT "id" FROM "RewardOfferDiscovery" WHERE "id" = ${listing.id} AND "organisationId" = ${profile.organisationId} FOR SHARE`;
        if (profiles.length !== 1 || listings.length !== 1) abort("CLAIM_UNAVAILABLE");
        const currentProfile = await tx.rewardPublicShopProfile.findUnique({ where: { id: profile.id },
          select: { id: true, organisationId: true, locationId: true, publicSlug: true } });
        if (!currentProfile || currentProfile.id !== profile.id || currentProfile.organisationId !== profile.organisationId ||
          currentProfile.locationId !== profile.locationId || currentProfile.publicSlug !== values.shopSlug) abort("CLAIM_UNAVAILABLE");
        const discovery = createShopperDiscoveryService({ db: tx, env, clock, loadShopper: client => loadShopper(client) });
        const visible = requireAllowed(await discovery.offer(values.shopSlug, values.offerSlug));
        if (visible.offer.revision !== values.expectedRevision) abort("CONFLICT");
        const currentListing = await tx.rewardOfferDiscovery.findUnique({ where: { id: listing.id },
          select: { offerId: true, organisationId: true, revision: true, publishedSnapshot: { select: { terms: true } } } });
        const parsedTerms = offerTermsSchema.safeParse(currentListing?.publishedSnapshot?.terms);
        if (!parsedTerms.success || currentListing.offerId !== listing.offerId || currentListing.organisationId !== profile.organisationId ||
          currentListing.revision !== values.expectedRevision || !parsedTerms.data.locationIds.includes(profile.locationId)) abort("CLAIM_UNAVAILABLE");
        const terms = parsedTerms.data, now = checkTime(started);
        requireOfferWeekday(terms, now);
        const shopper = await shopperState(tx, initial.shopperId, now);
        const merchant = await merchantState(tx, profile.organisationId, now);
        let policy = await tx.rewardOfferUsagePolicy.findUnique({ where: { offerId: listing.offerId } });
        if (policy && (policy.organisationId !== profile.organisationId || policy.timezone !== terms.timezone)) abort("CONFLICT");
        if (!policy) policy = await tx.rewardOfferUsagePolicy.create({ data: { offerId: listing.offerId, organisationId: profile.organisationId, timezone: terms.timezone } });
        const active = await tx.rewardClaim.findMany({ where: { offerId: listing.offerId, shopperId: initial.shopperId, expiresAt: { gt: now }, redemption: null },
          include: claimInclude, take: 2 });
        if (active.length > 1) abort("CONFLICT");
        let claim = active[0];
        if (claim && (claim.revision !== values.expectedRevision || claim.locationId !== profile.locationId)) abort("CONFLICT");
        if (claim) await issuedEligibility(tx, claim, now);
        else {
          await capacity(tx, profile.organisationId, listing.offerId, initial.shopperId, terms, policy.timezone, merchant.limits, now);
          const expiresAt = new Date(Math.min(now.getTime() + DAY, Date.parse(terms.endsAt),
            shopper.membership.expiresAt.getTime(), rewardsAccessDeadlineMs(env)));
          if (!(expiresAt > now)) abort("CLAIM_EXPIRED");
          claim = await tx.rewardClaim.create({ data: { id: randomUUID(), organisationId: profile.organisationId, offerId: listing.offerId,
            revision: values.expectedRevision, shopperId: initial.shopperId, shopperAuthVersion: shopper.authVersion, locationId: profile.locationId,
            publicShopName: visible.shop.name, publicShopSlug: visible.shop.slug, createdAt: now, expiresAt }, include: claimInclude });
        }
        await tx.rewardClaimRequest.create({ data: { shopperId: initial.shopperId, idempotencyKeyHash: keyHash, requestHash, claimId: claim.id } });
        const issuedTerms = termsFor(claim), usage = await personalUsage(tx, claim, issuedTerms, now);
        await shopperGuard(tx, initial); const final = checkTime(now); await issuedEligibility(tx, claim, final);
        // A denied mode switch must roll back both the claim and its retry key.
        requireSameCodeContext(mode, pilot, secret);
        return { ok: true, claim: claimView(claim, issuedTerms, final, true, usage) };
      }, { maxAttempts: 3, retryDelayMs: 10 });
    }); },

    wallet(input = {}) { return safely(async () => {
      const parsed = walletQuerySchema.safeParse(input); if (!parsed.success) abort("INVALID_REQUEST");
      const access = await shopperGuard(db), started = nowAt(), page = parsed.data.page || 1;
      const read = () => db.rewardClaim.findMany({ where: { shopperId: access.shopperId, ...pilotPreviewOrganisationWhere(env) }, include: claimInclude,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * PAGE, take: PAGE + 1 });
      await read(); await shopperGuard(db, access); const rows = await read();
      if (rows.length > PAGE + 1 || rows.some(row => row.shopperId !== access.shopperId || !pilotPreviewOrganisationAllowed(env, row.organisationId))) abort("UNAVAILABLE");
      const views = [], counts = new Map();
      for (const row of rows.slice(0, PAGE)) views.push(await prepareOwnView(db, row, checkTime(started), counts));
      await shopperGuard(db, access); const final = checkTime(started);
      return { ok: true, claims: views.map(view => presentOwn(view, final)), page, hasMore: rows.length > PAGE };
    }); },

    credential(claimId, replaceVersion) { return safely(async () => {
      const mode = readCheckoutPolicy(env), { qrTestOnly } = mode;
      const pilot = env.RUVANAS_RETAIL_REWARDS_PILOT_STARTS_AT;
      const replacing = replaceVersion !== undefined;
      if (replacing && (!qrTestOnly || !qrTestVersionSchema.safeParse(replaceVersion).success)) abort("INVALID_REQUEST");
      if (!rewardIdSchema.safeParse(claimId).success) abort("CLAIM_UNAVAILABLE");
      const initial = await shopperGuard(db), started = nowAt(), candidate = await ownClaim(db, claimId, initial.shopperId);
      return runSerializableTransaction(db, async tx => {
        await lockProgramOffer(tx, candidate.organisationId, candidate.offerId); await lockMerchant(tx, candidate.organisationId);
        await lockShopper(tx, initial.shopperId, initial); await lockLocation(tx, candidate.organisationId, candidate.locationId);
        await shopperGuard(tx, initial); const claim = await ownClaim(tx, claimId, initial.shopperId), now = checkTime(started);
        const state = await issuedEligibility(tx, claim, now);
        const secret = env.SESSION_SECRET;
        const referenceFor = hash => testReference(claim, hash, pilot, secret);
        const proofFor = reference => mac(JSON.stringify([pilot, claim.organisationId, claim.locationId, claimId,
          initial.shopperId, initial.sessionId, initial.membershipId, reference]), secret, "ruvanas-rewards-qr-version:v2:");
        // Only a private test replacement can be retried. Bind it to the
        // random original, this shopper session and this rehearsal. A lost
        // response must not rotate the QR again or extend its deadline.
        const [reference, proof] = replacing ? replaceVersion.split(".") : [];
        if (replacing && !timingSafeEqual(Buffer.from(proof), Buffer.from(proofFor(reference)))) abort("CONFLICT");
        const token = replacing ? testReplacement(reference, secret) : randomBytes(32).toString("hex");
        const tokenHash = codeHash(token, secret, mode, pilot);
        const deadline = new Date(Math.min(now.getTime() + TOKEN_LIFETIME, claim.expiresAt.getTime(), rewardsAccessDeadlineMs(env)));
        let tokenExpiresAt = limitCodeExpiryToOfferDay(state.terms, now, deadline);
        let replay = false;
        if (replacing) {
          const current = await tx.rewardClaimToken.findUnique({ where: { claimId } });
          if (!current || current.claimId !== claimId || !finiteDate(current.createdAt) || !finiteDate(current.expiresAt) ||
              current.createdAt > now || current.expiresAt <= current.createdAt || current.expiresAt - current.createdAt > TOKEN_LIFETIME ||
              current.expiresAt > tokenExpiresAt) abort("CLAIM_UNAVAILABLE");
          replay = current.tokenHash === tokenHash;
          if (!replay && referenceFor(current.tokenHash) !== reference) abort("CONFLICT");
          tokenExpiresAt = current.expiresAt;
        }
        if (!(tokenExpiresAt > now)) abort("CLAIM_EXPIRED");
        if (!replay) {
          const data = { tokenHash, createdAt: now, expiresAt: tokenExpiresAt };
          await tx.rewardClaimToken.upsert({ where: { claimId }, create: { claimId, ...data }, update: data });
        }
        const usage = await personalUsage(tx, claim, state.terms, now);
        await shopperGuard(tx, initial); const final = checkTime(now); await issuedEligibility(tx, claim, final);
        checkCredentialTime(state.terms, tokenExpiresAt, final);
        requireSameCodeContext(mode, pilot, secret);
        const nextReference = qrTestOnly && referenceFor(tokenHash);
        return { ok: true, claim: claimView(claim, state.terms, final, true, usage), token, tokenExpiresAt: iso(tokenExpiresAt),
          ...(qrTestOnly ? { qrVersion: `${nextReference}.${proofFor(nextReference)}` } : {}) };
      }, { maxAttempts: 3, retryDelayMs: 10 });
    }); },

    staffLocations(input = {}) { return safely(async () => {
      const parsed = walletQuerySchema.safeParse(input); if (!parsed.success) abort("INVALID_REQUEST");
      if (typeof loadContext !== "function") abort("UNAUTHENTICATED");
      const context = await loadContext(db), now = nowAt(), session = context?.session, member = context?.membership;
      if (!session || session.userId !== context.user?.id || !finiteDate(session.expiresAt) || session.expiresAt <= now || session.revokedAt !== null) abort("UNAUTHENTICATED");
      if (context.user.privatePreviewAccess != null || !member || member.userId !== session.userId || member.organisationId !== session.activeOrganisationId ||
        !["OWNER", "MANAGER", "VIEWER"].includes(member.role) || !rewardIdSchema.safeParse(member.organisationId).success) abort("FORBIDDEN");
      const page = parsed.data.page || 1, rows = await db.location.findMany({ where: { organisationId: member.organisationId, status: "ACTIVE" },
        orderBy: [{ name: "asc" }, { id: "asc" }], skip: (page - 1) * PAGE, take: PAGE + 1, select: { id: true, name: true, organisationId: true } });
      const locations = [];
      for (const row of rows.slice(0, PAGE)) {
        if (row.organisationId !== member.organisationId) abort("UNAVAILABLE");
        try { const access = await staffGuard(db, row.id); if (access.organisationId !== member.organisationId || access.userId !== session.userId) abort("FORBIDDEN");
          await staffGuard(db, row.id, access); locations.push({ id: row.id, name: row.name }); }
        catch (error) { if (!(error instanceof CheckoutAbort) || error.result.code !== "LOCATION_UNAVAILABLE") throw error; }
      }
      checkTime(now); return { ok: true, locations, page, hasMore: rows.length > PAGE };
    }); },

    validate(input) { return safely(async () => {
      const mode = readCheckoutPolicy(env), { qrTestOnly, reviewOnly } = mode;
      const pilot = env.RUVANAS_RETAIL_REWARDS_PILOT_STARTS_AT;
      const parsed = staffValidateSchema.safeParse(input); if (!parsed.success) abort("INVALID_REQUEST");
      const values = parsed.data, access = await staffGuard(db, values.locationId), started = nowAt();
      const secret = env.SESSION_SECRET, tokenHash = codeHash(values.token, secret, mode, pilot);
      // Only a missing credential in the same authorised test session can
      // prove a scan was rejected. Eligibility failures use the usual denial.
      const scanFor = hash => mac(JSON.stringify([hash, access.organisationId, values.locationId,
        access.userId, access.authority.sessionId, pilot]),
        secret, "ruvanas-rewards-qr-scan:v1:");
      const scanId = qrTestOnly && scanFor(tokenHash);
      const initial = await tokenClaim(db, tokenHash, access, started, { allowMissing: qrTestOnly });
      await staffGuard(db, values.locationId, access);
      if (!initial) {
        const checkedAt = checkTime(started);
        if (!qrTestOnly || !readCheckoutPolicy(env).qrTestOnly || secret !== env.SESSION_SECRET ||
            pilot !== env.RUVANAS_RETAIL_REWARDS_PILOT_STARTS_AT) abort("UNAVAILABLE");
        return { ...rewardsDenied("CLAIM_UNAVAILABLE"), qrTest: { scanId, missingAt: iso(checkedAt) } };
      }
      const now = checkTime(started), token = await tokenClaim(db, tokenHash, access, now), claim = token.claim;
      const state = await issuedEligibility(db, claim, now);
      await capacity(db, claim.organisationId, claim.offerId, claim.shopperId, state.terms, claim.usagePolicy.timezone, state.merchant.limits, now);
      await staffGuard(db, values.locationId, access); const final = checkTime(now);
      if (token.expiresAt <= final || claim.expiresAt <= final) abort("CLAIM_EXPIRED");
      await issuedEligibility(db, claim, final);
      // A shopper can rotate the QR during the eligibility and quota reads.
      // Verify that this is still the active credential before attesting to it.
      if (qrTestOnly || reviewOnly) {
        const latest = await tokenClaim(db, tokenHash, access, checkTime(final));
        if (latest.claimId !== claim.id || +latest.expiresAt !== +token.expiresAt ||
            +latest.createdAt !== +token.createdAt) abort("CLAIM_UNAVAILABLE");
      }
      // Re-read the live grant after the last eligibility and token reads.
      // A previous review never gives a cashier permission for a second one.
      if (reviewOnly) await staffGuard(db, values.locationId, access);
      const checkedAt = checkCredentialTime(state.terms, token.expiresAt, final);
      requireSameCodeContext(mode, pilot, secret);
      const qrTest = qrTestOnly && {
        scanId, issuedAt: iso(token.createdAt), checkedAt: iso(checkedAt),
        nextScanId: scanFor(codeHash(testReplacement(testReference(claim, tokenHash, pilot, secret), secret), secret, mode, pilot)),
        pairId: mac(JSON.stringify([claim.organisationId, claim.locationId, claim.id, access.userId,
          access.authority.sessionId, env.RUVANAS_RETAIL_REWARDS_PILOT_STARTS_AT]), secret, "ruvanas-rewards-qr-pair:v1:")
      };
      return { ok: true, review: { shopName: claim.publicShopName, offerTitle: state.terms.title, revision: claim.revision,
        ...(qrTest ? { qrTest } : {}),
        terms: shopperOfferTerms(state.terms), claimExpiresAt: iso(claim.expiresAt), tokenExpiresAt: iso(token.expiresAt) } };
    }); },

    redeem(input) { return safely(async () => {
      requireSaleMode();
      const parsed = staffRedeemSchema.safeParse(input); if (!parsed.success) abort("INVALID_REQUEST");
      const values = parsed.data, initial = await staffGuard(db, values.locationId), started = nowAt();
      const secret = env.SESSION_SECRET, tokenHash = hashRewardCheckoutToken(values.token, secret);
      const keyHash = mac(values.idempotencyKey, env.SESSION_SECRET, "ruvanas-rewards-redemption-request:v1:");
      const requestHash = fingerprint([tokenHash, values.locationId, values.eligibleSpendMinor, values.currency, true]);
      const receiptWhere = { organisationId_actorOrganisationMemberId_idempotencyKeyHash: {
        organisationId: initial.organisationId, actorOrganisationMemberId: initial.organisationMemberId, idempotencyKeyHash: keyHash } };
      const previous = await db.rewardRedemption.findUnique({ where: receiptWhere, include: { reversal: true, claim: { include: claimInclude } } });
      if (previous) {
        requireSaleMode();
        if (previous.requestHash !== requestHash) abort("CONFLICT");
        await staffGuard(db, values.locationId, initial); checkTime(started);
        requireSaleMode();
        return { ok: true, receipt: receiptView(previous, previous.claim, termsFor(previous.claim)) };
      }
      const candidate = await tokenClaim(db, tokenHash, initial, started, { checkExpiry: false });
      return runSerializableTransaction(db, async tx => {
        requireSaleMode();
        await lockProgramOffer(tx, initial.organisationId, candidate.claim.offerId); await lockMerchant(tx, initial.organisationId);
        await lockStaff(tx, initial); await lockShopper(tx, candidate.claim.shopperId); await lockLocation(tx, initial.organisationId, values.locationId);
        await staffGuard(tx, values.locationId, initial);
        const replay = await tx.rewardRedemption.findUnique({ where: receiptWhere, include: { reversal: true, claim: { include: claimInclude } } });
        if (replay) {
          if (replay.requestHash !== requestHash) abort("CONFLICT");
          await staffGuard(tx, values.locationId, initial); checkTime(started);
          requireSaleMode();
          return { ok: true, receipt: receiptView(replay, replay.claim, termsFor(replay.claim)) };
        }
        await tx.$queryRaw`SELECT "claimId" FROM "RewardClaimToken" WHERE "claimId" = ${candidate.claimId} FOR UPDATE`;
        const now = checkTime(started), token = await tokenClaim(tx, tokenHash, initial, now, { checkExpiry: false }), claim = token.claim;
        if (claim.redemption) abort("ALREADY_REDEEMED");
        if (token.expiresAt <= now) abort("CLAIM_EXPIRED");
        const state = await issuedEligibility(tx, claim, now), terms = state.terms;
        if (values.currency !== terms.currency || values.eligibleSpendMinor < terms.minimumSpendMinor) abort("INVALID_REQUEST");
        await capacity(tx, claim.organisationId, claim.offerId, claim.shopperId, terms, claim.usagePolicy.timezone, state.merchant.limits, now);
        const discountMinor = couponDiscountMinor(terms, values.eligibleSpendMinor);
        requireSaleMode();
        const receipt = await tx.rewardRedemption.create({ data: { id: randomUUID(), organisationId: claim.organisationId, offerId: claim.offerId,
          shopperId: claim.shopperId, locationId: claim.locationId, claimId: claim.id, actorUserId: initial.userId,
          actorOrganisationMemberId: initial.organisationMemberId, idempotencyKeyHash: keyHash, requestHash,
          eligibleSpendMinor: values.eligibleSpendMinor, currency: values.currency, discountMinor, occurredAt: now } });
        await staffGuard(tx, values.locationId, initial); const final = checkTime(now);
        if (token.expiresAt <= final) abort("CLAIM_EXPIRED");
        await issuedEligibility(tx, claim, final);
        checkCredentialTime(terms, token.expiresAt, final);
        requireSaleMode();
        if (env.SESSION_SECRET !== secret) abort("UNAVAILABLE");
        return { ok: true, receipt: receiptView(receipt, claim, terms) };
      }, { maxAttempts: 3, retryDelayMs: 10 });
    }); }
  });
}
