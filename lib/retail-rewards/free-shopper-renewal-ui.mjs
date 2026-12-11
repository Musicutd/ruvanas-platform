// Browser validation is presentation-only; the server rechecks every saved row.
import { wallTimeToIso } from "./offer-ui.mjs";
import { freeShopperRenewalSnapshotSchema, freeShopperRenewalReviewSchema, freeShopperRenewalResultSchema } from "./free-shopper-renewal-dtos.mjs";

const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

export function safeFreeShopperRenewalSnapshot(value, organisationId) {
  const parsed = freeShopperRenewalSnapshotSchema.safeParse(value);
  if (!parsed.success || parsed.data.organisation.id !== organisationId || parsed.data.shoppers.some(row => row.eligible &&
    (!row.accepted || row.membershipStatus !== "ACTIVE" || row.membershipSource !== "MANUAL_INTERNAL" || !row.membershipExpiresAt))) return null;
  return parsed.data;
}

export function freeShopperRenewalExpiry(value, now = new Date()) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw Error("The current time could not be verified.");
  const deadline = wallTimeToIso(value, "Europe/Malta"), remaining = Date.parse(deadline) - now.getTime();
  if (!Number.isFinite(remaining) || remaining <= 0 || remaining > 2 * 60 * 60_000) throw Error("Choose an end time within the next two hours, in Malta time.");
  return deadline;
}

export function safeFreeShopperRenewalReview(value, input) {
  const parsed = freeShopperRenewalReviewSchema.safeParse(value);
  return parsed.success && input && parsed.data.organisationId === input.organisationId && parsed.data.shopperId === input.shopperId &&
    parsed.data.expiresAt === input.expiresAt ? parsed.data : null;
}

export function freeShopperRenewalAttempt(previous, review, makeId = () => crypto.randomUUID()) {
  if (!safeFreeShopperRenewalReview(review, review)) throw Error("Review the saved shopper and chosen deadline again.");
  const body = { operation: "renew", organisationId: review.organisationId, shopperId: review.shopperId, expiresAt: review.expiresAt, expectedState: review.expectedState, confirm: true };
  const fingerprint = JSON.stringify(body);
  if (previous?.fingerprint === fingerprint) return previous;
  const requestId = makeId();
  if (!uuid(requestId)) throw Error("A safe retry reference could not be created. Review the saved shopper again.");
  return Object.freeze({ fingerprint, body: Object.freeze({ ...body, requestId }) });
}

export function safeFreeShopperRenewalResult(value, attempt, review) {
  const parsed = freeShopperRenewalResultSchema.safeParse(value);
  if (!attempt?.body || !safeFreeShopperRenewalReview(review, review) ||
    !parsed.success || attempt.body.operation !== "renew" || attempt.body.confirm !== true ||
    attempt.body.organisationId !== review.organisationId || attempt.body.expectedState !== review.expectedState) return null;
  return value.ok === true && value.shopperId === review.shopperId && value.shopperId === attempt.body.shopperId &&
    value.programId === review.programId && value.participationId === review.participation.id && value.participationVersion === review.participation.version &&
    value.membershipId === review.membership.id && value.membershipVersion === review.membership.version + 1 &&
    value.expiresAt === review.expiresAt && value.expiresAt === attempt.body.expiresAt && value.requestId === attempt.body.requestId ? parsed.data : null;
}

export function freeShopperRenewalMessage(code) {
  return ({ AUTH_REQUIRED: "Sign in again with your established Super Admin account.", UNAUTHENTICATED: "Sign in again with your established Super Admin account.",
    FORBIDDEN: "This action requires your established Super Admin session.",
    RENEWAL_UNAVAILABLE: "Renewal is unavailable. Rewards and its webhook must remain off, with registration closed.",
    FEATURE_DISABLED: "Renewal requires the allowed private test shop, Rewards and its webhook off, and registration closed.",
    NOT_ENTITLED: "Current free shop participation is required. Review this shop’s saved participation first.",
    INVITATION_UNAVAILABLE: "This shopper cannot be renewed safely. Review the accepted account and expired internal test membership.",
    REVIEW_TOO_LARGE: "This shop exceeds the supported review size.",
    INVALID_REQUEST: "Check the selected shopper, chosen deadline and confirmation.",
    CONFLICT: "The saved records changed. Refresh and review the shopper again.",
    SHOPPER_UNAVAILABLE: "This shopper is not eligible. Refresh and review the saved records.",
    RATE_LIMITED: "Please wait a moment before trying again." })[code] || "The result could not be confirmed.";
}

export function initialFreeShopperRenewalState() {
  return { shopperId: "", expiry: "", review: null, confirmed: false, attempt: null, uncertain: false, saved: null };
}

export function freeShopperRenewalReducer(state, action) {
  switch (action.type) {
    case "select": return state.uncertain ? state : { ...initialFreeShopperRenewalState(), shopperId: action.shopperId };
    case "expiry": return state.uncertain ? state : { ...state, expiry: action.expiry, review: null, confirmed: false, attempt: null, saved: null };
    case "review": return { ...state, review: action.review, confirmed: false, attempt: null, uncertain: false, saved: null };
    case "confirm": return state.uncertain || !state.review ? state : { ...state, confirmed: action.confirmed === true };
    case "attempt": return { ...state, attempt: action.attempt };
    case "uncertain": return { ...state, uncertain: true };
    case "saved": return { ...state, saved: action.saved, uncertain: false, confirmed: false };
    case "refresh": return initialFreeShopperRenewalState();
    default: return state;
  }
}
