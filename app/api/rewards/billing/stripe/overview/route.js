import { shopperStripeBillingHttp } from "@/lib/retail-rewards/shopper-stripe-billing-server";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const GET = request => shopperStripeBillingHttp.checkoutOverview(request);
