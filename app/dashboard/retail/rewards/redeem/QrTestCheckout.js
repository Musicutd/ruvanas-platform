"use client";

import { useEffect, useRef, useState } from "react";
import { checkoutMessage, checkoutRequest, checkoutTransport } from "@/lib/retail-rewards/checkout-ui.mjs";
import { createCheckoutScanner, scannerStatusMessage } from "@/lib/retail-rewards/checkout-scanner.mjs";
import { checkTestQr } from "@/lib/retail-rewards/qr-test-ui.mjs";
import styles from "./checkout.module.css";
import qr from "./qr-test.module.css";

const steps = [
  ["first", "First QR", "Scan the first QR", "Ask the shopper to tap “Show first QR”. The camera checks it automatically."],
  ["replace", "Replace", "First QR accepted", "Ask the shopper to tap “Get a fresh code”. When the new QR appears, check the original scan below. No need to scan again yet."],
  ["replacement", "New QR", "Original QR rejected", "Scan the replacement on the same voucher before the original expires to finish the test."],
  ["passed", "Done", "QR test passed", "The original stopped working before expiry. The replacement worked on the same voucher. No uses or savings changed."]
];
const problems = {
  STILL_VALID: "The original still works. Wait for “Replacement QR ready” on the shopper’s phone, then check the original again.",
  SAME_QR: "That’s the first QR. Scan the new one on the shopper’s phone.",
  OUT_OF_SEQUENCE: "The QR changed outside the test sequence. Start again on both devices.",
  WRONG_VOUCHER: "These scans don’t match. Scan the replacement from the original voucher in the same cashier session.",
  CLAIM_EXPIRED: "Time ran out. Start again with a new first QR.",
  MODE_CHANGED: "The private QR test is unavailable. Reopen this page to check access.",
  INVALID_REQUEST: "Scan a Ruvanas QR or enter the complete private code.",
  UNAVAILABLE: "Couldn’t verify this code. Check your connection and try again."
};
const singleShop = data => data.locations.length === 1 && data.page === 1 && !data.hasMore ? data.locations[0].id : "";

export default function QrTestCheckout({ initialData, transport = checkoutTransport, scannerFactory = createCheckoutScanner }) {
  const ready = initialData?.ok && initialData.qrTestOnly === true;
  const [shops, setShops] = useState(ready ? initialData : null);
  const [shop, setShop] = useState(ready ? singleShop(initialData) : "");
  const [phase, setPhase] = useState("first"), [busy, setBusy] = useState(false);
  const [error, setError] = useState(""), [camera, setCamera] = useState("");
  const input = useRef(null), video = useRef(null), canvas = useRef(null);
  const original = useRef(null), request = useRef(null), scanner = useRef(null), expiry = useRef(null);
  const step = steps.findIndex(([id]) => id === phase);
  const scanning = ["STARTING", "SCANNING", "INVALID_CODE"].includes(camera);
  const passed = phase === "passed", rechecking = phase === "replace";

  function clearPrivateData() {
    clearTimeout(expiry.current);
    original.current = null;
    request.current?.abort(); request.current = null;
    disposeCamera();
    if (input.current) input.current.value = "";
  }
  function reset(message = "") {
    clearPrivateData();
    setBusy(false); setError(message); setCamera(""); setPhase("first");
  }
  useEffect(() => {
    const hide = () => { if (document.hidden) reset(); };
    const leave = () => reset();
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", leave);
      clearPrivateData();
    };
  }, []);

  async function run(action) {
    if (request.current || document.hidden) return;
    const controller = new AbortController();
    request.current = controller;
    setError(""); setBusy(true);
    const timeout = setTimeout(() => controller.abort(), 20_000);
    try {
      const accept = await action(controller.signal);
      if (request.current !== controller || document.hidden) return;
      if (controller.signal.aborted) throw new Error();
      accept();
    } catch (issue) {
      if (request.current !== controller) return;
      const code = issue?.code || "UNAVAILABLE";
      if (["UNAUTHENTICATED", "FORBIDDEN", "FEATURE_DISABLED", "MODE_CHANGED"].includes(code)) {
        reset(); setShop(""); setShops(null);
      } else if (code === "CLAIM_EXPIRED" || code === "OUT_OF_SEQUENCE") reset(problems[code]);
      else setError(problems[code] || checkoutMessage(code));
    } finally {
      clearTimeout(timeout);
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  }

  function changePage(page) {
    reset(); setShop("");
    return run(async signal => {
      const result = await checkoutRequest(transport, "/api/retail-rewards/checkout/locations?page=" + page, { signal });
      if (result.qrTestOnly !== true) throw Object.assign(new Error(), { code: "MODE_CHANGED" });
      return () => setShops(result);
    });
  }

  function disposeCamera() {
    const device = scanner.current;
    scanner.current = null;
    device?.dispose();
  }

  function check(inputValue) {
    if (request.current || !shop || !shops || passed || document.hidden) return;
    disposeCamera(); setCamera("");
    if (input.current) input.current.value = "";
    return run(async signal => {
      const result = await checkTestQr({ transport, locationId: shop, previous: original.current, input: inputValue, signal });
      return () => {
        if (result.step === "passed") {
          clearPrivateData();
          setBusy(false);
        }
        else {
          original.current = result;
          if (result.step === "replace") expiry.current = setTimeout(() => reset(problems.CLAIM_EXPIRED), result.expiresAt - result.checkedAt);
        }
        setPhase(result.step);
      };
    });
  }

  function start() {
    if (request.current || !shop || !shops || scanning || passed || rechecking || document.hidden) return;
    setError(""); disposeCamera();
    if (input.current) input.current.value = "";
    const device = scannerFactory({ video: video.current, canvas: canvas.current,
      onState: state => { if (scanner.current === device) setCamera(state); },
      onToken: value => { if (scanner.current === device) return check(value); }
    });
    scanner.current = device;
    device.start();
  }

  return <main className={styles.page}>
    <div className={styles.container + " " + qr.shell}>
      <a className={styles.back} href="/dashboard/retail/rewards">← Shop offers</a>
      <p className={styles.eyebrow}>RUVANAS REWARDS · CASHIER</p>
      <h1>QR replacement test</h1>
      <p className={qr.badge}>Test only · Redemption disabled</p>
      {!shops ? <section className={styles.card} role="alert">
        <h2>QR test unavailable</h2><p>Reopen the private test and check your cashier access.</p>
      </section> : <>
        <ol className={qr.steps} aria-label="QR test progress">
          {steps.map(([id, name], i) => <li key={id} aria-current={i === step ? "step" : undefined} data-done={i < step}>
            <span>{i < step ? "✓" : i + 1}</span> {name}
          </li>)}
        </ol>
        <section className={styles.card}>
          {phase === "first" && <><label className={styles.field + " " + qr.shop}>Your shop
            <select value={shop} onChange={event => { reset(); setShop(event.target.value); }} disabled={busy || scanning}>
              <option value="">Choose an authorised shop</option>
              {shops.locations.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          {(shops.hasMore || shops.page > 1) && <div className={styles.pagination}>
            <button type="button" disabled={busy || scanning || shops.page <= 1} onClick={() => changePage(shops.page - 1)}>Previous shops</button>
            <span>Page {shops.page}</span>
            <button type="button" disabled={busy || scanning || !shops.hasMore} onClick={() => changePage(shops.page + 1)}>More shops</button>
          </div>}</>}
          {!shops.locations.length ? <p role="status">No authorised shops on this page.</p> : <>
            <div role="status" aria-live="polite" aria-atomic="true" className={passed ? qr.success : undefined}>
              <h2>{steps[step][2]}</h2><p>{steps[step][3]}</p>
              {busy && <p>Checking…</p>}
            </div>
            {rechecking ? <button className={styles.primary} type="button" disabled={busy} onClick={() => check()}>Check original again</button>
              : !passed && <>
                <video ref={video} muted playsInline hidden={!scanning} className={styles.camera} aria-label="QR test camera preview" />
                <canvas ref={canvas} hidden aria-hidden="true" />
                {scanning
                  ? <button className={styles.secondary} type="button" onClick={() => { disposeCamera(); setCamera("CANCELLED"); }}>Cancel scanning</button>
                  : <button className={styles.primary} type="button" disabled={!shop || busy} onClick={start}>{phase === "first" ? "Scan first QR" : "Scan replacement"}</button>}
                {camera && camera !== "SUCCESS" && <p role="status" className={styles.scanStatus}>{scannerStatusMessage(camera)}</p>}
                <details className={qr.manual} key={phase}>
                  <summary>Enter a private code instead</summary>
                  <form onSubmit={event => { event.preventDefault(); if (!scanning) return check(input.current.value); }}>
                    <label className={styles.field}>Private code<input type="password" ref={input} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={!shop || busy || scanning} /></label>
                    <button className={styles.secondary} type="submit" disabled={!shop || busy || scanning}>Check code</button>
                  </form>
                </details>
              </>}
          </>}
          {error && <p role="alert" className={styles.error}>{error}</p>}
          {phase !== "first" && <button className={passed ? styles.primary : qr.reset} type="button" onClick={() => reset()}>Start again</button>}
        </section>
      </>}
    </div>
  </main>;
}
