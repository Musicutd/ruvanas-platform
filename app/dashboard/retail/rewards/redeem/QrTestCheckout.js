"use client";

import { useEffect, useRef, useState } from "react";
import { checkoutMessage, checkoutRequest, checkoutTransport } from "@/lib/retail-rewards/checkout-ui.mjs";
import { createCheckoutScanner, scannerStatusMessage } from "@/lib/retail-rewards/checkout-scanner.mjs";
import { parseCheckoutInput } from "@/lib/retail-rewards/checkout-qr.mjs";
import { checkTestQr } from "@/lib/retail-rewards/qr-test-ui.mjs";
import styles from "./checkout.module.css";
import qr from "./qr-test.module.css";

const steps = [
  ["first", "First QR", "Scan the first QR", "Ask the shopper to tap “Show first QR”. Keep both phones on these screens."],
  ["replace", "Replacement", "First QR accepted", "Ask the shopper to tap “Get a fresh code” once. Scan when their phone says “Replacement QR ready”."],
  ["passed", "Result", "QR test passed", "No voucher was redeemed. Uses and savings are unchanged."]
];
const restart = "On the shopper’s phone, tap “Hide code” if shown, then “Show first QR”. Scan that new QR here.";
const problems = {
  STILL_VALID: "The first QR is still active. Check that the shopper is showing “Replacement QR ready” for this voucher, then scan that QR again.",
  SAME_QR: "That’s the first QR. Wait for “Replacement QR ready” on the shopper’s phone, then scan the new QR.",
  CLAIM_UNAVAILABLE: "This QR is not available for this test. Check the shop and voucher before scanning again.",
  OUT_OF_SEQUENCE: "The QR changed outside the test sequence. " + restart,
  WRONG_VOUCHER: "These scans don’t match. Scan the replacement from the original voucher in the same cashier session.",
  CLAIM_EXPIRED: "Time ran out. " + restart,
  MODE_CHANGED: "The private QR test is unavailable. Reopen this page to check access.",
  INVALID_REQUEST: "Scan a Ruvanas QR or enter the complete private code.",
  UNAVAILABLE: "Couldn’t verify this scan. Check your connection and try again with the same QR."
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
  const passed = phase === "passed", replacing = phase === "replace";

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
    // A cached page must never look like the next attempt has already passed.
    const leave = () => reset("Test reset when you left this screen. " + restart);
    const hide = () => { if (document.hidden) leave(); };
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
    // A mobile fetch can ignore cancellation. Free the controls immediately,
    // and let the existing request identity checks discard any late result.
    const timeout = setTimeout(() => {
      if (request.current !== controller) return;
      request.current = null;
      controller.abort();
      setBusy(false); setError(problems.UNAVAILABLE);
    }, 20_000);
    controller.signal.addEventListener("abort", () => clearTimeout(timeout), { once: true });
    try {
      const accept = await action(controller.signal);
      if (request.current !== controller || document.hidden) return;
      if (controller.signal.aborted) throw new Error();
      accept();
    } catch (issue) {
      if (request.current !== controller) return;
      const code = issue?.code || "UNAVAILABLE";
      if (["UNAUTHENTICATED", "FORBIDDEN", "NOT_ENTITLED", "FEATURE_DISABLED", "MODE_CHANGED"].includes(code)) {
        reset(); setShop(""); setShops(null);
      } else if (code === "CLAIM_EXPIRED" || code === "OUT_OF_SEQUENCE") reset(problems[code]);
      else if (["QR_RESPONSE", "UNAVAILABLE"].includes(code)) setError(problems.UNAVAILABLE);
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
    const candidate = parseCheckoutInput(inputValue);
    if (!candidate) return setError(problems.INVALID_REQUEST);
    if (candidate === original.current?.token) return setError(problems.SAME_QR);
    return run(async signal => {
      const options = { transport, locationId: shop, signal };
      // The second scan drives both checks. Keep the first confirmed miss
      // across retries so a later rotation cannot move the pairing deadline.
      if (original.current?.step === "replace") {
        const rejected = await checkTestQr({ ...options, previous: original.current });
        if (signal.aborted || document.hidden) throw new Error("Check interrupted");
        original.current = rejected;
      }
      const result = await checkTestQr({ ...options, previous: original.current, input: candidate });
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
    if (request.current || !shop || !shops || scanning || passed || document.hidden) return;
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
          {steps.map(([id, name], i) => <li key={id} aria-current={i === step && !passed ? "step" : undefined} data-done={passed || i < step}>
            <span>{passed || i < step ? "✓" : i + 1}</span> {name}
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
          {!shops.locations.length ? <p role="status">No authorised shops on this page.</p> :
            <div role="status" aria-live="polite" aria-atomic="true" className={passed ? qr.success : qr.instruction}>
              <h2>{replacing && scanning ? "Scan the replacement QR" :
                busy && replacing ? "Checking both codes…" : error && replacing ? "Replacement not verified" : steps[step][2]}</h2>
              {passed && <ul className={qr.proof}>
                <li>First QR accepted</li>
                <li>Original QR rejected before expiry</li>
                <li>Replacement accepted for the same voucher</li>
              </ul>}
              {!busy && !error && !scanning && <p>{steps[step][3]}</p>}
              {busy && !replacing && <p>Checking…</p>}
            </div>
          }
          {error && <p role="alert" className={styles.error}>{error}</p>}
          {shops.locations.length > 0 && !passed && <>
            <video ref={video} muted playsInline hidden={!scanning} className={styles.camera} aria-label="QR test camera preview" />
            <canvas ref={canvas} hidden aria-hidden="true" />
            {scanning
              ? <button className={styles.secondary} type="button" onClick={() => { disposeCamera(); setCamera("CANCELLED"); }}>Cancel scanning</button>
              : <button className={styles.primary} type="button" disabled={!shop || busy} onClick={start}>{replacing ? "Scan replacement" : "Scan first QR"}</button>}
            {replacing && !scanning && !busy && <p className={styles.help}>We’ll check both codes automatically. Keep this page open.</p>}
            {camera && camera !== "SUCCESS" && <p role="status" className={styles.scanStatus}>{scannerStatusMessage(camera)}</p>}
            <details className={qr.manual} key={phase}>
              <summary>Enter a private code instead</summary>
              <form onSubmit={event => { event.preventDefault(); if (!scanning) return check(input.current.value); }}>
                <label className={styles.field}>Private code<input type="password" ref={input} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={!shop || busy || scanning} /></label>
                <button className={styles.secondary} type="submit" disabled={!shop || busy || scanning}>Check code</button>
              </form>
            </details>
          </>}
          {phase !== "first" && <button className={passed ? styles.primary : qr.reset} type="button" onClick={() => reset(restart)}>Start again</button>}
        </section>
      </>}
    </div>
  </main>;
}
