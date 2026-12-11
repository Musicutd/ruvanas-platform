import Link from "next/link";
import { redirect } from "next/navigation";
import { authorizeFreeMerchantSetupPage, loadFreeMerchantSetupService } from "@/lib/retail-rewards/free-merchant-setup-server";
import FreeMerchantSetup from "./FreeMerchantSetup";
import styles from "./free-merchant.module.css";
export const dynamic = "force-dynamic";
export const metadata = { title: "Free Rewards shops | Ruvanas", robots: { index: false, follow: false }, referrer: "no-referrer" };
export default async function FreeMerchantSetupPage() {
  const access = await authorizeFreeMerchantSetupPage();
  if (!access.ok) redirect("/admin/organisations");
  const result = await loadFreeMerchantSetupService().list();
  return <main className={styles.page}><Link href="/admin/organisations">← Organisations</Link>
    <p className={styles.eyebrow}>RUVANAS REWARDS · SUPER ADMIN</p><h1>Free Rewards shops</h1>
    <p>Prepare a shop and its Client Admin without a Retail Radio plan. Shops participate for free; shopper memberships are separate.</p>
    <p className={styles.notice}>This setup does not change Rewards availability, payments or registration settings. No radio subscription, trial, player or stream is created.</p>
    <FreeMerchantSetup initialData={result} />
  </main>;
}
