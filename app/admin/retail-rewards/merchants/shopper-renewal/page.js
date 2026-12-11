import Link from "next/link";
import { redirect } from "next/navigation";
import { rewardIdSchema } from "@/lib/retail-rewards/contracts.mjs";
import { authorizeFreeShopperRenewalPage, loadFreeShopperRenewalPage } from "@/lib/retail-rewards/free-shopper-renewal-server";
import FreeShopperRenewal from "./FreeShopperRenewal";
import styles from "../free-merchant.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Renew an existing test shopper | Ruvanas", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function FreeShopperRenewalPage({ searchParams }) {
  const query = await searchParams, organisationId = query?.organisationId;
  if (!rewardIdSchema.safeParse(organisationId).success || Object.keys(query || {}).some(key => key !== "organisationId")) return <main className={styles.page}>
    <h1>Choose a free Rewards shop</h1><p>Open shopper renewal from the prepared shop’s entry.</p><Link href="/admin/retail-rewards/merchants">Back to free Rewards shops</Link></main>;
  const access = await authorizeFreeShopperRenewalPage(organisationId);
  if (!access.ok) redirect("/admin/organisations");
  const snapshot = await loadFreeShopperRenewalPage(organisationId);
  return <main className={styles.page}>
    <Link href="/admin/retail-rewards/merchants">← Free Rewards shops</Link>
    <p className={styles.eyebrow}>RUVANAS REWARDS · SUPER ADMIN</p><h1>Renew an existing test shopper</h1>
    <p>Review and renew one accepted shopper’s expired internal test membership for a free Rewards shop.</p>
    <FreeShopperRenewal key={organisationId} organisationId={organisationId} initialSnapshot={snapshot} />
  </main>;
}
