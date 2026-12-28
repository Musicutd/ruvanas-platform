"use client";

import { useEffect, useRef, useState } from "react";
import { issuedVoucherPage, issuedVoucherState, shopperCouponSummary, shopperMoney, shopperRedemptionDays, shopperVoucherUsage } from "@/lib/retail-rewards/shopper-ui.mjs";
import { useVoucherClock } from "./useVoucherClock";
import { offerDateLabel } from "@/lib/retail-rewards/offer-ui.mjs";
import { checkoutAttempt, checkoutMessage, checkoutRequest, checkoutTransport, inspectShopperReply, matchesIssuedVoucher, sameOfferWeekdays, shopperQrFailure, testQrFingerprint } from "@/lib/retail-rewards/checkout-ui.mjs";
import styles from "./shopper-claims.module.css";
import { reversalReasonLabel } from "@/lib/retail-rewards/reversal-ui.mjs";
import { renderCheckoutQr } from "@/lib/retail-rewards/checkout-qr.mjs";
import { ShopperHeader, ShopperNav } from "./ShopperChrome";
import shopperStyles from "./shopper-discovery.module.css";

const terminalAccessCodes = new Set(["UNAUTHENTICATED", "FORBIDDEN", "NOT_ENTITLED", "FEATURE_DISABLED"]);

function CheckoutQr({ token, qrTestOnly = false, reviewOnly = false }) {
  const canvas = useRef(null), [state, setState] = useState("PREPARING");
  useEffect(() => {
    let cancelled = false;
    const target = canvas.current, staging = document.createElement("canvas");
    setState("PREPARING"); target?.getContext("2d")?.clearRect(0, 0, target.width, target.height);
    // Render away from the visible element. A stale asynchronous result must
    // never overwrite the currently displayed token's QR after rotation.
    renderCheckoutQr(staging, token).then(() => {
      if (cancelled || !target || document.hidden) return;
      target.width = staging.width; target.height = staging.height;
      target.getContext("2d").drawImage(staging, 0, 0); setState("READY");
    }).catch(() => { if (!cancelled) setState("UNAVAILABLE"); }).finally(() => { staging.width = 0; staging.height = 0; });
    return () => { cancelled = true; if (target) { target.width = 0; target.height = 0; } staging.width = 0; staging.height = 0; };
  }, [token]);
  return <div className={styles.qr}><canvas ref={canvas} role="img" aria-label="Private checkout QR code" hidden={state !== "READY"} />{state !== "READY" && <p className={styles.help} role="status">{state === "PREPARING" ? "Preparing your QR code…" : "QR code unavailable. Use the private text code below."}</p>}{!qrTestOnly && !reviewOnly && <p className={styles.help}>Shop staff can scan this QR or enter the same code below. Scanning alone does not redeem your coupon.</p>}</div>;
}

function ClaimUsage({ claim, compact = false }) {
  const usage = shopperVoucherUsage(claim);
  return <div className={compact ? styles.walletUsage : styles.usagePanel} aria-label="Your voucher uses">
    <span className={styles.usageType}>{claim.terms.usage === "REUSABLE" ? "Reusable voucher" : "Single-use voucher"}</span>
    <strong>{usage.known ? usage.label : "Uses left unavailable"}</strong>
    {usage.known && <div className={styles.usageTrack} aria-hidden="true"><span style={{ width: `${100 * usage.remaining / usage.limit}%` }} /></div>}
    {!compact && <p>{!usage.known ? `${usage.label}. Refresh to check uses left.` : usage.exhausted ? "All uses under these terms have been used." : "Only completed, non-reversed redemptions count."}</p>}
    {!compact && usage.known && <p>Checked {offerDateLabel(usage.asOf, claim.terms.timezone)} ({claim.terms.timezone}). Daily limits and availability are still checked at checkout.</p>}
  </div>;
}

const sections = { ready: "Ready", receipts: "Receipts", unavailable: "Unavailable" };
const stateLabels = { OFF_DAY: "Not valid today", EXPIRED: "Expired", EXHAUSTED: "No uses left", UNAVAILABLE: "Unavailable" };

// Include the UTC offset so two receipts during a clock change stay distinct.
function receiptTime(iso, timezone) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: timezone, timeZoneName: "shortOffset",
    day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).format(new Date(iso));
}

function WalletClaimCard({ claim, state, onOpen, reviewOnly, qrTestOnly, returnRef }) {
  const { shop, terms, receipt } = claim;
  if (receipt) {
    const reversed = Boolean(receipt.reversal);
    const recorded = receiptTime(receipt.redeemedAt, terms.timezone);
    const saving = receipt.discountMinor === null ? null : shopperMoney(receipt.discountMinor, receipt.currency);
    return <article className={styles.receiptRow}>
      <div className={styles.topline}>
        <span className={reversed ? styles.corrected : styles.confirmed}>{reversed ? "Reversed" : "Redeemed"}</span>
        <span>{recorded} · {terms.timezone}</span>
      </div>
      <h3>{shop.name}</h3>
      <p>{terms.title}</p>
      <strong>{saving === null ? "Discount applied by the shop" : reversed ? `Original saving ${saving}` : `Saved ${saving}`}</strong>
      {reversed && <p>This receipt no longer counts towards your savings. The old code stays used.</p>}
      <button type="button" className={styles.recordButton} ref={returnRef} onClick={() => onOpen(claim)}
        aria-label={`View receipt for ${terms.title} at ${shop.name}, ${recorded}`}>View receipt →</button>
    </article>;
  }
  const summary = shopperCouponSummary(terms);
  if (state !== "READY") {
    return <article className={styles.inactiveRow}>
      <span className={styles.inactiveLabel}>{stateLabels[state]}</span>
      <h3>{shop.name}</h3><p>{terms.title}</p>
      <p>{state === "EXPIRED" ? `Expired ${offerDateLabel(claim.expiresAt, terms.timezone)} · ${terms.timezone}`
        : state === "OFF_DAY" ? `Valid on ${summary.weekdays}. Expires ${offerDateLabel(claim.expiresAt, terms.timezone)}.`
        : state === "EXHAUSTED" ? "You’ve used all your allowance for this offer."
        : "Refresh vouchers to check availability."}</p>
      <button type="button" className={styles.recordButton} ref={returnRef} onClick={() => onOpen(claim)}
        aria-label={`View details for ${terms.title} at ${shop.name}`}>View details →</button>
    </article>;
  }
  return <article className={styles.card}>
    <div className={styles.topline}><span className={styles.walletBrand}>RUVANAS REWARDS</span><span className={styles.badge}>{reviewOnly ? "Review only" : qrTestOnly ? "QR test only" : "Ready"}</span></div>
    <p className={styles.walletBenefit}>{summary.benefit}</p><h3>{shop.name}</h3><p>{terms.title}</p>
    <p>{summary.spend}</p>
    {summary.weekdays && <p>Valid on {summary.weekdays}.</p>}
    <ClaimUsage claim={claim} compact />
    <p className={styles.walletExpiry}>Expires {offerDateLabel(claim.expiresAt, terms.timezone)} · {terms.timezone}</p>
    <button type="button" className={styles.secondary} ref={returnRef} onClick={() => onOpen(claim)}
      aria-label={`Open voucher for ${terms.title} at ${shop.name}`}>Open voucher →</button>
  </article>;
}

function ExploreOffers({ onBrowse }) {
  return onBrowse ? <button type="button" className={styles.recordButton} onClick={onBrowse}>Explore offers →</button>
    : <a className={styles.recordButton} href="/rewards">Explore offers →</a>;
}

function Receipt({ claim, summary, onBrowse }) {
  const { receipt, terms: { timezone } } = claim;
  const usage = shopperVoucherUsage(claim);
  const hasUses = usage.known && !usage.exhausted;
  return <section className={styles.receipt} aria-label="Coupon receipt">
    <p className={styles.eyebrow}>{receipt.reversal ? "REDEMPTION REVERSED" : "REDEMPTION CONFIRMED"}</p>
    <h3>{receipt.offerTitle}</h3><p>{receipt.shopName}</p>
    <p><strong>{summary.benefit}</strong>{summary.weekdays && <> · Valid on {summary.weekdays}</>}</p>
    <dl>
      <div><dt>Original qualifying purchase</dt><dd>{shopperMoney(receipt.eligibleSpendMinor, receipt.currency)}</dd></div>
      <div><dt>Original coupon saving</dt><dd>{receipt.discountMinor === null ? "Applied manually by the shop" : shopperMoney(receipt.discountMinor, receipt.currency)}</dd></div>
      <div><dt>Recorded</dt><dd>{receiptTime(receipt.redeemedAt, timezone)} · {timezone}</dd></div>
      <div><dt>Confirmation</dt><dd>{receipt.id}</dd></div>
    </dl>
    {receipt.reversal && <div className={styles.notice}>
      <strong>Correction recorded</strong>
      <p>{reversalReasonLabel(receipt.reversal.reason)} · {receiptTime(receipt.reversal.reversedAt, timezone)} ({timezone}).</p>
      <p>This sale no longer counts towards your savings or uses.</p>
      <p>No payment or refund was processed. The original receipt remains unchanged.</p>
    </div>}
    <div className={styles.notice}>
      <strong>Offer uses under these terms</strong>
      <p>{usage.known ? usage.label : "Refresh My vouchers to check remaining uses."}</p>
      {usage.known && <p>Checked {receiptTime(usage.asOf, timezone)} · {timezone}</p>}
      <p>The old code stays used.{hasUses && " To get a new voucher, find this offer in Explore. Current availability and limits apply."}</p>
      {hasUses && <ExploreOffers onBrowse={onBrowse} />}
    </div>
    <p className={styles.help}>This confirms coupon redemption. It is not a payment receipt or proof of purchase.</p>
  </section>;
}

const qrTag = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
// The private version is opaque. Only the single 64-character token belongs in the QR.
const testQrVersion = value => typeof value === "string" && /^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(value);

function IssuedClaim({ claim, transport = checkoutTransport, onUpdate, onBrowse, compact = false, qrTestOnly = false, reviewOnly = false }) {
  const [code, setCode] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const [retry, setRetry] = useState(null);
  const [blocked, setBlocked] = useState("");
  const active = useRef(null), alive = useRef(true), testStarted = useRef(false);
  function clearCode() {
    active.current?.abort(); active.current = null;
    testStarted.current = false;
    setCode(null); setRetry(null); setBusy(false); setError(""); setMessage("");
  }
  function restartTest() {
    clearCode();
    setMessage(reviewOnly
      ? "Code hidden. If the cashier has already scanned it, they can finish both checks. To restart, ask them to tap “Clear review” first. A new code replaces the old one."
      : "Code cleared. For a new test, ask the cashier to tap “Start again” if shown.");
  }
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; active.current?.abort(); active.current = null; };
  }, []);
  useEffect(() => {
    const leaving = () => {
      if (!qrTestOnly && !reviewOnly) clearCode();
      else if (testStarted.current || active.current) restartTest();
    };
    const hidden = () => { if (document.hidden) leaving(); };
    document.addEventListener("visibilitychange", hidden); window.addEventListener("pagehide", leaving);
    return () => { document.removeEventListener("visibilitychange", hidden); window.removeEventListener("pagehide", leaving); };
  }, [qrTestOnly, reviewOnly]);
  useEffect(() => { clearCode(); setBlocked(""); }, [claim.id, claim.status]);
  const expiresAt = code?.expiresAt ?? retry?.expiresAt;
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setTimeout(() => { clearCode(); setMessage(reviewOnly ? "This code expired. Restart the test with the cashier." : qrTestOnly ? "This QR expired. Restart the test on both devices." : "The checkout code has expired. Request a fresh code if this coupon is still available."); }, Math.max(0, Date.parse(expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt, qrTestOnly, reviewOnly]);
  const summary = shopperCouponSummary(claim.terms);
  const state = issuedVoucherState(claim);
  const offDay = state === "OFF_DAY";
  const ready = !blocked && state === "READY";
  async function showCode() {
    if (!ready || active.current || document.hidden || (reviewOnly && code) || (qrTestOnly && code?.replacement)) return;
    if (issuedVoucherState(claim) !== "READY") { clearCode(); setError(checkoutMessage("CLAIM_UNAVAILABLE")); return; }
    // Keep the version and comparison data in memory for an explicit retry.
    // A lost response must never silently issue a new first code.
    const original = qrTestOnly && code ? { version: code.version, fingerprint: code.fingerprint, expiresAt: code.expiresAt } : retry;
    if (original && Date.parse(original.expiresAt) <= Date.now()) {
      clearCode(); setError(shopperQrFailure("QR_EXPIRED").message); return;
    }
    setBusy(true); setError(""); setMessage(""); setCode(null); setRetry(original);
    const controller = new AbortController(); active.current = controller;
    const current = () => alive.current && active.current === controller && !document.hidden;
    function fail(reason) {
      // A definitive refusal supersedes the older READY snapshot until reload.
      if (reason === "ALREADY_REDEEMED" || reason === "CLAIM_EXPIRED" || reason === "LIMIT_REACHED" || reason === "CLAIM_UNAVAILABLE") {
        testStarted.current = false;
        setRetry(null);
        setBlocked(reason === "CLAIM_EXPIRED" ? "This voucher or code has expired." : checkoutMessage(reason));
        return;
      }
      if (!qrTestOnly) { setError(checkoutMessage(reason)); return; }
      const problem = shopperQrFailure(reason);
      setError(problem.message);
      if (!problem.retry) { testStarted.current = false; setRetry(null); }
    }
    // A mobile fetch or body reader can finish late, even after abort.
    // Release the UI on the deadline and ignore every late completion.
    const timer = setTimeout(() => {
      if (!current()) return;
      active.current = null; controller.abort(); setBusy(false); fail("QR_TIMEOUT");
    }, 15_000);
    try {
      const result = await checkoutRequest(transport, `/api/rewards/claims/${encodeURIComponent(claim.id)}/credential`, {
        method: "POST", body: original ? { replaceVersion: original.version } : {}, signal: controller.signal, qrTestOnly, reviewOnly
      });
      if (!current()) return;
      if (!matchesIssuedVoucher(claim, result.claim) || result.claim.status !== "READY" || result.claim.receipt !== null ||
          !qrTag(result.token) || !Number.isFinite(Date.parse(result.tokenExpiresAt))) return fail("QR_RESPONSE");
      let fingerprint;
      if (qrTestOnly) {
        if (Date.parse(result.tokenExpiresAt) > Date.parse(claim.expiresAt)) return fail("QR_RESPONSE");
        try { fingerprint = await testQrFingerprint(result.token); }
        catch { if (current()) fail("QR_BROWSER"); return; }
      }
      if (!current()) return;
      if (Date.parse(result.tokenExpiresAt) <= Date.now() || (original && Date.parse(original.expiresAt) <= Date.now())) return fail("QR_EXPIRED");
      if ((result.qrTestOnly === true) !== qrTestOnly || (qrTestOnly && !testQrVersion(result.qrVersion)) ||
          (original && (result.qrVersion === original.version || fingerprint === original.fingerprint ||
            result.tokenExpiresAt !== original.expiresAt))) return fail("QR_MISMATCH");
      const latest = issuedVoucherState(result.claim);
      if (latest === "EXHAUSTED") return fail("LIMIT_REACHED");
      if (latest !== "READY") return fail(latest === "EXPIRED" ? "CLAIM_EXPIRED" : "QR_RESPONSE");
      if (!qrTestOnly) onUpdate?.(result.claim);
      // Leaving can happen between the response and React painting the code.
      // Let the page lifecycle handler clear even a queued first QR.
      if (qrTestOnly || reviewOnly) testStarted.current = true;
      setRetry(null);
      setCode({ token: result.token, expiresAt: result.tokenExpiresAt, version: result.qrVersion, fingerprint, replacement: Boolean(original) });
    } catch (problem) { if (current()) fail(problem?.code); }
    finally {
      clearTimeout(timer);
      if (active.current === controller) { active.current = null; if (alive.current) setBusy(false); }
    }
  }
  async function copyCode() {
    if (!code || Date.parse(code.expiresAt) <= Date.now() || shopperRedemptionDays(claim.terms).offDay) { setCode(null); return; }
    try { await navigator.clipboard.writeText(code.token); setMessage("Code copied. Share it only with staff at this shop."); }
    catch { setMessage("Copy is unavailable here. Select the code and copy it manually."); }
  }
  return <section className={styles.detail} aria-label="Your issued coupon">
    <div className={styles.topline}><span className={styles.badge}>{claim.status === "REVERSED" ? "Redemption reversed" : claim.status === "REDEEMED" ? "Redeemed" : ready ? reviewOnly ? "Review only" : qrTestOnly ? "QR test only" : "Ready for checkout" : "Not available"}</span><span className={styles.help}>Issued terms · version {claim.revision}</span></div>
    {!compact && !claim.receipt && <><p className={styles.benefit}>{summary.benefit}</p><h3>{claim.terms.title}</h3><p className={styles.shop}>{claim.shop.name}</p></>}
    {summary.weekdays && !claim.receipt && (!compact || offDay) && <p className={styles.notice}>{offDay && <strong>Not valid today. </strong>}Valid on {summary.weekdays}.</p>}
    {!claim.receipt && !blocked && !(qrTestOnly && ready) && <ClaimUsage claim={claim} />}
    {claim.receipt ? <Receipt claim={claim} summary={summary} onBrowse={onBrowse} />
      : blocked ? <p className={styles.error} role="alert">{`${blocked} Refresh My vouchers to check its current status.`}</p>
      : ready && reviewOnly ? (
      <section className={styles.qrTest} aria-label="Cashier review test">
        <h4>Review only · Redemption disabled</h4>
        {!code ? <>
          {message ? <p className={styles.notice} role="status">{message}</p>
            : <p>Start when the cashier at {claim.shop.name} is ready. Showing a new code replaces any previous code, so the cashier must scan again.</p>}
          <button type="button" className={styles.primary} disabled={busy} onClick={showCode}>{busy ? "Preparing code…" : message ? "Restart with a new code" : "Show checkout code"}</button>
        </> : <>
          <p>Ask the cashier to scan once. Keep this screen open for both checks.</p>
          <CheckoutQr token={code.token} reviewOnly />
          <p className={styles.help}>Finish by {offerDateLabel(code.expiresAt, claim.terms.timezone)} ({claim.terms.timezone}).</p>
          <details>
            <summary>Private text code</summary>
            <output aria-label="Checkout code" className={styles.code}>{code.token}</output>
          </details>
          <button type="button" className={styles.textButton} onClick={restartTest}>Hide code</button>
        </>}
      </section>
    ) : ready && qrTestOnly ? (
      <section className={styles.qrTest} aria-label="QR replacement test">
        <h4 aria-live="polite">{busy ? "Preparing QR…" : retry ? "Replacement not confirmed" : !code ? "Start a QR test" : code.replacement ? "Replacement QR ready" : "First QR ready"}</h4>
        {error && <p className={styles.error} role="alert">{error}</p>}
        {message && <p className={styles.notice} role="status">{message}</p>}
        {busy ? <p>Keep both screens open while we prepare the QR.</p> : retry ? <>
          <p>Keep both screens open. The cashier can scan when you see “Replacement QR ready”.</p>
          <button type="button" className={styles.primary} onClick={showCode}>Retry replacement</button>
          <button type="button" className={styles.textButton} onClick={restartTest}>Start again on both devices</button>
        </> : !code ? <>
          <p>Start when the cashier at {claim.shop.name} sees “Scan first QR”. Keep both screens open. No uses or savings will change.</p>
          <button type="button" className={styles.primary} disabled={busy} onClick={showCode}>Show first QR</button>
        </> : <>
          <p>{code.replacement
            ? "Ask the cashier to tap “Scan replacement” and scan this QR. Keep it visible until their screen shows the result."
            : "Show this QR to the cashier. Wait for “First QR accepted” on their screen, then tap “Get a fresh code” once below."}</p>
          <CheckoutQr token={code.token} qrTestOnly />
          {!code.replacement && <button type="button" className={styles.primary} disabled={busy} onClick={showCode}>Get a fresh code</button>}
          <p className={styles.help}>Keep both screens open. Finish by {offerDateLabel(code.expiresAt, claim.terms.timezone)} ({claim.terms.timezone}).</p>
          <details>
            <summary>Private text code</summary>
            <output aria-label="Checkout code" className={styles.code}>{code.token}</output>
          </details>
          <button type="button" className={styles.textButton} onClick={restartTest}>Hide code</button>
        </>}
      </section>
    ) : ready ? <section className={styles.checkoutBox} aria-label="Show at checkout"><h4>Show this at the shop</h4><p>Staff at <strong>{claim.shop.name}</strong> confirm your redemption. Showing the code does not use the voucher.</p>
      {code ? <><p className={styles.help}>Show this private code to staff. It expires at {offerDateLabel(code.expiresAt, claim.terms.timezone)} ({claim.terms.timezone}).</p><CheckoutQr token={code.token} /><output aria-label="Checkout code" className={styles.code}>{code.token}</output><div className={styles.actions}><button type="button" className={styles.primary} onClick={copyCode}>Copy code</button><button type="button" className={styles.secondary} onClick={() => { clearCode(); setMessage("Code hidden. A fresh code replaces the previous one."); }}>Hide code</button></div></> : <button type="button" className={styles.primary} disabled={busy} onClick={showCode}>{busy ? "Preparing code…" : "Show checkout code"}</button>}
      {code && <button type="button" className={styles.textButton} disabled={busy} onClick={showCode}>Get a fresh code</button>}<p className={styles.help}>Codes expire within five minutes and hide when you leave this page. A fresh code replaces the previous one.</p>
    </section> : state === "EXPIRED" ? <div className={styles.notice}>
      This checkout voucher has expired. Check Explore for current offers.
      <ExploreOffers onBrowse={onBrowse} />
    </div> : !offDay && <p className={styles.notice}>This issued coupon cannot currently be used. Refresh your vouchers to check its latest status.</p>}
    <details className={styles.terms}><summary>Voucher conditions and limits</summary><dl className={styles.facts}><div><dt>Minimum spend</dt><dd>{summary.spend}</dd></div><div><dt>Coupon expires</dt><dd>{offerDateLabel(claim.expiresAt, claim.terms.timezone)}<small>{claim.terms.timezone}</small></dd></div><div><dt>Offer use limits</dt><dd>{summary.usage}<small>{summary.daily}</small></dd></div></dl><p>{claim.terms.description}</p><p className={styles.preWrap}>{claim.terms.legalTerms}</p>{claim.terms.exclusions && <p><strong>Exclusions: </strong>{claim.terms.exclusions}</p>}<p>{summary.combinable}. {summary.pause}</p><p>The offer allows up to {claim.terms.totalLimit} successful uses across all shoppers. These limits are checked at checkout; a coupon does not reserve a use.</p><p>Offer dates: {summary.starts} to {summary.ends} ({claim.terms.timezone}).</p></details>
    {ready && !qrTestOnly && !reviewOnly && claim.terms.usage === "REUSABLE" && <p className={styles.help}>After a successful use, return to the offer to get a new coupon. Lifetime and daily use limits still apply.</p>}
    {!(qrTestOnly && ready) && error && <p className={styles.error} role="alert">{error}</p>}{!offDay && !((qrTestOnly || reviewOnly) && ready) && message && <p className={styles.notice} role="status">{message}</p>}
  </section>;
}

export function ClaimOfferAction({ shopSlug, offer, transport = checkoutTransport, qrTestOnly = false, reviewOnly = false }) {
  const [claim, setClaim] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const attempt = useRef(null), pending = useRef(false), active = useRef(null), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; active.current?.abort(); attempt.current = null; }; }, []);
  async function getCoupon() {
    if (pending.current || claim) return;
    if (shopperRedemptionDays(offer.terms).offDay) { setError(checkoutMessage("CLAIM_UNAVAILABLE")); return; }
    const payload = { shopSlug, offerSlug: offer.slug, expectedRevision: offer.revision };
    attempt.current = checkoutAttempt(attempt.current, payload);
    pending.current = true; setBusy(true); setError("");
    const controller = new AbortController(); active.current = controller; const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const result = await checkoutRequest(transport, "/api/rewards/claims", { method: "POST", body: { ...payload, idempotencyKey: attempt.current.key }, signal: controller.signal, qrTestOnly, reviewOnly });
      if (alive.current && (result.qrTestOnly === true) !== qrTestOnly) {
        setError("QR test mode has changed. Reload the page before continuing.");
        return;
      }
      if (alive.current && (!result.claim?.terms || !sameOfferWeekdays(offer.terms, result.claim.terms))) {
        setError("The voucher days could not be verified. Refresh the offer before continuing."); return;
      }
      if (alive.current) { setClaim(result.claim); attempt.current = null; }
    } catch (problem) { if (alive.current) setError(checkoutMessage(problem.code)); }
    finally { clearTimeout(timer); pending.current = false; active.current = null; if (alive.current) setBusy(false); }
  }
  if (claim) return <IssuedClaim qrTestOnly={qrTestOnly} reviewOnly={reviewOnly} key={claim.id} claim={claim} transport={transport} onUpdate={setClaim} compact />;
  const { weekdays, offDay } = shopperRedemptionDays(offer.terms);
  if (offDay) return <p className={styles.notice} role="status">{weekdays ? `Not valid today. Return on ${weekdays}.` : "Voucher days unavailable. Refresh the offer."}</p>;
  if (qrTestOnly || reviewOnly) return <section className={styles.claimAction} aria-label="Get a test coupon">
    <h3>{reviewOnly ? "Review only · Redemption disabled" : "Test a QR code"}</h3>
    <p>Get a coupon and check it with the cashier. No uses or savings will change.</p>
    <button type="button" className={styles.primary} disabled={busy} onClick={getCoupon}>{busy ? "Getting your coupon…" : "Get test coupon"}</button>
    {error && <p className={styles.error} role="alert">{error}</p>}
  </section>;
  return <section className={styles.claimAction} aria-label="Get this coupon"><h3>Ready to use your voucher?</h3><p>Get a voucher for these terms, then show its checkout code to the shop.</p><button type="button" className={styles.primary} disabled={busy} onClick={getCoupon}>{busy ? "Getting your coupon…" : error ? "Retry getting coupon" : "Get coupon"}</button><p className={styles.help}>Only staff-confirmed redemption uses your allowance. Getting a voucher does not reserve availability.</p>{error && <p className={styles.error} role="alert">{error}</p>}</section>;
}

export default function ShopperClaimsClient({ initialData, qrTestOnly = false, reviewOnly = initialData?.reviewOnly === true, transport = checkoutTransport, previewOnly = false, onBrowse, onSavings, onAccount }) {
  const denied = initialData?.ok === false && terminalAccessCodes.has(initialData.code);
  const [data, setData] = useState({ claims: [], page: 1, hasMore: false, ...(initialData?.ok === false ? {} : initialData) });
  const [selected, setSelected] = useState(null), [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialData?.ok === false ? checkoutMessage(initialData.code) : "");
  const [accessUnavailable, setAccessUnavailable] = useState(denied);
  const [query, setQuery] = useState(""), [filter, setFilter] = useState("all");
  function resetFilters() { setQuery(""); setFilter("all"); }
  const now = new Date();
  const nextExpiry = Math.min(...data.claims.map(claim => {
    const expires = Date.parse(claim.expiresAt);
    return !claim.receipt && claim.status !== "EXPIRED" && expires > now.getTime() ? expires : Infinity;
  }));
  useVoucherClock(Number.isFinite(nextExpiry) && !accessUnavailable, nextExpiry);
  const active = useRef(null), sequence = useRef(0), accessLost = useRef(denied), alive = useRef(true);
  const returnId = useRef(null), returnButton = useRef(null), heading = useRef(null);
  useEffect(() => {
    if (!selected && !busy && returnId.current) {
      (returnButton.current ?? heading.current)?.focus();
      returnId.current = null;
    }
  }, [selected, busy]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; sequence.current++; active.current?.abort(); }; }, []);
  function clearDeniedAccess(code) {
    if (!terminalAccessCodes.has(code) || !alive.current) return;
    accessLost.current = true; sequence.current++; active.current?.abort();
    resetFilters();
    setAccessUnavailable(true); setSelected(null); setData({ claims: [], page: 1, hasMore: false }); setBusy(false); setError(checkoutMessage(code));
  }
  async function guardedTransport(path, options) {
    if (accessLost.current || !alive.current) throw new Error("Request cancelled");
    const response = await transport(path, options);
    // Middleware can reject before the JSON service envelope exists. The HTTP
    // authority status remains decisive for empty, malformed or code-less bodies.
    if (response?.status === 401 || response?.status === 403) {
      clearDeniedAccess(response.status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN");
      throw new Error("Request cancelled");
    }
    const { value, reply } = await inspectShopperReply(response, options);
    if (value?.ok === false) clearDeniedAccess(value.code);
    // A response that was already in flight cannot restore private claims after
    // any other wallet/credential request has established loss of authority.
    if (accessLost.current || !alive.current) throw new Error("Request cancelled");
    return reply;
  }
  async function refresh(page = data.page) {
    if (accessLost.current || !alive.current) return;
    active.current?.abort(); const request = ++sequence.current, controller = new AbortController(); active.current = controller;
    returnId.current = selected?.id ?? null;
    setBusy(true); setError(""); setSelected(null); setData({ claims: [], page, hasMore: false });
    // A mobile fetch or body reader can ignore abort. Release the controls
    // at the deadline and never accept a late list over a newer response.
    let timer;
    try {
      const result = await Promise.race([
        checkoutRequest(guardedTransport, `/api/rewards/claims?page=${page}`, { signal: controller.signal, reviewOnly }),
        new Promise((_, reject) => {
          timer = setTimeout(() => { reject(new Error("Refresh timed out")); controller.abort(); }, 15_000);
        })
      ]);
      if (sequence.current === request) setData(result);
    } catch (problem) {
      if (sequence.current === request) setError(controller.signal.aborted
        ? "Refresh timed out. Try refreshing your vouchers again." : checkoutMessage(problem.code));
    } finally {
      clearTimeout(timer);
      if (sequence.current === request) { setBusy(false); active.current = null; }
    }
  }
  function updateClaim(claim) { if (accessLost.current || !alive.current) return; setSelected(claim); setData(current => ({ ...current, claims: current.claims.map(item => item.id === claim.id ? claim : item) })); }
  const testing = qrTestOnly || data.qrTestOnly === true;
  if ((testing && reviewOnly) || (data.ok === true && reviewOnly !== (data.reviewOnly === true))) {
    return <main><p role="alert">Checkout mode has changed. Reload the page before continuing.</p></main>;
  }
  const groups = issuedVoucherPage(data.claims, query, now);
  const matches = groups.ready.length + groups.receipts.length + groups.unavailable.length;
  const visible = filter === "all" ? matches : groups[filter].length;
  return <main className={`${styles.page} ${shopperStyles.page}`}>
    {previewOnly && <p className={styles.preview}><strong>LOCAL PREVIEW</strong> · Sample vouchers only · No live checkout or accounts</p>}
    <ShopperHeader onHome={onBrowse} />
    <div className={styles.container}>
      <div className={styles.heading}>
        <h1 ref={heading} tabIndex={-1}>My vouchers</h1>
        <button type="button" className={styles.secondary} disabled={busy || accessUnavailable} onClick={() => refresh()}>Refresh vouchers</button>
      </div>
      {(testing || reviewOnly) && <p className={styles.notice}>{reviewOnly
        ? "Review only · Redemption disabled. Open an unused voucher for the cashier test."
        : "QR testing mode · Open an unused voucher to check a replacement code."}</p>}
      {selected ? <>
        <button autoFocus type="button" className={styles.textButton} onClick={() => refresh()}>← Back to my vouchers</button>
        <IssuedClaim qrTestOnly={testing} reviewOnly={reviewOnly} key={`${selected.id}:${testing}:${reviewOnly}`} claim={selected}
          transport={guardedTransport} onUpdate={updateClaim} onBrowse={onBrowse} />
      </> : !busy && !error && data.claims.length > 0 && <>
        <div className={styles.find}>
          <label htmlFor="voucher-search">Search this page</label>
          <div className={styles.searchBox}>
            <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" /></svg>
            <input id="voucher-search" type="search" value={query} autoComplete="off" maxLength={140} placeholder="Shop or voucher name"
              onChange={event => setQuery(event.target.value)} />
          </div>
          <div className={styles.filters} role="group" aria-label="Filter this page">
            {Object.entries({ all: "All", ...sections }).map(([key, title]) =>
              <button type="button" key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
                {title} <span>{key === "all" ? matches : groups[key].length}</span>
              </button>)}
          </div>
          {(query || filter !== "all" || data.page > 1 || data.hasMore) && <div className={styles.results}>
            <p role="status">{visible} of {data.claims.length} on page {data.page}</p>
            {(query || filter !== "all") && <button type="button" className={styles.recordButton} onClick={resetFilters}>Clear filters</button>}
          </div>}
        </div>
        {visible === 0 && <p className={styles.notice}>No matches on this page. Try another name or clear the filters.</p>}
        {Object.entries(sections).map(([key, title]) => {
          if ((filter !== "all" && filter !== key) || !groups[key].length) return null;
          return <section className={styles.group} aria-label={title} key={key}>
            <h2>{title} <span>{groups[key].length}</span></h2>
            <div className={styles.cards}>{groups[key].map(({ claim, state }) =>
              <WalletClaimCard key={claim.id} claim={claim} state={state} reviewOnly={reviewOnly} qrTestOnly={testing} onOpen={setSelected}
                returnRef={returnId.current === claim.id ? returnButton : undefined} />
            )}</div>
          </section>;
        })}
      </>}
      {!selected && !busy && !error && data.claims.length === 0 && <div className={styles.notice}>
        {data.page > 1 || data.hasMore ? "No vouchers or receipts on this page. Try another page." : "Your issued vouchers and receipts will appear here. Get a coupon from a shop in Explore to start."}
        <ExploreOffers onBrowse={onBrowse} />
      </div>}
      {busy && <p role="status">Loading your coupons…</p>}{error && <p className={styles.error} role="alert">{error}</p>}
      {accessUnavailable && <a href="/rewards/sign-in">Sign in to Rewards</a>}
      {!selected && !error && <div className={styles.pagination}><button type="button" className={styles.secondary} disabled={busy || data.page <= 1} onClick={() => refresh(data.page - 1)}>← Previous</button><span>Page {data.page}</span><button type="button" className={styles.secondary} disabled={busy || !data.hasMore} onClick={() => refresh(data.page + 1)}>Next →</button></div>}
      <footer className={styles.footer}>{reviewOnly ? "Keep your code private. The cashier can review it without using your voucher or changing your savings." : testing ? "Keep the codes private. QR tests don’t use your vouchers or change your savings." : "A checkout code is private and temporary. The shop must validate it before applying the offer. This is coupon confirmation, not payment processing."}</footer>
    </div>
    <ShopperNav active="wallet" onExplore={onBrowse} onSavings={onSavings} onAccount={onAccount} />
  </main>;
}
