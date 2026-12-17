import path from "path";
import { promises as fs } from "fs";
import { loadWorkbook, cellText } from "../ingest/excel";
import type { JobFile } from "../ingest/fileWalk";
import type { JobMetadata } from "../ingest/jobMetadata";
import { toLongPath } from "../util/longPath";

// Fuel nozzle jobs (Nexgen -- Advanced Fuel Systems). They don't live on T: with the rest of the
// shop: J:\Jobs-Shop\Year-2026\<Customer>\<job # and part>, e.g. "J:\Jobs-Shop\Year-2026\Pelican
// Power\20277 7EA DLN1 Primary Fuel Nozzle", each with the same four folders:
//   1-Operations       the reports (Word + PDF), the NAFS-* forms, flow tests, NDT, router, PO
//   2-Dwgs, Specs, QA
//   3-Pics             the photos, all in one folder
//   4-Data
// Their reports are Word documents in Nexgen's own format (fnRender.ts), drafted from the last
// report of the same nozzle (fnPrior.ts).

/** Where the fuel nozzle jobs are kept, below the drive letter (\\192.168.176.13\Jobs = J:). */
export const FN_JOBS_ROOT = /[\\/]Jobs-Shop[\\/]/i;
export const FN_OPERATIONS = "1-Operations";
export const FN_PICS = "3-Pics";

/** A fuel nozzle job: under Jobs-Shop, or laid out the way those are (a "1-Operations" folder). */
export async function isFuelNozzleJob(jobRoot: string): Promise<boolean> {
  if (FN_JOBS_ROOT.test(jobRoot)) return true;
  const ops = await fs.stat(toLongPath(path.join(jobRoot, FN_OPERATIONS))).catch(() => null);
  return Boolean(ops?.isDirectory());
}

/** The same test from a scan that's already been made: its template was a fuel nozzle one. */
export function isFuelNozzleScan(scan: { format?: string }): boolean {
  return scan.format === "fn";
}

/** "7EA", "F7FA", "GEF7E", "6B", "PSM F6B", "W501F", "W501D5A", "F5", "W251AA". */
const FN_MODEL = /^(GE)?F?R?[3-9][A-Z]{1,2}\d?$|^W?501[A-Z0-9]*$|^W?251[A-Z0-9]*$/i;

/** "Duke- Mill Creek" → "Duke - Mill Creek"; "Dow- Plaquemine" → "Dow - Plaquemine". */
export function fnCustomerName(folder: string): string {
  return folder.replace(/\s*-\s*/g, " - ").replace(/\s+/g, " ").trim();
}

/** The job's own details from where it sits on J: -- "20277 7EA DLN1 Primary Fuel Nozzle" under
 * "Pelican Power" -- then its PO and drawing number from its own files. */
export async function fnMetadata(jobRoot: string, files: JobFile[], blank: Omit<JobMetadata, "jobNumber" | "customer" | "part" | "quantity" | "sources">): Promise<JobMetadata> {
  const folder = path.basename(jobRoot).trim();
  const m = folder.match(/^(\d{4,6}(?:-\d{1,3})?)\s+(.+)$/);
  const jobNumber = m?.[1] ?? "";
  const part = (m?.[2] ?? folder).replace(/\s*\(QTY[^)]*\)\s*$/i, "").replace(/\s+/g, " ").trim();
  const words = part.split(/\s+/);
  const model = words.find((w) => FN_MODEL.test(w)) ?? "";
  const qty = folder.match(/\(QTY\.?\s*(\d+)/i)?.[1] ?? "";
  const metadata: JobMetadata = {
    ...blank,
    jobNumber,
    customer: fnCustomerName(path.basename(path.dirname(jobRoot))),
    part,
    quantity: qty,
    turbineModel: model.toUpperCase(),
    turbineOEM: /^W|501|251/i.test(model) ? "Siemens" : model ? "GE" : "",
    component: part,
    sources: ["folder name"],
  };

  // The PO: its own file in 1-Operations ("po 5248.pdf", "PO5248r1.pdf", "PO_APC11041332_SABIC...",
  // and filed-away copies: "zPO 6696r6.pdf", "zTAI-PO4082 Allied Power Group LLC.pdf").
  const po = files
    .filter((f) => f.folderPath.toLowerCase() === FN_OPERATIONS.toLowerCase() && f.ext === ".pdf")
    .map((f) => f.baseName.match(/^z?(?:[A-Z]{2,5}-)?po[\s#_-]*([A-Z]{0,4}\d[\dA-Z-]*?)(?:r\d+)?(?:[\s_.]|$)/i)?.[1])
    .find(Boolean);
  if (po) {
    metadata.customerPO = po.toUpperCase();
    metadata.sources.push("PO file");
  }

  // The drawing number: the one the identification sheet logs most against the pieces
  // ("100N680-01" on all ten of 20277's primaries).
  const idSheet = files.find((f) => f.folderPath.toLowerCase() === FN_OPERATIONS.toLowerCase() && f.ext === ".xlsx" && /\b(ID|identification)\b/i.test(f.baseName) && !/final|gas tip|tip id|air cone/i.test(f.baseName));
  if (idSheet) {
    try {
      const drawing = await mostCommonDrawing(idSheet.absolutePath);
      if (drawing) {
        metadata.partNumbers = drawing;
        metadata.sources.push(idSheet.baseName);
      }
    } catch {
      // left for the cover editor
    }
  }

  // How many pieces, when the folder name doesn't say: the serial numbers logged on the
  // identification sheet, or else on the pressure / leak test (21683's 30 flex hoses).
  if (!metadata.quantity) {
    const sheets = files.filter((f) => f.folderPath.toLowerCase() === FN_OPERATIONS.toLowerCase() && /^\.xls[xm]$/.test(f.ext) && !f.baseName.startsWith("~$"));
    const pick = [idSheet, sheets.find((f) => /pressure\s*test|leak\s*test/i.test(f.baseName))];
    for (const f of pick) {
      const n = f ? await serialCount(f.absolutePath).catch(() => 0) : 0;
      if (n > 0) {
        metadata.quantity = String(n);
        metadata.sources.push(`${f!.baseName} (serial numbers)`);
        break;
      }
    }
  }
  return metadata;
}

/** The entries under a "Serial #" heading, over the workbook's visible sheets. */
async function serialCount(xlsxPath: string): Promise<number> {
  const workbook = await loadWorkbook(xlsxPath);
  let n = 0;
  for (const sheet of workbook.worksheets) {
    if (sheet.state !== "visible") continue;
    let column = 0;
    let headingRow = 0;
    sheet.eachRow((row, r) => {
      if (column) return;
      row.eachCell((cell, c) => {
        if (!column && /^serial\s*(#|no\.?|number)/i.test(cellText(cell).trim())) {
          column = c;
          headingRow = r;
        }
      });
    });
    if (!column) continue;
    sheet.eachRow((row, r) => {
      const cell = row.getCell(column);
      // A merged entry counts once, at its top-left cell.
      if (cell.isMerged && cell.master.address !== cell.address) return;
      const t = r > headingRow ? cellText(cell).trim() : "";
      // Not the form number each printed page repeats over the column (NAFS-7EA-SFN-0104).
      if (t && /\d/.test(t) && !/^serial|^NAFS-|^F-\d|^job\b/i.test(t)) n++;
    });
  }
  return n;
}

/** A GE / Siemens drawing number as the ID sheets log them: "100N680-01", "119E5862G0001", "1A12345P001". */
const DRAWING = /^(\d{3}[A-Z]\d{3,4}(-\d{2,3})?|\d{3}[A-Z]\d{4}[GP]\d{3,4}|\d[A-Z]\d{5}[A-Z]\d{3})$/i;

async function mostCommonDrawing(xlsxPath: string): Promise<string | null> {
  const workbook = await loadWorkbook(xlsxPath);
  const counts = new Map<string, number>();
  for (const sheet of workbook.worksheets) {
    if (sheet.state !== "visible") continue;
    sheet.eachRow((row) =>
      row.eachCell((cell) => {
        const t = cellText(cell).trim();
        if (DRAWING.test(t)) counts.set(t.toUpperCase(), (counts.get(t.toUpperCase()) ?? 0) + 1);
      })
    );
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
