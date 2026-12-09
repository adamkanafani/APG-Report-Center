import { NextRequest, NextResponse } from "next/server";
import { canReadUsage } from "@/lib/usage/usageLog";
import { normalizeSettings, saveRosterSettings } from "@/lib/usage/roster";

// Saves who the usage page expects to see (see lib/usage/roster.ts). Only on the owner's PC.
export async function POST(request: NextRequest) {
  if (!(await canReadUsage())) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = await request.json().catch(() => ({}));
  await saveRosterSettings(normalizeSettings(body));
  return NextResponse.json({ ok: true });
}
