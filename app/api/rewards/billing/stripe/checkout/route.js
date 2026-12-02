import { shopperStripeBillingHttp } from "@/lib/retail-rewards/shopper-stripe-billing-server";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const POST = request => shopperStripeBillingHttp.createCheckout(request);
