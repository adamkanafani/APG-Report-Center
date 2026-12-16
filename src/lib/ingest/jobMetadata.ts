import path from "path";
import { loadWorkbook, cellText } from "./excel";
import type { JobFile } from "./fileWalk";
import { findCandidates } from "./matchSource";
import { parseRouter } from "./parsers/router";
import { parseSerialNumberList, readSerialListFrame } from "./parsers/serialNumberList";
import { IA_ROUTER_RULES, REPAIR_ROUTER_RULES, SERIAL_LIST_RULES } from "../report-templates/vn-rules";
import { fnMetadata } from "../fuelNozzle/fnJob";

export interface JobMetadata {
  jobNumber: string;
  customer: string;
  customerPO: string;
  /** Customer's own asset / equipment number -- Calpine jobs carry it in the folder name ("... EQ
   * 10925569") and want it on the cover ("Asset#:", Job 20564). Blank prints nothing. */
  assetNumber: string;
  unit: string;
  part: string;
  quantity: string;
  date: string;
  techRep: string;
  /** "Customer" on the component-details page -- usually the same as the cover's, but Alfredo's
   * 20564 cover names the site (Zion Gas) while page 2 names the owner (Calpine). */
  detailsCustomer: string;
  turbineOEM: string;
  turbineModel: string;
  component: string;
  /** "TW57209, TW68351, TW68352" three to a line -- printed on the component-details page when a
   * part has only a handful of serialized pieces (Adan's diaphragm covers, Job 20992). */
  serialNumbers: string;
  partNumbers: string;
  material: string;
  coating: string;
  priorRepair: string;
  hours: string;
  starts: string;
  boxes: string;
  /** Where the fields came from, for transparency in the review UI. */
  sources: string[];
}

// The cover field list lives in coverFields.ts: the builder page (browser code) needs it, and
// importing it from here pulled this file's Excel/file-system code into the browser build.
export { COVER_FIELD_ORDER } from "./coverFields";

const BLANK: Omit<JobMetadata, "jobNumber" | "customer" | "part" | "quantity" | "sources"> = {
  customerPO: "TBD",
  assetNumber: "",
  detailsCustomer: "",
  unit: "",
  date: "",
  techRep: "",
  turbineOEM: "",
  turbineModel: "",
  component: "",
  serialNumbers: "",
  partNumbers: "",
  material: "",
  coating: "",
  priorRepair: "",
  hours: "",
  starts: "",
  boxes: "",
};

/** A turbine model/frame token as it appears in V&N job folder names: GE frames (F7EA, F7FA, 7FA,
 * F6B, F5LA, F7B, and the bare frames F3/F5, FR9EA, F7C-E), Siemens/Westinghouse (W501D5A, 501F,
 * MHI501F, D5A, V84, W251B11, W251AA), Alstom (GT11D5, GT24, GT8C, Liburdi's "11N2"). Bare "GT2"
 * is a unit, not a model -- only GT8 is a one-digit Alstom frame. */
const MODEL_TOKEN =
  /^(FR?[3-9][A-Z]{1,3}(-[A-Z])?(\.\d+)?|[5-9][A-Z]{1,3}(\.\d+)?|FR?[3-9]|(MHI)?W?501[A-Z0-9]*|W?251[A-Z][A-Z0-9]*|D5A?|V\d{2}(\.\d)?|GT\d{2}[A-Z0-9]*|GT8[A-Z]?|11N[A-Z0-9]?)$/i;
/** Unit/plant designators that sit between the customer and the model ("ZN-GT2", "SP-GTB",
 * "HM-GT2", "CT6", "DCT13", "GBY-82", "BCT-03", "UNIT 73") -- pulled out into the cover's Unit field
 * rather than left in the customer name. */
const UNIT_TOKEN = /^(([A-Z]{1,3}-)?GT[\dA-Z]{1,2}|D?CT\d+|U\d+|[A-Z]{2,4}-\d{1,3})$/i;

/** Acronyms the reports print in capitals wherever they turn up: OEMs, combustion system names
 * (DLN, PSM, MNQC, LEC), utilities ("NRG", "GPC", "HPI") and plant initials ("TH Wharton"). */
const KEEP_UPPER = new Set([
  "GE", "APG", "TBC", "PO", "NDT", "MHI", "DLN", "LLC", "UT", "FS", "SRP", "TVA", "NRG", "AEP", "PGE", "APS", "TEP", "FMPA", "PSE", "LP", "CT", "GT",
  "PSM", "MNQC", "LEC", "LECIII", "TH", "HPI", "GPC", "SS", "CS", "TP", "TPS", "CD", "IGV",
]);

/** "1ST STAGE NOZZLE" → "1st Stage Nozzle"; codes with digits stay as written ("CM2", "R1-6"). */
function titleCase(s: string): string {
  return s
    .split(/(\s+)/)
    .map((w) => {
      if (/^\d+(st|nd|rd|th)$/i.test(w)) return w.toLowerCase();
      if (/\d/.test(w)) return w.toUpperCase();
      if (KEEP_UPPER.has(w.toUpperCase().replace(/[^A-Z]/g, ""))) return w.toUpperCase();
      return w.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase());
    })
    .join("")
    .replace(/\bDLN1\b/g, "DLN");
}

/** A plant unit written after the model ("V84.2 YK-CT3 COMPRESSOR DIFFUSER", "W501F HM-GT1 ROW 2
 * RING SEGMENTS") -- the unit, not part of the part's name. */
const UNIT_AFTER_MODEL = /^[A-Z]{1,3}-(GT|CT)[\dA-Z]{1,3}$/i;

/** All-caps text in report casing: words title-cased, model / unit tokens with digits kept upper
 * ("F7FA", "ZN-GT2"), ordinals lower ("1st"), and a few acronyms kept as-is. Mixed-case text is
 * assumed deliberate and returned untouched. */
function reportCase(s: string): string {
  if (!s || /[a-z]/.test(s)) return s;
  return s
    .split(/(\s+)/)
    .map((w) => {
      if (/^\s+$/.test(w)) return w;
      if (/^\d+(ST|ND|RD|TH)$/i.test(w)) return w.toLowerCase();
      if (/\d/.test(w) || KEEP_UPPER.has(w.replace(/[^A-Z]/g, ""))) return w;
      return w.charAt(0) + w.slice(1).toLowerCase();
    })
    .join("")
    .replace(/\bNozzles\b/, "Nozzle")
    .replace(/\bComb\.?(?=\s|$)/g, "Combustion")
    // The covers write a DLN-1 set as plain "DLN" (Jobs 21558, 21561).
    .replace(/\bDLN1\b/g, "DLN");
}

/** Best-effort parse of the job folder's own name, e.g. "20312 EMISSIONS F7EA 1ST STAGE NOZZLE
 * (QTY 1)", "21564 DUKE DARLINGTON DCT13 D5A ROW 2 VANES", "20342 NRG GREENS BAYOU UNIT 73 GT11D5
 * ROW 3 VANES". The customer is everything before the turbine model token, the part everything
 * from it on; quantity only when a "(QTY n)" suffix is present. */
export function parseJobMetadataFromFolderName(jobRoot: string): JobMetadata {
  const folderName = path.basename(jobRoot);
  // "(QTY 10)", "(QTY. 1)", and a tube-and-retainer pair "(QTY 10 - 20 )" -- then maybe an asset
  // number ("EQ 11196576") or which set this is ("SET H", Altura's flow sleeves).
  const match = folderName
    .trim()
    .match(/^(\d{4,6}(?:-\d{1,2})?)\s+(.+?)\s*(\(QTY\.?\s*(\d+)(?:\s*-\s*(\d+))?\s*\.?\))?(\s+EQ\s*#?\s*\d+)?(\s+SET\s+([A-Z0-9]{1,3}))?\s*$/i);
  if (!match) return { jobNumber: "", customer: "", part: folderName, quantity: "", ...BLANK, sources: ["folder name"] };
  const [, jobNumber, rawDescription0, , qty = "", qty2 = "", , , set = ""] = match;
  const quantity = qty2 ? `${qty}/ ${qty2}` : qty;
  // A PO number written into the folder name ("V84.2 FLAME TUBE PO#TM020-2000027152") is the
  // cover's PO, not part of the part.
  const po = rawDescription0.match(/\s+PO\s*#\s*([A-Z0-9-]+)\s*$/i);
  const rawDescription = po ? rawDescription0.slice(0, po.index) : rawDescription0;
  // An asset number or its placeholder mid-name ("ISOS - EQ# 10403457", "EQ#PENDING", "EQ TBD")
  // isn't part of the part, nor is the dash left hanging before it.
  const description = rawDescription.replace(/\s*-?\s*\bEQ\s*[#-]?\s*(\d{5,}|PENDING|TBD)\b/gi, " ").replace(/[\s\u2013-]+$/, "");
  const assetNumber = folderName.match(/\bEQ\s*#?\s*(\d{5,})/i)?.[1] ?? "";
  const words = description.trim().split(/\s+/);
  // A lone "-" between the customer and the model ("CALPINE - V84.2 FLAME TUBE") belongs to
  // neither; one inside the part ("ROW 1 - 8") stays.
  const isDash = (w: string | undefined) => w !== undefined && /^[\u2013-]$/.test(w);
  const trimDashes = (ws: string[]) => {
    let a = 0, b = ws.length;
    while (a < b && isDash(ws[a])) a++;
    while (b > a && isDash(ws[b - 1])) b--;
    return ws.slice(a, b);
  };
  let modelIdx = words.findIndex((w) => MODEL_TOKEN.test(w));
  // "MHI 501F" (Mitsubishi-built 501F vanes) is a different part from Siemens' W501F -- keep the
  // OEM prefix as part of the model so the two never get mixed up.
  const mhi = modelIdx > 0 && /^MHI$/i.test(words[modelIdx - 1]);
  if (mhi) modelIdx -= 1;

  let customerWords = trimDashes(modelIdx > 0 ? words.slice(0, modelIdx) : words.slice(0, 1));
  // "PELICAN POWER BAYOU COVE GE F7EA ...": the GE is the turbine's maker, not the customer's name.
  if (customerWords.length > 1 && /^GE$/i.test(customerWords[customerWords.length - 1])) customerWords = customerWords.slice(0, -1);
  const unitParts: string[] = [];
  const unitWord = customerWords.findIndex((w) => /^unit$/i.test(w));
  if (unitWord !== -1) {
    unitParts.push(...customerWords.slice(unitWord));
    customerWords = customerWords.slice(0, unitWord);
  }
  customerWords = trimDashes(
    customerWords.filter((w) => {
      if (UNIT_TOKEN.test(w)) {
        unitParts.push(w);
        return false;
      }
      return true;
    })
  );

  const partWords = trimDashes(modelIdx >= 0 ? words.slice(modelIdx) : words.slice(1)).filter((w, i) => {
    if (i > 0 && UNIT_AFTER_MODEL.test(w)) {
      unitParts.push(w);
      return false;
    }
    return true;
  });
  const turbineModel = modelIdx < 0 ? "" : mhi ? `MHI ${words[modelIdx + 1].toUpperCase()}` : words[modelIdx].toUpperCase();
  return {
    jobNumber,
    customer: reportCase(customerWords.join(" ").toUpperCase()),
    part: partWords.join(" ").toUpperCase(),
    quantity,
    ...BLANK,
    customerPO: po ? po[1].toUpperCase() : BLANK.customerPO,
    unit: [...unitParts.map((u) => u.toUpperCase()), set ? `Set ${set.toUpperCase()}` : ""].filter(Boolean).join(" "),
    assetNumber,
    turbineModel,
    component: titleCase(partWords.slice(mhi ? 2 : 1).join(" ")),
    sources: ["folder name"],
  };
}

/** JOB TAG.xlsx: sheet "Job Tag", labels in column C (JOB:/CUST:/PART:/QTY./DATE:), value in D. */
async function parseJobTag(absolutePath: string): Promise<Partial<JobMetadata> | null> {
  const workbook = await loadWorkbook(absolutePath);
  const sheet = workbook.worksheets.find((s) => /job tag/i.test(s.name));
  if (!sheet) return null;
  const fields: Record<string, string> = {};
  for (let r = 1; r <= sheet.rowCount; r++) {
    const label = cellText(sheet.getRow(r).getCell(3)).trim().toLowerCase();
    if (label) fields[label] = cellText(sheet.getRow(r).getCell(4)).trim();
  }
  if (!fields["job:"]) return null;
  const result: Partial<JobMetadata> = { jobNumber: fields["job:"] };
  // Calpine tags carry the asset number in the customer line ("CALPINE  EQ# 10956713") and the
  // unit ahead of the part ("ST-GT2 501F CM2 ROW 1 ...") -- Job 20992. Split both back out.
  const cust = fields["cust:"] ?? "";
  const eq = cust.match(/\s*\bEQ\s*#?\s*(\d{5,})/i);
  if (eq) result.assetNumber = eq[1];
  if (cust) {
    // Some write the customer, unit and asset # as one line with slashes ("CALPINE / BE-GT1 /
    // 11144994", Job 18058): only the name is the customer.
    const pieces = cust.replace(/\s*\bEQ\s*#?\s*\d{5,}/i, "").split(/\s*\/\s*/).map((p) => p.trim()).filter(Boolean);
    const name = pieces.filter((p) => !/^\d{5,}$/.test(p) && !UNIT_TOKEN.test(p));
    const asset = pieces.find((p) => /^\d{5,}$/.test(p));
    if (asset && !result.assetNumber) result.assetNumber = asset;
    const unitPiece = pieces.find((p) => UNIT_TOKEN.test(p));
    if (unitPiece) result.unit = unitPiece.toUpperCase();
    result.customer = (name.length > 0 ? name.join(" / ") : cust).trim();
  }
  if (fields["part:"]) {
    // An asset number (or a stray "EQ" left by one) is never part of the part's name.
    const words = fields["part:"].replace(/\s*\bEQ\s*#?\s*(\d{5,})?\s*$/i, "").trim().split(/\s+/);
    const unit: string[] = [];
    while (words.length > 1 && UNIT_TOKEN.test(words[0])) unit.push(words.shift()!);
    result.part = words.join(" ");
    if (unit.length > 0) result.unit = unit.join(" ").toUpperCase();
  }
  if (fields["qty."]) result.quantity = fields["qty."];
  return result;
}

/** Repair router "Master" sheet Component Information block: "Alloy:" in column B, value in C. */
async function readRouterAlloy(absolutePath: string): Promise<string> {
  const workbook = await loadWorkbook(absolutePath);
  const sheet = workbook.worksheets.find((s) => /^master$/i.test(s.name.trim()));
  if (!sheet) return "";
  for (let r = 1; r <= sheet.rowCount; r++) {
    if (/^alloy:?$/i.test(cellText(sheet.getRow(r).getCell(2)).trim())) return cellText(sheet.getRow(r).getCell(3)).trim();
  }
  return "";
}

export const COMBUSTION_PART = /transition|liner|\bcaps?\b|flow\s*sleeve|impingement|bullhorn|cross\s*fire|basket|flame\s*tube|mixing\s*chamber|comb/i;

function inferTurbineOEM(turbineModel: string): string {
  const m = turbineModel.trim();
  if (/^(FR?[3-9]|[5-9][A-Z])/i.test(m)) return "GE";
  if (/^MHI/i.test(m)) return "Mitsubishi";
  if (/^(W?501|W?251|D5|V\d{2})/i.test(m)) return "Siemens / Westinghouse";
  if (/^(GT\d|11N)/i.test(m)) return "Alstom";
  return "";
}

/** Each enrichment step is independently best-effort: a missing or unreadable source just leaves
 * that field to the folder-name fallback (or blank, for the tech rep to fill in on the cover). */
export async function resolveJobMetadata(jobRoot: string, files: JobFile[], format?: "fn"): Promise<JobMetadata> {
  // Fuel nozzle jobs on J: are named and laid out differently (fuelNozzle/fnJob.ts).
  if (format === "fn") return fnMetadata(jobRoot, files, BLANK);
  const metadata = parseJobMetadataFromFolderName(jobRoot);
  const note = (source: string) => {
    if (!metadata.sources.includes(source)) metadata.sources.push(source);
  };

  const jobTagFile = files.find((f) => /^job tag\.xlsx$/i.test(f.baseName));
  if (jobTagFile) {
    try {
      const tag = await parseJobTag(jobTagFile.absolutePath);
      // The folder name's customer split is a heuristic; JOB TAG's own fields win when present.
      if (tag) {
        // The folder name already found the unit / asset # when the tag doesn't repeat them.
        if (!tag.unit) delete tag.unit;
        if (!tag.assetNumber) delete tag.assetNumber;
        Object.assign(metadata, tag);
        note("JOB TAG.xlsx");
      }
    } catch {
      // keep the folder-name values
    }
  }

  const iaRouter = findCandidates(IA_ROUTER_RULES, files)[0]?.candidates[0];
  if (iaRouter) {
    try {
      const router = await parseRouter(iaRouter.absolutePath);
      if (router?.pricing.techRep) {
        metadata.techRep = router.pricing.techRep;
        note("I&A router");
      }
    } catch {
      // leave Tech Rep for the cover editor
    }
  }

  const serialList = findCandidates(SERIAL_LIST_RULES, files)[0]?.candidates.find((f) => f.ext === ".xlsx");
  if (serialList && !metadata.turbineModel) {
    try {
      const frame = await readSerialListFrame(serialList.absolutePath);
      if (frame) {
        metadata.turbineModel = frame.split(/\s+/)[0].toUpperCase();
        note("DS-0404");
      }
    } catch {
      // leave blank
    }
  }

  // A handful of serialized pieces (a diaphragm's 10 segments) are listed on the cover; a nozzle
  // ring's 24+ segments aren't -- that's what the Serial Number List page is for.
  if (serialList) {
    try {
      const table = await parseSerialNumberList(serialList.absolutePath);
      const rows = table?.rows ?? [];
      const serials = [...new Set(rows.map((r) => (r["Serial #"] ?? "").trim()).filter(Boolean))];
      if (serials.length > 0 && serials.length <= 12) {
        const lines: string[] = [];
        for (let i = 0; i < serials.length; i += 3) lines.push(serials.slice(i, i + 3).join(", "));
        metadata.serialNumbers = lines.join("\n");
        note("DS-0404");
      }
      // A combustion set with no "(QTY n)" in the folder name: the pieces logged on the serial
      // sheet are the quantity (ten liners, ten transition pieces). Not for a nozzle or vane
      // ring, whose cover counts the ring, not its segments.
      if (!metadata.quantity && serials.length > 0 && COMBUSTION_PART.test(metadata.part)) {
        metadata.quantity = String(serials.length);
        note("DS-0404");
      }
      // The drawing numbers logged against the pieces are the cover's part numbers -- a set
      // usually carries one to three ("119E1477G015 / 119E1477G016").
      // Only numbers shaped like an OEM drawing number ("119E1477G015", "775J667001",
      // "WW143D7407G004"); the column also collects vendor codes and notes ("V/C: 41602",
      // "HCSC702491R0001") that must not reach the cover. Revision letters are left off.
      if (!metadata.partNumbers) {
        const seen = new Map<string, string>();
        for (const r of rows) {
          const d = (r["Drawing #'s"] ?? "").replace(/\s*\bREV\.?\s*[A-Z0-9]*.*$/i, "").replace(/^WW\s+/i, "WW").trim();
          if (/^(WW)?\d{3}[A-Z]\d{3,6}([A-Z]\d{1,3})?$/i.test(d) && !seen.has(d.toUpperCase())) seen.set(d.toUpperCase(), d.toUpperCase());
        }
        const drawings = [...seen.values()].sort();
        if (drawings.length > 0 && drawings.length <= 3) {
          metadata.partNumbers = drawings.join("/ ");
          note("DS-0404");
        }
      }
    } catch {
      // leave blank
    }
  }

  const repairRouter = findCandidates(REPAIR_ROUTER_RULES, files)[0]?.candidates[0];
  if (repairRouter) {
    try {
      const alloy = await readRouterAlloy(repairRouter.absolutePath);
      if (alloy) {
        metadata.material = alloy;
        note("repair router");
      }
    } catch {
      // leave blank
    }
  }

  // One flame tube, one basket: a combustion part named in the singular with no count anywhere.
  if (!metadata.quantity && COMBUSTION_PART.test(metadata.part) && !/s\s*$/i.test(metadata.part.trim())) metadata.quantity = "1";
  if (!metadata.turbineOEM) metadata.turbineOEM = inferTurbineOEM(metadata.turbineModel);
  // Folder names and JOB TAGs are all caps ("CALPINE", "F7FA 1ST STAGE NOZZLES"); the reports
  // print "Calpine", "F7FA 1st Stage Nozzle".
  metadata.customer = reportCase(metadata.customer);
  metadata.part = reportCase(metadata.part);
  if (!metadata.component) metadata.component = titleCase(metadata.part);
  if (!metadata.detailsCustomer) metadata.detailsCustomer = metadata.customer;
  return metadata;
}
