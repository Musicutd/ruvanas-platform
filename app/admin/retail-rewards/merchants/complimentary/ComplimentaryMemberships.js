"use client";

import { useEffect, useRef, useState } from "react";
import { complimentaryDenied, complimentarySnapshotSchema } from "@/lib/retail-rewards/complimentary-contracts.mjs";
import { canonicalEmailSchema } from "@/lib/retail-rewards/shopper-auth-contracts.mjs";
import styles from "../free-merchant.module.css";
import ui from "./complimentary.module.css";

const endpoint = "/api/admin/retail-rewards/merchants/complimentary";
const transport = (path, options) => fetch(path, options);
const time = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Malta" });
const labels = {
  empty: "Unassigned", scheduled: "Scheduled", assigned: "Assigned", invited: "Invited",
  accepted: "Accepted", revoked: "Revoked", expired: "Expired"
};

function message(code, saving = false) {
  if (code === "RATE_LIMITED") return "Please wait a moment before trying again.";
  const known = complimentaryDenied(code);
  if (known.code !== "UNAVAILABLE") return known.error;
  return saving ? "The change may have saved. Refresh to check before trying again. Reissue any lost invitation code."
    : "Memberships could not be loaded. Please refresh.";
}

function permitted(data, row, operation) {
  if (operation === "assign") return data.canAssign && row.status === "empty";
  if (operation === "invite") return data.canInvite && ["assigned", "invited"].includes(row.status);
  return operation === "revoke" && ["scheduled", "assigned", "invited", "accepted"].includes(row.status);
}

// Keep the single-use token separate from the list. Only show it for the exact
// shop, recipient and grant the admin just confirmed.
function verifiedResult(raw, organisationId, body, recipient) {
  const parsed = complimentarySnapshotSchema.safeParse(raw);
  if (!parsed.success || parsed.data.organisationId !== organisationId) return null;
  const { invitation, ...data } = parsed.data;
  if (body?.operation !== "invite" && invitation) return null;
  if (body) {
    const row = data.slots.find(item => item.slot === body.slot);
    if (!row || row.email !== recipient || (body.grantId && row.grantId !== body.grantId)) return null;
    if (body.operation === "assign" && !["scheduled", "assigned"].includes(row.status)) return null;
    if (body.operation === "revoke" && row.status !== "revoked") return null;
    if (body.operation === "invite" && (!data.canInvite || row.status !== "invited" || invitation?.slot !== row.slot ||
      !row.invitationId || row.invitationId === body.expectedInvitationId ||
      Date.parse(invitation.expiresAt) <= Date.parse(data.startsAt))) return null;
  }
  return { data, invitation };
}

export default function ComplimentaryMemberships({ organisationId, initialSnapshot, request = transport }) {
  const [snapshot, setSnapshot] = useState(() => verifiedResult(initialSnapshot, organisationId)?.data);
  const [review, setReview] = useState(null);
  const [invitation, setInvitation] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState(() => snapshot ? "" : message(initialSnapshot?.code));
  const active = useRef(null), feedback = useRef(null), firstField = useRef(null), opener = useRef(null);
  const data = snapshot?.organisationId === organisationId ? snapshot : null;
  const remaining = data?.slots.filter(row => row.status === "empty").length;
  const email = review?.operation === "assign" ? canonicalEmailSchema.safeParse(review.email).data : review?.email;
  const duplicate = review?.operation === "assign" && email && data?.slots.some(row => row.email === email);
  const emailError = duplicate ? message("EMAIL_EXISTS") : review?.email && !email ? "Enter a complete email address." : "";
  const locked = busy || !!invitation;

  useEffect(() => () => {
    active.current?.abort();
    active.current = null;
  }, [organisationId]);
  useEffect(() => {
    if (error || notice || invitation) feedback.current?.focus();
  }, [error, notice, invitation]);
  useEffect(() => {
    if (review) firstField.current?.focus();
    else if (opener.current) { opener.current.focus(); opener.current = null; }
  }, [review?.slot]);
  useEffect(() => {
    if (!invitation) return;
    const dismiss = () => setInvitation(null);
    window.addEventListener("pagehide", dismiss);
    return () => window.removeEventListener("pagehide", dismiss);
  }, [invitation]);

  function begin(event, row, operation) {
    if (active.current || review || locked || !permitted(data, row, operation)) return;
    opener.current = event.currentTarget;
    setNotice("");
    setReview({ slot: row.slot, operation, email: row.email || "", confirmed: false });
  }

  async function send(event) {
    event?.preventDefault();
    if (active.current || locked) return;
    let body;
    if (event) {
      const row = data?.slots.find(item => item.slot === review?.slot);
      if (!row || !review.confirmed || !email || emailError || !permitted(data, row, review.operation)) return;
      body = { operation: review.operation, organisationId, slot: row.slot, confirm: true,
        ...(review.operation === "assign" ? { email } : { grantId: row.grantId }),
        ...(review.operation === "invite" ? { expectedInvitationId: row.invitationId } : {}) };
    }
    const controller = new AbortController();
    active.current = controller;
    const timer = setTimeout(() => controller.abort(), 20_000);
    setBusy(true); setNotice(""); setError("");
    try {
      const response = await request(body ? endpoint : `${endpoint}?organisationId=${encodeURIComponent(organisationId)}`, {
        method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store", redirect: "error", signal: controller.signal,
        ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {})
      });
      if ([401, 403].includes(response.status)) throw Error(response.status === 401 ? "AUTH_REQUIRED" : "FORBIDDEN");
      const raw = await response.json();
      if (!response.ok || raw?.ok !== true) throw Error(raw?.code);
      const result = verifiedResult(raw, organisationId, body, email);
      if (!result || controller.signal.aborted) throw Error();
      if (active.current !== controller) return;
      setSnapshot(result.data);
      if (result.invitation) setInvitation({ ...result.invitation, email });
      else if (body?.operation === "assign") setNotice(`Place ${body.slot} assigned to ${email}. No email was sent.`);
      else if (body?.operation === "revoke") setNotice(`Membership revoked for ${email}. Place ${body.slot} stays used.`);
      else setNotice("Memberships refreshed.");
    } catch (problem) {
      if (active.current !== controller) return;
      // A timed-out save may have succeeded. Require a fresh read before another change.
      setSnapshot(null);
      setError(body?.operation === "invite" && problem?.message === "CONFLICT"
        ? "This membership changed. Refresh memberships and check the invitation before issuing another code."
        : message(problem?.message, !!body));
    } finally {
      clearTimeout(timer);
      if (active.current === controller) {
        active.current = null;
        opener.current = null;
        setReview(null); setBusy(false);
      }
    }
  }

  return <section className={`${styles.panel} ${ui.panel}`} aria-labelledby="membership-shop">
    <div className={styles.row}>
      <h2 id="membership-shop">{data?.shopName || "Shop memberships"}</h2>
      <button type="button" className={styles.secondary} disabled={locked || !!review} onClick={() => send()}>Refresh memberships</button>
    </div>
    {error && <p className={styles.notice} role="alert" ref={feedback} tabIndex={-1}>{error}</p>}
    {busy && <p role="status">{review ? "Saving changes…" : "Refreshing memberships…"}</p>}
    {data && <>
      <p className={styles.small}>Workspace {organisationId}</p>
      <div className={ui.summary}>
        <strong>{5 - remaining} of 5 places used</strong>
        <span className={ui.meter} aria-hidden="true">{data.slots.map((row, i) => <span key={row.slot} className={i < 5 - remaining ? ui.used : undefined} />)}</span>
      </div>
      <p>Use a new shopper email for each place. Assignments are permanent, even after revocation.</p>
      <p className={styles.small}>{data.canInvite
        ? "Issue a code for each shopper and share it privately. No email is sent."
        : "Invitations are available from 21 March 2027 through 20 March 2028 when shopper sign-in is open. No email is sent."}
        {!!remaining && !data.canAssign && " New assignments are currently closed for this shop."}</p>
      {notice && <p role="status" tabIndex={-1} ref={feedback} className={ui.success}>{notice}</p>}
      {invitation && <section ref={feedback} tabIndex={-1} className={ui.success} aria-labelledby="invitation-heading">
        <h3 id="invitation-heading">One-time invitation for {invitation.email}</h3>
        <p>This code is shown once. Share it privately with this shopper only. No email was sent.</p>
        <label>Invitation code<textarea readOnly autoComplete="off" spellCheck={false} rows={3} value={invitation.token} onFocus={event => event.target.select()} /></label>
        <p>The shopper enters it at <a href="/rewards/accept-invitation">/rewards/accept-invitation</a> before <time dateTime={invitation.expiresAt}>{time.format(new Date(invitation.expiresAt))} Malta time</time>. Keep the code out of the link.</p>
        <button type="button" className={styles.secondary} onClick={() => { setInvitation(null); setNotice("Invitation code dismissed."); }}>Dismiss code</button>
      </section>}
      <ol className={ui.list} aria-label="Complimentary membership places">
        {data.slots.map(row => {
          const editing = review?.slot === row.slot;
          const assign = editing && review.operation === "assign";
          const revoke = editing && review.operation === "revoke";
          const inviteLabel = row.status === "invited" ? "Reissue code" : "Issue code";
          return <li key={row.slot}>
            <div className={ui.place}>
              <div className={ui.recipient}>
                <div className={ui.line}><strong>Place {row.slot}</strong><span className={ui.status} data-status={row.status}>{labels[row.status]}</span></div>
                {row.email && <span>{row.email}</span>}
              </div>
              <div className={ui.actions}>
                {permitted(data, row, "assign") && <button type="button" aria-label={`Assign place ${row.slot}`} onClick={event => begin(event, row, "assign")} disabled={locked || !!review}>Assign</button>}
                {permitted(data, row, "invite") && <button type="button" aria-label={`${inviteLabel} for ${row.email}`} onClick={event => begin(event, row, "invite")} disabled={locked || !!review}>{inviteLabel}</button>}
                {permitted(data, row, "revoke") && <button type="button" aria-label={`Revoke membership for ${row.email}`} className={ui.revoke} onClick={event => begin(event, row, "revoke")} disabled={locked || !!review}>Revoke</button>}
              </div>
            </div>
            {editing && <form className={ui.review} onSubmit={send} method="post" action={endpoint} aria-labelledby="confirm-title">
              <h3 id="confirm-title">{assign ? `Assign place ${row.slot}` : revoke ? "Revoke membership?" : `${inviteLabel}?`}</h3>
              {assign && <div className={styles.fields}><label>New shopper email
                <input ref={firstField} type="email" name="email" autoComplete="off" spellCheck={false} autoCapitalize="none" maxLength={254} required disabled={busy}
                  aria-invalid={!!emailError} aria-describedby={emailError ? "email-error" : undefined}
                  value={review.email} onChange={event => setReview({ ...review, email: event.target.value, confirmed: false })} />
              </label>{emailError && <span id="email-error" className={ui.invalid} role="status">{emailError}</span>}</div>}
              {revoke && <p>This ends the shopper’s complimentary access and cancels any pending invitation. The place cannot be reused.</p>}
              {!assign && !revoke && <p>{row.status === "invited" && "The previous code will stop working. "}The new code will appear once for you to share privately. No email will be sent.</p>}
              <label className={styles.confirm}>
                <input ref={assign ? undefined : firstField} type="checkbox" required disabled={busy || !email || !!emailError} checked={review.confirmed}
                  onChange={event => setReview({ ...review, confirmed: event.target.checked })} />
                <span>{assign ? "Permanently assign this place to" : revoke ? "Revoke the membership for" : "Create a private code for"} <strong>{email || "this shopper"}</strong> at {data.shopName}.</span>
              </label>
              <div className={styles.row}>
                <button type="submit" className={revoke ? ui.revoke : undefined} disabled={busy || !review.confirmed || !email || !!emailError}>
                  {assign ? "Confirm assignment" : revoke ? "Confirm revocation" : "Confirm invitation"}
                </button>
                <button type="button" disabled={busy} className={styles.secondary} onClick={() => setReview(null)}>Cancel</button>
              </div>
            </form>}
          </li>;
        })}
      </ol>
    </>}
  </section>;
}
