"use client";
import { useRef, useState } from "react";
import styles from "./free-merchant.module.css";
const API = "/api/admin/retail-rewards/merchants";
const membershipsPage = "/admin/retail-rewards/merchants/complimentary";

function ShopSetupSteps({ shop }) {
  if (shop.status === "PENDING") return <p>Review activation to approve free participation. The owner can then manage offers when Rewards is available.</p>;
  if (shop.status !== "ACTIVE") return null;
  const id = encodeURIComponent(shop.organisationId);
  const steps = shop.onboarding;
  return <details aria-label={`Next steps for ${shop.name}`} className={styles.steps}>
    <summary>Set up this shop</summary>
    <p><strong>Cashier account</strong> {steps?.prepareCashier
      ? <><a href={`/admin/retail-rewards/preparation/cashier?organisationId=${id}`}>Prepare a separate cashier</a> while Rewards is closed. The new login starts with no checkout permissions.</>
      : "Private cashier setup requires an approved independent shop on the test list while Rewards and payment settings are off."}</p>
    <p><strong>Owner dashboard</strong> When Rewards is available, the owner can create an offer with terms and an expiry date. When staff management is enabled, open Manage staff access, choose the team member, select Cashier, choose the shop and set an access end time.</p>
    <p>During a private test, the owner and cashier sign in separately at <code>/rewards/pilot-sign-in</code>.</p>
    <p><strong>Shopper visibility</strong> {shop.networkOptIn ? "Consent recorded." : "Record discovery consent with the shop’s permission."}{" "}
      {steps?.reviewPilot && shop.networkOptIn
        ? <a href={`/admin/retail-rewards/pilot?organisationId=${id}`}>Review this shop profile and each published offer</a>
        : "A Super Admin must review the shop profile and each published offer before shoppers can find them."}</p>
    {steps?.prepareShopper === true && steps.prepareCashier === true && <p><strong>Shopper subscriptions</strong>
      <a href={`/admin/retail-rewards/preparation/unpaid-shopper?organisationId=${id}`}>Prepare an unpaid shopper for the Stripe sandbox</a>.{" "}
      Use a new shopper email and a separate sandbox customer for each plan you test. The shop stays free.</p>}
    {steps?.prepareShopper && <details><summary>Manual test shopper</summary>
      <p>Use a separate shopper identity for the private test. Preparing an account leaves it disabled.</p>
      <div className={styles.row}><a href={`/admin/shoppers/new?organisationId=${id}`}>Prepare disabled shopper</a>
        <a href={`/admin/retail-rewards/merchants/shopper-renewal?organisationId=${id}`}>Review existing shopper renewal</a></div>
    </details>}
  </details>;
}

export default function FreeMerchantSetup({ initialData }) {
  const [data, setData] = useState(initialData), [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  const [review, setReview] = useState(null), [confirmed, setConfirmed] = useState(false);
  const creating = useRef(null), inFlight = useRef(false);
  async function loadShops() {
    const response = await fetch(API, { cache: "no-store" });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || "Unable to refresh merchant preparation.");
    setData(result);
  }
  async function refresh() {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setReview(null); setConfirmed(false);
    try { await loadShops(); setNotice(""); }
    catch { setData(null); setNotice("Refresh the list to check saved shops before making changes."); }
    finally { inFlight.current = false; setBusy(false); }
  }
  async function submit(payload) {
    if (inFlight.current) return false;
    inFlight.current = true; setBusy(true); setNotice("");
    try {
      const response = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || "The change could not be confirmed.");
      const saved = `Saved ${result.merchant.name}: ${result.merchant.status.toLowerCase()}.`;
      setReview(null); setConfirmed(false);
      try { await loadShops(); setNotice(`${saved} Global Rewards, registration, radio and payment settings were not changed.`); }
      catch { setData(null); setNotice(`${saved} Refresh the list to see the change. You do not need to submit it again.`); }
      return true;
    } catch (error) { setNotice(error.message || "Result unconfirmed. Refresh before trying again."); return false; }
    finally { inFlight.current = false; setBusy(false); }
  }
  function clearPasswords() {
    for (const field of ["password", "confirmPassword"]) if (creating.current?.elements.namedItem(field)) creating.current.elements.namedItem(field).value = "";
  }
  async function create(event) {
    event.preventDefault(); if (inFlight.current) return;
    const fields = new FormData(creating.current), password = String(fields.get("password") || "");
    if (password !== fields.get("confirmPassword") || [...password].length < 15 || new TextEncoder().encode(password).byteLength > 72) {
      clearPasswords(); setNotice("Use matching passwords of at least 15 characters and no more than 72 UTF-8 bytes."); return;
    }
    try {
      const ok = await submit({ operation: "create", name: fields.get("name"), ownerName: fields.get("ownerName"),
        ownerEmail: fields.get("ownerEmail"), password, locationName: fields.get("locationName"), timezone: fields.get("timezone"),
        city: fields.get("city"), countryCode: fields.get("countryCode"), confirmCreate: fields.get("confirmCreate") === "on" });
      if (ok && creating.current) { creating.current.reset(); creating.current.closest("details").open = false; }
    } finally { clearPasswords(); }
  }
  const consentReview = typeof review?.networkOptIn === "boolean";
  return <>
    <p className={styles.notice}>Free participation includes 1 shop, 10 live offers, 3 staff seats, 1,000 redemptions per month and 90 days of reports. These limits are provisional.</p>
    {notice && <p className={styles.notice} role="status">{notice}</p>}
    <details className={styles.panel}><summary>Create a new free Rewards shop</summary>
      <form ref={creating} method="post" action={API} onSubmit={create}><fieldset disabled={busy} className={styles.fields}><legend>New shop and Client Admin</legend>
        <label>Workspace name<input name="name" minLength={2} maxLength={160} required autoComplete="off" /></label>
        <label>Shop name<input name="locationName" minLength={2} maxLength={160} required autoComplete="off" /></label>
        <label>Town / locality<input name="city" minLength={1} maxLength={120} required /></label>
        <label>Country code<input name="countryCode" pattern="[A-Z]{2}" maxLength={2} required defaultValue="MT" /></label>
        <label>Timezone<input name="timezone" maxLength={64} required defaultValue="Europe/Malta" /></label>
        <label>Client Admin name<input name="ownerName" minLength={2} maxLength={100} required autoComplete="off" /></label>
        <label>Client Admin email<input name="ownerEmail" type="email" maxLength={254} required autoComplete="off" /></label>
        <label>Initial password<input name="password" type="password" minLength={15} maxLength={72} required autoComplete="new-password" /></label>
        <label>Confirm password<input name="confirmPassword" type="password" minLength={15} maxLength={72} required autoComplete="new-password" /></label>
        <p className={styles.small}>Enter credentials here privately. No email is sent. A separate shopper account must use a different email.</p>
        <label className={styles.confirm}><input name="confirmCreate" type="checkbox" required />Create a new Client Admin owner and a pending free Rewards shop. No radio plan is needed.</label>
        <button type="submit">{busy ? "Preparing…" : "Prepare free shop"}</button>
      </fieldset></form>
    </details>
    <section className={styles.panel}><div className={styles.row}><h2>Prepared shops</h2><button disabled={busy} onClick={refresh}>Refresh</button></div>
      {data?.ok && <details className={styles.steps}>
        <summary>Find complimentary memberships by workspace ID</summary>
        <p>For shops outside the 100 most recent entries, copy the workspace ID from Organisations. Check the name and ID before making changes.</p>
        <form method="get" action={membershipsPage} className={styles.fields}>
          <label>Workspace ID<input name="organisationId" required maxLength={191} pattern={"[A-Za-z0-9][A-Za-z0-9_\\-]{0,190}"}
            autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={busy || !!review} /></label>
          <button type="submit" className={styles.secondary} disabled={busy || !!review}>View memberships</button>
        </form>
      </details>}
      {!data?.ok ? <p role="alert">{data?.error || "Preparation could not be loaded."}</p> : !data.merchants.length ? <p>No free Rewards shops have been prepared.</p> : <ul className={styles.shops}>{data.merchants.map(shop => <li key={shop.id}>
        <h3>{shop.name}</h3><p><strong>{shop.status}</strong> · Version {shop.version} · {shop.expiresAt ? `Ends ${shop.expiresAt}` : "No participation expiry"}</p>
        <p>Discovery consent: {shop.networkOptIn ? "Given" : "Not given"}. Shop profiles and offers require their own publication review.</p>
        {shop.onboarding?.manageComplimentary === true && ["ACTIVE", "SUSPENDED", "CLOSED"].includes(shop.status) &&
          <p><a href={`${membershipsPage}?organisationId=${encodeURIComponent(shop.organisationId)}`}>
            {shop.status === "ACTIVE" ? "Manage 5 complimentary memberships" : "Review complimentary memberships"}
          </a></p>}
        <p className={styles.small}>Workspace: {shop.organisationId}</p><div className={styles.row}>
          {["PENDING", "SUSPENDED"].includes(shop.status) && <button disabled={busy} onClick={() => { setReview({ shop, status: "ACTIVE" }); setConfirmed(false); }}>Review activation</button>}
          {shop.status === "ACTIVE" && <button disabled={busy} onClick={() => { setReview({ shop, status: "SUSPENDED" }); setConfirmed(false); }}>Review suspension</button>}
          {shop.status === "ACTIVE" && <button disabled={busy} onClick={() => { setReview({ shop, networkOptIn: !shop.networkOptIn }); setConfirmed(false); }}>Review discovery consent</button>}
          {shop.status !== "CLOSED" && <button className={styles.secondary} disabled={busy} onClick={() => { setReview({ shop, status: "CLOSED" }); setConfirmed(false); }}>Review closure</button>}
        </div>
          {review?.shop.id === shop.id && <section className={styles.panel} aria-label="Review participation change"><h2>{consentReview ? review.networkOptIn ? "Give discovery consent for" : "Remove discovery consent for" : review.status === "ACTIVE" ? "Activate" : review.status === "SUSPENDED" ? "Suspend" : "Close"} {review.shop.name}?</h2>
      <p>{consentReview ? review.networkOptIn ? "With the shop’s permission, allow its separately reviewed shop profile and approved offers to appear in Rewards discovery when Rewards is enabled. This does not publish the shop or any offer, open Rewards or register shoppers." : "Withdraw permission for this shop and its offers to appear in Rewards discovery. Saved records and audit history remain." : review.status === "ACTIVE" ? "This approves the shop’s free participation. Its Rewards tools become available when Rewards is enabled. Global Rewards and registration settings are unchanged; no paid service begins." : review.status === "SUSPENDED" ? "This blocks its Rewards operations. Existing vouchers, receipts and audit history remain saved. Paid radio access is separate." : "This closes participation permanently in this preparation flow. Saved offers, receipts and audit history remain; no account or radio service is deleted."}</p>
      {["SUSPENDED", "CLOSED"].includes(review.status) && <p>Existing complimentary memberships continue until expiry. To end access early, revoke each membership separately.</p>}
      <label className={styles.confirm}><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />I confirm this change for this shop only.</label>
      <div className={styles.row}><button disabled={busy || !confirmed} onClick={() => submit(consentReview ? { operation: "setDiscoveryConsent", organisationId: review.shop.organisationId, expectedVersion: review.shop.version, expectedNetworkOptIn: review.shop.networkOptIn, networkOptIn: review.networkOptIn, confirm: true } : { operation: "transition", organisationId: review.shop.organisationId, expectedVersion: review.shop.version, status: review.status, confirm: true })}>Confirm {consentReview ? "discovery consent" : review.status.toLowerCase()}</button><button className={styles.secondary} disabled={busy} onClick={() => setReview(null)}>Cancel</button></div>
    </section>}
        <ShopSetupSteps shop={shop} /></li>)}</ul>}
      <p className={styles.small}>Shows the most recent 100 prepared shops. Saved history is retained when participation is suspended or closed.</p>
    </section>
    <details className={styles.panel}><summary>Prepare an existing organisation</summary>
      <p>Reuse one of its existing active shops. No new location or audio area is added. Pending participation replaces its legacy Rewards authority and blocks Rewards until explicitly activated; existing audit history is retained.</p>
      <form method="post" action={API} onSubmit={async event => { event.preventDefault(); const fields = new FormData(event.currentTarget); await submit({ operation: "prepareExisting", organisationId: fields.get("organisationId"), locationId: fields.get("locationId"), confirm: fields.get("confirm") === "on" }); }}>
        <fieldset disabled={busy} className={styles.fields}><legend>Exact existing workspace</legend>
          <label>Organisation ID<input name="organisationId" maxLength={191} required autoComplete="off" /></label>
          <label>Existing active location ID<input name="locationId" maxLength={191} required autoComplete="off" /></label>
          <label className={styles.confirm}><input name="confirm" type="checkbox" required />Prepare free Rewards participation for this organisation and reuse its existing shop.</label>
          <button type="submit">Prepare existing shop</button>
        </fieldset>
      </form>
    </details>
  </>;
}
