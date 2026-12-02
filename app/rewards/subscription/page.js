import { notFound } from "next/navigation";
import { readShopperStripeBillingPolicy } from "@/lib/retail-rewards/shopper-stripe-billing-contracts.mjs";
import { readShopperAuthPolicy } from "@/lib/retail-rewards/shopper-auth-contracts.mjs";
import ShopperSubscriptionClient from "../ShopperSubscriptionClient";
import styles from "../shopper-subscription.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Test checkout · Ruvanas Rewards", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function ShopperSubscriptionPage({ searchParams }) {
  if (!readShopperStripeBillingPolicy(process.env).enabled) notFound();
  const { loadShopperStripeBillingOverviewPage } = await import("@/lib/retail-rewards/shopper-stripe-billing-server");
  const result = await loadShopperStripeBillingOverviewPage();
  if (!result.ok) return <main className={styles.page} data-theme="dark">
    <div className={styles.unavailable}>
      <a className={styles.brand} href="/rewards"><span>RUVANAS</span><strong>Rewards</strong></a>
      <p className={styles.eyebrow}>YOUR MEMBERSHIP</p>
      <h1>Test checkout is unavailable</h1>
      <p>Use your approved shopper account to check your membership options.</p>
      {result.code === "RATE_LIMITED" && <p>Please wait a moment before trying again.</p>}
      {readShopperAuthPolicy(process.env).enabled && <a className={styles.primary} href="/rewards/sign-in">Shopper sign-in</a>}
      <a className={styles.backLink} href="/rewards">Back to Rewards</a>
    </div>
  </main>;
  const query = await searchParams;
  const returnKind = ["return", "cancel"].includes(query?.billing) ? query.billing : null;
  return <ShopperSubscriptionClient initialData={JSON.parse(JSON.stringify(result))} returnKind={returnKind} />;
}
