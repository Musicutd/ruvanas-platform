"use client";
import { useEffect, useRef, useState } from "react";
import { safeUnpaidShopperInspection, safeUnpaidShopperPrepared, safeUnpaidShopperInvitation, unpaidShopperPreparationMessage } from "@/lib/retail-rewards/unpaid-shopper-preparation-ui.mjs";
import styles from "@/app/admin/organisations/new-client-admin/client-admin.module.css";

const endpoint = "/api/admin/retail-rewards/preparation/unpaid-shopper";
const transport = (path, options) => fetch(path, options);
export default function UnpaidShopperPreparation({ organisationId, initialSnapshot, request = transport }) {
  const [snapshot, setSnapshot] = useState(() => safeUnpaidShopperInspection(initialSnapshot, organisationId));
  const [returnToFreeShops] = useState(snapshot?.freeMerchant === true);
  const [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const [invitation, setInvitation] = useState(null), [reviewRequired, setReviewRequired] = useState(false);
  const inFlight = useRef(false), alive = useRef(true), active = useRef(null), currentOrganisation = useRef(organisationId);
  currentOrganisation.current = organisationId;
  const data = snapshot?.organisationId === organisationId ? snapshot : null;
  const code = invitation?.organisationId === organisationId ? invitation : null;
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; active.current?.abort(); };
  }, []);
  useEffect(() => {
    if (!invitation) return;
    const remaining = invitation.displayDeadline - performance.now();
    const timer = setTimeout(() => setInvitation(null), Math.max(0, Math.min(remaining, 30 * 60_000)));
    return () => clearTimeout(timer);
  }, [invitation]);

  async function mutate(input, form) {
    if (inFlight.current || reviewRequired || !data?.configurationReady) return;
    const target = organisationId, controller = new AbortController(), requestStarted = performance.now(); active.current = controller;
    const current = () => alive.current && currentOrganisation.current === target;
    inFlight.current = true; setBusy(true); setMessage(""); setInvitation(null);
    const timer = setTimeout(() => controller.abort(), 45_000);
    try {
      const response = await request(endpoint, { method: "POST", credentials: "same-origin", redirect: "error", signal: controller.signal,
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...input, organisationId: target }) });
      if (!current()) return;
      if (controller.signal.aborted) throw Error("Request expired");
      if ([401, 403].includes(response.status)) {
        setSnapshot(null); setReviewRequired(true); setMessage(unpaidShopperPreparationMessage(response.status === 401 ? "AUTH_REQUIRED" : "FORBIDDEN")); return;
      }
      const result = await response.json(); if (!current()) return;
      if (controller.signal.aborted) throw Error("Request expired");
      if (!response.ok || result?.ok !== true) {
        const errorCode = typeof result?.code === "string" ? result.code : "UNAVAILABLE";
        setMessage(unpaidShopperPreparationMessage(errorCode));
        if (!["INVALID_REQUEST", "RATE_LIMITED"].includes(errorCode)) setReviewRequired(true);
        if (["AUTH_REQUIRED", "FORBIDDEN", "PREPARATION_UNAVAILABLE"].includes(errorCode)) setSnapshot(null);
        return;
      }
      if (input.operation === "prepare") {
        const safe = safeUnpaidShopperPrepared(result, { ...input, organisationId: target });
        if (!safe || data.shoppers.some(row => row.shopperId === safe.shopper.id || row.customerId === safe.binding.customerId || row.email === safe.shopper.email)) throw Error("Unverified saved result");
        setSnapshot({ ...data, shoppers: [...data.shoppers, { shopperId: safe.shopper.id, email: safe.shopper.email,
          displayName: safe.shopper.displayName, status: "DISABLED", accountId: safe.binding.accountId, customerId: safe.binding.customerId,
          invitationStatus: "NONE", invitationExpiresAt: null, membershipPresent: false }] });
        setMessage("Unpaid shopper prepared. The account is disabled, with no membership or payment. You can prepare its invitation separately below.");
      } else {
        const safe = safeUnpaidShopperInvitation(result, input.shopperId, target);
        // Server timestamps bound the lifetime; a browser wall clock cannot
        // invalidate a fresh full-duration response. Subtract the entire request
        // duration conservatively, and hide the code using monotonic time only.
        const receivedAt = performance.now(), elapsed = receivedAt - requestStarted;
        const remaining = safe ? Date.parse(safe.invitationExpiresAt) - Date.parse(safe.checkedAt) - elapsed : 0;
        if (!Number.isFinite(elapsed) || elapsed < 0 || elapsed >= 45_000 || !safe || remaining <= 0) throw Error("Unverified invitation");
        setInvitation({ ...safe, displayDeadline: receivedAt + remaining });
        setSnapshot({ ...data, shoppers: data.shoppers.map(row => row.shopperId === input.shopperId
          ? { ...row, invitationStatus: "PENDING", invitationExpiresAt: safe.invitationExpiresAt } : row) });
        setMessage("One-time invitation prepared. Rewards remains off; no membership has been granted.");
      }
      form?.reset();
    } catch { if (current()) { setReviewRequired(true); setMessage(unpaidShopperPreparationMessage("UNAVAILABLE")); } }
    finally { clearTimeout(timer); inFlight.current = false; active.current = null; if (current()) setBusy(false); }
  }
  function prepare(event) {
    event.preventDefault(); const form = event.currentTarget, values = new FormData(form);
    if (values.get("confirmCreate") !== "on") { setMessage("Confirm the disabled unpaid shopper setup first."); return; }
    return mutate({ operation: "prepare", email: String(values.get("email") || "").trim().toLowerCase(),
      displayName: String(values.get("displayName") || "").trim(), customerId: String(values.get("customerId") || "").trim(), confirmCreate: true }, form);
  }
  function issue(event, shopperId) {
    event.preventDefault(); const form = event.currentTarget;
    if (new FormData(form).get("confirmIssue") !== "on") { setMessage("Confirm the one-time invitation first."); return; }
    return mutate({ operation: "issueInvitation", shopperId, confirmIssue: true }, form);
  }

  return <section className={styles.page}>
    {returnToFreeShops ? <a href="/admin/retail-rewards/merchants">← Free Rewards shops</a>
      : <a href={`/admin/retail-rewards/preparation?organisationId=${encodeURIComponent(organisationId)}`}>← Test shop preparation</a>}
    <h1>Prepare an unpaid test shopper</h1>
    {data && <p>Test shop: <strong>{data.organisation.name}</strong></p>}
    {data?.freeMerchant && <p>The shop stays free. Only the shopper tests a subscription. No Retail Radio trial is required.</p>}
    <p>Prepare a separate applicant for a private Stripe sandbox test. The applicant starts disabled and has no membership. Existing shoppers keep their accounts and history.</p>
    <p>Rewards is off. Registration remains closed. This screen does not open a rehearsal or take a payment.</p>
    {message && <p className={styles.error} role="status">{message}</p>}
    <p><a href={`/admin/retail-rewards/preparation/unpaid-shopper?organisationId=${encodeURIComponent(organisationId)}`}>Refresh saved applicants →</a></p>
    {reviewRequired && <p role="alert">Refresh the saved applicants before retrying. An interrupted request may have been saved.</p>}
    {code && <section className={styles.panel} aria-labelledby="invitation-heading">
      <h2 id="invitation-heading">One-time invitation code</h2>
      <p>Shown only after this request. Share privately with this applicant. No email has been sent.</p>
      <textarea readOnly aria-label="One-time invitation code" value={code.invitationToken} autoComplete="off" spellCheck={false} rows={3} />
      <p>Expires <time dateTime={code.invitationExpiresAt}>{code.invitationExpiresAt}</time>. The shopper enters the code at <a href="/rewards/accept-invitation">Accept shopper invitation</a> during a separately authorised test.</p>
      <p>Accepting this invitation grants no membership or voucher access. Any payment must use the configured Stripe sandbox.</p>
      <button type="button" onClick={() => setInvitation(null)}>Hide code</button>
    </section>}
    {data && <>
      {!data.configurationReady && <p role="status">Stripe sandbox preparation is not configured. Check the test account and monthly price. For optional yearly billing, use EUR for both plans and set a separate yearly price ID and the full yearly amount in cents. Do not enter API keys here.</p>}
      <section className={styles.panel} aria-labelledby="saved-applicants-heading">
        <h2 id="saved-applicants-heading">Saved unpaid test applicants</h2>
        {!data.shoppers.length && <p>No unpaid test applicants have been prepared for this shop.</p>}
        {data.shoppers.map(row => <article key={row.shopperId}>
          <h3>{row.displayName}</h3><p>{row.email} · {row.status.toLowerCase()} · invitation {row.invitationStatus.toLowerCase()}</p>
          <p>Sandbox customer: <code>{row.customerId}</code> · {row.membershipPresent ? "Membership record present" : "No membership"}</p>
          {row.status === "DISABLED" && !row.membershipPresent && row.invitationStatus !== "ACCEPTED" && <form method="post" action={endpoint} onSubmit={event => issue(event, row.shopperId)}>
            <fieldset disabled={busy || reviewRequired || !data.configurationReady}>
              <label className={styles.confirm}><input type="checkbox" name="confirmIssue" required />
                <span>Prepare a 30-minute invitation for {row.email}. This replaces any pending code and grants no membership.</span></label>
              <button type="submit">Prepare one-time invitation</button>
            </fieldset>
          </form>}
        </article>)}
        <p>Saved records do not prove a signed-in shopper, a payment or usable checkout access.</p>
      </section>
      <form method="post" action={endpoint} onSubmit={prepare} className={styles.panel}>
        <noscript>Enable JavaScript to prepare an unpaid test shopper.</noscript>
        <fieldset disabled={busy || reviewRequired || !data.configurationReady} className={styles.fields}>
          <legend>New unpaid applicant</legend>
          <label>Shopper name<input name="displayName" minLength={2} maxLength={80} required autoComplete="off" /></label>
          <label>Separate test email<input name="email" type="email" maxLength={254} required autoComplete="off" /></label>
          <label>Unused Stripe sandbox customer ID<input name="customerId" pattern="cus_[A-Za-z0-9]+" maxLength={164} placeholder="cus_…" required autoComplete="off" /></label>
          <p className={styles.help}>Use a new test customer in the configured sandbox. We verify the account, each configured price and the unused customer before saving.</p>
          <label className={styles.confirm}><input type="checkbox" name="confirmCreate" required />
            <span>Prepare this separate disabled applicant and its sandbox binding, without membership, credentials or payment.</span></label>
          <button type="submit">{busy ? "Preparing…" : "Prepare unpaid shopper"}</button>
        </fieldset>
      </form>
    </>}
  </section>;
}
