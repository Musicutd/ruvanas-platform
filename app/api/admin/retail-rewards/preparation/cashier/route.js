import { pilotCashierHttp } from "@/lib/retail-rewards/pilot-cashier-server";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function POST(request) { return pilotCashierHttp.run(request); }
