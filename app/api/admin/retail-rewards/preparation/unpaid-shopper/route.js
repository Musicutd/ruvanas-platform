import { unpaidShopperPreparationHttp } from "@/lib/retail-rewards/unpaid-shopper-preparation-server";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const GET = request => unpaidShopperPreparationHttp.read(request);
export const POST = request => unpaidShopperPreparationHttp.write(request);
