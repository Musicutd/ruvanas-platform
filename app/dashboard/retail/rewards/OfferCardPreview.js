"use client";

import { useState } from "react";
import VoucherArtwork from "@/app/rewards/VoucherArtwork";
import art from "@/app/rewards/vivid-voucher-card.module.css";
import { offerWeekdayLabel } from "@/lib/retail-rewards/offer-ui.mjs";
import { shopperCouponSummary } from "@/lib/retail-rewards/shopper-ui.mjs";
import { categoryPalette, voucherExpiry } from "@/lib/retail-rewards/voucher-face.mjs";
import styles from "./offer-card-preview.module.css";

// Render only the configured rules. No shopper, claim, public slug or balance
// is needed to see the artwork. Location selection never changes the offer.
export default function OfferCardPreview({ terms, locations, category, heading }) {
  const [selected, setSelected] = useState(null);
  const [flipped, setFlipped] = useState(false);
  const allowed = new Set(terms.locationIds);
  const choices = locations.filter(row => allowed.has(row.id) && typeof row.name === "string" && row.name.trim());
  const index = Math.max(0, choices.findIndex(row => row.id === selected));
  const location = choices[index];
  if (!location) return <p className={styles.note}>Voucher preview unavailable. Check the participating shops below.</p>;

  const palette = categoryPalette(category);
  const summary = shopperCouponSummary(terms);
  const days = offerWeekdayLabel(terms);
  return <figure className={styles.preview} aria-label={`${heading} voucher preview`} data-palette={palette}>
    <div className={styles.caption}>
      <strong>Voucher preview</strong>
      <span aria-hidden="true">{flipped ? "Tap card to flip back" : "Tap card to flip"} ↻</span>
    </div>
    {choices.length > 1 && <label className={styles.location}>Preview location
      <select aria-label={`Preview location · ${heading}`} value={index} onChange={event => {
        const choice = choices[event.currentTarget.selectedIndex];
        if (!choice) return;
        setSelected(choice.id);
        setFlipped(false);
      }}>
        {choices.map((row, i) => <option key={row.id} value={i}>{row.name}</option>)}
      </select>
    </label>}
    <div className={`${art.card} ${styles.frame}`} data-palette={palette} data-flipped={flipped}>
      <button type="button" className={styles.flip} onClick={() => setFlipped(value => !value)}
        aria-label={`${flipped ? "Show front of" : "Show conditions for"} ${terms.title} at ${location.name} · ${heading}`}>
        <span className={`${art.rotor} ${styles.rotor}`} aria-hidden="true">
          <span className={`${art.face} ${art.front}`}>
            <VoucherArtwork name={location.name} subtitle={terms.title} category={category}
              benefit={summary.benefit} remaining={summary.usage} weekdays={summary.weekdays}
              expires={voucherExpiry(terms)} reference="PREVIEW" palette={palette} />
          </span>
          <span className={`${art.face} ${art.back} ${styles.reverse}`}>
            <span className={styles.band}>Ruvanas · Preview only</span>
            <span className={styles.rules}>
              <strong>{summary.spend}</strong>
              <span>{days}</span>
              <span>{summary.usage}{terms.usage === "REUSABLE" && ` · ${terms.perShopperDailyLimit} per day`}</span>
              <span>Until {summary.ends} · {terms.timezone}</span>
            </span>
          </span>
        </span>
      </button>
    </div>
    <figcaption className={styles.note}>
      This preview uses the location name. Shoppers see the public shop name and their own remaining uses.
    </figcaption>
  </figure>;
}
