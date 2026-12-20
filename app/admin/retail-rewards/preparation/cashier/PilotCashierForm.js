"use client";

import { useEffect, useRef, useState } from "react";
import { safePilotCashierInspection, safePilotCashierCreated, pilotCashierMessage } from "@/lib/retail-rewards/pilot-cashier-ui.mjs";
import styles from "@/app/admin/organisations/new-client-admin/client-admin.module.css";

const endpoint = "/api/admin/retail-rewards/preparation/cashier";
const transport = (path, options) => fetch(path, options);
export default function PilotCashierForm({ organisationId, initialSnapshot, request = transport }) {
  const form = useRef(null), inFlight = useRef(false), alive = useRef(true), active = useRef(null);
  const [snapshot, setSnapshot] = useState(() => safePilotCashierInspection(initialSnapshot, organisationId));
  const [returnToFreeShops] = useState(snapshot?.freeMerchant === true);
  const [saving, setSaving] = useState(false), [message, setMessage] = useState("");
  const [created, setCreated] = useState(null), [reviewRequired, setReviewRequired] = useState(false);
  const data = snapshot?.organisation.id === organisationId ? snapshot : null;
  const refreshPath = `/admin/retail-rewards/preparation/cashier?organisationId=${encodeURIComponent(organisationId)}`;
  function clearPasswords() {
    for (const name of ["password", "confirmPassword"]) {
      const input = form.current?.elements.namedItem(name); if (input) input.value = "";
    }
  }
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; active.current?.abort(); clearPasswords(); };
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (inFlight.current || created || reviewRequired || !data) return;
    const fields = new FormData(form.current), password = fields.get("password");
    if (typeof password !== "string" || password !== fields.get("confirmPassword")) {
      setMessage("The passwords do not match."); clearPasswords(); return;
    }
    if ([...password].length < 15 || new TextEncoder().encode(password).byteLength > 72 || password.includes("\0") || !password.isWellFormed()) {
      setMessage("Use at least 15 characters and no more than 72 UTF-8 bytes for the password."); clearPasswords(); return;
    }
    const email = String(fields.get("email") || "").trim().toLowerCase();
    const name = String(fields.get("name") || "").trim();
    const controller = new AbortController(); active.current = controller;
    inFlight.current = true; setSaving(true); setMessage("");
    // A timeout cannot establish whether a write committed. Require a saved-state review afterward.
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await request(endpoint, { method: "POST", credentials: "same-origin", redirect: "error", signal: controller.signal,
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ organisationId, name, email, password,
          confirmCreate: fields.get("confirmCreate") === "on" }) });
      if (!alive.current) return;
      if (response.status === 401 || response.status === 403) {
        setSnapshot(null); setReviewRequired(true); setMessage(pilotCashierMessage(response.status === 401 ? "AUTH_REQUIRED" : "FORBIDDEN")); return;
      }
      const result = await response.json(); if (!alive.current) return;
      if (!response.ok || result?.ok !== true) {
        const code = typeof result?.code === "string" ? result.code : "UNAVAILABLE";
        setMessage(pilotCashierMessage(code));
        if (!["INVALID_REQUEST", "RATE_LIMITED"].includes(code)) setReviewRequired(true);
        if (["AUTH_REQUIRED", "FORBIDDEN", "PREPARATION_UNAVAILABLE"].includes(code)) setSnapshot(null);
        return;
      }
      const safe = safePilotCashierCreated(result, organisationId);
      if (!safe || safe.cashier.name !== name || safe.cashier.email !== email) throw new Error("Unverified saved result");
      form.current?.reset(); setCreated(safe); setSnapshot({ ...data, cashiers: [...data.cashiers, safe.cashier] });
    } catch {
      if (alive.current) { setMessage(pilotCashierMessage("UNAVAILABLE")); setReviewRequired(true); }
    } finally {
      clearTimeout(timer); clearPasswords(); inFlight.current = false; active.current = null;
      if (alive.current) setSaving(false);
    }
  }

  return <section className={styles.page}>
    {returnToFreeShops ? <a href="/admin/retail-rewards/merchants">← Free Rewards shops</a>
      : <a href={`/admin/retail-rewards/preparation?organisationId=${encodeURIComponent(organisationId)}`}>← Test shop preparation</a>}
    <h1>Prepare a pilot cashier</h1>
    {data && <p><strong>{data.organisation.name}</strong></p>}
    {data?.freeMerchant && <p>This shop participates in Rewards for free. No Retail Radio subscription is required.</p>}
    <p>Prepare a separate cashier account while Rewards stays off. The shop owner can assign checkout permissions separately during an approved rehearsal.</p>
    {message && <p className={styles.error} role="alert">{message}</p>}
    {data && <section className={styles.panel} aria-labelledby="saved-cashiers-heading">
      <h2 id="saved-cashiers-heading">Saved pilot cashiers</h2>
      <p>Review these accounts before retrying a result that could not be confirmed.</p>
      {data.cashiers.length ? <ul>{data.cashiers.map(cashier => <li key={cashier.id}>
        <strong>{cashier.name}</strong> · {cashier.email} · Viewer account
      </li>)}</ul> : <p>No pilot cashiers have been prepared here.</p>}
      <p>These saved accounts do not prove an active session or checkout access.</p>
    </section>}
    <p><a href={refreshPath}>Refresh saved cashier accounts →</a></p>
    {created ? <section className={styles.panel} role="status">
      <h2>Pilot cashier prepared</h2>
      <p>{created.cashier.name} · {created.cashier.email}</p>
      <p>No checkout access was granted. Rewards remains off and existing accounts are unchanged.</p>
    </section> : data && <form ref={form} method="post" action={endpoint} onSubmit={submit} className={styles.panel}>
      <noscript>Enable JavaScript to prepare a cashier using this form.</noscript>
      <fieldset disabled={saving || reviewRequired} className={styles.fields}>
        <legend>New cashier account</legend>
        <label>Cashier name<input name="name" type="text" minLength={2} maxLength={100} required autoComplete="off" /></label>
        <label>Cashier email<input name="email" type="email" maxLength={254} required autoComplete="off" /></label>
        <label>New password<input name="password" type="password" minLength={15} maxLength={72} required autoComplete="new-password" aria-describedby="cashier-password-help" /></label>
        <p id="cashier-password-help" className={styles.help}>At least 15 characters; maximum 72 UTF-8 bytes. Enter it here privately.</p>
        <label>Confirm password<input name="confirmPassword" type="password" minLength={15} maxLength={72} required autoComplete="new-password" /></label>
        <label className={styles.confirm}><input name="confirmCreate" type="checkbox" required />
          <span>Create this new Viewer account for this test shop. Checkout access remains a separate approval.</span></label>
        <button type="submit">{saving ? "Preparing…" : "Prepare cashier account"}</button>
      </fieldset>
      <p className={styles.help}>Existing accounts cannot be changed here. No invitation email is sent. Registration remains closed.</p>
    </form>}
  </section>;
}
