import path from "path";
import { promises as fs } from "fs";
import JSZip from "jszip";
import { toLongPath } from "../util/longPath";
import { FN_OPERATIONS, fnCustomerName } from "./fnJob";
import { listLineMarkup } from "../draft/inlineFormat";

// The last fuel nozzle report of the same nozzle on J:, read out of its Word document -- what the
// new report's write-ups, cover lines and form headings start from (fnDraft.ts). Their reports are
// built in Word by copying the last one of the same part, so this is what the tech rep would have
// opened anyway.

/** A nozzle as the reports group them: its frame and which nozzle it is. "7EA DLN1 Primary Fuel
 * Nozzle" and "F7EA Primary Fuel Nozzles" are the same part; the 7EA secondaries are another. */
export interface FnProduct {
  model: string;
  kind: string;
}

export function fnProductKey(part: string): FnProduct {
  const words = part.replace(/[(),]/g, " ").split(/\s+/).filter(Boolean);
  const raw = words.find((w) => /^(GE|PSM)?F?R?[3-9][A-Z]{1,2}\d?$|^W?501[A-Z0-9]*$|^W?251[A-Z0-9]*$/i.test(w)) ?? "";
  let model = raw.toUpperCase().replace(/^(GE|PSM)/, "");
  if (/^F?R?[3-9]/.test(model)) model = model.replace(/^FR?/, "");
  if (/^(501|251)/.test(model)) model = `W${model}`;
  const t = part.toLowerCase();
  const kind = /pilot/.test(t)
    ? "pilot"
    : /support\s*housing/.test(t)
      ? "support housing"
      : /steam\s*cover/.test(t)
        ? "steam cover"
        : /flex\s*hose/.test(t)
          ? "flex hose"
          : /end\s*cover/.test(t)
            ? "end cover"
            : /primary|\bpfn\b/.test(t)
              ? "primary"
              : /secondary|\bsfn\b/.test(t)
                ? "secondary"
                : /\btips?\b/.test(t)
                  ? "tip"
                  : "fuel nozzle";
  return { model, kind };
}

const sameProduct = (a: FnProduct, b: FnProduct) => a.model === b.model && a.kind === b.kind && a.model !== "";

interface FnJobFolder {
  dir: string;
  jobNumber: number;
  customer: string;
  part: string;
}

let listing: { at: number; root: string; jobs: Promise<FnJobFolder[]> } | null = null;

/** Every job folder under Jobs-Shop's year folders (newest year first) -- listed once per 10 minutes. */
function listFnJobs(shopRoot: string): Promise<FnJobFolder[]> {
  if (listing && listing.root === shopRoot && Date.now() - listing.at < 10 * 60_000) return listing.jobs;
  const jobs = (async () => {
    const years = (await fs.readdir(toLongPath(shopRoot)).catch(() => [] as string[])).filter((n) => /^year[\s-]?\d{4}$/i.test(n)).sort().reverse().slice(0, 3);
    const out: FnJobFolder[] = [];
    for (const year of years) {
      const customers = await fs.readdir(toLongPath(path.join(shopRoot, year)), { withFileTypes: true }).catch(() => []);
      await Promise.all(
        customers
          .filter((c) => c.isDirectory())
          .map(async (c) => {
            const dirs = await fs.readdir(toLongPath(path.join(shopRoot, year, c.name)), { withFileTypes: true }).catch(() => []);
            for (const d of dirs) {
              const m = d.isDirectory() ? d.name.match(/^(\d{4,6})(?:-\d+)?\s+(.+)$/) : null;
              if (m) out.push({ dir: path.join(shopRoot, year, c.name, d.name), jobNumber: Number(m[1]), customer: fnCustomerName(c.name), part: m[2] });
            }
          })
      );
    }
    return out.sort((a, b) => b.jobNumber - a.jobNumber);
  })();
  listing = { at: Date.now(), root: shopRoot, jobs };
  return jobs;
}

/** J:\Jobs-Shop for a job under it ("J:\Jobs-Shop\Year-2026\Pelican Power\20277 ..."). */
function shopRootOf(jobRoot: string): string | null {
  const m = jobRoot.match(/^(.*?[\\/]Jobs-Shop)(?:[\\/]|$)/i);
  return m ? m[1] : null;
}

export interface FnPriorReport {
  file: string;
  jobNumber: number;
  customer: string;
}

/** The Word report of a job folder: its Inspection (or Repair) Report, the newest if there's more
 * than one ("... Inspection Report PO# 5248.docx"). Not a flow test or warranty report. */
async function reportIn(dir: string, kind: "ia" | "repair"): Promise<string | null> {
  const ops = path.join(dir, FN_OPERATIONS);
  const docs = (await fs.readdir(toLongPath(ops)).catch(() => [] as string[])).filter((n) => /\.docx$/i.test(n) && !n.startsWith("~$"));
  const repair = /repair\s*report|final\s*report/i;
  // The Inspection Report -- or, for a job that only gets tested, its one report under its own name
  // ("GE7EA Flex-Line Pressure Test Report", "Flex hoses Pressure Test Report").
  const inspection = docs.filter((n) => /inspection\s*report|I&A\s*report/i.test(n));
  const names = kind === "repair" ? docs.filter((n) => repair.test(n)) : inspection.length ? inspection : docs.filter((n) => /\breport\b/i.test(n) && !repair.test(n));
  if (names.length === 0) return null;
  const dated = await Promise.all(names.map(async (n) => ({ n, t: (await fs.stat(toLongPath(path.join(ops, n))).catch(() => null))?.mtimeMs ?? 0 })));
  return path.join(ops, dated.sort((a, b) => b.t - a.t)[0].n);
}

/** The last report of the same nozzle (any customer), newest job first; or, with `sameCustomer`,
 * the customer's own last report of any fuel nozzle part (for their cover lines and logo). */
export async function findFnPrior(jobRoot: string, part: string, customer: string, kind: "ia" | "repair", sameCustomer = false): Promise<FnPriorReport | null> {
  const shop = shopRootOf(jobRoot);
  if (!shop) return null;
  const ours = fnProductKey(part);
  const own = path.resolve(jobRoot).toLowerCase();
  const firstWord = (s: string) => s.toLowerCase().split(/[\s-]+/)[0] ?? "";
  const jobs = (await listFnJobs(shop)).filter(
    (j) => path.resolve(j.dir).toLowerCase() !== own && (sameCustomer ? firstWord(j.customer) === firstWord(customer) : sameProduct(fnProductKey(j.part), ours))
  );
  // Same product: the same customer's last one first when it's among the recent ones.
  const ordered = sameCustomer ? jobs : [...jobs.slice(0, 12).filter((j) => firstWord(j.customer) === firstWord(customer)), ...jobs];
  const tried = new Set<string>();
  for (const j of ordered) {
    if (tried.has(j.dir) || tried.size >= 40) continue;
    tried.add(j.dir);
    const file = await reportIn(j.dir, kind);
    if (file) return { file, jobNumber: j.jobNumber, customer: j.customer };
  }
  return null;
}

/** This job's own report of a kind, when one was made in Word (its Inspection Report, for the
 * Repair Report to repeat). */
export async function findFnOwnReport(jobRoot: string, kind: "ia" | "repair"): Promise<FnPriorReport | null> {
  const file = await reportIn(jobRoot, kind);
  return file ? { file, jobNumber: Number(path.basename(jobRoot).match(/^\d+/)?.[0] ?? 0), customer: fnCustomerName(path.basename(path.dirname(jobRoot))) } : null;
}

// ---- Reading the Word report ------------------------------------------------------------------

export interface FnDraft {
  /** The cover's centred lines: the nozzle ("GEF7EA DLN1 Primary Fuel Nozzle – Gas Only"), the
   * site ("Pelican Power - Bayou Cove"), the report ("Inspection Report"). */
  coverLines: string[];
  /** The job details table, label → value ("Component Description" → "F7EA DLN1 Primary Fuel Nozzle"). */
  info: Record<string, string>;
  abstract?: string;
  scope?: string;
  findings?: string;
  recommendations?: string;
  /** The headings over their forms, in order ("Receiving Identification", "Incoming Flow Test", ...). */
  formHeadings: string[];
  /** Each write-up's own heading as that report words it ("Summary of Inspection Findings",
   * "Repair Scope of Work"). */
  headings: Partial<Record<"scope" | "findings" | "recommendations", string>>;
  /** Write-ups that carry on down the page after the one before rather than starting a page of
   * their own -- a flex hose report's scope, findings and repair scope share one page; a fuel
   * nozzle's each have their own. */
  samePage: Partial<Record<"scope" | "findings" | "recommendations", boolean>>;
  /** The customer's logo off the cover (the first picture), as a data URI. */
  logo?: string;
  source: string;
}

const draftCache = new Map<string, { stamp: number; draft: Promise<FnDraft> }>();

export async function readFnDraft(file: string): Promise<FnDraft> {
  const stamp = (await fs.stat(toLongPath(file)).catch(() => null))?.mtimeMs ?? 0;
  const hit = draftCache.get(file);
  if (hit && hit.stamp === stamp) return hit.draft;
  const draft = readNow(file);
  draftCache.set(file, { stamp, draft });
  draft.catch(() => draftCache.delete(file));
  return draft;
}

const xmlText = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** A paragraph's text with its bold / underline / italic runs in the app's markup (inlineFormat.ts). */
function paragraphMarkup(p: string): string {
  let out = "";
  for (const r of p.match(/<w:r[ >][\s\S]*?<\/w:r>/g) ?? []) {
    const rPr = r.match(/<w:rPr>[\s\S]*?<\/w:rPr>/)?.[0] ?? "";
    const on = (tag: string) => new RegExp(`<w:${tag}(?: w:val="(?!0|false|none)[^"]*")?\\s*/>`).test(rPr);
    let text = "";
    for (const piece of r.match(/<w:t(?: [^>]*)?>[^<]*<\/w:t>|<w:tab\/>|<w:br\/>/g) ?? []) {
      if (piece === "<w:tab/>") text += " ";
      else if (piece === "<w:br/>") text += "\u2028";
      else text += xmlText(piece.replace(/<[^>]+>/g, ""));
    }
    if (!text) continue;
    const lead = text.match(/^\s*/)![0];
    const tail = text.match(/\s*$/)![0];
    let core = text.trim();
    if (!core) {
      out += text;
      continue;
    }
    if (on("i")) core = `//${core}//`;
    if (on("u")) core = `__${core}__`;
    if (on("b")) core = `**${core}**`;
    out += lead + core + tail;
  }
  // Markers back to back from neighbouring runs of the same style ("**a****b**") join up.
  // A line break inside the paragraph (Shift+Enter) is kept as \u2028 for the caller.
  return out.replace(/\*\*\*\*/g, "").replace(/____/g, "").replace(/\/\/\/\//g, "").replace(/[^\S\u2028]+/g, " ").replace(/ ?\u2028 ?/g, "\u2028").trim();
}

const plain = (p: string) => xmlText((p.match(/<w:t(?: [^>]*)?>[^<]*<\/w:t>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, "")).join("")).replace(/\s+/g, " ").trim();

async function readNow(file: string): Promise<FnDraft> {
  const zip = await JSZip.loadAsync(await fs.readFile(toLongPath(file)));
  const doc = (await zip.file("word/document.xml")?.async("string")) ?? "";
  const numbering = (await zip.file("word/numbering.xml")?.async("string")) ?? "";
  const rels = (await zip.file("word/_rels/document.xml.rels")?.async("string")) ?? "";

  // numId → abstract list → each level's format ("decimal", "bullet", "lowerLetter", ...).
  const abstractOf = new Map<string, string>();
  for (const m of numbering.matchAll(/<w:num w:numId="(\d+)"[^>]*>[\s\S]*?<w:abstractNumId w:val="(\d+)"/g)) abstractOf.set(m[1], m[2]);
  const formats = new Map<string, string>();
  for (const a of numbering.matchAll(/<w:abstractNum [^>]*w:abstractNumId="(\d+)"[\s\S]*?<\/w:abstractNum>/g)) {
    for (const l of a[0].matchAll(/<w:lvl w:ilvl="(\d+)"[\s\S]*?<w:numFmt w:val="([^"]+)"/g)) formats.set(`${a[1]}:${l[1]}`, l[2]);
  }

  const body = doc.slice(doc.indexOf("<w:body>"));
  const blocks = body.match(/<w:tbl>[\s\S]*?<\/w:tbl>|<w:p[ >][\s\S]*?<\/w:p>/g) ?? [];

  const draft: FnDraft = { coverLines: [], info: {}, formHeadings: [], headings: {}, samePage: {}, source: path.basename(file) };
  // A page break since the last write-up heading: a page-break run, "page break before", or a
  // section break.
  let broke = false;
  // Blank lines in a row just before a heading: three or more is them pushing it onto the next
  // page by hand (20277's "Recommended Scope of Work" has six).
  let blanks = 0;
  const breaks = (b: string) => /w:type="page"|<w:pageBreakBefore(?: w:val="(?:1|true|on)")?\/>|<w:sectPr/.test(b);
  type Part = "cover" | "abstract" | "scope" | "findings" | "recommendations" | "forms" | "photos" | "other";
  let part: Part = "cover";
  let seenTable = false;
  const lines: Record<string, string[]> = { abstract: [], scope: [], findings: [], recommendations: [] };
  const counters = new Map<string, number>();
  let firstPicture: string | undefined;

  for (const block of blocks) {
    if (block.startsWith("<w:tbl>")) {
      blanks = 0;
      if (breaks(block)) broke = true;
      // The first table is the job details: two columns, label | value.
      if (!seenTable) {
        for (const row of block.match(/<w:tr[ >][\s\S]*?<\/w:tr>/g) ?? []) {
          const cells = (row.match(/<w:tc>[\s\S]*?<\/w:tc>/g) ?? []).map(plain);
          if (cells.length >= 2 && cells[0]) draft.info[cells[0].replace(/\s+/g, " ").trim()] = cells.slice(1).join(" ").trim();
        }
        seenTable = true;
        part = "abstract";
      }
      continue;
    }
    const text = plain(block);
    const pPr = block.match(/<w:pPr>[\s\S]*?<\/w:pPr>/)?.[0] ?? "";
    if (!firstPicture && part === "cover") firstPicture = block.match(/r:embed="([^"]+)"/)?.[1];
    if (!text) {
      // An empty paragraph is where Word usually keeps the page break before the next heading.
      if (breaks(block)) broke = true;
      blanks++;
      if (part in lines && lines[part].length && lines[part][lines[part].length - 1] !== "") lines[part].push("");
      continue;
    }
    const centred = /<w:jc w:val="center"\/>/.test(pPr);
    const size = Number(pPr.match(/<w:sz w:val="(\d+)"/)?.[1] ?? block.match(/<w:sz w:val="(\d+)"/)?.[1] ?? 0);
    const heading = centred && text.length < 70 && (/<w:b\/>/.test(block) || size >= 32) && !/<w:numPr>/.test(pPr);

    if (part === "cover" && !seenTable) {
      if (centred) draft.coverLines.push(text);
      continue;
    }
    if (heading) {
      if (/repair detail summary|^to be added$/i.test(text)) continue;
      if (/^(inspection|repair|final|flow test|warranty)( test)? report$/i.test(text) && !seenTable) continue;
      if (/scope of work/i.test(text) && !/recommend|repair scope/i.test(text)) part = "scope";
      else if (/summary|findings|comments/i.test(text)) part = "findings";
      else if (/recommend|repair scope/i.test(text)) part = "recommendations";
      else if (/^photo/i.test(text)) part = "photos";
      else {
        part = "forms";
        if (!draft.formHeadings.includes(text)) draft.formHeadings.push(text);
      }
      if ((part === "scope" || part === "findings" || part === "recommendations") && !draft.headings[part]) {
        draft.headings[part] = text;
        // The scope follows the letter's page; the other two follow the write-up before them.
        // Their own page: a page break since the write-up before, or -- when they pushed it over
        // with blank lines (Lee County 19500) -- Word's note that its page started at this heading.
        if (part !== "scope") draft.samePage[part] = !broke && blanks < 3 && !breaks(block) && !/<w:lastRenderedPageBreak\/>/.test(block);
      }
      broke = false;
      blanks = 0;
      continue;
    }
    blanks = 0;
    if (breaks(block)) broke = true;
    if (!(part in lines)) continue;

    // Numbered and bulleted list items: "1. ..." for a numbered top level, "- ..." otherwise.
    const numId = pPr.match(/<w:numId w:val="(\d+)"/)?.[1];
    const ilvl = Number(pPr.match(/<w:ilvl w:val="(\d+)"/)?.[1] ?? 0);
    const broken = paragraphMarkup(block);
    const markup = broken.replace(/\u2028+/g, " ");
    if (numId && numId !== "0") {
      const fmt = formats.get(`${abstractOf.get(numId)}:${ilvl}`) ?? "bullet";
      const level = Math.min(ilvl, 4);
      if (fmt !== "bullet" && fmt !== "none") {
        // Numbered: counted per list and level, a deeper level restarting under each parent.
        const key = `${numId}:${ilvl}`;
        const n = (counters.get(key) ?? 0) + 1;
        counters.set(key, n);
        for (const k of [...counters.keys()]) if (k.startsWith(`${numId}:`) && Number(k.split(":")[1]) > ilvl) counters.delete(k);
        lines[part].push(listLineMarkup({ level, ordered: true, number: n, text: markup }));
      } else {
        lines[part].push(listLineMarkup({ level, ordered: false, text: markup }));
      }
    } else {
      for (const l of broken.split("\u2028")) lines[part].push(l.trim());
    }
  }

  // The page-2 heading ("Inspection Report") is centred too, and some covers carry a placeholder
  // page ("Repair Detail Summary / To be added") -- neither is a cover line.
  draft.coverLines = draft.coverLines.filter((l, i, all) => !/^(repair detail summary|to be added)$/i.test(l) && all.indexOf(l) === i);
  const tidy = (ls: string[]) => ls.join("\n").replace(/\n{3,}/g, "\n\n").trim() || undefined;
  draft.abstract = tidy(lines.abstract);
  draft.scope = tidy(lines.scope);
  draft.findings = tidy(lines.findings);
  draft.recommendations = tidy(lines.recommendations);

  // The customer's logo: the cover's first picture.
  if (firstPicture) {
    const target = rels.match(new RegExp(`<Relationship\\b[^>]*Id="${firstPicture}"[^>]*>`))?.[0].match(/Target="([^"]+)"/)?.[1];
    const name = target ? `word/${target.replace(/^\.?\//, "")}` : "";
    const ext = name.split(".").pop()?.toLowerCase();
    const mime = ext === "png" ? "image/png" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "gif" ? "image/gif" : null;
    const data = mime ? await zip.file(name)?.async("base64") : undefined;
    if (mime && data) draft.logo = `data:${mime};base64,${data}`;
  }
  return draft;
}
