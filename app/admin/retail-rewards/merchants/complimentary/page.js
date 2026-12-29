import Link from "next/link";
import { redirect } from "next/navigation";
import { rewardIdSchema } from "@/lib/retail-rewards/contracts.mjs";
import { authorizeComplimentaryPage, loadComplimentaryPage } from "@/lib/retail-rewards/complimentary-server";
import ComplimentaryMemberships from "./ComplimentaryMemberships";
import styles from "../free-merchant.module.css";

export const dynamic = "force-dynamic";
export const metadata = { title: "Complimentary memberships | Ruvanas", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function ComplimentaryPage({ searchParams }) {
  const query = await searchParams;
  const organisationId = query?.organisationId;
  if (!rewardIdSchema.safeParse(organisationId).success || Object.keys(query).some(key => key !== "organisationId")) {
    redirect("/admin/retail-rewards/merchants");
  }
  const access = await authorizeComplimentaryPage(organisationId);
  if (!access.ok) redirect("/admin/organisations");
  const snapshot = await loadComplimentaryPage(organisationId);
  return <div className={styles.page}>
    <Link href="/admin/retail-rewards/merchants">← Free Rewards shops</Link>
    <p className={styles.eyebrow}>RUVANAS REWARDS · SUPER ADMIN</p>
    <h1>Complimentary memberships</h1>
    <p>Each participating shop gets five memberships for the launch. They share one term from <strong>midnight on 21 March 2027</strong> through <strong>20 March 2028 inclusive</strong> (Malta time). Assigning a place later won’t extend the end date.</p>
    <p className={styles.small}>No card, charge or automatic renewal. These memberships do not use Stripe or require a radio plan.</p>
    <ComplimentaryMemberships key={organisationId} organisationId={organisationId} initialSnapshot={snapshot} />
  </div>;
}
