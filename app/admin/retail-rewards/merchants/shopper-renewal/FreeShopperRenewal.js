"use client";

import { useEffect, useReducer, useRef, useState } from "react";
import { safeFreeShopperRenewalSnapshot, safeFreeShopperRenewalReview, safeFreeShopperRenewalResult,
  freeShopperRenewalExpiry, freeShopperRenewalAttempt, freeShopperRenewalMessage,
  freeShopperRenewalReducer, initialFreeShopperRenewalState } from "@/lib/retail-rewards/free-shopper-renewal-ui.mjs";
import styles from "../free-merchant.module.css";
import renewalStyles from "./shopper-renewal.module.css";

const endpoint = "/api/admin/retail-rewards/merchants/shopper-renewal";
const transport = (path, options) => fetch(path, options);
const dateLabel = value => new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Malta" }).format(new Date(value));

export default function FreeShopperRenewal({ organisationId, initialSnapshot, request = transport }) {
  const [snapshot, setSnapshot] = useState(() => safeFreeShopperRenewalSnapshot(initialSnapshot, organisationId));
  const [state, dispatch] = useReducer(freeShopperRenewalReducer, undefined, initialFreeShopperRenewalState);
  const [busy, setBusy] = useState(""), [message, setMessage] = useState(() => initialSnapshot?.ok === false ? freeShopperRenewalMessage(initialSnapshot.code) : "");
  const alive = useRef(true), active = useRef(null), epoch = useRef(0), currentOrganisation = useRef(organisationId), errorRef = useRef(null);
  currentOrganisation.current = organisationId;
  const data = snapshot?.organisation.id === organisationId ? snapshot : null;
  const candidates = data?.shoppers.filter(row => row.accepted && row.eligible) || [];
  const review = state.review?.organisationId === organisationId ? state.review : null;
  useEffect(() => { alive.current = true; return () => {
    alive.current = false; epoch.current++; active.current?.controller.abort(); clearTimeout(active.current?.timer); active.current = null;
  }; }, []);
  useEffect(() => { if (message) errorRef.current?.focus(); }, [message]);

  function start(operation) {
    if (active.current) return null;
    const req = { number: ++epoch.current, organisationId, controller: new AbortController() };
    req.timer = setTimeout(() => req.controller.abort(), 20_000);
    active.current = req; setBusy(operation); setMessage(""); return req;
  }
  const current = req => alive.current && epoch.current === req.number && currentOrganisation.current === req.organisationId;
  function finish(req) { clearTimeout(req.timer); if (current(req)) { active.current = null; setBusy(""); } }
  function clearLostAuthority(error) {
    if (!["AUTH_REQUIRED", "UNAUTHENTICATED", "FORBIDDEN"].includes(error.code)) return false;
    setSnapshot(null); dispatch({ type: "refresh" });
    setMessage(`${freeShopperRenewalMessage(error.code)} Refresh saved shoppers after restoring access.`); return true;
  }
  async function send(req, body) {
    const response = await request(body ? endpoint : `${endpoint}?organisationId=${encodeURIComponent(req.organisationId)}`, {
      method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store", redirect: "error", signal: req.controller.signal,
      ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {})
    });
    if (req.controller.signal.aborted) throw Error("Request interrupted");
    if ([401, 403].includes(response?.status)) { const error = Error(); error.code = response.status === 401 ? "AUTH_REQUIRED" : "FORBIDDEN"; throw error; }
    const result = await response.json();
    if (req.controller.signal.aborted) throw Error("Request interrupted");
    if (!response.ok || result?.ok !== true) { const error = Error(); error.code = result?.code; throw error; }
    return result;
  }
  async function refresh() {
    const req = start("refresh"); if (!req) return;
    try {
      const result = safeFreeShopperRenewalSnapshot(await send(req), req.organisationId);
      if (!result) throw Error();
      if (current(req)) { setSnapshot(result); dispatch({ type: "refresh" }); }
    } catch (error) {
      if (current(req)) {
        if (!clearLostAuthority(error)) setMessage(`${freeShopperRenewalMessage(error.code)} Saved shoppers could not be refreshed.`);
      }
    } finally { finish(req); }
  }
  function change(action) {
    if (active.current || state.uncertain || state.saved) return;
    setMessage(""); dispatch(action);
  }
  async function readReview() {
    if (active.current || state.uncertain || state.saved || !candidates.some(row => row.shopperId === state.shopperId)) return;
    let expiresAt;
    try { expiresAt = freeShopperRenewalExpiry(state.expiry); }
    catch (error) { setMessage(error.message); return; }
    const input = { operation: "review", organisationId, shopperId: state.shopperId, expiresAt };
    dispatch({ type: "review", review: null });
    const req = start("review"); if (!req) return;
    try {
      const result = safeFreeShopperRenewalReview(await send(req, input), input);
      const candidate = candidates.find(row => row.shopperId === input.shopperId);
      if (!result || result.email !== candidate?.email || result.displayName !== candidate.displayName || result.membership.expiresAt !== candidate.membershipExpiresAt ||
        result.participation.id !== data.participation.id || result.participation.version !== data.participation.version || result.participation.expiresAt !== data.participation.expiresAt) throw Error();
      if (current(req)) dispatch({ type: "review", review: result });
    } catch (error) { if (current(req) && !clearLostAuthority(error)) setMessage(`${freeShopperRenewalMessage(error.code)} Refresh the saved shoppers before another review.`); }
    finally { finish(req); }
  }
  async function renew(event, retry = false) {
    event?.preventDefault();
    if (active.current || !review || state.saved || !data || !candidates.some(row => row.shopperId === review.shopperId)) return;
    let attempt;
    try {
      if (retry) { if (!state.uncertain || !state.attempt) return; attempt = state.attempt; }
      else {
        if (!state.confirmed || state.uncertain || freeShopperRenewalExpiry(state.expiry) !== review.expiresAt) return;
        attempt = freeShopperRenewalAttempt(state.attempt, review); dispatch({ type: "attempt", attempt });
      }
    } catch (error) { setMessage(error.message); return; }
    const req = start("renew"); if (!req) return;
    try {
      const result = safeFreeShopperRenewalResult(await send(req, attempt.body), attempt, review);
      if (!result) throw Error();
      if (current(req)) dispatch({ type: "saved", saved: result });
    } catch (error) {
      if (current(req) && !clearLostAuthority(error)) {
        dispatch({ type: "uncertain" });
        setMessage(`${freeShopperRenewalMessage(error.code)} A save may have completed. Keep this review open and retry the same renewal, or refresh saved shoppers before starting again.`);
      }
    } finally { finish(req); }
  }

  const locked = !!busy || state.uncertain || !!state.saved;
  return <>
    <p className={styles.notice}>Rewards and the Rewards webhook remain off. Registration remains closed. This saves an existing test membership deadline only; it does not open shopper access or start a rehearsal.</p>
    <section className={styles.panel} aria-labelledby="saved-shoppers-heading">
      <div className={styles.row}><h2 id="saved-shoppers-heading">{data ? `Saved shoppers for ${data.organisation.name}` : "Saved shoppers unavailable"}</h2>
        <button type="button" className={styles.secondary} disabled={!!busy} onClick={refresh}>Refresh saved shoppers</button></div>
      {message && <p className={styles.notice} role="alert" tabIndex={-1} ref={errorRef}>{message}</p>}
      {busy && <p role="status">{busy === "refresh" ? "Reading saved shoppers…" : busy === "review" ? "Checking the selected shopper and deadline…" : "Saving the reviewed membership deadline…"}</p>}
      {data && <>
        <p>Free shop participation: <strong>{data.participation.status.toLowerCase()}</strong>. {data.participation.expiresAt ? `Participation ends ${dateLabel(data.participation.expiresAt)} Malta time.` : "No participation expiry."}</p>
        <p>The shopper keeps their existing password, accepted invitation, wallet and activity history. Trial usage and limits stay unchanged.</p>
        {candidates.length ? <div className={styles.fields}>
          <label>Existing accepted shopper<select className={renewalStyles.select} aria-label="Existing accepted shopper" value={state.shopperId} disabled={locked} onChange={event => change({ type: "select", shopperId: event.target.value })}>
            <option value="">Choose a shopper to review</option>{candidates.map(row => <option key={row.shopperId} value={row.shopperId}>{row.displayName} — {row.email}</option>)}
          </select></label>
          <label>New membership end (Malta time)<input aria-label="New membership end (Malta time)" type="datetime-local" value={state.expiry} disabled={locked} onChange={event => change({ type: "expiry", expiry: event.target.value })} /></label>
          <p className={styles.small}>Choose a fixed deadline within the next two hours and within the shop’s participation period. Review checks current eligibility without saving a change.</p>
          {!state.uncertain && !state.saved && <button type="button" disabled={!!busy || !state.shopperId || !state.expiry} onClick={readReview}>Review renewal</button>}
        </div> : <p>No existing accepted shopper is available for review. Only an expired internal test membership can be renewed here.</p>}
      </>}
    </section>
    {review && !state.saved && <section className={styles.panel} aria-labelledby="review-renewal-heading">
      <h2 id="review-renewal-heading">Review renewal for {review.displayName}</h2><p><strong>{review.email}</strong></p>
      <dl className={renewalStyles.summary}>
        <div><dt>Shop</dt><dd>{data?.organisation.name}</dd></div>
        <div><dt>Saved membership end</dt><dd><time dateTime={review.membership.expiresAt}>{dateLabel(review.membership.expiresAt)} Malta</time></dd></div>
        <div><dt>New membership end</dt><dd><strong><time dateTime={review.expiresAt}>{dateLabel(review.expiresAt)} Malta</time></strong></dd></div>
        <div><dt>Invitation</dt><dd>Accepted — stays accepted</dd></div>
        <div><dt>Free shop participation</dt><dd>Unchanged</dd></div>
      </dl>
      <p className={styles.small}>Shopper ID: {review.shopperId}. Checked {dateLabel(review.checkedAt)} Malta time. This review does not renew sessions, checkout codes or vouchers.</p>
      <form onSubmit={renew}>
        <label className={styles.confirm}><input aria-label="Confirm shopper renewal" type="checkbox" checked={state.confirmed} disabled={locked} onChange={event => change({ type: "confirm", confirmed: event.target.checked })} />
          <span>Renew only {review.email}’s existing internal test membership until {dateLabel(review.expiresAt)} Malta time.</span></label>
        {!state.uncertain && <button type="submit" disabled={!!busy || !state.confirmed}>Confirm membership renewal</button>}
      </form>
      {state.uncertain && <button type="button" disabled={!!busy || !state.attempt} onClick={event => renew(event, true)}>Retry same renewal</button>}
    </section>}
    {review && state.saved && <section className={`${styles.panel} ${renewalStyles.success}`} role="status">
      <h2>Membership deadline saved</h2><p><strong>{review.email}</strong>: membership now ends <time dateTime={state.saved.expiresAt}>{dateLabel(state.saved.expiresAt)} Malta time</time>.</p>
      <p>The existing membership was renewed. Free shop participation, password, accepted invitation, wallet, trial usage and history are unchanged. Rewards and its webhook remain off.</p>
      <p>No sign-in, wallet access or checkout has been verified. End-to-end test: <strong>NOT_VERIFIED</strong>.</p>
    </section>}
    <p className={styles.small}>This preparation does not take a payment, reset credentials, create an invitation or change radio, players or streams.</p>
  </>;
}
