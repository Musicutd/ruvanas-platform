"use client";

import { useEffect, useRef, useState } from "react";
import { checkoutRequest, checkoutTransport } from "@/lib/retail-rewards/checkout-ui.mjs";
import { complimentaryLastDay, safeShopperSavingsSnapshot } from "@/lib/retail-rewards/shopper-savings-contracts.mjs";
import { shopperMoney } from "@/lib/retail-rewards/shopper-ui.mjs";
import { ShopperHeader, ShopperIcon, ShopperNav } from "./ShopperChrome";
import shared from "./shopper-discovery.module.css";
import styles from "./shopper-savings.module.css";

const message = code => ({
  UNAUTHENTICATED: "Sign in with your shopper account to see your savings.",
  FORBIDDEN: "Your shopper access could not be confirmed. Sign in again before checking your savings.",
  FEATURE_DISABLED: "Your savings are not available right now.",
  RATE_LIMITED: "Please wait a moment before refreshing your savings."
})[code] || "We couldn’t verify your savings. Refresh to try again.";
const maltaTime = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Malta" });
const dateLabel = value => maltaTime.format(new Date(value));

function Benefit({ row, feeCurrency }) {
  if (row.netBenefitMinor === null) return <>
    <p className={styles.benefitValue}>Not available yet</p>
    <p>{feeCurrency && feeCurrency !== row.currency ? `Your subscription is in ${feeCurrency}. Only savings in ${feeCurrency} count towards your net benefit.`
      : row.subscriptionPaidMinor === null ? "Your subscription payment total is not available yet. We’ll show your net benefit when it can be verified."
      : "Some redeemed offers have no recorded money value. Your net benefit cannot be calculated yet."}</p>
  </>;
  const value = shopperMoney(Math.abs(row.netBenefitMinor), row.currency);
  return <>
    <p className={styles.benefitValue}>{row.netBenefitMinor !== 0 && <span className={styles.sign}>{row.netBenefitMinor > 0 ? "+" : "−"}</span>}{value}</p>
    <p>{row.netBenefitMinor > 0 ? `With Ruvanas, you have an extra ${value} in your pocket so far.`
      : row.netBenefitMinor === 0 && row.subscriptionPaidMinor === 0 ? "Your recorded savings and subscription fees both total zero."
      : row.netBenefitMinor === 0 ? "Your recorded coupon savings have covered your subscription payments so far."
      : `You’re ${value} away from covering your subscription payments with coupon savings.`}</p>
  </>;
}

function PaymentHistory({ history }) {
  const { interval, currency, entries } = history;
  const recent = 5;
  const list = rows => <ol className={styles.entries}>
    {rows.map(({ kind, occurredAt, amountMinor }, index) => {
      const refund = kind === "REFUND";
      return <li key={`${occurredAt}-${index}`} data-kind={kind}>
        <span className={styles.entryIcon}><ShopperIcon name={refund ? "back" : "savings"} width="18" height="18" /></span>
        <div><strong>{refund ? "Refund" : "Payment"}</strong><time dateTime={occurredAt}>{dateLabel(occurredAt)}</time></div>
        <strong className={styles.amount}>{refund && <span className={styles.sign}>−</span>}{shopperMoney(amountMinor, currency)}</strong>
      </li>;
    })}
  </ol>;
  return <section className={styles.history} aria-labelledby="payment-history">
    <h2 id="payment-history">Payment history</h2>
    <p>{interval === "month" ? "Monthly" : "Yearly"} membership · {currency} · Stripe test mode</p>
    {list(entries.slice(0, recent))}
    {entries.length > recent && <details>
      <summary>Earlier transactions ({entries.length - recent})</summary>
      {list(entries.slice(recent))}
    </details>}
    <p>Times are shown in Malta time. Refunds reduce your fees and appear under the date they were requested.</p>
  </section>;
}

export default function ShopperSavingsClient({ initialData = null, transport = checkoutTransport, previewOnly = false, enableClaims = false, onBrowse, onWallet, onAccount }) {
  const [snapshot, setSnapshot] = useState(() => safeShopperSavingsSnapshot(initialData));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(() => initialData && !safeShopperSavingsSnapshot(initialData) ? message(initialData.code) : "");
  const epoch = useRef(0), active = useRef(null), alive = useRef(true), heading = useRef(null), errorFocus = useRef(null);
  const statement = useRef(null), needsRefresh = useRef(false);
  useEffect(() => { alive.current = true; heading.current?.focus(); return () => { alive.current = false; epoch.current++; active.current?.abort(); }; }, []);
  useEffect(() => {
    if (typeof document === "undefined" || typeof window === "undefined") return;
    function hide() {
      // The browser can freeze this document before React commits the update.
      if (statement.current) statement.current.hidden = true;
      needsRefresh.current = true;
      epoch.current++; active.current?.abort(); active.current = null;
      setSnapshot(null); setBusy(false); setError("");
    }
    const visibility = () => { if (document.hidden) hide(); };
    const restored = event => { if (event.persisted) hide(); };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", restored);
    visibility();
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", restored);
    };
  }, []);
  useEffect(() => {
    if (needsRefresh.current) return;
    epoch.current++; active.current?.abort(); active.current = null;
    const next = safeShopperSavingsSnapshot(initialData);
    setSnapshot(next); setBusy(false); setError(initialData && !next ? message(initialData.code) : "");
  }, [initialData]);
  useEffect(() => { if (error) errorFocus.current?.focus(); }, [error]);

  async function refresh() {
    if (typeof document !== "undefined" && document.hidden) return;
    needsRefresh.current = false;
    active.current?.abort(); const controller = new AbortController(), sequence = ++epoch.current;
    active.current = controller; setBusy(true); setError(""); setSnapshot(null);
    const current = () => alive.current && sequence === epoch.current;
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const result = await checkoutRequest(transport, "/api/rewards/savings", { signal: controller.signal });
      const next = safeShopperSavingsSnapshot(result);
      if (!next) throw new Error("Invalid savings snapshot");
      if (current()) setSnapshot(next);
    } catch (problem) { if (current()) setError(message(problem.code)); }
    finally { clearTimeout(timer); if (current()) { setBusy(false); active.current = null; } }
  }

  const complimentary = snapshot?.paymentEvidence === "COMPLIMENTARY";
  return <main className={shared.page}>
    {previewOnly && <div className={shared.previewBanner}><strong>LOCAL PREVIEW</strong> · Example savings · No payments or live accounts</div>}
    <ShopperHeader onHome={onBrowse} />
    <div className={`${shared.container} ${styles.container}`}>
      <section className={styles.heading}>
        <div><p className={shared.stepLabel}>YOUR REWARDS</p><h1 tabIndex={-1} ref={heading}>My savings</h1></div>
        <button type="button" className={shared.secondary} onClick={refresh} disabled={busy}>{busy ? "Checking…" : "Refresh savings"}</button>
      </section>
      {busy && <p role="status" className={styles.notice}>Checking your savings. Previous totals are hidden while we check.</p>}
      {error && <p role="alert" tabIndex={-1} ref={errorFocus} className={shared.error}>{error}</p>}
      {!snapshot && !busy && !error && <p role="status" className={styles.notice}>Your savings and payment history are hidden. Select <strong>Refresh savings</strong> to check your account again.</p>}
      {snapshot && <div ref={statement}>
        {complimentary && <section className={styles.membership} aria-labelledby="membership-title">
          <div className={styles.memberIcon}><ShopperIcon name="check" width="22" height="22" /></div>
          <div>
            <h2 id="membership-title">Complimentary membership</h2>
            <p>Valid through <strong>{complimentaryLastDay}</strong> (Malta time). No automatic renewal.</p>
          </div>
          <span className={styles.noFee}>No membership fee</span>
        </section>}
        {snapshot.history && <p className={styles.testMode}><strong>Stripe test mode</strong> Payments and refunds are simulated. No real money moved.</p>}
        <p className={styles.timestamp}>{snapshot.history ? "All coupon savings · Current membership fees" : "All time"} · checked <time dateTime={snapshot.checkedAt}>{dateLabel(snapshot.checkedAt)}</time> Malta time.</p>
        {snapshot.currencies.length === 0 && <section className={styles.empty}>
          <ShopperIcon name="savings" width="32" height="32" />
          <h2>Your savings start here</h2>
          <p>No coupon savings have been recorded yet. Browse the shops and use a voucher on your next visit.</p>
          {!complimentary && <p>{snapshot.paymentEvidence === "UNAVAILABLE" ? "Your subscription payment total is not available yet." : "No settled subscription payments have been recorded."}</p>}
          <a href="/rewards" onClick={onBrowse ? event => { event.preventDefault(); onBrowse(); } : undefined} className={shared.primary}>Explore vouchers</a>
        </section>}
        {snapshot.currencies.map(row => <section className={styles.currencySection} key={row.currency} aria-label={`${row.currency} savings`}>
          <div className={styles.benefit} data-tone={row.netBenefitMinor > 0 ? "positive" : "neutral"}>
            <div className={styles.currencyHeading}><span>{row.currency}</span><h2>Your net benefit</h2></div>
            <Benefit row={row} feeCurrency={snapshot.history?.currency} />
          </div>
          <dl className={styles.totals}>
            <div><dt>Coupon savings</dt><dd>{shopperMoney(row.couponSavingsMinor, row.currency)}<small>{row.valuedRedemptions} {row.valuedRedemptions === 1 ? "valued redemption" : "valued redemptions"}</small></dd></div>
            <div><dt>{complimentary ? "Membership fee" : "Subscription paid"}</dt>
              <dd>{row.subscriptionPaidMinor === null ? "Not available" : shopperMoney(row.subscriptionPaidMinor, row.currency)}
                <small>{complimentary ? "Complimentary" : snapshot.history && row.currency !== snapshot.history.currency ? `Billed in ${snapshot.history.currency}` : "Payments after refunds"}</small>
              </dd>
            </div>
          </dl>
          {row.unvaluedRedemptions > 0 && <p className={styles.notice}>{row.unvaluedRedemptions} {row.unvaluedRedemptions === 1 ? "redeemed offer has" : "redeemed offers have"} no recorded money value and {row.unvaluedRedemptions === 1 ? "is" : "are"} excluded from the coupon savings shown above.</p>}
        </section>)}
        {snapshot.history && <PaymentHistory history={snapshot.history} />}
        <details className={styles.explanation}>
          <summary>How your savings are counted</summary>
          <p>Coupon savings come from confirmed redemptions with a recorded money value. Saved or unused vouchers do not count. Reversed redemptions are removed.</p>
          {complimentary
            ? <p>Your membership is free, so your net benefit equals your coupon savings. We show it when every redemption in that currency has a recorded value.</p>
            : <p>Net benefit is coupon savings minus your subscription payments after refunds. {snapshot.history ? "We count all recorded coupon savings in your billing currency and the fees on your current Stripe test subscription." : "It appears only when we can verify both totals."}</p>}
          <p>Different currencies are shown separately. No payments or refunds can be made from this page.</p>
        </details>
      </div>}
    </div>
    <ShopperNav active="savings" onExplore={onBrowse} onWallet={onWallet} onAccount={onAccount} enableWallet={enableClaims} />
  </main>;
}
