import { NextResponse } from "next/server";
import { updateStatus } from "@/lib/update/updateCheck";

// Asked by every page every few minutes (see components/UpdateGate.tsx).
export async function GET() {
  return NextResponse.json(await updateStatus(), { headers: { "Cache-Control": "no-store" } });
}
