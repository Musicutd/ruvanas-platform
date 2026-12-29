import { complimentaryHttp } from "@/lib/retail-rewards/complimentary-server";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export async function GET(request) { return complimentaryHttp.run(request); }
export async function POST(request) { return complimentaryHttp.run(request); }
