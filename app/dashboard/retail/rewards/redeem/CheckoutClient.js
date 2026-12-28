"use client";

import { useEffect, useRef, useState } from "react";
import { checkoutAmountMinor, checkoutAttempt, checkoutMessage, checkoutRequest, checkoutTransport } from "@/lib/retail-rewards/checkout-ui.mjs";
import { shopperCouponSummary, shopperMoney, shopperRedemptionDays } from "@/lib/retail-rewards/shopper-ui.mjs";
import { offerDateLabel } from "@/lib/retail-rewards/offer-ui.mjs";
import styles from "./checkout.module.css";
import { reversalReasonLabel } from "@/lib/retail-rewards/reversal-ui.mjs";
import { parseCheckoutInput } from "@/lib/retail-rewards/checkout-qr.mjs";
import { checkoutReviewSchema, confirmedRedemption } from "@/lib/retail-rewards/receipt-contracts.mjs";
import { createCheckoutScanner, scannerStatusMessage } from "@/lib/retail-rewards/checkout-scanner.mjs";

export default function CheckoutClient({ initialData, transport = checkoutTransport, previewOnly = false, reviewOnly = false, scannerFactory = createCheckoutScanner }) {
  const initiallyDenied = initialData?.ok === false && ["UNAUTHENTICATED", "FORBIDDEN"].includes(initialData.code);
  const unavailable = reviewOnly !== (initialData?.reviewOnly === true) || (reviewOnly && initialData?.ok !== true);
  const [locations, setLocations] = useState(initiallyDenied || unavailable ? { locations: [], page: 1, hasMore: false } : { locations: [], page: 1, hasMore: false, ...initialData });
  const [locationId, setLocationId] = useState(""), [token, setToken] = useState("");
  const [review, setReview] = useState(null), [amount, setAmount] = useState(""), [confirmed, setConfirmed] = useState(false), [receipt, setReceipt] = useState(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(initialData?.ok === false ? checkoutMessage(initialData.code) : ""), [retry, setRetry] = useState(false);
  const [sessionEnded, setSessionEnded] = useState(initiallyDenied || unavailable);
  const pending = useRef(false), attempt = useRef(null), active = useRef(null), alive = useRef(true), accessLost = useRef(initiallyDenied || unavailable), resultRef = useRef(null);
  const scanner = useRef(null), video = useRef(null), scanCanvas = useRef(null), selectedShop = useRef(locationId);
  const saleReview = useRef(null);
  const [scanState, setScanState] = useState("");
  selectedShop.current = locationId;
  const cameraActive = ["STARTING", "SCANNING", "INVALID_CODE"].includes(scanState);
  useEffect(() => { alive.current = true; return () => { alive.current = false; scanner.current?.dispose(); active.current?.abort(); attempt.current = null; }; }, []);
  useEffect(() => { if (review || receipt || error) resultRef.current?.focus(); }, [review, receipt, error]);
  // A scan can be left on screen before the first review. Once reviewed,
  // respect the server's earlier deadline, including during a slow recheck.
  useEffect(() => {
    if (!reviewOnly || sessionEnded) return;
    function reset(message) {
      if (accessLost.current) return;
      active.current?.abort(); active.current = null; pending.current = false;
      scanner.current?.dispose(); scanner.current = null;
      setBusy(false); setScanState(""); setToken(""); setReview(null); setError(message);
    }
    const leave = () => {
      if (token || scanner.current || pending.current) reset("Review cleared. Ask the owner to check access before scanning again.");
    };
    const hide = () => { if (document.hidden) leave(); };
    const delay = review ? Math.max(0, Date.parse(review.tokenExpiresAt) - Date.now()) : 300_000;
    const timer = token ? setTimeout(() => reset("The code timed out. Ask the owner to check access before starting again."), delay) : null;
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", leave);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", leave);
    };
  }, [reviewOnly, sessionEnded, token, review]);
  function clearReview() {
    saleReview.current = null; attempt.current = null;
    setReview(null); setAmount(""); setConfirmed(false); setReceipt(null); setError(""); setRetry(false);
  }
  function stopCamera() { scanner.current?.stop(); }
  function nextCustomer() { if (accessLost.current) return; stopCamera(); clearReview(); setToken(""); setScanState(""); }
  function startCamera() {
    if (accessLost.current || !locationId || pending.current || attempt.current || cameraActive) return;
    scanner.current?.dispose(); clearReview(); setToken("");
    const shop = locationId;
    const scan = scannerFactory({ video: video.current, canvas: scanCanvas.current,
      onState: state => { if (scanner.current === scan && alive.current && !accessLost.current) setScanState(state); },
      onToken: value => {
        if (scanner.current !== scan || !alive.current || accessLost.current || selectedShop.current !== shop || pending.current || attempt.current || document.hidden) return;
        const parsed = parseCheckoutInput(value); if (!parsed) return;
        clearReview(); setToken(parsed); // Scan fills only; the user must review and confirm separately.
      }
    });
    scanner.current = scan;
    scan.start();
  }
  async function run(path, options, onSuccess) {
    if (pending.current || accessLost.current) return;
    pending.current = true; setBusy(true); setError("");
    const controller = new AbortController(); active.current = controller; const timer = setTimeout(() => controller.abort(), 20_000);
    try { const result = await checkoutRequest(transport, path, { ...options, reviewOnly, signal: controller.signal }); if (active.current === controller && alive.current && !accessLost.current) onSuccess(result); }
    catch (problem) {
      if (active.current === controller && alive.current) {
        if (["UNAUTHENTICATED", "FORBIDDEN", "FEATURE_DISABLED", "NOT_ENTITLED", "LOCATION_UNAVAILABLE"].includes(problem?.code)) {
          accessLost.current = true; active.current?.abort(); scanner.current?.dispose(); scanner.current = null; selectedShop.current = ""; attempt.current = null;
          setLocations({ locations: [], page: 1, hasMore: false }); setLocationId(""); setToken(""); clearReview();
          setScanState(""); setSessionEnded(true);
        } else if (["CLAIM_EXPIRED", "CLAIM_UNAVAILABLE", "ALREADY_REDEEMED", "LIMIT_REACHED", "INVALID_REQUEST"].includes(problem?.code)) {
          nextCustomer();
        }
        setError(checkoutMessage(problem?.code));
      }
    }
    finally {
      clearTimeout(timer);
      if (active.current === controller) {
        pending.current = false; active.current = null;
        if (alive.current) setBusy(false);
      }
    }
  }
  async function loadLocations(page) {
    if (pending.current || accessLost.current || attempt.current) return; stopCamera(); clearReview(); setToken(""); setLocationId("");
    await run(`/api/retail-rewards/checkout/locations?page=${page}`, {}, setLocations);
  }
  async function reviewCoupon(event) {
    // A recheck of an already committed sale would discard its recoverable receipt.
    event.preventDefault(); if (pending.current || accessLost.current || attempt.current) return;
    const normalized = parseCheckoutInput(token);
    if (!locationId || !normalized) { setError("Choose your shop and scan its checkout QR or paste the complete private code."); return; }
    stopCamera(); setToken(normalized);
    // A late camera callback must not replace the reviewed code.
    scanner.current?.dispose(); scanner.current = null; setScanState("");
    if (!reviewOnly) clearReview();
    await run("/api/retail-rewards/checkout/validate", { method: "POST", body: { token: normalized, locationId } }, result => {
      if (result.qrTestOnly || result.review?.qrTest) {
        setToken(""); setError("QR testing is active. Reload to start the guided check."); return;
      }
      const parsed = checkoutReviewSchema.safeParse(result.review);
      if (!parsed.success || result.receipt) {
        nextCustomer(); setError("Review unavailable. Reopen checkout from Rewards."); return;
      }
      if (!reviewOnly) saleReview.current = parsed.data;
      setReview(reviewOnly ? { ...parsed.data, rechecked: Boolean(review) } : parsed.data);
    });
  }
  async function redeem(event) {
    event.preventDefault(); if (reviewOnly || !review || saleReview.current !== review || pending.current || accessLost.current || !alive.current) return;
    // A review can stay open across local midnight. A submitted sale still
    // needs its original retry key so staff can recover a committed receipt.
    if (!attempt.current && shopperRedemptionDays(review.terms).offDay) {
      setError("This voucher cannot be redeemed today. Check its valid days before starting again."); return;
    }
    const eligibleSpendMinor = checkoutAmountMinor(amount);
    if (eligibleSpendMinor === null || eligibleSpendMinor < review.terms.minimumSpendMinor || !confirmed) { setError("Enter the qualifying amount, meet the minimum spend and confirm that you checked the offer conditions."); return; }
    const payload = { token, locationId, eligibleSpendMinor, currency: review.terms.currency, termsConfirmed: true };
    stopCamera(); attempt.current = checkoutAttempt(attempt.current, payload); setRetry(true);
    await run("/api/retail-rewards/checkout/redeem", { method: "POST", body: { ...payload, idempotencyKey: attempt.current.key } }, result => {
      const verified = confirmedRedemption(result, review, eligibleSpendMinor);
      if (!verified) { setError(checkoutMessage("UNAVAILABLE")); return; }
      clearReview(); setReceipt(verified); setToken("");
    });
  }
  const summary = review ? shopperCouponSummary(review.terms) : null;
  const days = summary?.weekdays && <p>Valid only on <strong>{summary.weekdays}</strong>.</p>;
  if (unavailable) return <main className={styles.page}><div className={styles.container}>
    <h1>Review-only checkout unavailable</h1>
    <p>We couldn’t verify review-only access. Reopen checkout from Rewards before scanning.</p>
    <a href="/dashboard/retail/rewards">Return to Rewards</a>
  </div></main>;
  const reviewPanel = reviewOnly && review && <section className={`${styles.card} ${styles.reviewPanel}`} tabIndex={-1} ref={resultRef} aria-label="Review-only coupon check">
    <h2 aria-live="polite">{busy ? "Checking access…" : error ? "Review not confirmed" : review.rechecked ? "Review accepted again" : "First review accepted"}</h2>
    <p><strong>{review.shopName}</strong> · {review.offerTitle} · {summary.benefit}</p>
    <div className={styles.note}>
      {days}
      <strong>Code expires {offerDateLabel(review.tokenExpiresAt, review.terms.timezone)} ({review.terms.timezone}).</strong>
      {review.rechecked && !busy && !error && <p>Checkout access was still active. If the owner already revoked access, stop here and report this result.</p>}
      <p>Keep this page open. Wait for the shop owner to confirm they’ve revoked your access. Then review the same code again before it expires. No second scan is needed.</p>
    </div>
    <div className={styles.scanActions}>
      <button type="button" className={styles.primary} onClick={reviewCoupon} disabled={busy}>Review coupon again</button>
      <button type="button" className={styles.secondary} onClick={nextCustomer} disabled={busy}>Clear review</button>
    </div>
  </section>;
  return <main className={styles.page}>
    {previewOnly && <p className={styles.preview}><strong>LOCAL STAFF CHECKOUT PREVIEW</strong> · Synthetic shop and coupons · No real redemption or payment</p>}
    <div className={styles.container}>
      <a className={styles.back} href="/dashboard/retail/rewards">← Shop offers</a>
      <p className={styles.eyebrow}>RUVANAS REWARDS · SHOP STAFF</p>
      {reviewOnly ? <>
        <h1>Review-only checkout</h1>
        <p className={styles.reviewBanner}>Review only · Redemption disabled</p>
      </> : <><h1>Redeem a coupon.</h1><p className={styles.lead}>{sessionEnded ? "Your checkout access has ended. Sign in again before checking another coupon." : "Check the shopper’s code and the purchase conditions, then confirm one redemption."}</p>{!sessionEnded && <ol className={styles.steps} aria-label="Checkout steps"><li aria-current={!review && !receipt ? "step" : undefined}>1 · Check code</li><li aria-current={review ? "step" : undefined}>2 · Review purchase</li><li aria-current={receipt ? "step" : undefined}>3 · Confirmation</li></ol>}</>}
      {sessionEnded ? <section className={styles.card}>
        <h2>Checkout access ended</h2>
        <p>Private checkout details have been cleared from this screen.</p>
        <p>{reviewOnly ? "Stop here. Ask the owner to check the access record. A closed test or expired session can also block a review." : "Sign in again through your Rewards entry point."}</p>
        <a href="/dashboard/retail/rewards">Return to Rewards</a>
      </section> : reviewPanel ? reviewPanel : !reviewOnly && receipt ? <section className={styles.receipt} aria-label="Redemption receipt" tabIndex={-1} ref={resultRef}>
        <p className={styles.eyebrow}>{receipt.reversal ? "REDEMPTION REVERSED" : "COUPON REDEEMED"}</p>
        <h2>{receipt.offerTitle}</h2><p>{receipt.shopName}</p>
        <dl>
          <div><dt>Original qualifying amount</dt><dd>{shopperMoney(receipt.eligibleSpendMinor, receipt.currency)}</dd></div>
          <div><dt>Original coupon saving</dt><dd>{receipt.discountMinor !== null ? shopperMoney(receipt.discountMinor, receipt.currency)
            : receipt.reversal ? "Buy/get offer reversed" : "Apply the published buy/get offer manually"}</dd></div>
          <div><dt>Recorded</dt><dd>{offerDateLabel(receipt.redeemedAt, "Europe/Malta")} · Europe/Malta</dd></div>
          <div><dt>Confirmation</dt><dd>{receipt.id}</dd></div>
        </dl>
        {receipt.reversal ? <div className={styles.note}>
          <strong>Correction recorded</strong>
          <p>{reversalReasonLabel(receipt.reversal.reason)} · {offerDateLabel(receipt.reversal.reversedAt, "Europe/Malta")} (Europe/Malta).</p>
          <p>Do not apply this discount. The original coupon and code stay used. The shopper can request a new coupon if eligible. No refund was issued here.</p>
        </div> : <p className={styles.note}>Complete the purchase in your normal checkout system. No payment has been processed here.</p>}
        <button type="button" className={styles.primary} onClick={nextCustomer}>Check another coupon</button>
      </section> : <div className={styles.columns}>
        <section className={styles.card}><h2>1. Check the code</h2><p className={styles.help}>Use the shopper’s current code. Scanning or reviewing it does not redeem or reserve the offer.</p><form onSubmit={reviewCoupon} noValidate><label className={styles.field}>Your shop<select value={locationId} onChange={event => { if (attempt.current) return; stopCamera(); setLocationId(event.target.value); setToken(""); setScanState(""); clearReview(); }} disabled={busy || retry}><option value="">Choose an authorised shop</option>{locations.locations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>
          {(locations.hasMore || locations.page > 1) && <div className={styles.pagination}><button type="button" disabled={busy || retry || locations.page <= 1} onClick={() => loadLocations(locations.page - 1)}>Previous shops</button><span>Page {locations.page}</span><button type="button" disabled={busy || retry || !locations.hasMore} onClick={() => loadLocations(locations.page + 1)}>More shops</button></div>}
          <div className={styles.scanner}><div className={styles.scanActions}><button type="button" className={styles.secondary} disabled={busy || retry || !locationId || cameraActive} onClick={startCamera}>Start camera</button>{cameraActive && <button type="button" className={styles.secondary} onClick={stopCamera}>Cancel scanning</button>}</div><p className={styles.help}>Choose your shop, then scan the shopper’s QR. Camera access starts only when you choose it and stops after a scan or one minute.</p><video ref={video} muted playsInline hidden={!cameraActive} className={styles.camera} aria-label="Checkout camera preview" /><canvas ref={scanCanvas} hidden aria-hidden="true" />{scanState && <p role="status" className={styles.scanStatus}>{reviewOnly && scanState === "SUCCESS" ? "Code scanned." : scannerStatusMessage(scanState)}{scanState === "SUCCESS" && " Select Review coupon when you are ready."}</p>}</div>
          <label className={styles.field}>Checkout code<input type="password" name="checkoutCode" autoComplete="off" autoCapitalize="none" spellCheck={false} value={token} onChange={event => { if (attempt.current) return; stopCamera(); setToken(event.target.value); setScanState(""); clearReview(); }} disabled={busy || retry} /></label><p className={styles.help}>Or paste the complete private code. If camera access is unavailable, manual entry still works. Never put the code in the page address.</p><button type="submit" className={styles.primary} disabled={busy || retry || !locations.locations.length}>{busy ? "Checking…" : "Review coupon"}</button></form>
          {!locations.locations.length && <p className={styles.note}>No authorised shops are available on this page. Your Client Admin manages staff checkout permissions.</p>}
        </section>
        {reviewOnly ? <aside className={styles.guidance}>
          <h2>Check cashier access</h2>
          <p>Choose your shop, scan once and tap Review coupon. Tell the owner when the first review opens.</p>
          <p>After the owner revokes access, review the same code again. Neither review uses a voucher or changes savings.</p>
        </aside> : review ? <section className={styles.card} tabIndex={-1} ref={resultRef} aria-label="Review coupon before redemption"><p className={styles.eyebrow}>2. REVIEW THE PURCHASE</p><h2>{review.offerTitle}</h2><p className={styles.benefit}>{summary.benefit}</p><p><strong>{review.shopName}</strong> · issued version {review.revision}</p><div className={styles.note}><strong>{summary.spend}</strong><p>{summary.usage}. {summary.daily}.</p><p>Code expires {offerDateLabel(review.tokenExpiresAt, review.terms.timezone)} ({review.terms.timezone}).</p></div><details className={styles.terms} open><summary>Purchase conditions to check</summary><p className={styles.preWrap}>{review.terms.legalTerms}</p>{review.terms.exclusions && <p><strong>Exclusions: </strong>{review.terms.exclusions}</p>}<p>{summary.combinable}. {summary.pause}</p><p>Coupon expires {offerDateLabel(review.claimExpiresAt, review.terms.timezone)} ({review.terms.timezone}).</p></details>
          {days}
          {summary.offDay && !retry ? <p role="status" className={styles.note}>Not valid today. Check another coupon.</p> : <form onSubmit={redeem} noValidate>
            <label className={styles.field}>Qualifying purchase amount ({review.terms.currency})
              <input type="text" inputMode="decimal" value={amount} onChange={event => {
                if (attempt.current) return;
                setAmount(event.target.value); setConfirmed(false);
              }} placeholder="0.00" disabled={busy || retry} />
            </label>
            <p className={styles.help}>Enter eligible items only, before this coupon saving. The server checks the minimum and calculates percentage or fixed savings. Buy/get quantities must be checked manually.</p>
            <label className={styles.confirm}>
              <input type="checkbox" checked={confirmed} onChange={event => { if (!attempt.current) setConfirmed(event.target.checked); }} disabled={busy || retry} />
              <span>I checked the qualifying purchase, exclusions and all issued offer conditions.</span>
            </label>
            <button type="submit" className={styles.primary} disabled={busy || !confirmed}>{busy ? "Confirming…" : retry ? "Retry the same redemption" : "Confirm redemption"}</button>
            {retry && !busy ? <>
              <p className={styles.help}>The sale may already be recorded. Retry here to recover the receipt. Before clearing, check the shop report with the owner. Clearing this screen does not reverse a sale.</p>
              <button type="button" className={styles.secondary} onClick={nextCustomer}>Clear after checking report</button>
            </> : <p className={styles.help}>This confirmation uses the coupon once. It does not process payment.</p>}
          </form>}
        </section> : <aside className={styles.guidance}><h2>The shop confirms each use.</h2><p>The shopper presents a code. Only authorised shop staff can confirm redemption for the selected shop.</p><p>Use limits and expiry are checked again when you confirm. A successful review is not a reservation.</p></aside>}
      </div>}
      {error && <p className={styles.error} role="alert" ref={!review && !receipt ? resultRef : undefined} tabIndex={-1}>{error}</p>}
    </div>
  </main>;
}
