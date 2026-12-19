import { checkoutRequest } from "./checkout-ui.mjs";
import { parseCheckoutInput } from "./checkout-qr.mjs";

const invalid = code => { throw Object.assign(new Error("QR check incomplete"), { code }); };
const opaqueTag = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

// Only validate. Keep the original in memory until a distinct, matching
// replacement succeeds. No browser clock or generic error can prove rotation.
export async function checkTestQr({ transport, locationId, previous, input, signal }) {
  const rechecking = previous?.step === "replace";
  const token = rechecking ? previous.token : parseCheckoutInput(input);
  if (!token || !locationId || (previous && previous.locationId !== locationId)) invalid("INVALID_REQUEST");
  if (previous && !rechecking && previous.token === token) invalid("SAME_QR");

  let result;
  try {
    result = await checkoutRequest(transport, "/api/retail-rewards/checkout/validate",
      { method: "POST", body: { token, locationId }, signal, qrTestOnly: true });
  } catch (error) {
    // At this point the original was valid on the first scan. This failure
    // alone is inconclusive until the other code validates for the same claim.
    if (rechecking && error.code === "CLAIM_UNAVAILABLE" && error.status === 404 &&
        opaqueTag(previous.scanId) && error.qrTest?.scanId === previous.scanId) {
      const missingAt = Date.parse(error.qrTest.missingAt);
      if (!(missingAt >= previous.checkedAt && missingAt < previous.expiresAt)) invalid("CLAIM_EXPIRED");
      return { ...previous, step: "replacement", missingAt };
    }
    throw error;
  }
  const review = result.review, test = review?.qrTest;
  const issuedAt = Date.parse(test?.issuedAt), checkedAt = Date.parse(test?.checkedAt), expiresAt = Date.parse(review?.tokenExpiresAt);
  if (result.qrTestOnly !== true || !opaqueTag(test?.pairId) || !opaqueTag(test?.scanId) ||
      !opaqueTag(test?.nextScanId) || test.nextScanId === test.scanId ||
      !(issuedAt <= checkedAt && checkedAt < expiresAt) || expiresAt - issuedAt > 300_000) invalid("MODE_CHANGED");
  if (!previous) return { step: "replace", token, locationId, pairId: test.pairId, scanId: test.scanId,
    nextScanId: test.nextScanId, checkedAt, expiresAt };
  if (test.pairId !== previous.pairId) invalid("WRONG_VOUCHER");
  if (checkedAt < previous.checkedAt || checkedAt >= previous.expiresAt) invalid("CLAIM_EXPIRED");
  if (rechecking) invalid("STILL_VALID");
  if (test.scanId === previous.scanId) invalid("SAME_QR");
  // A new first QR can have the same claim and deadline. Accept only the
  // expected successor, already issued when the original was rejected.
  if (test.scanId !== previous.nextScanId || expiresAt !== previous.expiresAt ||
      !(previous.checkedAt <= issuedAt && issuedAt <= previous.missingAt && previous.missingAt <= checkedAt)) {
    invalid("OUT_OF_SEQUENCE");
  }
  return { step: "passed" };
}
