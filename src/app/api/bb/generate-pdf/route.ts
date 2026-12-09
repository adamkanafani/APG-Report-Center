import { NextRequest, NextResponse } from "next/server";
import { jobNumberOf, recordError, recordUsage, repairContext } from "@/lib/usage/usageLog";
import { generateReportPdf } from "@/bucketsBlades/lib/pdf/generateReport";

export async function POST(request: NextRequest) {
  const body = await request.json();
  const jobRoot: string | undefined = body.jobRoot;
  const reportType: string | undefined = body.reportType;
  if (!jobRoot) return NextResponse.json({ error: "jobRoot is required" }, { status: 400 });

  try {
    const { buffer, skippedAttachments } = await generateReportPdf(jobRoot, reportType);
    const { builder, part } = repairContext(request.headers.get("referer"), "Buckets & Blades");
    recordUsage(builder, "generated report", { part, jobNumber: jobNumberOf(jobRoot), report: reportType ?? "Incoming Report" });
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": 'attachment; filename="report.pdf"',
        "X-Skipped-Attachments": encodeURIComponent(JSON.stringify(skippedAttachments)),
      },
    });
  } catch (err) {
    const ctx = repairContext(request.headers.get("referer"), "Buckets & Blades");
    recordError(ctx.builder, "generating report", err, { part: ctx.part, jobNumber: jobNumberOf(jobRoot) });
    console.error("generate-pdf failed:", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "PDF generation failed" }, { status: 500 });
  }
}
