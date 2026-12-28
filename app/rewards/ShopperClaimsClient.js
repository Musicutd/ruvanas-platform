"use client";

import { useEffect, useRef, useState } from "react";
import { shopperCouponSummary, shopperMoney, shopperRedemptionDays, shopperVoucherUsage } from "@/lib/retail-rewards/shopper-ui.mjs";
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
    <p>{!usage.known ? `${usage.label}. Refresh to check uses left.` : usage.exhausted ? "All uses under these terms have been used." : "Only completed, non-reversed redemptions count."}</p>
    {!compact && usage.known && <p>Checked {offerDateLabel(usage.asOf, claim.terms.timezone)} ({claim.terms.timezone}). Daily limits and availability are still checked at checkout.</p>}
  </div>;
}

function WalletClaimCard({ claim, onOpen, reviewOnly }) {
  const summary = shopperCouponSummary(claim.terms);
  const history = claim.status === "REDEEMED" || claim.status === "REVERSED";
  const offDay = summary.offDay && !history && claim.status !== "EXPIRED";
  return <article className={styles.card}>
    <div className={styles.topline}><span className={styles.walletBrand}>RUVANAS REWARDS</span><span className={styles.badge}>{offDay ? "Not valid today" : reviewOnly && claim.status === "READY" ? "Review only" : claim.status.toLowerCase().replaceAll("_", " ")}</span></div>
    <p className={styles.walletBenefit}>{summary.benefit}</p><h2>{claim.shop.name}</h2><p>{claim.terms.title}</p>
    {summary.weekdays && <p>Valid on {summary.weekdays}.</p>}
    <ClaimUsage claim={claim} compact />
    <p className={styles.walletExpiry}>Checkout voucher expires {offerDateLabel(claim.expiresAt, claim.terms.timezone)} · {claim.terms.timezone}</p>
    {history && <p className={styles.walletState}>This voucher stays used. Any remaining uses require a new voucher from the offer.</p>}
    {claim.status === "EXPIRED" && <p className={styles.walletState}>This checkout voucher has expired. Any remaining uses require a new voucher from the offer.</p>}
    {claim.status === "UNAVAILABLE" && !offDay && <p className={styles.walletState}>This voucher is currently unavailable, even if uses remain.</p>}
    <button type="button" className={styles.secondary} onClick={() => onOpen(claim)} aria-label={history ? `View receipt for ${claim.terms.title}` : `Open coupon ${claim.terms.title}`}>{history ? "View receipt →" : "Open voucher →"}</button>
  </article>;
}

function Receipt({ receipt }) {
  return <section className={styles.receipt} aria-label="Coupon receipt"><p className={styles.eyebrow}>{receipt.reversal ? "REDEMPTION REVERSED" : "REDEMPTION CONFIRMED"}</p><h3>{receipt.offerTitle}</h3><p>{receipt.shopName}</p><dl><div><dt>Original qualifying purchase</dt><dd>{shopperMoney(receipt.eligibleSpendMinor, receipt.currency)}</dd></div><div><dt>Original coupon saving</dt><dd>{receipt.discountMinor === null ? "Applied manually by the shop" : shopperMoney(receipt.discountMinor, receipt.currency)}</dd></div><div><dt>Recorded</dt><dd>{offerDateLabel(receipt.redeemedAt, "Europe/Malta")} · Europe/Malta</dd></div><div><dt>Confirmation</dt><dd>{receipt.id}</dd></div></dl>{receipt.reversal && <div className={styles.notice}><strong>Correction recorded</strong><p>{reversalReasonLabel(receipt.reversal.reason)} · {offerDateLabel(receipt.reversal.reversedAt, "Europe/Malta")} (Europe/Malta).</p><p>This old coupon and its code remain used. Get a fresh coupon if you still meet the offer’s current terms and limits. A replacement is not guaranteed.</p><p>No payment or refund was processed. The original receipt remains unchanged.</p></div>}<p className={styles.help}>This confirms coupon redemption. It is not a payment receipt or proof of purchase.</p></section>;
}

const qrTag = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
// The private version is opaque. Only the single 64-character token belongs in the QR.
const testQrVersion = value => typeof value === "string" && /^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(value);

function IssuedClaim({ claim, transport = checkoutTransport, onUpdate, compact = false, qrTestOnly = false, reviewOnly = false }) {
  const [code, setCode] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const [retry, setRetry] = useState(null);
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
  useEffect(() => { clearCode(); }, [claim.id, claim.status]);
  const expiresAt = code?.expiresAt ?? retry?.expiresAt;
  useEffect(() => {
    if (!expiresAt) return;
    const timer = setTimeout(() => { clearCode(); setMessage(reviewOnly ? "This code expired. Restart the test with the cashier." : qrTestOnly ? "This QR expired. Restart the test on both devices." : "The checkout code has expired. Request a fresh code if this coupon is still available."); }, Math.max(0, Date.parse(expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt, qrTestOnly, reviewOnly]);
  const summary = shopperCouponSummary(claim.terms);
  const unexpired = Date.parse(claim.expiresAt) > Date.now();
  const offDay = summary.offDay && !claim.receipt && unexpired;
  const ready = claim.status === "READY" && !offDay && unexpired;
  async function showCode() {
    if (!ready || active.current || document.hidden || (reviewOnly && code) || (qrTestOnly && code?.replacement)) return;
    if (shopperRedemptionDays(claim.terms).offDay) { clearCode(); setError(checkoutMessage("CLAIM_UNAVAILABLE")); return; }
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
    {!compact && <><p className={styles.benefit}>{summary.benefit}</p><h3>{claim.terms.title}</h3><p className={styles.shop}>{claim.shop.name}</p></>}
    {summary.weekdays && (!compact || offDay) && <p className={styles.notice}>{offDay && <strong>Not valid today. </strong>}Valid on {summary.weekdays}.</p>}
    {!(qrTestOnly && ready) && <ClaimUsage claim={claim} />}
    {claim.receipt ? <Receipt receipt={claim.receipt} /> : ready && reviewOnly ? (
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
    </section> : !(offDay && summary.weekdays) && <p className={styles.notice}>This issued coupon cannot currently be used. Refresh your coupons to check its latest status.</p>}
    <details className={styles.terms}><summary>Voucher conditions and limits</summary><dl className={styles.facts}><div><dt>Minimum spend</dt><dd>{summary.spend}</dd></div><div><dt>Coupon expires</dt><dd>{offerDateLabel(claim.expiresAt, claim.terms.timezone)}<small>{claim.terms.timezone}</small></dd></div><div><dt>Offer use limits</dt><dd>{summary.usage}<small>{summary.daily}</small></dd></div></dl><p>{claim.terms.description}</p><p className={styles.preWrap}>{claim.terms.legalTerms}</p>{claim.terms.exclusions && <p><strong>Exclusions: </strong>{claim.terms.exclusions}</p>}<p>{summary.combinable}. {summary.pause}</p><p>The offer allows up to {claim.terms.totalLimit} successful uses across all shoppers. These limits are checked at checkout; a coupon does not reserve a use.</p><p>Offer dates: {summary.starts} to {summary.ends} ({claim.terms.timezone}).</p></details>
    {!qrTestOnly && !reviewOnly && claim.terms.usage === "REUSABLE" && <p className={styles.help}>After a successful use, return to the offer to get a new coupon. Lifetime and daily use limits still apply.</p>}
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
  const [data, setData] = useState({ claims: [], page: 1, hasMore: false, ...initialData }), [selected, setSelected] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(initialData?.ok === false ? checkoutMessage(initialData.code) : "");
  const [accessUnavailable, setAccessUnavailable] = useState(false);
  const active = useRef(null), sequence = useRef(0), accessLost = useRef(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; sequence.current++; active.current?.abort(); }; }, []);
  function clearDeniedAccess(code) {
    if (!terminalAccessCodes.has(code) || !alive.current) return;
    accessLost.current = true; sequence.current++; active.current?.abort();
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
    const timer = setTimeout(() => controller.abort(), 15_000); setBusy(true); setError(""); setSelected(null); setData({ claims: [], page, hasMore: false });
    try { const result = await checkoutRequest(guardedTransport, `/api/rewards/claims?page=${page}`, { signal: controller.signal, reviewOnly }); if (sequence.current === request) setData(result); }
    catch (problem) { if (sequence.current === request) setError(checkoutMessage(problem.code)); }
    finally { clearTimeout(timer); if (sequence.current === request) { setBusy(false); active.current = null; } }
  }
  function updateClaim(claim) { if (accessLost.current || !alive.current) return; setSelected(claim); setData(current => ({ ...current, claims: current.claims.map(item => item.id === claim.id ? claim : item) })); }
  const testing = qrTestOnly || data.qrTestOnly === true;
  if ((testing && reviewOnly) || (data.ok === true && reviewOnly !== (data.reviewOnly === true))) {
    return <main><p role="alert">Checkout mode has changed. Reload the page before continuing.</p></main>;
  }
  return <main className={`${styles.page} ${shopperStyles.page}`}>
    {previewOnly && <p className={styles.preview}><strong>LOCAL PREVIEW</strong> · Sample vouchers only · No live checkout or accounts</p>}
    <ShopperHeader onHome={onBrowse} />
    <div className={styles.container}><div className={styles.heading}><div><p className={styles.eyebrow}>YOUR REWARDS</p><h1>My vouchers</h1><p>{reviewOnly ? "Review only · Redemption disabled. Open an unused voucher for the cashier test." : testing ? "QR testing mode · Open an unused voucher to check a replacement code." : "Ready for your next visit. Open a voucher to show it at the shop."}</p></div><button type="button" className={styles.secondary} disabled={busy || accessUnavailable} onClick={() => refresh()}>Refresh vouchers</button></div>
      {selected ? <><button type="button" className={styles.textButton} onClick={() => refresh()}>← Back to my vouchers</button><IssuedClaim qrTestOnly={testing} reviewOnly={reviewOnly} key={`${selected.id}:${testing}:${reviewOnly}`} claim={selected} transport={guardedTransport} onUpdate={updateClaim} /></> : <section className={styles.cards} aria-label="Your coupons">{data.claims.map(claim => <WalletClaimCard reviewOnly={reviewOnly} key={claim.id} claim={claim} onOpen={setSelected} />)}</section>}
      {!selected && !busy && !error && data.claims.length === 0 && <p className={styles.notice}>No coupons on this page. Browse a shop’s offers to get one, or continue to the next page if available.</p>}
      {busy && <p role="status">Loading your coupons…</p>}{error && <p className={styles.error} role="alert">{error}</p>}
      {accessUnavailable && <a href="/rewards/sign-in">Sign in to Rewards</a>}
      {!selected && !error && <div className={styles.pagination}><button type="button" className={styles.secondary} disabled={busy || data.page <= 1} onClick={() => refresh(data.page - 1)}>← Previous</button><span>Page {data.page}</span><button type="button" className={styles.secondary} disabled={busy || !data.hasMore} onClick={() => refresh(data.page + 1)}>Next →</button></div>}
      <footer className={styles.footer}>{reviewOnly ? "Keep your code private. The cashier can review it without using your voucher or changing your savings." : testing ? "Keep the codes private. QR tests don’t use your vouchers or change your savings." : "A checkout code is private and temporary. The shop must validate it before applying the offer. This is coupon confirmation, not payment processing."}</footer>
    </div>
    <ShopperNav active="wallet" onExplore={onBrowse} onSavings={onSavings} onAccount={onAccount} />
  </main>;
}
