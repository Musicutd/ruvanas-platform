import { freeMerchantSetupHttp } from "@/lib/retail-rewards/free-merchant-setup-server";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request) { return freeMerchantSetupHttp.run(request); }
export async function POST(request) { return freeMerchantSetupHttp.run(request); }
