"use client";

import { useEffect, useRef, useState } from "react";
import { canonicalEmailSchema, shopperPasswordSchema } from "@/lib/retail-rewards/shopper-auth-contracts.mjs";
import styles from "./shopper-auth.module.css";

const unavailable = "Shopper password recovery is unavailable right now. Please try again later.";
const invalidLink = "This link is incomplete, expired or already used. Request a new link to reset your shopper password.";

export default function ShopperRecoveryClient({ mode }) {
  const reset = mode === "reset";
  const token = useRef(null);
  const pending = useRef(null);
  const message = useRef(null);
  const [stage, setStage] = useState(reset ? "reading" : "ready");
  const [error, setError] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");

  useEffect(() => {
    // Read the private fragment once, including under React Strict Mode.
    if (reset && token.current === null) {
      const fragment = window.location.hash;
      token.current = "";
      try {
        if (fragment || window.location.search) window.history.replaceState(null, "", window.location.pathname);
        token.current = /^#token=([a-f0-9]{64})$/.exec(fragment)?.[1] || "";
      } catch {
        // Never allow submission while the fragment remains in the URL.
        window.location.replace("/rewards/reset-password");
        return;
      }
      setStage(token.current ? "ready" : "invalid");
    }
    function clearOnLeave() {
      pending.current?.abort();
      pending.current = null;
      token.current = "";
      setPassword(""); setConfirmation(""); setEmail("");
      setError("");
      setStage(reset ? "invalid" : "ready");
    }
    window.addEventListener("pagehide", clearOnLeave);
    return () => {
      window.removeEventListener("pagehide", clearOnLeave);
      pending.current?.abort();
      pending.current = null;
    };
  }, [reset]);
  useEffect(() => { message.current?.focus(); }, [stage, error]);

  async function submit(event) {
    event.preventDefault();
    if (stage !== "ready" || pending.current) return;
    setError("");
    let body;
    if (reset) {
      if (!token.current) { setStage("invalid"); return; }
      if (!shopperPasswordSchema.safeParse(password).success) {
        setError("Use at least 15 characters and no more than 72 UTF-8 bytes. Some characters use more than one byte.");
        return;
      }
      if (password !== confirmation) { setError("Enter the same password in both fields."); return; }
      body = { token: token.current, password };
    } else {
      const parsed = canonicalEmailSchema.safeParse(email);
      if (!parsed.success) { setError("Enter a valid shopper email address."); return; }
      body = { email: parsed.data };
    }
    const controller = new AbortController();
    pending.current = controller;
    setStage("busy");
    const timeout = setTimeout(() => controller.abort(), 20_000);
    try {
      const path = reset ? "/api/rewards/auth/password-recovery/reset" : "/api/rewards/auth/password-recovery/request";
      // The API checks Origin. Send only the origin, never the page URL.
      const response = await fetch(path, {
        method: "POST", cache: "no-store", mode: "same-origin", redirect: "error", referrerPolicy: "strict-origin",
        headers: { "Content-Type": "application/json" }, signal: controller.signal, body: JSON.stringify(body)
      });
      const result = await response.json();
      if (pending.current !== controller) return;
      if (controller.signal.aborted) throw new Error("TIMEOUT");
      if (response.ok && result?.ok === true) {
        token.current = "";
        setEmail("");
        setStage("complete");
      } else if (reset && result?.code === "RESET_UNAVAILABLE") {
        token.current = "";
        setStage("invalid");
      } else {
        setStage("ready");
        if (result?.code === "RATE_LIMITED") setError("Too many attempts. Please wait before trying again.");
        else if (reset && result?.code === "PASSWORD_UNCHANGED") setError("Choose a password different from your current password.");
        else if (result?.code === "INVALID_REQUEST") setError("Check what you entered and try again.");
        else setError(unavailable);
      }
    } catch {
      if (pending.current === controller) { setStage("ready"); setError(unavailable); }
    } finally {
      clearTimeout(timeout);
      if (pending.current === controller) {
        pending.current = null;
        setPassword(""); setConfirmation("");
      }
    }
  }

  const busy = stage === "busy";
  return <main className={`${styles.page} ${styles.recovery}`}>
    <header className={styles.header}><div className={styles.headerInner}>
      <a href="/rewards" className={styles.brand}><span>RUVANAS</span><strong>Rewards</strong></a>
      <span className={styles.badge}>Shopper</span>
    </div></header>
    <div className={styles.layout}>
      <section className={styles.intro}>
        <p className={styles.eyebrow}>SHOPPER ACCOUNT</p>
        <h1>{reset ? "Reset your password." : "Forgot your password?"}</h1>
        <p>{reset ? "Choose a new password for your Rewards shopper account." : "Enter the email address you used to accept your shopper invitation."} Shop owners and cashiers have a separate sign-in.</p>
      </section>
      <section className={styles.card} aria-labelledby="recovery-heading">
        <p className={styles.eyebrow}>PASSWORD RECOVERY</p>
        <h2 id="recovery-heading">{stage === "complete" ? (reset ? "Password updated" : "Check your inbox")
          : stage === "invalid" ? "Request a fresh link" : reset ? "Choose a new password" : "Get a private reset link"}</h2>
        {stage === "reading" && <p className={styles.cardLead} role="status">Opening your link…</p>}
        {stage === "invalid" && <p ref={message} tabIndex={-1} role="alert" className={styles.error}>{invalidLink}</p>}
        {stage === "complete" && <p ref={message} tabIndex={-1} role="status" className={styles.success}>
          {reset ? "Sign in again using your new shopper password. If you were at checkout, open your voucher to get a fresh code."
            : "If this email belongs to an eligible shopper, look for a private link in your inbox or junk folder. Use the latest link before it expires. It works once."}
        </p>}
        {(stage === "ready" || busy) && <form method="post" noValidate onSubmit={submit} aria-busy={busy}>
          {reset ? <>
            <label className={styles.field}>New password
              <input type="password" autoComplete="new-password" value={password} disabled={busy} required
                onChange={event => setPassword(event.target.value)} aria-describedby="new-password-help" />
            </label>
            <p id="new-password-help" className={styles.help}>Use at least 15 characters, up to 72 UTF-8 bytes. A memorable phrase works well. Some characters use more than one byte.</p>
            <label className={styles.field}>Confirm new password
              <input type="password" autoComplete="new-password" value={confirmation} disabled={busy} required
                onChange={event => setConfirmation(event.target.value)} />
            </label>
          </> : <label className={styles.field}>Shopper email
            <input type="email" inputMode="email" autoComplete="username" autoCapitalize="none" spellCheck={false}
              maxLength={254} required disabled={busy} value={email} onChange={event => setEmail(event.target.value)} />
          </label>}
          {error && <p ref={message} tabIndex={-1} role="alert" className={styles.error}>{error}</p>}
          <button type="submit" className={styles.submit} disabled={busy}>{busy ? "Please wait…" : reset ? "Reset password" : "Send reset link"}</button>
        </form>}
        {(stage === "invalid" || (!reset && stage === "complete")) &&
          <p className={styles.switchLink}><a href="/rewards/forgot-password">Request another link</a></p>}
        <p className={styles.switchLink}><a href="/rewards/sign-in">Back to shopper sign-in</a></p>
        <div className={styles.privateNote}><strong>{reset ? "After you reset your password" : "First time signing in?"}</strong>
          {!reset && <p>If you have a new invitation code, <a href="/rewards/accept-invitation">accept your invitation</a> to set your first password.</p>}
          <p>{reset ? "Resetting your password signs you out on all devices and cancels outstanding checkout codes. Your vouchers and membership stay the same." : "Resetting your password does not create an account or extend your membership."}</p>
        </div>
      </section>
    </div>
  </main>;
}
