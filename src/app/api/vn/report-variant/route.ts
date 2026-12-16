import { NextRequest, NextResponse } from "next/server";
import { baseTemplateFor } from "@/lib/report-templates/forJob";
import { mutateJobState, type ReportVariant } from "@/lib/state/jobState";

/** Switches a job's report between the standard version and Calpine's Fleet Service (FS) copy --
 * the review screen rescans afterwards so the FS sheets and text show up. */
export async function POST(request: NextRequest) {
  const { jobRoot, reportType, variant } = (await request.json()) as { jobRoot?: string; reportType?: string; variant?: ReportVariant };
  if (!jobRoot || (variant !== "standard" && variant !== "fs")) return NextResponse.json({ error: "jobRoot and variant are required" }, { status: 400 });
  const key = (await baseTemplateFor(jobRoot, reportType)).reportType;
  await mutateJobState(jobRoot, (state) => {
    state.reportVariant = { ...state.reportVariant, [key]: variant };
  });
  return NextResponse.json({ ok: true });
}
