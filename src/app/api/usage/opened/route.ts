import { NextRequest, NextResponse } from "next/server";
import { recordUsage } from "@/lib/usage/usageLog";

// Sent once per browser session by components/UpdateGate.tsx, so the usage log shows people who
// open the app even if they never get as far as opening a job.
export async function POST(request: NextRequest) {
  let page = "";
  try {
    page = String((await request.json()).page ?? "").slice(0, 100);
  } catch {}
  recordUsage("Report Center", "opened app", { page });
  return new NextResponse(null, { status: 204 });
}
