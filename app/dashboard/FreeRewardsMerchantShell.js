import styles from "./free-rewards-merchant.module.css";
import OrganisationSwitcher from "./OrganisationSwitcher";

export default function FreeRewardsMerchantShell({ name, workspace, children }) {
  return <div className={styles.page}>
    <header className={styles.header}><a className={styles.brand} href="/dashboard">RUVANAS <span>For shops</span></a>
      <strong>{name}</strong><form action="/api/auth/logout" method="post"><button type="submit">Sign out</button></form></header>
    <nav className={styles.navigation} aria-label="Shop Rewards"><a href="/dashboard">Shop home</a>
      {workspace.enabled && <a href="/dashboard/retail/rewards">Offers and Rewards tools</a>}</nav>
    {children}
  </div>;
}

export function FreeRewardsMerchantHome({ name, workspace, organisations = [] }) {
  return <main className={styles.main}><p className={styles.eyebrow}>YOUR FREE REWARDS WORKSPACE</p>
    <h1>{name}</h1><p className={styles.lead}>{workspace.message}</p>
    <OrganisationSwitcher organisations={organisations} activeOrganisationId={workspace.organisationId} />
    <section className={styles.card}><h2>Your shop. Your offers.</h2>
      <p>Create offers with clear terms and expiry dates, give staff access to the right shops, and follow your redemptions.</p>
      {workspace.enabled ? <a className={styles.primary} href="/dashboard/retail/rewards">Open your Rewards dashboard →</a>
        : <p role="status">Status: {workspace.status.toLowerCase()}. Ask your platform administrator if you need help with access.</p>}
      <p className={styles.detail}>Shop participation does not require a paid subscription. Shopper memberships are handled separately.</p>
    </section></main>;
}
