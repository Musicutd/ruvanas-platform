"use client";
import { useRef, useState } from "react";
import styles from "./free-merchant.module.css";
const API = "/api/admin/retail-rewards/merchants";
const membershipsPage = "/admin/retail-rewards/merchants/complimentary";
const noFilters = { q: "", status: "" };

function directoryError(status) {
  if (status === 401) return "Sign in again with your Super Admin account to see the shops.";
  if (status === 403) return "Only a Super Admin can view the shop directory.";
  if (status === 429) return "Please wait a minute before refreshing the shop list.";
  if (status === 400) return "Check the search text and filters, then select Search again.";
  return "The shop list could not be refreshed. Select Refresh to try again.";
}

function directoryUrl({ q, status }, page) {
  const params = [];
  if (q) params.push("q=" + encodeURIComponent(q));
  if (status) params.push("status=" + encodeURIComponent(status));
  if (page > 1) params.push("page=" + page);
  return params.length ? API + "?" + params.join("&") : API;
}

function DirectoryPages({ page, pages, busy, onPage }) {
  if (pages <= 1) return null;
  return <div className={styles.pages}>
    <button className={styles.secondary} disabled={busy || page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
    <span>Page {page} of {pages}</span>
    <button className={styles.secondary} disabled={busy || page >= pages} onClick={() => onPage(page + 1)}>Next</button>
  </div>;
}

function MembershipPlaces({ shop }) {
  const count = shop.complimentaryAssigned;
  return <div className={styles.places}>
    {Number.isInteger(count) && <span className={styles.capacity}>
      <span className={styles.meter} aria-hidden="true">
        {[1, 2, 3, 4, 5].map(slot => <span key={slot} data-filled={slot <= count} />)}
      </span>
      {count} of 5 assigned
    </span>}
    <a href={membershipsPage + "?organisationId=" + encodeURIComponent(shop.organisationId)}>
      {shop.status === "ACTIVE" ? "Manage 5 complimentary memberships" : "Review complimentary memberships"}
    </a>
  </div>;
}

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
  const [filters, setFilters] = useState(noFilters), [draft, setDraft] = useState(noFilters);
  const creating = useRef(null), inFlight = useRef(false), directory = useRef(null);
  const page = data?.page ?? 1, total = data?.total ?? 0;
  const pages = data?.pageSize ? Math.ceil(total / data.pageSize) : 0;
  const filtered = !!(filters.q || filters.status);
  const changed = draft.q.trim() !== filters.q || draft.status !== filters.status;
  async function loadShops(selection, number) {
    // Keep the requested view for a retry, but never keep actions on stale shops.
    let response, result;
    try {
      response = await fetch(directoryUrl(selection, number), { cache: "no-store" });
      if (response.ok) result = await response.json();
    } catch { /* Show the same safe retry message for network and parsing errors. */ }
    setFilters(selection); setDraft(selection);
    setData(result?.ok ? result : { ok: false, page: number, error: directoryError(response?.status) });
    return result?.ok === true;
  }
  async function refresh(selection = filters, number = page) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setReview(null); setConfirmed(false);
    directory.current?.focus();
    try { await loadShops(selection, number); setNotice(""); }
    finally { inFlight.current = false; setBusy(false); }
  }
  async function submit(payload) {
    if (inFlight.current) return false;
    inFlight.current = true; setBusy(true); setNotice(""); setReview(null); setConfirmed(false);
    try {
      const response = await fetch(API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      if (response.status === 401 || response.status === 403) {
        setData({ ok: false, page, error: directoryError(response.status) });
        return false;
      }
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || "The change could not be confirmed.");
      const saved = `Saved ${result.merchant.name}: ${result.merchant.status.toLowerCase()}.`;
      const newShop = payload.operation === "create" || payload.operation === "prepareExisting";
      const loaded = await loadShops(newShop ? noFilters : filters, newShop ? 1 : page);
      setNotice(loaded ? `${saved} Global Rewards, registration, radio and payment settings were not changed.`
        : `${saved} Refresh the list to see the change. You do not need to submit it again.`);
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
  function editFilters(value) {
    setDraft(value);
    setReview(null);
    setConfirmed(false);
  }
  const pagination = <DirectoryPages page={page} pages={pages} busy={busy || changed} onPage={number => refresh(filters, number)} />;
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
    <section className={styles.panel} aria-labelledby="prepared-shops" aria-busy={busy}>
      <div className={styles.row}>
        <h2 id="prepared-shops" tabIndex={-1} ref={directory}>Prepared shops</h2>
        <button className={styles.secondary} disabled={busy} onClick={() => refresh()}>Refresh</button>
      </div>
      <form className={styles.search} role="search" aria-label="Prepared shops" onSubmit={event => {
        event.preventDefault();
        return refresh({ q: draft.q.trim(), status: draft.status }, 1);
      }}>
        <label>Shop, town or workspace ID
          <input type="search" value={draft.q} maxLength={191} placeholder="Search all prepared shops" autoComplete="off"
            disabled={busy} onChange={event => editFilters({ ...draft, q: event.target.value })} />
        </label>
        <label>Participation
          <select value={draft.status} disabled={busy} onChange={event => editFilters({ ...draft, status: event.target.value })}>
            <option value="">All statuses</option>
            <option value="PENDING">Pending</option><option value="ACTIVE">Active</option>
            <option value="SUSPENDED">Suspended</option><option value="CLOSED">Closed</option>
          </select>
        </label>
        <button type="submit" disabled={busy}>Search</button>
        <button type="button" className={styles.secondary} disabled={busy || (!filtered && !changed && page === 1)}
          onClick={() => refresh(noFilters, 1)}>Clear</button>
      </form>
      {data?.ok && <div className={styles.results}>
        <p role="status">{total > 0 && <strong>{(page - 1) * data.pageSize + 1}–{(page - 1) * data.pageSize + data.merchants.length} of </strong>}
          {total} {total === 1 ? "shop" : "shops"}{filters.q && <> matching “{filters.q}”</>}
          {filters.status && <> · {filters.status.toLowerCase()}</>}</p>
        {pagination}
      </div>}
      {changed && <p className={styles.small}>Select Search to apply your changes.</p>}
      {data?.ok && <details className={styles.steps}>
        <summary>Find complimentary memberships by workspace ID</summary>
        <p>Go directly to one workspace using its ID from Organisations. Check the shop name and ID before making changes.</p>
        <form method="get" action={membershipsPage} className={styles.fields}>
          <label>Workspace ID<input name="organisationId" required maxLength={191} pattern={"[A-Za-z0-9][A-Za-z0-9_\\-]{0,190}"}
            autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={busy || !!review} /></label>
          <button type="submit" className={styles.secondary} disabled={busy || !!review}>View memberships</button>
        </form>
      </details>}
      {!data?.ok ? <p role="alert">{data?.error || "Preparation could not be loaded."}</p> : !data.merchants.length ?
        <p>{filtered ? "No shops match these filters. Try another name or clear the search." : "No free Rewards shops have been prepared."}</p> :
        <ul className={styles.shops}>{data.merchants.map(shop => <li key={shop.id}>
        <div className={styles.shopTitle}><h3>{shop.name}</h3><strong data-status={shop.status}>{shop.status}</strong></div>
        {shop.locations?.length > 0 && <p className={styles.locality}>{shop.locations.map(location =>
          [location.name, location.city].filter(Boolean).join(" · ")).join(" / ")}</p>}
        <p className={styles.small}>Workspace ID {shop.organisationId} · Version {shop.version} · {shop.expiresAt ? `Ends ${shop.expiresAt}` : "No participation expiry"}</p>
        <p>Discovery consent: {shop.networkOptIn ? "Given" : "Not given"}. Shop profiles and offers require their own publication review.</p>
        {shop.onboarding?.manageComplimentary === true && ["ACTIVE", "SUSPENDED", "CLOSED"].includes(shop.status) &&
          <MembershipPlaces shop={shop} />}
        <div className={styles.row}>
          {["PENDING", "SUSPENDED"].includes(shop.status) && <button disabled={busy || changed} onClick={() => { setReview({ shop, status: "ACTIVE" }); setConfirmed(false); }}>Review activation</button>}
          {shop.status === "ACTIVE" && <button disabled={busy || changed} onClick={() => { setReview({ shop, status: "SUSPENDED" }); setConfirmed(false); }}>Review suspension</button>}
          {shop.status === "ACTIVE" && <button disabled={busy || changed} onClick={() => { setReview({ shop, networkOptIn: !shop.networkOptIn }); setConfirmed(false); }}>Review discovery consent</button>}
          {shop.status !== "CLOSED" && <button className={styles.secondary} disabled={busy || changed} onClick={() => { setReview({ shop, status: "CLOSED" }); setConfirmed(false); }}>Review closure</button>}
        </div>
          {review?.shop.id === shop.id && <section className={styles.panel} aria-label="Review participation change"><h2>{consentReview ? review.networkOptIn ? "Give discovery consent for" : "Remove discovery consent for" : review.status === "ACTIVE" ? "Activate" : review.status === "SUSPENDED" ? "Suspend" : "Close"} {review.shop.name}?</h2>
      <p>{consentReview ? review.networkOptIn ? "With the shop’s permission, allow its separately reviewed shop profile and approved offers to appear in Rewards discovery when Rewards is enabled. This does not publish the shop or any offer, open Rewards or register shoppers." : "Withdraw permission for this shop and its offers to appear in Rewards discovery. Saved records and audit history remain." : review.status === "ACTIVE" ? "This approves the shop’s free participation. Its Rewards tools become available when Rewards is enabled. Global Rewards and registration settings are unchanged; no paid service begins." : review.status === "SUSPENDED" ? "This blocks its Rewards operations. Existing vouchers, receipts and audit history remain saved. Paid radio access is separate." : "This closes participation permanently in this preparation flow. Saved offers, receipts and audit history remain; no account or radio service is deleted."}</p>
      {["SUSPENDED", "CLOSED"].includes(review.status) && <p>Existing complimentary memberships continue until expiry. To end access early, revoke each membership separately.</p>}
      <label className={styles.confirm}><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />I confirm this change for this shop only.</label>
      <div className={styles.row}><button disabled={busy || !confirmed} onClick={() => submit(consentReview ? { operation: "setDiscoveryConsent", organisationId: review.shop.organisationId, expectedVersion: review.shop.version, expectedNetworkOptIn: review.shop.networkOptIn, networkOptIn: review.networkOptIn, confirm: true } : { operation: "transition", organisationId: review.shop.organisationId, expectedVersion: review.shop.version, status: review.status, confirm: true })}>Confirm {consentReview ? "discovery consent" : review.status.toLowerCase()}</button><button className={styles.secondary} disabled={busy} onClick={() => setReview(null)}>Cancel</button></div>
    </section>}
        <ShopSetupSteps shop={shop} /></li>)}</ul>}
      {pagination}
      <p className={styles.small}>Each participating shop has five complimentary places. Revoked places stay assigned. Suspending or closing a shop preserves its history.</p>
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
