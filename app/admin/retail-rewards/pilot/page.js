import { notFound } from "next/navigation";
import { readPilotAdminPolicy } from "@/lib/retail-rewards/pilot-admin-contracts.mjs";
import { freeShopperPilotDeadline } from "@/lib/retail-rewards/pilot-admin-access.mjs";
import { loadPilotAdminPage } from "@/lib/retail-rewards/pilot-admin-server";
import RewardsPilotAdmin from "./RewardsPilotAdmin";
export const dynamic = "force-dynamic";
export const metadata = { title: "Rewards pilot setup | Ruvanas", robots: { index: false, follow: false }, referrer: "no-referrer" };
export default async function PilotAdminPage({ searchParams } = {}) {
  if (!readPilotAdminPolicy(process.env).enabled) notFound();
  const result = await loadPilotAdminPage();
  if (!result.ok) return <section role="alert"><h1>Rewards pilot setup unavailable</h1><p>{result.error}</p></section>;
  const { organisationId } = await searchParams ?? {};
  const organisations = organisationId === undefined ? result.organisations : result.organisations.filter(row => row.id === organisationId);
  if (organisationId !== undefined && organisations.length !== 1) notFound();
  return <RewardsPilotAdmin key={organisationId ?? "picker"} initialOrganisations={organisations}
    initialSelection={organisationId} freePilotEndsAt={freeShopperPilotDeadline(process.env)} />;
}
