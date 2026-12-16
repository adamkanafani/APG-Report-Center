import type { JobScanResult } from "../ingest/scanJobFolder";
import type { ReportTemplate } from "../report-templates/types";
import { loadJobState, updateSectionStates, type SectionState } from "../state/jobState";
import { selectBestPhotos } from "../draft/photoSelect";
import { findFnOwnReport, findFnPrior, readFnDraft, type FnDraft, type FnPriorReport } from "./fnPrior";

// Drafting a fuel nozzle report: every write-up from the last report of the same nozzle, the way
// they build theirs in Word (copy the last one, change the job). A Repair Report starts from this
// job's own Inspection Report -- the one made here (the sections are shared) or in Word.

/** The cover's title line ("GEF7EA DLN1 Primary Fuel Nozzle – Gas Only") -- kept as a custom cover
 * field so it can be edited with the rest of the cover. */
export const FN_TITLE_FIELD = "fnTitle";

/** The most photos the automatic pick puts in (six pages); the tech rep can add more. */
const FN_MAX_PHOTOS = 36;

/** A section id → which part of the Word report it's drafted from. */
const FROM: Record<string, keyof Pick<FnDraft, "abstract" | "scope" | "findings" | "recommendations">> = {
  fnAbstract: "abstract",
  fnAbstractFinal: "abstract",
  fnScope: "scope",
  fnFindings: "findings",
  fnRecommendations: "recommendations",
};

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The last job's own details swapped for this one's: its job number, its PO. */
function withThisJob(text: string, prior: FnPriorReport, draft: FnDraft, scan: JobScanResult): string {
  let out = text;
  if (prior.jobNumber && scan.metadata.jobNumber) out = out.replace(new RegExp(`\\b${prior.jobNumber}\\b`, "g"), scan.metadata.jobNumber);
  const po = Object.entries(draft.info).find(([k]) => /PO\b|purchase order/i.test(k))?.[1]?.trim();
  if (po && scan.metadata.customerPO && !/^tbd$/i.test(scan.metadata.customerPO)) out = out.replace(new RegExp(escapeRe(po), "g"), scan.metadata.customerPO);
  return out;
}

const label = (prior: FnPriorReport, kind: string) => `Job ${prior.jobNumber}'s ${kind} (${prior.customer})`;

type Source = { p: FnPriorReport; d: FnDraft | null } | null;
type Sources = { ia: Source; rr: Source; own: Source };

/** Where the write-ups come from. Inspection Report: the last same-nozzle Inspection Report.
 * Repair Report: the findings and scope from this job's own Inspection Report (Word) when there is
 * one, the letter and the repair scope from the last same-nozzle Repair Report. */
async function fnSources(scan: JobScanResult, repair: boolean): Promise<Sources> {
  const jobRoot = scan.jobRoot;
  const part = scan.metadata.part || scan.metadata.component;
  const customer = scan.metadata.customer;
  const read = async (p: FnPriorReport | null): Promise<Source> => (p ? { p, d: await readFnDraft(p.file).catch(() => null) } : null);
  const [ia, rr, own] = await Promise.all([
    findFnPrior(jobRoot, part, customer, "ia").catch(() => null).then(read),
    repair ? findFnPrior(jobRoot, part, customer, "repair").catch(() => null).then(read) : null,
    repair ? findFnOwnReport(jobRoot, "ia").catch(() => null).then(read) : null,
  ]);
  return { ia, rr, own };
}

function fnSectionDraft(id: string, { ia, rr, own }: Sources, scan: JobScanResult, repair: boolean): { content: string; seededFrom: string } | null {
  const key = FROM[id];
  if (!key) return null;
  const order = !repair ? [ia] : id === "fnAbstractFinal" || id === "fnRecommendations" ? [rr, own, ia] : [own, rr, ia];
  const source = order.find((s) => s?.d?.[key]);
  if (!source?.d) return null;
  const isOwn = source === own;
  return {
    content: isOwn ? source.d[key]! : withThisJob(source.d[key]!, source.p, source.d, scan),
    seededFrom: isOwn ? "This job's Inspection Report" : label(source.p, repair && source === rr ? "Repair Report" : "Inspection Report"),
  };
}

/** "Start over" on one write-up: drafted again from the last report, as the scan does. */
export async function fnRedraft(scan: JobScanResult, sectionId: string): Promise<{ content: string; seededFrom: string } | null> {
  if (!FROM[sectionId]) return null;
  const repair = scan.reportType === "Repair Report";
  return fnSectionDraft(sectionId, await fnSources(scan, repair), scan, repair);
}

export async function autoDraftFnJob(scan: JobScanResult, template: ReportTemplate): Promise<void> {
  const jobRoot = scan.jobRoot;
  const state = await loadJobState(jobRoot);
  const ids = new Set(scan.sections.map((s) => s.id));
  const untouched = (id: string) => {
    const s = state.sections[id];
    return ids.has(id) && !s?.content?.trim() && !(s?.selectedPhotoPaths?.length) && !s?.acknowledged;
  };
  const repair = template.reportType === "Repair Report";
  const sources = await fnSources(scan, repair);
  const { ia, rr, own } = sources;
  const customer = scan.metadata.customer;
  const patches: Record<string, Partial<SectionState>> = {};
  const stamp = new Date().toISOString();
  for (const id of Object.keys(FROM)) {
    if (!untouched(id)) continue;
    const draft = fnSectionDraft(id, sources, scan, repair);
    patches[id] = draft
      ? { content: draft.content, seededFrom: draft.seededFrom, draftError: undefined, lastGeneratedAt: stamp }
      : { draftError: "No earlier report of this nozzle was found on J: — write this section, or paste it in from Word." };
  }

  // Cover: the nozzle line off the last same-nozzle cover, the customer's site the way their own
  // last cover wrote it ("Pelican Power - Bayou Cove"), the drawing number from the ID sheet.
  const cover = state.sections.cover;
  if (!cover?.acknowledged) {
    const fields = { ...cover?.fields };
    const customFields = [...(cover?.customFields ?? [])];
    const best = (own ?? ia ?? rr)?.d;
    const sameCustomer = best && (own ?? ia ?? rr)!.p.customer.split(/[\s-]+/)[0]?.toLowerCase() === customer.split(/[\s-]+/)[0]?.toLowerCase();
    if (best && !customFields.some((f) => f.id === FN_TITLE_FIELD) && best.coverLines[0]) {
      customFields.unshift({ id: FN_TITLE_FIELD, label: "Cover title", value: best.coverLines[0] });
    }
    const info = (k: RegExp) => (best ? Object.entries(best.info).find(([label]) => k.test(label))?.[1]?.trim() : undefined);
    if (!fields.customer?.trim() && sameCustomer && info(/^customer$/i)) fields.customer = info(/^customer$/i)!;
    if (!fields.component?.trim() && info(/component/i)) fields.component = info(/component/i)!;
    if (!fields.partNumbers?.trim() && !scan.metadata.partNumbers && info(/drawing/i)) fields.partNumbers = info(/drawing/i)!;
    patches.cover = { fields, customFields };
  }

  // Photos: the set, then the cover photo (the first of the set) for a cover nobody has picked.
  const photos = scan.sections.find((s) => s.id === "photoSet");
  if (photos && photos.matchedFiles.length > 0 && untouched("photoSet")) {
    try {
      const picked = await selectBestPhotos(photos.matchedFiles, repair ? "final" : "incoming");
      // Their reports carry five or six pages of photos (20277: 30), not the whole folder.
      patches.photoSet = { selectedPhotoPaths: picked.includedPaths.slice(0, FN_MAX_PHOTOS), content: picked.raw, draftError: undefined, lastGeneratedAt: stamp };
    } catch (err) {
      patches.photoSet = { draftError: err instanceof Error ? err.message : String(err) };
    }
  }
  const firstPhoto = patches.photoSet?.selectedPhotoPaths?.[0] ?? state.sections.photoSet?.selectedPhotoPaths?.[0];
  if (firstPhoto && untouched("coverPhoto")) patches.coverPhoto = { selectedPhotoPaths: [firstPhoto] };

  if (Object.keys(patches).length > 0) await updateSectionStates(jobRoot, patches);
}
