import { loadUnpaidShopperPreparationPage } from "@/lib/retail-rewards/unpaid-shopper-preparation-server";
import { safeUnpaidShopperInspection, unpaidShopperPreparationMessage } from "@/lib/retail-rewards/unpaid-shopper-preparation-ui.mjs";
import { rewardIdSchema } from "@/lib/retail-rewards/contracts.mjs";
import UnpaidShopperPreparation from "./UnpaidShopperPreparation";
import styles from "@/app/admin/organisations/new-client-admin/client-admin.module.css";
export const dynamic = "force-dynamic";
export const metadata = { title: "Prepare unpaid test shopper | Ruvanas", robots: { index: false, follow: false }, referrer: "no-referrer" };
export default async function UnpaidShopperPreparationPage({ searchParams }) {
  const query = await searchParams, organisationId = query?.organisationId;
  if (!rewardIdSchema.safeParse(organisationId).success || Object.keys(query || {}).some(key => key !== "organisationId")) return <section className={styles.page}>
    <h1>Choose the prepared test shop</h1><p>Open unpaid shopper preparation from the test shop&apos;s preparation page.</p>
    <a href="/admin/organisations">Open Organisations →</a></section>;
  const result = await loadUnpaidShopperPreparationPage(organisationId), snapshot = safeUnpaidShopperInspection(result, organisationId);
  if (!snapshot) return <section className={styles.page} role="alert"><h1>Unpaid shopper preparation unavailable</h1>
    <p>{unpaidShopperPreparationMessage(result?.code)}</p><a href="/admin/organisations">Back to Organisations →</a></section>;
  return <UnpaidShopperPreparation key={organisationId} organisationId={organisationId} initialSnapshot={snapshot} />;
}
