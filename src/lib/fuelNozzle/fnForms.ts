import type { JobMetadata } from "../ingest/jobMetadata";
import type { SectionScanResult } from "../ingest/scanJobFolder";
import { findFnPrior, readFnDraft } from "./fnPrior";
import { fnFormHeading, theirFormHeadings } from "./fnRender";

// Which forms a Nexgen report ticks: the ones the last report of the same part printed. Their
// reports are each a different set -- 20355's has the NDE sheet ARC used to leave unticked, 20386's
// and 20542's leave out the swirl tip dimension sheets ARC ticked -- so the last one's form headings
// ("Identification", "Incoming Flow Test Results", "NDE Inspection") pick from this job's sheets.
// The tech rep's own ticks always win: this only sets the starting picks.

/** The heading a sheet prints under (as sectionForms gives it), close enough to match theirs. */
function headingFor(baseName: string, stage: "incoming" | "final"): string {
  if (/flow\s*test|assembly\s*flow/i.test(baseName) && !/individual|gas\s*tip/i.test(baseName)) return stage === "final" ? "Final Flow Test" : "Incoming Flow Test";
  return fnFormHeading(baseName, stage);
}

export async function fnPreselectForms(jobRoot: string, metadata: JobMetadata, reportType: string, sections: SectionScanResult[]): Promise<void> {
  const forms = sections.filter((s) => s.id === "incomingData" || s.id === "finalData");
  if (forms.length === 0) return;
  // A Repair Report repeats the incoming forms, and some list only a few of them (Duke Mill Creek
  // 21370's has three): its forms plus the last Inspection Report's.
  const repair = reportType === "Repair Report";
  const kinds: Array<"ia" | "repair"> = repair ? ["repair", "ia"] : ["ia"];
  const priors = await Promise.all(kinds.map((k) => findFnPrior(jobRoot, metadata.part, metadata.customer, k).catch(() => null)));
  const drafts = await Promise.all(priors.map((p) => (p ? readFnDraft(p.file).catch(() => null) : null)));
  const prior = priors.find(Boolean) ?? null;
  const theirs = [...new Set(drafts.flatMap((d) => d?.formHeadings ?? []))].filter((h) => !/^photo|scope of work|summary|report$/i.test(h));
  if (theirs.length < 2) return; // too little to go on -- keep the usual picks

  const files = forms.flatMap((s) => s.matchedFiles.map((f) => ({ section: s, file: f, heading: headingFor(f.baseName, s.id === "finalData" ? "final" : "incoming") })));
  const matched = theirFormHeadings(files.map((f) => f.heading), theirs);
  for (const s of forms) {
    // The NDT sheet always among the final forms: their Repair Reports print it whenever it was
    // filled in (20355, 20278, 20542), even after a last report that had none; a blank one is
    // left out at print anyway.
    const ndt = (baseName: string) => s.id === "finalData" && /\bND[TE]\b/i.test(baseName);
    const picks = files.filter((f) => f.section === s && (matched.has(f.heading) || ndt(f.file.baseName))).map((f) => f.file.relativePath);
    // Every sheet of one heading (an ID sheet saved twice) stays with the usual pick among them.
    if (picks.length === 0) continue;
    const usual = new Set(s.defaultSelectedPaths ?? []);
    const byHeading = new Map<string, string[]>();
    for (const f of files.filter((x) => x.section === s && picks.includes(x.file.relativePath))) byHeading.set(f.heading, [...(byHeading.get(f.heading) ?? []), f.file.relativePath]);
    s.defaultSelectedPaths = [...byHeading.values()].flatMap((paths) => {
      const preferred = paths.filter((p) => usual.has(p));
      return preferred.length ? preferred : paths.slice(0, 1);
    });
    s.statusReason = `${s.matchedFiles.length} file(s) found; ${s.defaultSelectedPaths.length} selected, as in ${prior!.customer} job ${prior!.jobNumber}'s report.`;
  }
}
