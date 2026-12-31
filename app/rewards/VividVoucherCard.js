"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { categoryPalette, displayVoucherNumber, verifiedCardCode, voucherQrMatrix } from "@/lib/retail-rewards/vivid-voucher-ui.mjs";
import VoucherArtwork, { Icon } from "./VoucherArtwork";
import styles from "./vivid-voucher-card.module.css";

export function voucherAccessibleName(card) {
  return typeof card.accessibleName === "string" && card.accessibleName.trim()
    ? card.accessibleName : card.shopName || "Ruvanas";
}

export default function VividVoucherCard({ card, saved = false, onSave, onRedeem, onCopy, detailsOnly: checkoutDisabled = false, qrTestOnly = false, reviewOnly = false, previewOnly = false, compact = false }) {
  const detailsOnly = checkoutDisabled || card.offDay === true;
  const [flipped, setFlipped] = useState(false), [notice, setNotice] = useState("");
  const [time, setTime] = useState(() => Date.now());
  const front = useRef(null), back = useRef(null), alive = useRef(true), toastTimer = useRef(null);
  const palette = categoryPalette(card.category), name = card.shopName || "Ruvanas", accessibleName = voucherAccessibleName(card);
  const code = detailsOnly || reviewOnly ? null : verifiedCardCode(card, { previewOnly, now: time });
  const qr = useMemo(() => code ? voucherQrMatrix(card.qrPayload, { previewOnly, credentialExpiresAt: card.credentialExpiresAt, now: time }) : null,
    [code, card.qrPayload, card.credentialExpiresAt, previewOnly, time]);
  useEffect(() => { alive.current = true; return () => { alive.current = false; clearTimeout(toastTimer.current); }; }, []);
  useEffect(() => {
    setFlipped(false); setNotice(""); setTime(Date.now());
    if (!previewOnly && !detailsOnly && !reviewOnly && card.credentialExpiresAt) {
      const timer = setTimeout(() => { setTime(Date.now()); setNotice("Your checkout code has expired. Prepare a fresh code at checkout."); }, Math.max(0, Date.parse(card.credentialExpiresAt) - Date.now()));
      return () => clearTimeout(timer);
    }
  }, [card.id, card.code, card.qrPayload, card.credentialExpiresAt, previewOnly, detailsOnly, reviewOnly]);
  useEffect(() => {
    const hide = () => { if (document.hidden) { setFlipped(false); setNotice(""); setTime(Date.now()); } };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, []);
  function announce(value) {
    clearTimeout(toastTimer.current); setNotice(value);
    toastTimer.current = setTimeout(() => { if (alive.current) setNotice(""); }, 3500);
  }
  function flip(next) {
    setFlipped(next); setTime(Date.now());
    requestAnimationFrame(() => (next ? back.current : front.current)?.focus({ preventScroll: true }));
  }
  async function copy() {
    if (!code || !verifiedCardCode(card, { previewOnly })) { announce("Prepare a fresh code at checkout."); return; }
    try {
      await navigator.clipboard.writeText(code);
      if (alive.current) { announce("Code copied"); onCopy?.(code); }
    } catch { if (alive.current) announce("Copy is unavailable. Select the code to copy it manually."); }
  }
  const remaining = typeof card.usesLabel === "string" ? card.usesLabel : Number.isInteger(card.usesLeft) && card.usesLeft >= 0 ? `${card.usesLeft} ${card.usesLeft === 1 ? "use" : "uses"} left` : "Check uses at checkout";
  const unavailable = !detailsOnly && (card.disabled || card.usesLeft === 0);
  const schedule = card.weekdays ? `${card.offDay ? "Not valid today. " : ""}Valid on ${card.weekdays}.` : "";
  return <article className={`${styles.card} ${compact ? styles.compact : ""}`} data-voucher-id={card.id} data-voucher-ratio data-testid="voucher-ratio" data-palette={palette} data-flipped={flipped ? "true" : "false"} aria-label={`${accessibleName} ${card.benefit} voucher`} aria-description={schedule || undefined}>
    <div className={styles.rotor}>
      <button type="button" ref={front} className={`${styles.face} ${styles.front}`} data-voucher-face="front" onClick={() => flip(true)} tabIndex={flipped ? -1 : 0} aria-hidden={flipped} aria-label={`Flip ${accessibleName} voucher`} aria-expanded={flipped}>
        <VoucherArtwork name={name} subtitle={card.subtitle} category={card.category} benefit={card.benefit}
          weekdays={card.weekdays} offDay={card.offDay} expires={card.expires} remaining={remaining}
          reference={displayVoucherNumber(card.number)} palette={palette} saved={saved} />
      </button>
      <section className={`${styles.face} ${styles.back}`} data-voucher-face="back" aria-hidden={!flipped}>
        <div className={styles.stripe}><span>RUVANAS · {previewOnly ? "DEMO PASS" : "REWARDS PASS"}</span><button ref={back} type="button" onClick={() => flip(false)} tabIndex={flipped ? 0 : -1} aria-label={`Back to ${accessibleName} voucher`}><Icon name="flip" width="13" height="13" />Flip back</button></div>
        <div className={styles.backContent}>
          {qr ? <svg className={styles.qr} viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label={previewOnly ? "Sample voucher QR code" : "Private checkout QR code"} shapeRendering="crispEdges"><rect width={qr.size} height={qr.size} fill="white" /><path d={qr.path} fill="#101727" /></svg> : <span className={styles.qrPlaceholder}><Icon name="bookmark" width="28" height="28" /><span>{detailsOnly ? "Voucher details" : reviewOnly ? "Review only" : qrTestOnly ? "QR test" : "Prepare at checkout"}</span></span>}
          <div className={styles.backCopy}>
            <span className={styles.codeLabel} aria-live={flipped ? "polite" : "off"}>{previewOnly ? "Demo code" : code ? "Checkout code" : remaining}</span>
            {code ? <div className={styles.codeRow}><code>{code}</code><button type="button" onClick={copy} tabIndex={flipped ? 0 : -1} aria-label={`Copy ${accessibleName} code`}><Icon name="copy" width="12" height="12" />Copy</button></div> : <strong className={styles.prepareCode}>{schedule || (detailsOnly ? "Checkout unavailable" : reviewOnly ? "Redemption disabled" : qrTestOnly ? "Test a QR without using this voucher." : "Your code is prepared when you redeem.")}</strong>}
            <p>{card.terms || (detailsOnly ? "View the offer terms and expiry date." : reviewOnly ? "Check this voucher with the cashier." : "View the full terms before you redeem.")}</p>
          </div>
        </div>
        <div className={styles.actions}><button type="button" tabIndex={flipped ? 0 : -1} onClick={() => onSave?.(card)} disabled={!onSave} aria-pressed={saved} aria-label={saved ? `Remove ${accessibleName} from wallet` : `Save ${accessibleName} to wallet`}><Icon name={saved ? "check" : "bookmark"} width="14" height="14" />{saved ? "Saved to Wallet" : "Save to Wallet"}</button>
          <button type="button" tabIndex={flipped ? 0 : -1} className={styles.redeem} onClick={() => onRedeem?.(card)} disabled={!onRedeem || unavailable} aria-label={detailsOnly ? `View terms for ${accessibleName}` : reviewOnly ? `Test checkout for ${accessibleName}` : qrTestOnly ? `Test QR for ${accessibleName}` : `Redeem ${accessibleName} voucher`}>{!detailsOnly && <Icon name="contactless" width="14" height="14" />}{detailsOnly ? "View terms" : unavailable ? "No uses left" : reviewOnly ? "Test checkout" : qrTestOnly ? "Test QR" : "Redeem Now"}</button></div>
      </section>
    </div>
    {notice && <div className={styles.toast} role="status">{notice}</div>}
  </article>;
}
