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

/** The report's own name, on the cover and over the job details ("Inspection Report", or a tested
 * part's "Pressure Test Report") -- off the last report of the same part, editable on the cover. */
export const FN_REPORT_FIELD = "fnReportName";
/** The report title's cover field for one report: the Inspection Report's and the Repair Report's
 * are kept apart, as the cover is shared by both ("fnReportName" was both before -- left unread). */
export const fnReportField = (reportType: string) => `${FN_REPORT_FIELD}:${reportType === "Repair Report" ? "repair" : "ia"}`;
export const isFnReportField = (id: string) => id === FN_REPORT_FIELD || id.startsWith(`${FN_REPORT_FIELD}:`);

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
  return withThisCount(out, draft, Number(scan.metadata.quantity) || 0);
}

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
function numberWords(n: number): string {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : "");
  return `${ONES[Math.floor(n / 100)]} hundred${n % 100 ? ` ${numberWords(n % 100)}` : ""}`;
}

/** The last job's piece count swapped for this one's: their letter writes it "Sixty-five (65)" and
 * the findings "Flex lines (65) Pass". The last job's count is the one its letter spells out. */
function withThisCount(text: string, draft: FnDraft, count: number): string {
  if (!count || count > 999) return text;
  const words = "(?:(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|hundred|and)[\\s-]*)+";
  const spelled = new RegExp(`\\b(${words})\\((\\d{1,3})\\)`, "i");
  const theirs = (draft.abstract ?? "").match(spelled) ?? text.match(spelled);
  const old = theirs?.[2];
  if (!old || Number(old) === count) return text;
  const word = numberWords(count);
  return text
    .replace(new RegExp(`\\b${words}\\(${old}\\)`, "gi"), (m) => `${/^[A-Z]/.test(m) ? word[0].toUpperCase() + word.slice(1) : word} (${count})`)
    .replace(new RegExp(`\\(${old}\\)`, "g"), `(${count})`);
}

/** The last job's cover title for this job: this job's piece count ("GE7FA Pig Tail Piping (42)",
 * "... – 40 pcs"), and not the last job's unit ("Unit 7"), which isn't this one's. */
export function coverTitle(line: string, count: number, ownJob: boolean): string {
  let out = line;
  if (count > 0 && count < 1000) out = out.replace(/\((\d{1,3})\)/, `(${count})`).replace(/\b\d{1,3}(\s*(?:pcs|pieces|ea)\b)/i, `${count}$1`);
  if (!ownJob) out = out.replace(/[\s,–-]*\b(?:unit|GT|CT)\s*#?\s*\d+[A-Z]?\s*$/i, "");
  return out.trim();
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

function fnSectionDraft(id: string, { ia, rr, own }: Sources, scan: JobScanResult, repair: boolean): { content: string; seededFrom: string; heading?: string; samePage?: boolean } | null {
  const key = FROM[id];
  if (!key) return null;
  const order = !repair ? [ia] : id === "fnAbstractFinal" || id === "fnRecommendations" ? [rr, own, ia] : [own, rr, ia];
  const source = order.find((s) => s?.d?.[key]);
  if (!source?.d) return null;
  const isOwn = source === own;
  const part = key === "abstract" ? undefined : key;
  return {
    content: isOwn ? source.d[key]! : withThisJob(source.d[key]!, source.p, source.d, scan),
    seededFrom: isOwn ? "This job's Inspection Report" : label(source.p, repair && source === rr ? "Repair Report" : "Inspection Report"),
    heading: part ? source.d.headings?.[part] : undefined,
    samePage: part ? source.d.samePage?.[part] : undefined,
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
      ? { content: draft.content, seededFrom: draft.seededFrom, fnHeading: draft.heading, fnSamePage: draft.samePage, draftError: undefined, lastGeneratedAt: stamp }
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
      customFields.unshift({ id: FN_TITLE_FIELD, label: "Cover title", value: coverTitle(best.coverLines[0], Number(scan.metadata.quantity) || 0, !!own) });
    }
    // The report's name from the last report of the same kind (a Repair Report's from a Repair
    // Report, never from this job's Inspection Report).
    const sameKind = (repair ? rr : ia)?.d;
    const reportName = sameKind?.coverLines.slice(1).reverse().find((l) => /\breport$/i.test(l));
    const field = fnReportField(template.reportType);
    if (reportName && !customFields.some((f) => f.id === field)) customFields.push({ id: field, label: `${repair ? "Repair" : "Inspection"} report title`, value: reportName });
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
