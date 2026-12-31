import styles from "./vivid-voucher-card.module.css";

export function Icon({ name, ...props }) {
  const paths = {
    contactless: <><path d="M7 9a5 5 0 0 1 0 6M11 6a9 9 0 0 1 0 12M15 3a13 13 0 0 1 0 18" /></>,
    bookmark: <path d="M6 3h12v18l-6-4-6 4V3Z" />,
    check: <path d="m5 12 4 4L19 6" />,
    copy: <><rect x="8" y="8" width="12" height="13" rx="2" /><path d="M16 8V3H3v13h5" /></>,
    flip: <><path d="M5 8a8 8 0 1 1-1 9M5 3v5H0" /></>,
    dining: <><path d="M5 3v6c0 3 6 3 6 0V3M8 3v18M19 3v18M19 3c-4 2-5 9 0 10" /></>,
    tech: <path d="m13 2-9 12h7l-1 8 10-13h-8l1-7Z" />,
    fashion: <><path d="M5 8h14l1 13H4L5 8Z" /><path d="M8 8V6a4 4 0 0 1 8 0v2" /></>,
    coffee: <><path d="M4 8h13v9a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V8ZM17 9h2a3 3 0 0 1 0 6h-2M7 2v3m4-3v3m4-3v3" /></>,
    entertainment: <><rect x="3" y="8" width="18" height="13" rx="2" /><path d="m3 8 17-5-1-3L2 5l1 3Zm4-4 3 3m3-5 3 3M8 13h8" /></>,
    wellness: <><path d="M20 4c-3-3-7-1-8 1-1-2-5-4-8-1-5 5 3 12 8 16 5-4 13-11 8-16Z" /><path d="M5 10h4l2-3 2 7 2-4h4" /></>
  };
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>{paths[name] || paths.bookmark}</svg>;
}

function Chip() {
  return <span className={styles.chip} aria-hidden="true"><svg viewBox="0 0 48 36" fill="none"><rect x=".5" y=".5" width="47" height="35" rx="5" stroke="#ac862d" /><path d="M17 0v11H0m17 25V25H0m31-25v11h17M31 36V25h17M0 18h16m16 0h16M17 11h14v14H17z" stroke="#927330" strokeWidth="1.2" /><path d="M2 3h10M34 32h10" stroke="#fff4bd" strokeWidth="1.6" /></svg></span>;
}

// The visual face is shared with the offer editor. It has no checkout controls,
// credential handling, wallet state or event handlers.
export default function VoucherArtwork({ name, subtitle, category, benefit, remaining, weekdays, offDay, expires, reference, palette, saved }) {
  return <>
    <span className={styles.sheen} aria-hidden="true" />
    <span className={styles.topline}><span className={styles.merchantIcon}><Icon name={palette} /></span><span className={styles.merchant}><strong>{name}</strong><span>{subtitle || "A little more for you."}</span></span><span className={styles.category}>{category}</span></span>
    <span className={styles.middle}><span className={styles.smartCard}><Chip /><Icon name="contactless" width="18" height="21" /></span><span className={styles.offer}><strong className={String(benefit).length > 13 ? styles.longBenefit : ""}>{benefit}</strong><span>{remaining}</span></span></span>
    <span className={styles.bottomline}>
      {weekdays ? <span className={styles.weekdays}>{offDay ? "Not today · " : "Valid on "}{weekdays}</span>
        : <span className={styles.number}>{reference}</span>}
      <span className={styles.bottomRight}>{saved && <span className={styles.walletBadge}><Icon name="bookmark" width="11" height="11" />Wallet</span>}<span className={styles.expiry}><small>Valid thru</small><strong>{expires || "See terms"}</strong></span></span>
    </span>
  </>;
}
