import { notFound } from "next/navigation";
import { shopperRecoveryEnabled } from "@/lib/retail-rewards/shopper-recovery-policy.mjs";
import ShopperRecoveryClient from "../ShopperRecoveryClient";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Reset shopper password · Ruvanas Rewards",
  robots: { index: false, follow: false },
  referrer: "no-referrer"
};

export default function ShopperResetPasswordPage() {
  if (!shopperRecoveryEnabled(process.env)) notFound();
  return <ShopperRecoveryClient mode="reset" />;
}
