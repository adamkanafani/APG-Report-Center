import { NextRequest, NextResponse } from "next/server";
import { readAllUsage } from "@/lib/usage/usageLog";
import { applyFilter, csvCell, nameOf, partOf, readFilter } from "@/lib/usage/usageView";

// The usage page's entries (with its filters) as a spreadsheet. Only on the owner's PC.
export async function GET(request: NextRequest) {
  const { lines, allowed } = await readAllUsage();
  if (!allowed) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const filter = readFilter(Object.fromEntries(request.nextUrl.searchParams));
  const rows = applyFilter(lines, filter);
  const header = ["Time", "Name", "Windows user", "Computer", "App version", "Builder", "What", "Job", "Part", "Report", "Section", "File", "Problem"];
  const csv = [
    header.join(","),
    ...rows.map((l) =>
      [
        new Date(l.time).toLocaleString("en-US"),
        nameOf(l),
        l.windowsUser,
        l.computer,
        l.appVersion,
        l.builder,
        l.event === "error" ? `error (${l.step ?? ""})` : l.event,
        l.jobNumber,
        partOf(l),
        l.report,
        l.section,
        l.file,
        l.message,
      ]
        .map(csvCell)
        .join(","),
    ),
  ].join("\r\n");
  const day = new Date().toISOString().slice(0, 10);
  return new NextResponse("﻿" + csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="report-center-usage-${day}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
