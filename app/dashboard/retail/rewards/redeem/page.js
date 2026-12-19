import { notFound } from "next/navigation";
import { readCheckoutPolicy } from "@/lib/retail-rewards/checkout-contracts.mjs";
import CheckoutClient from "./CheckoutClient";
import QrTestCheckout from "./QrTestCheckout";

export const dynamic = "force-dynamic";
export const metadata = { title: "Shop checkout · Ruvanas Rewards", robots: { index: false, follow: false } };

export default async function RewardsCheckoutPage() {
  const policy = readCheckoutPolicy(process.env);
  if (!policy.enabled) notFound();
  const { loadStaffCheckoutPage } = await import("@/lib/retail-rewards/checkout-server");
  const result = await loadStaffCheckoutPage();
  const initialData = JSON.parse(JSON.stringify(result));
  if (policy.qrTestOnly || result.qrTestOnly) return <QrTestCheckout initialData={initialData} />;
  const reviewOnly = policy.reviewOnly === true;
  return <CheckoutClient key={reviewOnly ? "review" : "checkout"} initialData={initialData} reviewOnly={reviewOnly} />;
}
