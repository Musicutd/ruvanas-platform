import { freeShopperRenewalHttp } from "@/lib/retail-rewards/free-shopper-renewal-server";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request) { return freeShopperRenewalHttp.run(request); }
export async function POST(request) { return freeShopperRenewalHttp.run(request); }
