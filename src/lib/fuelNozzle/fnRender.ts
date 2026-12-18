import { promises as fs } from "fs";
import path from "path";
import { PDFDocument, degrees, type PDFPage } from "pdf-lib";
import type { JobScanResult, SectionScanResult } from "../ingest/scanJobFolder";
import type { JobState } from "../state/jobState";
import { effectiveMultiSelection } from "../state/selection";
import { photoPick } from "../pdf/photoGroups";
import { photoToDataUri, renderNarrative, reportSections, sectionText } from "../pdf/renderReportHtml";
import { excelExhibitToPdf, visibleSheets } from "../pdf/excelExhibit";
import { emptyFormPages } from "../pdf/blankPages";
import { renderPdf } from "../pdf/htmlToPdf";
import { savedCustomerLogo } from "../pdf/customerLogos";
import { toLongPath } from "../util/longPath";
import { findFnOwnReport, findFnPrior, readFnDraft } from "./fnPrior";
import { FN_TITLE_FIELD, fnReportField, isFnReportField } from "./fnDraft";

// A fuel nozzle report printed the way Nexgen's Word reports are (Pelican Power 20277, Brian
// Nacol's Inspection Report and Juan Mares' Repair Report): Letter pages, the Nexgen letterhead and
// "NG Job # / PO #" on every page, the company footer and "Page X of Y"; a cover with the customer's
// logo, the nozzle, the site, the report and one photo; the job details table and letter; each
// write-up on its own page; each form on its own page under its heading, a landscape form turned
// sideways to fit; the photos six to a page.
//
// Built in three passes: our own pages (HTML through Chrome) with the letterhead's space left
// blank; the forms' real pages (printed through Excel) drawn onto heading pages; then every page's
// letterhead and footer, rendered once for the whole page count and laid over each page.

const IN = 72;
const PAGE = { width: 8.5 * IN, height: 11 * IN };
/** Where a form goes on its page: below the heading, above the footer, inside the side margins. */
const FORM_BOX = { left: 0.95 * IN, right: 7.55 * IN, top: 1.85 * IN, bottom: 9.45 * IN };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const publicCache = new Map<string, string>();
async function publicImage(name: string): Promise<string> {
  if (!publicCache.has(name)) {
    const buffer = await fs.readFile(path.join(process.cwd(), "public", name));
    publicCache.set(name, `data:image/${name.endsWith(".png") ? "png" : "jpeg"};base64,${buffer.toString("base64")}`);
  }
  return publicCache.get(name)!;
}

/** "2026-02-06" (how the cover editor stores it) → "February 6, 2026", how their reports date. */
function longDate(raw: string | undefined): string {
  const d = raw?.trim() ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw.trim()) ? `${raw.trim()}T12:00:00` : raw) : new Date();
  return isNaN(d.getTime()) ? (raw ?? "") : d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

/** The customer's logo off their reports: this job's own Word report, else their last one. */
export async function fnReportLogo(scan: Pick<JobScanResult, "jobRoot" | "metadata">): Promise<string | null> {
  for (const find of [
    () => findFnOwnReport(scan.jobRoot, "ia"),
    () => findFnOwnReport(scan.jobRoot, "repair"),
    () => findFnPrior(scan.jobRoot, scan.metadata.part, scan.metadata.customer, "ia", true),
  ]) {
    const report = await find().catch(() => null);
    const logo = report ? (await readFnDraft(report.file).catch(() => null))?.logo : undefined;
    if (logo) return logo;
  }
  return null;
}

/** The customer's logo: the one saved in the app for them, else the one off their reports. */
export async function fnCustomerLogo(scan: Pick<JobScanResult, "jobRoot" | "metadata">): Promise<string | null> {
  return (await savedCustomerLogo(scan.metadata.customer).catch(() => null)) ?? (await fnReportLogo(scan));
}

// ---- The forms -----------------------------------------------------------------------------------

interface FormPage {
  heading: string;
  pdf: string;
  page: number;
}

/** A form's heading from its file name: "NAFS-7EA-PFN-0101 Gas Tip  Final" → "Final Gas Tip". */
export function fnFormHeading(baseName: string, stage: "incoming" | "final"): string {
  let name = baseName
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/^(?:\d{4,6}[\s_-]+)?NAFS-[A-Z0-9 ]*?(?:-[A-Z0-9]+)*?-\d{3,4}\s*/i, "")
    .replace(/[_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const final = /\bfinal\b/i.test(name) || stage === "final";
  name = name.replace(/\s*-?\s*\bfinal\b\s*/i, " ").trim();
  const known: Array<[RegExp, string]> = [
    [/^(id|identification)$/i, "Receiving Identification"],
    [/^gas tips?$/i, "Gas Tip Identification"],
    [/^nd[te]\b/i, "NDE Inspection"],
    [/flange face/i, "Flange Face Inspection"],
    [/rocket/i, "Rocket Inspection"],
    [/pressure test|leak test/i, "Pressure Test"],
  ];
  if (final && /^gas tips?$/i.test(name)) return "Final Gas Tip Dimensional Inspection";
  const hit = known.find(([re]) => re.test(name));
  const heading = hit ? hit[1] : name.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  return final && !/^final\b/i.test(heading) ? `Final ${heading.replace(/^Receiving /, "")}` : heading;
}

/** The sheets of a form workbook that print, with their headings. A flow test workbook holds the
 * incoming and final reports side by side ("Incoming Report", "Final Report", plus the "Gas Tip"
 * individual tip flows the Inspection Report also shows); any other form prints its first sheet. */
async function formSheets(file: string, baseName: string, stage: "incoming" | "final", theirs: string[] = []): Promise<Array<{ sheet?: string; heading: string }>> {
  const sheets = await visibleSheets(file);
  const reportSheets = sheets.filter((s) => /report/i.test(s));
  if (reportSheets.length > 0 && /flow/i.test(baseName)) {
    const out: Array<{ sheet?: string; heading: string }> = [];
    // "Incoming Report", or "Received Gas Test Report" + "Received Oil Test Report" (a dual fuel
    // support housing's, Mid Georgia 20585): each of the stage's report sheets.
    const picks = reportSheets.filter((s) => (stage === "final" ? /final/i : /incoming|receiv/i).test(s));
    const stageWord = stage === "final" ? "Final" : "Incoming";
    for (const pick of picks) {
      const medium = picks.length > 1 ? pick.match(/\b(gas|oil|liquid|water|air)\b/i)?.[1] : undefined;
      out.push({ sheet: pick, heading: medium ? `${stageWord} ${medium[0].toUpperCase()}${medium.slice(1).toLowerCase()} Flow Test` : `${stageWord} Flow Test` });
    }
    const tips = sheets.find((s) => /^gas\s*tip/i.test(s.trim()));
    if (stage === "incoming" && tips) out.push({ sheet: tips, heading: "Gas Tip Individual Flow Test Ae (in^2)" });
    // A dual fuel workbook's other result sheets ("Oil", "Water") when the last report printed
    // them ("Oil Cartridge Mass Flow Rate", "Water Cartridge Mass Flow Rate" -- TVA 20354).
    if (stage === "incoming") {
      for (const sheet of sheets) {
        const name = sheet.trim();
        if (/report|data|^gas\s*tip|^sheet\d*$|^pm\d/i.test(name) || name.length < 3) continue;
        const theirHeading = theirs.find((h) => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(h.trim()));
        if (theirHeading) out.push({ sheet, heading: theirHeading });
      }
    }
    return out;
  }
  // A pressure test kept a sheet per group of hoses ("PM1", "PM2", "PM3"; "Group 3", "Group 4" --
  // 18811, 19154): every group, as their reports print them. Not the "Sheet3"-style empties.
  if (/pressure\s*test|leak\s*test/i.test(baseName)) {
    const groups = sheets.filter((s) => !/^sheet\s*\d*$/i.test(s.trim()));
    if (groups.length > 1) {
      const heading = fnFormHeading(baseName, stage);
      return groups.map((sheet) => ({ sheet, heading: new RegExp(`^${heading}$`, "i").test(sheet.trim()) ? heading : `${heading} ${sheet.trim()}` }));
    }
  }
  return [{ heading: fnFormHeading(baseName, stage) }];
}

/** Their headings for our forms: the last report's own wording for each one ("Identification",
 * "Incoming Flow Test Results", "Incoming Dimensions"), matched to ours by the words they share --
 * each of theirs used once, ours kept where none of theirs fits. */
export function theirFormHeadings(ours: string[], theirs: string[]): Map<string, string> {
  const GENERIC = new Set(["incoming", "final", "test", "tests", "results", "result", "inspection", "report", "the", "and", "of", "sheet", "new", "receiving", "form", "as", "received", "&"]);
  const words = (h: string) =>
    h.toLowerCase().replace(/\bid\b/g, "identification").replace(/\bnd[te]\b/g, "ndt").replace(/\bdims?\b/g, "dimensions").replace(/[^a-z0-9& ]+/g, " ").split(/\s+/).filter(Boolean);
  const pairs: Array<{ o: string; t: string; score: number }> = [];
  for (const o of new Set(ours)) {
    const ow = words(o);
    for (const t of new Set(theirs)) {
      const tw = words(t);
      const core = ow.filter((w) => !GENERIC.has(w) && tw.includes(w)).length;
      if (core === 0) continue;
      // Ties go to the one that agrees on incoming / final and has the fewest extra words.
      const stage = ["incoming", "final"].filter((w) => ow.includes(w) === tw.includes(w)).length;
      const extra = tw.filter((w) => !GENERIC.has(w) && !ow.includes(w)).length + ow.filter((w) => !GENERIC.has(w) && !tw.includes(w)).length;
      pairs.push({ o, t, score: core * 10 + stage * 2 - extra });
    }
  }
  const out = new Map<string, string>();
  const used = new Set<string>();
  for (const p of pairs.sort((a, b) => b.score - a.score)) {
    if (out.has(p.o) || used.has(p.t)) continue;
    out.set(p.o, p.t);
    used.add(p.t);
  }
  return out;
}

/** A form printed for another job -- a copy left in this job's folder from the last one (20278's
 * Flange Face sheet still reads "Job #19500 ... Lee County") -- names a job number, none of them
 * this job's. */
async function formForAnotherJob(bytes: Uint8Array, jobNumber: string): Promise<boolean> {
  if (!jobNumber) return false;
  try {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: true, isEvalSupported: false }).promise;
    const text = (await (await doc.getPage(1)).getTextContent()).items.map((i) => ("str" in i ? i.str : "")).join(" ");
    await doc.destroy();
    if (new RegExp(`\\b${jobNumber}\\b`).test(text)) return false;
    const named = [...text.matchAll(/\bJob\s*(?:#|No\.?|Number)\s*:?\s*(\d{4,6})\b/gi)].map((m) => m[1]);
    return named.length > 0 && named.every((n) => n !== jobNumber);
  } catch {
    return false;
  }
}

async function sectionForms(section: SectionScanResult, scan: JobScanResult, state: JobState, skipped: string[], theirs: string[] = []): Promise<FormPage[]> {
  const stage = section.id === "finalData" ? "final" : "incoming";
  const out: Array<FormPage & { rank: number }> = [];
  // Their order: identification first, the incoming flow test next, the other forms by number,
  // the tips' individual flows last; on the final stage the flow test closes the set.
  // The NAFS forms in form-number order (Pelican Power 20277: 0101 Gas Tip, 0102 Pressure Test,
  // 0107 Flange Face), the NDT sheets after them, anything unnumbered after those.
  const rank = (heading: string, baseName: string, i: number) => {
    if (/identification$/i.test(heading) && !/gas tip/i.test(heading)) return 0;
    if (/^incoming flow/i.test(heading)) return 1;
    if (/individual flow/i.test(heading)) return 8;
    if (/^final flow/i.test(heading)) return 9;
    if (/\bND[TE]\b/i.test(baseName)) return 6 + i / 1000;
    const form = baseName.match(/^(?:\d{4,6}[\s_-]+)?NAFS-.*?-(\d{3,4})\b/i)?.[1];
    return form ? 2 + Number(form) / 10000 : 7 + i / 1000;
  };
  const files = effectiveMultiSelection(section, state.sections[section.id]);
  for (const [n, file] of files.entries()) {
    const items =
      file.ext === ".pdf"
        ? [{ pdf: file.absolutePath as string | null, heading: section.custom ? section.title : fnFormHeading(file.baseName, stage) }]
        : await Promise.all(
            (await formSheets(file.absolutePath, file.baseName, stage, theirs)).map(async (s) => ({
              heading: s.heading,
              pdf: await excelExhibitToPdf(file.absolutePath, scan.metadata.jobNumber, s.sheet, true),
            }))
          );
    for (const item of items) {
      if (!item.pdf) {
        skipped.push(file.relativePath);
        continue;
      }
      const bytes = new Uint8Array(await fs.readFile(toLongPath(item.pdf)));
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true }).catch(() => null);
      if (!doc) {
        skipped.push(file.relativePath);
        continue;
      }
      // Picked by the tech rep by hand: theirs to keep, whatever it says.
      const handPicked = !!state.sections[section.id]?.selectedAttachmentPaths;
      if (!section.custom && !handPicked && (await formForAnotherJob(bytes, scan.metadata.jobNumber))) continue;
      // Pages with nothing filled in are left out, as their techs do; the heading goes on the
      // first page that's kept.
      const empty = await emptyFormPages(bytes);
      let first = true;
      for (let i = 0; i < doc.getPageCount(); i++) {
        if (empty.has(i)) continue;
        out.push({ heading: first ? item.heading : "", pdf: item.pdf, page: i, rank: rank(item.heading, file.baseName, n) + i / 1e6 });
        first = false;
      }
    }
  }
  if (section.custom) return out;
  const renamed = theirFormHeadings(out.filter((f) => f.heading).map((f) => f.heading), theirs);
  const sorted = out.sort((a, b) => a.rank - b.rank);
  const result = sorted.map((f) => (f.heading ? { ...f, heading: renamed.get(f.heading) ?? f.heading } : f));
  // One sheet printed over several pages, a page per group, that their report heads page by page
  // ("Pressure Test PM1" .. "PM4": Evergy Emporia 17343's leak test, a page per manifold): the
  // headings that follow in their report, one per page -- only when the pages and headings agree
  // in number.
  for (let i = 0; i < result.length; i++) {
    const own = sorted[i].heading;
    const theirsAt = theirs.indexOf(result[i].heading);
    if (!own || theirsAt < 0 || result[i].heading === own) continue;
    let pages = 0;
    while (i + 1 + pages < result.length && !result[i + 1 + pages].heading) pages++;
    if (!pages) continue;
    // The run of their headings this one sits in, all starting with our heading (in their order,
    // which isn't always PM1 first: 15955's goes Atomizing Air, PM2, PM1, PM3).
    const starts = (t: string) => t.toLowerCase().startsWith(own.toLowerCase());
    let from = theirsAt;
    while (from > 0 && starts(theirs[from - 1])) from--;
    let to = theirsAt + 1;
    while (to < theirs.length && starts(theirs[to])) to++;
    let series = theirs.slice(from, to);
    // Numbered groups, and this job has more of them than the last one ("PM1".."PM3" there, four
    // manifolds here): carry the numbering on.
    const numbered = series.map((h) => h.match(/^(.*?)(\d+)$/));
    if (series.length < pages + 1 && numbered.every((m, k) => m && m[1] === numbered[0]![1] && Number(m[2]) === k + 1)) {
      series = Array.from({ length: pages + 1 }, (_, k) => `${numbered[0]![1]}${k + 1}`);
    }
    if (series.length !== pages + 1) continue;
    // Numbered ones in number order, where the last report had them out of turn (PM2 before PM1).
    const slots = series.map((h, k) => (/\d+$/.test(h) ? k : -1)).filter((k) => k >= 0);
    const inOrder = slots.map((k) => series[k]).sort((a, b) => Number(a.match(/\d+$/)![0]) - Number(b.match(/\d+$/)![0]));
    slots.forEach((k, n) => (series[k] = inOrder[n]));
    series.forEach((h, k) => (result[i + k] = { ...result[i + k], heading: h }));
  }
  return result;
}

type Box = { left: number; bottom: number; right: number; top: number };

/** Where a printed form's lines, text and pictures actually are on its page (PDF units, y up) --
 * Excel prints a form at the top left of a Letter page with the rest left white, so placing the
 * whole page would leave the form small and off to one side. Null when the page can't be read. */
async function contentBox(pdfPath: string, pageIndex: number): Promise<Box | null> {
  try {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const data = new Uint8Array(await fs.readFile(toLongPath(pdfPath)));
    const doc = await pdfjs.getDocument({ data, useSystemFonts: true, isEvalSupported: false }).promise;
    try {
      const page = await doc.getPage(pageIndex + 1);
      const { OPS } = pdfjs;
      const box: Box = { left: Infinity, bottom: Infinity, right: -Infinity, top: -Infinity };
      const add = (x: number, y: number) => {
        box.left = Math.min(box.left, x);
        box.right = Math.max(box.right, x);
        box.bottom = Math.min(box.bottom, y);
        box.top = Math.max(box.top, y);
      };
      type M = [number, number, number, number, number, number];
      const apply = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
      const times = (a: M, b: M): M => [
        a[0] * b[0] + a[2] * b[1],
        a[1] * b[0] + a[3] * b[1],
        a[0] * b[2] + a[2] * b[3],
        a[1] * b[2] + a[3] * b[3],
        a[0] * b[4] + a[2] * b[5] + a[4],
        a[1] * b[4] + a[3] * b[5] + a[5],
      ];
      let ctm: M = [1, 0, 0, 1, 0, 0];
      const stack: M[] = [];
      let fill = "#000000";
      const fills: string[] = [];
      const painted = new Set([OPS.stroke, OPS.closeStroke, OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
      const fillOnly = new Set([OPS.fill, OPS.eoFill]);
      const ops = await page.getOperatorList();
      ops.fnArray.forEach((fn, i) => {
        const args = ops.argsArray[i];
        if (fn === OPS.save) {
          stack.push(ctm);
          fills.push(fill);
        } else if (fn === OPS.restore) {
          ctm = stack.pop() ?? ctm;
          fill = fills.pop() ?? fill;
        } else if (fn === OPS.transform) {
          ctm = times(ctm, args as M);
        } else if (fn === OPS.setFillRGBColor) {
          fill = String(args[0]).toLowerCase();
        } else if (fn === OPS.constructPath) {
          // [how it's painted, path, [minX, minY, maxX, maxY]] -- clipping paths ("endPath") and
          // white fills (a cell's background) don't count.
          const minMax = args[2] as ArrayLike<number> | undefined;
          if (!painted.has(args[0]) || !minMax || (fillOnly.has(args[0]) && fill === "#ffffff")) return;
          for (const [x, y] of [
            [minMax[0], minMax[1]],
            [minMax[2], minMax[3]],
            [minMax[0], minMax[3]],
            [minMax[2], minMax[1]],
          ])
            add(...apply(ctm, x, y));
        } else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
          for (const [x, y] of [
            [0, 0],
            [1, 1],
            [0, 1],
            [1, 0],
          ])
            add(...apply(ctm, x, y));
        }
      });
      const text = await page.getTextContent();
      for (const item of text.items) {
        if (!("str" in item) || !item.str.trim()) continue;
        const [a, b, , , x, y] = item.transform as number[];
        const size = Math.hypot(a, b) || item.height;
        add(x, y - size * 0.25);
        add(x + item.width, y + size);
      }
      return Number.isFinite(box.left) && box.right - box.left > 20 && box.top - box.bottom > 20 ? box : null;
    } finally {
      await doc.destroy();
    }
  } catch {
    return null;
  }
}

/** Draws a form's page into the box under its heading, as large as fits: just the form (cropped
 * to where it's printed), centred across the page and starting under the heading -- turned a
 * quarter left when it's wider than tall, the way theirs are pasted in. */
async function placeForm(out: PDFDocument, target: PDFPage, src: PDFDocument, pdfPath: string, pageIndex: number) {
  const source = src.getPage(pageIndex);
  const { width: pw, height: ph } = source.getSize();
  const found = await contentBox(pdfPath, pageIndex);
  const pad = 1.5;
  const crop = found
    ? { left: Math.max(0, found.left - pad), bottom: Math.max(0, found.bottom - pad), right: Math.min(pw, found.right + pad), top: Math.min(ph, found.top + pad) }
    : { left: 0, bottom: 0, right: pw, top: ph };
  const embedded = await out.embedPage(source, crop);
  const boxW = FORM_BOX.right - FORM_BOX.left;
  const boxH = FORM_BOX.bottom - FORM_BOX.top;
  const width = crop.right - crop.left;
  const height = crop.top - crop.bottom;
  const sideways = width > height * 1.1;
  const w = sideways ? height : width;
  const h = sideways ? width : height;
  const scale = Math.min(boxW / w, boxH / h);
  const drawnW = w * scale;
  const drawnH = h * scale;
  const left = FORM_BOX.left + (boxW - drawnW) / 2;
  const top = PAGE.height - FORM_BOX.top; // pdf-lib measures from the bottom
  const bottom = top - drawnH;
  if (sideways) {
    // Rotated 90° anticlockwise about its own bottom-left corner: it then spans leftwards from x.
    target.drawPage(embedded, { x: left + drawnW, y: bottom, xScale: scale, yScale: scale, rotate: degrees(90) });
  } else {
    target.drawPage(embedded, { x: left, y: bottom, xScale: scale, yScale: scale });
  }
}

// ---- Our pages -------------------------------------------------------------------------------------

const STYLES = `
  @page { size: Letter; margin: 1.35in 1in 1.5in 1in; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Calibri, Carlito, "Segoe UI", Arial, sans-serif; font-size: 12pt; color: #000; line-height: 1.15; }
  .page { break-after: page; }
  .fn-gap { height: 18pt; }
  .page:last-child { break-after: auto; }
  h1.fn-heading { font-size: 18pt; font-weight: 700; text-align: center; margin: 0.08in 0 0.2in; }
  .cover { text-align: center; }
  .cover .logo { height: 1.55in; margin-top: 0.05in; display: flex; align-items: center; justify-content: center; }
  .cover .logo img { max-height: 1.55in; max-width: 3.2in; }
  .cover .t1 { font-size: 22pt; font-weight: 700; margin: 0.45in 0 0; }
  .cover .t2 { font-size: 18pt; font-weight: 700; margin: 0.18in 0 0; }
  .cover .t3 { font-size: 16pt; font-weight: 700; margin: 0.18in 0 0.18in; }
  .cover .photo { width: 5.45in; height: 4.1in; margin: 0 auto; }
  .cover .photo img { width: 100%; height: 100%; object-fit: cover; }
  table.fn-info { width: 100%; border-collapse: collapse; margin: 0 0 0.25in; font-size: 11pt; }
  table.fn-info td { padding: 1.5pt 4pt; vertical-align: top; width: 52%; }
  table.fn-info td + td { width: 48%; }
  table.fn-info tr:first-child td { border-top: 0.75pt solid #000; border-bottom: 0.75pt solid #000; font-weight: 700; font-size: 12pt; }
  table.fn-info tr:last-child td { border-bottom: 0.75pt solid #000; }
  .fn-text { font-size: 12pt; }
  .fn-text p { margin: 0 0 9pt; }
  .fn-text p.subhead, .fn-text p.callout { margin: 0 0 9pt; font-weight: inherit; }
  .fn-text p.subhead ~ p:not(.subhead):not(.callout) { margin-left: 0.5in; }
  .fn-text ul, .fn-text ol { margin: 0 0 9pt; padding-left: 0.5in; }
  .fn-text p.subhead ~ ul, .fn-text p.subhead ~ ol { margin-left: 0.5in; }
  .fn-text li { margin: 0 0 2pt; padding-left: 4pt; }
  .fn-text ul { list-style: disc; }
  .fn-text ul ul, .fn-text ol ul { list-style: "o  "; margin: 0; }
  .fn-text ul ul ul, .fn-text ol ul ul { list-style: square; }
  .fn-text li > ul, .fn-text li > ol { margin: 2pt 0 0; }
  .fn-abstract ul { margin-left: 1in; }
  .fn-abstract ul ~ p { margin-left: 0.5in; }
  .photos { display: grid; grid-template-columns: 3.05in 3.05in; column-gap: 0.45in; row-gap: 0.22in; justify-content: center; margin-top: 0.05in; }
  .photos div { width: 3.05in; height: 2.28in; overflow: hidden; }
  .photos img { width: 100%; height: 100%; object-fit: cover; display: block; }
`;

const doc = (body: string) => `<!doctype html><html><head><meta charset="utf-8"><style>${STYLES}</style></head><body>${body}</body></html>`;

function renderPages(html: string): Promise<Buffer> {
  return renderPdf(html, { format: "Letter", printBackground: true, preferCSSPageSize: true });
}

/** The letterhead and footer for every page, "Page i of n" on each -- one page of these per report page. */
async function chromePages(n: number, jobNumber: string, po: string): Promise<Buffer> {
  const nexgen = await publicImage("nexgen-logo.jpg");
  const apg = await publicImage("apg-footer-logo.png");
  const one = (i: number) => `
    <div class="sheet">
      <img class="nexgen" src="${nexgen}" />
      <div class="job"><div class="no">NG Job #${esc(jobNumber)}</div>${po ? `<div class="po">PO # ${esc(po)}</div>` : ""}<div class="conf">Proprietary and Confidential</div></div>
      <div class="foot">
        <div class="co">Nexgen – Advanced Fuel Systems, an Allied Power Group Company</div>
        <div>2430 Farrell Rd</div><div>Houston, TX&nbsp; 77073</div>
        <div class="ph">(281) 789-2000 main</div><div class="ph">(281) 789-2100 fax</div>
        <img class="apg" src="${apg}" />
      </div>
      <div class="pg">Page ${i} of ${n}</div>
    </div>`;
  const css = `
    @page { size: Letter; margin: 0; }
    body { margin: 0; font-family: Calibri, Carlito, "Segoe UI", Arial, sans-serif; color: #000; }
    .sheet { position: relative; width: 8.5in; height: 11in; break-after: page; overflow: hidden; }
    .sheet:last-child { break-after: auto; }
    .nexgen { position: absolute; left: 0.98in; top: 0.4in; width: 2.05in; }
    .job { position: absolute; left: 5.72in; top: 0.4in; }
    .job .no { font-size: 20pt; font-weight: 700; line-height: 1.05; }
    .job .po { font-size: 11pt; font-weight: 700; margin-top: 1pt; }
    .job .conf { font-size: 8pt; }
    .foot { position: absolute; left: 0.98in; right: 0.85in; top: 9.66in; border-top: 0.75pt solid #808080; padding-top: 2pt; font-size: 10pt; line-height: 1.2; }
    .foot .co { font-weight: 700; }
    .foot .ph { font-size: 7.5pt; }
    .apg { position: absolute; left: 5.3in; top: 0.2in; width: 0.82in; }
    .pg { position: absolute; left: 0; right: 0; top: 10.62in; text-align: center; font-size: 10pt; }`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>${Array.from({ length: n }, (_, i) => one(i + 1)).join("")}</body></html>`;
  return renderPdf(html, { format: "Letter", printBackground: true, preferCSSPageSize: true, margin: { top: "0", bottom: "0", left: "0", right: "0" } });
}

type Chunk = { kind: "html"; pages: string[] } | { kind: "forms"; forms: FormPage[] };

export async function generateFnReportPdf(scan: JobScanResult, state: JobState): Promise<{ buffer: Buffer; skippedAttachments: string[] }> {
  const cover = state.sections.cover;
  const field = (k: string) => (cover?.fields?.[k] ?? "").trim() || String((scan.metadata as unknown as Record<string, unknown>)[k] ?? "").trim();
  const po = /^tbd$/i.test(field("customerPO")) ? "" : field("customerPO");
  const jobNumber = field("jobNumber") || scan.metadata.jobNumber;
  const custom = (id: string) => cover?.customFields?.find((f) => f.id === id)?.value?.trim() ?? "";
  // No title from an earlier report: the model and the part -- without the model twice when the
  // folder name already starts with it ("21683 F7EA Flex hoses").
  const model = scan.metadata.turbineModel;
  const title = custom(FN_TITLE_FIELD) || (model && !scan.metadata.part.toUpperCase().includes(model.toUpperCase()) ? `${model} ${scan.metadata.part}` : scan.metadata.part);
  // Yesterday's single title field ("fnReportName") counts for whichever report it names.
  const legacy = custom("fnReportName");
  const ownTitle = custom(fnReportField(scan.reportType)) || (legacy && /repair/i.test(legacy) === (scan.reportType === "Repair Report") ? legacy : "");
  const reportName = ownTitle || scan.reportType;
  const site = field("customer");
  const renamed = state.sectionTitles?.[scan.reportType] ?? {};
  const titleOf = (s: SectionScanResult) => renamed[s.id] || state.sections[s.id]?.fnHeading || s.title;
  const skipped: string[] = [];
  // The last report of the same kind, for their form headings.
  let theirHeadings: Promise<string[]> | undefined;
  const theirs = () =>
    (theirHeadings ??= Promise.all(
      (scan.reportType === "Repair Report" ? (["repair", "ia"] as const) : (["ia"] as const)).map((k) =>
        findFnPrior(scan.jobRoot, scan.metadata.part, scan.metadata.customer, k)
          .then((p) => (p ? readFnDraft(p.file) : null))
          .then((d) => d?.formHeadings ?? [])
          .catch(() => [] as string[])
      )
    ).then((lists) => [...new Set(lists.flat())]));

  // Cover.
  const logo = await fnCustomerLogo(scan);
  const coverPick = state.sections.coverPhoto?.selectedPhotoPaths?.[0] ?? photoPick({ id: "photoSet", matchedFiles: scan.sections.find((s) => s.id === "photoSet")?.matchedFiles ?? [] }, state.sections.photoSet, scan.reportType)[0];
  const coverFile = coverPick ? scan.sections.flatMap((s) => s.matchedFiles).find((f) => f.relativePath === coverPick) : undefined;
  const coverPhoto = coverFile ? await photoToDataUri(coverFile.absolutePath, state.sections.coverPhoto?.photoCrops?.[coverFile.relativePath]).catch(() => null) : null;
  const coverHtml = `<div class="page cover">
    <div class="logo">${logo ? `<img src="${logo}" />` : ""}</div>
    <div class="t1">${esc(title)}</div>
    ${site ? `<div class="t2">${esc(site)}</div>` : ""}
    <div class="t3">${esc(reportName)}</div>
    ${coverPhoto ? `<div class="photo"><img src="${coverPhoto}" /></div>` : ""}
  </div>`;

  const chunks: Chunk[] = [{ kind: "html", pages: [coverHtml] }];
  const html = (page: string) => {
    const last = chunks[chunks.length - 1];
    if (last.kind === "html") last.pages.push(page);
    else chunks.push({ kind: "html", pages: [page] });
  };

  // The job details rows, as their table: the cover's values, any extra rows the tech rep added.
  const infoRows: Array<[string, string]> = [
    ["Nexgen-AFS Job #", jobNumber],
    ["Customer", site],
    ["Customer PO#", po],
    ["Component Description", field("component") || scan.metadata.part],
    ["Drawing #", field("partNumbers")],
    ["Report Date", longDate(cover?.fields?.date)],
    ...(cover?.customFields ?? []).filter((f) => f.id !== FN_TITLE_FIELD && !isFnReportField(f.id) && f.value.trim()).map((f) => [f.label, f.value] as [string, string]),
  ];
  const infoTable = `<table class="fn-info">${infoRows
    .filter(([, v], i) => i === 0 || v.trim())
    .map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v).replace(/\n/g, "<br>")}</td></tr>`)
    .join("")}</table>`;

  // Which page (count of the current html chunk) the last write-up went on, so the next one can
  // carry on below it.
  let lastWriteUp = 0;
  for (const section of reportSections(scan, state)) {
    const id = section.id;
    if (id === "coverPhoto") continue;
    if (section.generation !== "llm-narrative" || /^fnAbstract/.test(id)) lastWriteUp = 0;
    if (section.generation === "llm-narrative") {
      const text = sectionText(scan, state, id);
      if (/^fnAbstract/.test(id)) {
        html(`<div class="page"><h1 class="fn-heading">${esc(renamed[section.id] || (ownTitle ? reportName : section.title))}</h1>${infoTable}<div class="fn-text fn-abstract">${renderNarrative(text)}</div></div>`);
      } else if (text?.trim()) {
        const body = `<h1 class="fn-heading">${esc(titleOf(section))}</h1><div class="fn-text">${renderNarrative(text)}</div>`;
        // Carrying on down the page after the write-up before it, the way that report laid it out.
        const last = chunks[chunks.length - 1];
        if (state.sections[id]?.fnSamePage && lastWriteUp && last.kind === "html" && last.pages.length === lastWriteUp) {
          last.pages[last.pages.length - 1] = last.pages[last.pages.length - 1].replace(/<\/div>$/, `<div class="fn-gap"></div>${body}</div>`);
        } else {
          html(`<div class="page">${body}</div>`);
        }
        const now = chunks[chunks.length - 1];
        lastWriteUp = now.kind === "html" ? now.pages.length : 0;
      }
      continue;
    }
    if (section.generation === "attach-multi") {
      const forms = await sectionForms(section, scan, state, skipped, await theirs());
      if (forms.length) chunks.push({ kind: "forms", forms });
      continue;
    }
    if (section.generation === "llm-vision-select") {
      const paths = photoPick(section, state.sections[id], scan.reportType);
      const byPath = new Map(section.matchedFiles.map((f) => [f.relativePath, f]));
      const uris = (
        await Promise.all(
          paths.map((p) => (byPath.get(p) ? photoToDataUri(byPath.get(p)!.absolutePath, state.sections[id]?.photoCrops?.[p]).catch(() => null) : null))
        )
      ).filter((u): u is string => !!u);
      for (let i = 0; i < uris.length; i += 6) {
        html(`<div class="page"><div class="photos">${uris
          .slice(i, i + 6)
          .map((u) => `<div><img src="${u}" /></div>`)
          .join("")}</div></div>`);
      }
    }
  }

  // Pass 1 and 2: our pages, then each form on its heading page.
  const out = await PDFDocument.create();
  for (const chunk of chunks) {
    if (chunk.kind === "html") {
      const rendered = await PDFDocument.load(new Uint8Array(await renderPages(doc(chunk.pages.join("")))));
      (await out.copyPages(rendered, rendered.getPageIndices())).forEach((p) => out.addPage(p));
      continue;
    }
    const headings = await PDFDocument.load(
      new Uint8Array(await renderPages(doc(chunk.forms.map((f) => `<div class="page"><h1 class="fn-heading">${esc(f.heading) || "&nbsp;"}</h1></div>`).join(""))))
    );
    const pages = await out.copyPages(headings, headings.getPageIndices());
    const sources = new Map<string, PDFDocument>();
    for (let i = 0; i < chunk.forms.length; i++) {
      const form = chunk.forms[i];
      const page = out.addPage(pages[i]);
      if (!sources.has(form.pdf)) sources.set(form.pdf, await PDFDocument.load(new Uint8Array(await fs.readFile(toLongPath(form.pdf))), { ignoreEncryption: true }));
      const src = sources.get(form.pdf)!;
      await placeForm(out, page, src, form.pdf, form.page);
    }
  }

  // Pass 3: the letterhead and footer over every page.
  const n = out.getPageCount();
  const chrome = await PDFDocument.load(new Uint8Array(await chromePages(n, jobNumber, po)));
  const overlays = await out.embedPages(chrome.getPages().slice(0, n));
  out.getPages().forEach((page, i) => page.drawPage(overlays[i], { x: 0, y: 0 }));

  const bytes = await out.save({ useObjectStreams: false });
  return { buffer: Buffer.from(bytes), skippedAttachments: skipped };
}
