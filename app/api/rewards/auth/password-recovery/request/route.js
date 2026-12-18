import { shopperRecoveryHttp } from "@/lib/retail-rewards/shopper-recovery-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request) { return shopperRecoveryHttp.request(request); }
