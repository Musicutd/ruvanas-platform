"use client";

import { useEffect, useRef, useState } from "react";
import { createShopperCheckoutController } from "@/lib/retail-rewards/shopper-checkout-controller.mjs";
import { ShopperIcon } from "./ShopperChrome";
import styles from "./shopper-subscription.module.css";

const browserFetch = (url, options) => fetch(url, options);
const browserRequestKey = () => window.crypto.randomUUID();
const browserNavigate = url => window.location.assign(url);
const emptyState = () => ({ overview: null, selectedPlan: null, canChoosePlan: false, busy: false, action: "idle", error: null });
const errorMessage = code => ({
  ACCESS_UNAVAILABLE: "Your shopper access could not be confirmed. Please sign in again.",
  RATE_LIMITED: "Please wait a moment, then refresh your checkout status.",
  CONFLICT: "Your checkout changed. Refresh its saved status before continuing."
})[code] || "We couldn’t check your checkout. Refresh its saved status to try again.";
const statusCopy = {
  CREATING: { label: "Being prepared", title: "Continue your test checkout", text: "Continue to retry the same checkout. You don’t need to start another one.", action: "Continue test checkout" },
  OPEN: { label: "Ready to continue", title: "Your test checkout is ready", text: "Continue with the checkout you already started.", action: "Continue test checkout" },
  COMPLETE: { label: "Checkout completed", title: "Your test checkout completed", text: "Membership access is verified separately from Checkout. Return to your account to check your access. This test does not create a live paid subscription." },
  EXPIRED: { label: "Checkout expired", title: "Ready for a fresh test?", text: "The previous checkout has expired. You can start a new test checkout.", action: "Start a new test checkout" },
  CLOSED_NO_SESSION: { label: "Previous attempt closed", title: "Ready for a fresh test?", text: "Ruvanas checked and closed the previous attempt. You can start a new test checkout when your private test access is open.", action: "Start a new test checkout" },
  REVIEW_REQUIRED: { label: "Needs a check", title: "We need to check this checkout", text: "Please contact Ruvanas support before trying another checkout. Your saved checkout is kept for review." }
};
const notStarted = { label: "Not started", title: "Ready when you are", text: "Your test checkout opens on Stripe. You’ll come back here to check its saved status.", action: "Start test checkout" };
const money = plan => new Intl.NumberFormat("en-MT", { style: "currency", currency: plan.currency }).format(plan.unitAmountMinor / 100);
const expiry = value => new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Malta" }).format(new Date(value));

export default function ShopperSubscriptionClient({ initialData = null, returnKind = null,
  fetchImpl = browserFetch, makeRequestKey = browserRequestKey, navigate = browserNavigate, previewOnly = false }) {
  const [state, setState] = useState(emptyState), [ready, setReady] = useState(false), [theme, setTheme] = useState("dark");
  const controller = useRef(null), heading = useRef(null), errorFocus = useRef(null);
  useEffect(() => {
    const current = createShopperCheckoutController({ initialData, fetchImpl, makeRequestKey, navigate, onChange: setState });
    controller.current = current; setState(current.snapshot()); setReady(true); heading.current?.focus();
    // Browser Back can restore the departing document without remounting React.
    // Recheck saved authority and release the redirect state; never retry payment.
    const restored = event => {
      if (event.persisted === true && controller.current === current) return current.refresh();
    };
    window.addEventListener("pageshow", restored);
    return () => {
      window.removeEventListener("pageshow", restored);
      current.dispose(); if (controller.current === current) controller.current = null;
    };
  }, [initialData, fetchImpl, makeRequestKey, navigate]);
  useEffect(() => { if (state.error) errorFocus.current?.focus(); }, [state.error]);

  const { overview, selectedPlan, canChoosePlan } = state;
  const attempt = overview?.attempt, copy = attempt ? statusCopy[attempt.status] : notStarted;
  const accessUnavailable = state.error === "ACCESS_UNAVAILABLE";
  const canContinue = Boolean(ready && overview && selectedPlan && copy?.action && !state.error);
  const working = state.action === "redirect" ? "Opening Stripe…" : state.action === "checkout" ? "Preparing checkout…" : "Refreshing status…";

  return <main className={styles.page} data-theme={theme}>
    {previewOnly && <div className={styles.previewBanner}><strong>LOCAL PREVIEW</strong> · Simulated checkout · No payments or live account changes</div>}
    <header className={styles.header}>
      <a className={styles.brand} href="/rewards"><span>RUVANAS</span><strong>Rewards</strong></a>
      <div className={styles.headerActions}>
        <span className={styles.testBadge}>Test checkout</span>
        <button type="button" className={styles.themeButton} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
          onClick={() => setTheme(value => value === "dark" ? "light" : "dark")}>
          <span aria-hidden="true">{theme === "dark" ? "☀" : "☾"}</span>
        </button>
      </div>
    </header>
    <div className={styles.container}>
      <a className={styles.backLink} href="/rewards"><ShopperIcon name="back" width="17" height="17" />Back to Rewards</a>
      <section className={styles.heading}>
        <p className={styles.eyebrow}>YOUR MEMBERSHIP</p>
        <h1 tabIndex={-1} ref={heading}>Your Rewards membership</h1>
        <p>Try a shopper subscription with Stripe test mode. No real payment is taken.</p>
      </section>

      {returnKind === "return" && <p className={styles.returnNotice} role="status">Welcome back. Returning from Stripe does not confirm payment. Check your saved checkout status below.</p>}
      {returnKind === "cancel" && <p className={styles.returnNotice} role="status">You came back from checkout. Leaving Stripe does not cancel a subscription or confirm a payment. Check your saved status before continuing.</p>}

      {!ready && <p className={styles.notice} role="status">Preparing your test checkout…</p>}
      {state.busy && <p className={styles.notice} role="status" aria-live="polite">{working}</p>}
      {state.error && <div className={styles.error} role="alert" tabIndex={-1} ref={errorFocus}>
        <p>{errorMessage(state.error)}</p>
        {accessUnavailable && <a href="/rewards/sign-in">Shopper sign-in</a>}
      </div>}

      {overview && <div className={styles.layout}>
        <section className={styles.plan} aria-labelledby="membership-plan-heading">
          <div className={styles.planTop}><span className={styles.planMark} aria-hidden="true"><ShopperIcon name="savings" width="24" height="24" /></span><span className={styles.planTag}>Stripe test mode</span></div>
          <p className={styles.planEyebrow}>RUVANAS REWARDS</p>
          <h2 id="membership-plan-heading">{canChoosePlan ? "Choose your billing cycle" : "Your test membership"}</h2>
          {canChoosePlan ? <fieldset className={styles.planChoices} aria-labelledby="membership-plan-heading" disabled={state.busy || Boolean(state.error)}>
            {overview.plans.map(plan => <label key={plan.interval} className={styles.choice} data-selected={selectedPlan?.interval === plan.interval}>
              <input type="radio" name="billing-interval" value={plan.interval} checked={selectedPlan?.interval === plan.interval}
                onChange={() => controller.current?.selectInterval(plan.interval)} />
              <span>{plan.interval === "year" ? "Yearly" : "Monthly"}</span>
              <strong>{money(plan)}</strong>
            </label>)}
          </fieldset> : <p className={styles.price}>{money(selectedPlan)}<span>per {selectedPlan.interval}</span></p>}
          <p className={styles.planNote} role="status" aria-atomic="true">
            {canChoosePlan && !selectedPlan && "Choose a billing cycle to confirm the current price."}
            {canChoosePlan && selectedPlan && (selectedPlan.interval === "year"
              ? `One payment of ${money(selectedPlan)} each year in test mode.`
              : `One payment of ${money(selectedPlan)} each month in test mode.`)}
            {!canChoosePlan && (attempt?.status === "COMPLETE" ? "This shows the billing cycle used at checkout."
              : "The billing cycle stays the same for this checkout.")}
          </p>
          <div className={styles.planFooter}><span aria-hidden="true">✦</span><span>Your vouchers and savings stay as they are.</span></div>
        </section>

        <section className={styles.statusPanel} aria-labelledby="checkout-status-heading" aria-busy={state.busy}>
          <div className={styles.statusTop}><p className={styles.eyebrow}>LAST SAVED STATUS</p><span className={styles.statusBadge} data-state={attempt?.status || "NONE"}>{copy?.label}</span></div>
          <h2 id="checkout-status-heading">{copy?.title}</h2>
          <p className={styles.statusText}>{copy?.text}</p>
          {attempt && ["CREATING", "OPEN"].includes(attempt.status) && <p className={styles.expiry}>Checkout expires <time dateTime={attempt.expiresAt}>{expiry(attempt.expiresAt)}</time> Malta time.</p>}
          {canContinue && <button type="button" className={styles.primary} disabled={state.busy} onClick={() => controller.current?.continueCheckout()}>
            {state.action === "checkout" || state.action === "redirect" ? working : copy.action}<ShopperIcon name="arrow" width="18" height="18" />
          </button>}
          {attempt?.status === "COMPLETE" && <a className={styles.primary} href="/rewards">Back to Rewards<ShopperIcon name="arrow" width="18" height="18" /></a>}
          <p className={styles.accessNote}>Test membership access requires a separately verified payment.</p>
        </section>
      </div>}

      {ready && <div className={styles.refreshRow}>
        <p>{overview ? "Check again after returning from Stripe." : "Refresh to check the latest saved status."}</p>
        <button type="button" className={styles.secondary} disabled={state.busy || accessUnavailable} onClick={() => controller.current?.refresh()}>
          {state.action === "refresh" ? "Refreshing…" : "Refresh status"}
        </button>
      </div>}

      <section className={styles.help} aria-labelledby="checkout-help-heading">
        <h2 id="checkout-help-heading">What happens next?</h2>
        <ol><li><span>1</span><div><strong>Open test checkout</strong><p>Continue securely on Stripe using test payment details.</p></div></li><li><span>2</span><div><strong>Come back here</strong><p>Refresh your saved status when you return.</p></div></li></ol>
        <p>There are no real charges in this test. A Checkout confirmation alone does not grant membership or change your savings.</p>
      </section>
      <footer className={styles.footer}><span>Ruvanas Rewards</span><a href="/rewards/savings">My savings<ShopperIcon name="arrow" width="15" height="15" /></a></footer>
    </div>
  </main>;
}
