import { compareOfferTerms } from "@/lib/retail-rewards/offer-comparison.mjs";
import styles from "./offer-changes.module.css";

function Value({ text, field, version }) {
  if (text.length <= 180 && text.split("\n").length <= 5) return text;
  return <details className={styles.fullText}>
    <summary aria-label={`Show full value for ${field} · ${version}`}>Show full value</summary>
    <div>{text}</div>
  </details>;
}

export default function OfferChanges({ offer, draft, locations, unsaved = false }) {
  const rows = compareOfferTerms(offer.publishedTerms, draft, locations);
  if (!rows.length) return null;
  const publishedLabel = `Published revision ${offer.publishedRevision}`;
  const draftLabel = unsaved ? "Unsaved edits" : `Saved draft · version ${offer.version}`;
  return <section className={styles.panel} aria-label="Changes from published offer">
    <div className={styles.heading}>
      <h3>What would change</h3>
      <span>{rows.length} {rows.length === 1 ? "change" : "changes"}</span>
    </div>
    <div className={styles.columns} aria-hidden="true">
      <span>{publishedLabel}</span><span>{draftLabel}</span>
    </div>
    {rows.map(({ field, before, after }) => <div key={field} className={styles.row}>
      <h4>{field}</h4>
      <div className={styles.pair}>
        <div><span className={styles.label}>{publishedLabel}</span><Value field={field} version={publishedLabel} text={before} /></div>
        <div><span className={styles.label}>{draftLabel}</span><Value field={field} version={draftLabel} text={after} /></div>
      </div>
    </div>)}
  </section>;
}
