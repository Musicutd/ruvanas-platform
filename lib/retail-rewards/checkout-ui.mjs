import { validOfferWeekdays } from "./offer-weekdays.mjs";

const QR_TEST_PROTOCOL = "2";
const REVIEW_ONLY_PROTOCOL = "1";

// A response crosses a JSON boundary. Compare the canonical day values,
// including whether the restriction was present, rather than array identity.
export function sameOfferWeekdays(expected, received) {
  const left = expected?.eligibleWeekdays, right = received?.eligibleWeekdays;
  if (!validOfferWeekdays(left) || !validOfferWeekdays(right)) return false;
  if (left === undefined) return right === undefined;
  return typeof expected.timezone === "string" && expected.timezone === received?.timezone &&
    left.length === right?.length && left.every((day, i) => day === right[i]);
}

// A fresh code must refer to the unchanged, issued snapshot.
export function matchesIssuedVoucher(issued, received) {
  if (!issued?.terms || !received?.terms || Object.keys(received.terms).length !== Object.keys(issued.terms).length) return false;
  return received.id === issued.id && received.revision === issued.revision && received.createdAt === issued.createdAt &&
    received.expiresAt === issued.expiresAt && received.shop?.slug === issued.shop.slug &&
    received.shop?.name === issued.shop.name && sameOfferWeekdays(issued.terms, received.terms) &&
    Object.keys(issued.terms).every(key => key === "eligibleWeekdays" || received.terms?.[key] === issued.terms[key]);
}

export function checkoutAmountMinor(value) {
  if (typeof value !== "string" || !/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value.trim())) return null;
  const [whole, fraction = ""] = value.trim().split(".");
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(amount) && amount <= 100_000_000 ? amount : null;
}

export function checkoutMessage(code) {
  return ({
    LIMIT_REACHED: "This offer or shop has reached an allowed use limit. A coupon does not reserve a use. Please try another offer or contact the shop.",
    CLAIM_UNAVAILABLE: "This coupon is not available for this checkout. Check the voucher’s shop, valid days and expiry before trying again.",
    CLAIM_EXPIRED: "This coupon or checkout code has expired. Ask the shopper to open their coupon and check its status.",
    ALREADY_REDEEMED: "This coupon has already been redeemed. It cannot be used again.",
    CONFLICT: "The request has changed or another coupon is already active. Refresh your coupons before starting another request.",
    UNAUTHENTICATED: "Your access could not be confirmed. Please sign in again.",
    FORBIDDEN: "You do not have permission to perform this action.",
    LOCATION_UNAVAILABLE: "Checkout access is unavailable for this shop.",
    NOT_ENTITLED: "Rewards access is not currently available for this shop.",
    FEATURE_DISABLED: "Coupon checkout is not available right now.",
    RATE_LIMITED: "Too many requests. Please wait before trying again.",
    INVALID_REQUEST: "Check the code, shop and purchase details before trying again."
  })[code] || "We couldn’t confirm the result. Retry the same request to check it safely.";
}

export const checkoutTransport = (path, options) => fetch(path, options);

// Compare a recovered QR with the first one without retaining its bearer
// code for the duration of a connection failure. This never goes on the wire.
export async function testQrFingerprint(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest)).join(".");
}

// Both shopper screens check for access loss before returning a response.
// Consume successful QR replies only once, without teeing a mobile body
// stream or making a second copy of the code. Keep non-2xx HTTP status intact.
export async function inspectShopperReply(response, options = {}) {
  if ((options.headers?.["X-Ruvanas-QR-Test"] === QR_TEST_PROTOCOL ||
       options.headers?.["X-Ruvanas-Review-Only"] === REVIEW_ONLY_PROTOCOL) && response?.ok === true && typeof response.json === "function") {
    try {
      const value = await response.json();
      return { value, reply: value };
    } catch { throw Object.assign(new Error("Invalid QR response"), { code: "QR_RESPONSE" }); }
  }
  const value = typeof response?.clone === "function" ? await response.clone().json().catch(() => null) : response;
  return { value, reply: response };
}

// Keep network failures distinct from definite rejections. Never show a raw
// response, thrown error or credential in the shopper's recovery instructions.
export function shopperQrFailure(code) {
  switch (code) {
    case "QR_BROWSER": return { message: "This browser cannot check the QR. Open My vouchers in an up-to-date browser over HTTPS." };
    case "QR_TIMEOUT": return { retry: true, message: "The QR request timed out." };
    case "QR_RESPONSE": return { retry: true, message: "The website sent an unreadable QR response." };
    case "UNAVAILABLE": return { retry: true, message: "The QR service is temporarily unavailable." };
    case "RATE_LIMITED": return { retry: true, message: "Too many requests. Wait a minute before trying again." };
    case "QR_EXPIRED": return { message: "The QR has expired. Start again on both devices." };
    case "CONFLICT": return { message: "The original QR has changed. Start again on both devices." };
    case "QR_MISMATCH": return { message: "The QR did not match this test. Start again on both devices." };
    case "CLAIM_EXPIRED": return { message: "The voucher or QR has expired. Check My vouchers before starting again." };
    case "INVALID_REQUEST": return { message: "The website could not process this QR request. Reopen My vouchers." };
    case "UNAUTHENTICATED": case "FORBIDDEN": case "FEATURE_DISABLED": case "NOT_ENTITLED":
    case "ALREADY_REDEEMED": case "LIMIT_REACHED":
      return { message: checkoutMessage(code) };
    case "CLAIM_UNAVAILABLE": return { message: "This voucher is unavailable for this check. Refresh My vouchers to check its status." };
    default: return { retry: true, message: "No QR confirmation arrived. Check your connection." };
  }
}
export async function checkoutRequest(transport, path, { method = "GET", body, signal, qrTestOnly = false, reviewOnly = false } = {}) {
  const response = await transport(path, { method, credentials: "same-origin", cache: "no-store", signal,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json",
      ...(qrTestOnly ? { "X-Ruvanas-QR-Test": QR_TEST_PROTOCOL } : {}),
      ...(reviewOnly ? { "X-Ruvanas-Review-Only": REVIEW_ONLY_PROTOCOL } : {}) }, body: JSON.stringify(body) }) });
  if (signal?.aborted) throw new Error("Request cancelled");
  // A middleware denial need not contain the application's JSON envelope.
  // Detect authority loss before waiting for or parsing a response body.
  if (response?.status === 401 || response?.status === 403) {
    const code = response.status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN";
    const error = new Error(checkoutMessage(code)); error.code = code; throw error;
  }
  let result;
  try { result = typeof response?.json === "function" ? await response.json() : response; }
  catch (error) {
    if (!qrTestOnly) throw error;
    throw Object.assign(new Error("QR response unavailable"), { code: response?.status >= 500 ? "UNAVAILABLE" : "QR_RESPONSE" });
  }
  if (signal?.aborted) throw new Error("Request cancelled");
  if (result?.ok !== true || response?.ok === false) {
    const error = new Error(checkoutMessage(result?.code));
    error.code = result?.code ?? (qrTestOnly ? (response?.status >= 500 ? "UNAVAILABLE" : "QR_RESPONSE") : undefined);
    if (qrTestOnly && result?.ok === false && result.qrTestOnly === true) error.qrTest = result.qrTest;
    error.status = response?.status; throw error;
  }
  // An old or differently configured server cannot confirm a safe review.
  if (reviewOnly !== (result.reviewOnly === true) || (reviewOnly && (qrTestOnly || result.qrTestOnly))) {
    throw Object.assign(new Error(checkoutMessage("FORBIDDEN")), { code: "FORBIDDEN" });
  }
  return result;
}

// Ephemeral browser retry state. Never persist this key or any payload in
// storage, URLs or logs. Changing a payload deliberately creates a new request.
export function checkoutAttempt(previous, payload, makeKey = () => crypto.randomUUID()) {
  const fingerprint = JSON.stringify(payload);
  return previous?.fingerprint === fingerprint ? previous : { fingerprint, key: makeKey() };
}
