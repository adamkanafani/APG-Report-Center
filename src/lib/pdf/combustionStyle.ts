import { promises as fs } from "fs";
import { execFile } from "child_process";
import crypto from "crypto";
import os from "os";
import path from "path";
import JSZip from "jszip";
import { COMBUSTION_PART } from "../ingest/jobMetadata";
import type { JobScanResult, SectionScanResult } from "../ingest/scanJobFolder";
import { findCustomerReport, findOwnReport } from "../draft/priorReport";
import { toLongPath } from "../util/longPath";
import { photoGroupOf } from "./photoGroups";
import { savedCustomerLogo } from "./customerLogos";

/**
 * The combustion team's report format (Transition Pieces, Liners, Caps, Flow Sleeves, ...). Their
 * decks all come from one PowerPoint master, unlike the vane and nozzle authors' -- checked across
 * nine of them (Brian Minnear's 21308 Dow F7FA caps, 21063 Calpine caps, and seven more: NRG,
 * Evergy, Morris Cogen, Tait, Altura x2, Gibson City). All numbers are pt on the 540 x 720pt page,
 * measured off 21308's own PDF:
 *  - Cover: APG logo 308 x 170 at (105.5, 37.2); the customer's logo, when the deck has one, top
 *    right; "Incoming Report" 24pt; rows 24pt from a 330pt baseline, labels at 56.3, values at 272.3
 *    (two tabs on), one blank line between rows.
 *  - Details page: the page header, rows 24pt, labels at 39.6, values at 255.7, spread down the page.
 *  - Engineering Summary / Repairs: 14pt regular text, bullets 22.6pt in.
 *  - Dividers: the block's title 40pt bold, centred halfway down.
 *  - Photo pages: 20pt title, six photos 262 x 197 two across from 5pt in, 5pt apart.
 *  - Block order: Serial Number List, NDT Reports, Dimensional Sheets, (heat treat, coating), Airflow
 *    Test Results, then Photographs last -- "Incoming Photos" then "Inspection Photos".
 */

export function isCombustion(scan: Pick<JobScanResult, "metadata">): boolean {
  const m = scan.metadata as unknown as Record<string, string | undefined>;
  return COMBUSTION_PART.test(m.part ?? "") || COMBUSTION_PART.test(m.component ?? "");
}

/** Their block names, used unless the tech rep renamed the block themselves. */
const TITLES: Record<string, string> = {
  engineeringSummary: "Engineering Summary",
  repairRecommendations: "Repairs Recommended",
  repairSummary: "Repairs Completed",
  serialNumberList: "Serial Number List",
  incomingNdt: "NDT Reports",
  finalNdt: "NDT Reports",
  incomingDimensional: "Dimensional Sheets",
  finalDimensional: "Dimensional Sheets",
  incomingAirflow: "Airflow Test Results",
  finalAirflow: "Airflow Test Results",
  heatTreatCharts: "Heat Treat Charts",
  finalHeatTreatCharts: "Heat Treat Charts",
  coatingCertification: "Coating Cert.",
  photoSet: "Photographs",
  finalPhotoSet: "Photographs",
};

export function combustionTitle(section: SectionScanResult, renamed: Record<string, string> | undefined): string {
  if (renamed?.[section.id]) return section.title;
  return TITLES[section.id] ?? section.title;
}

/** Where a block goes in their reports: the write-ups first, the photographs last. */
function blockRank(id: string): number {
  if (id === "cover") return -1; // Title / Cover always leads, as it does for every other part
  if (id === "customerPages") return 0;
  if (id === "engineeringSummary") return 1;
  if (id === "repairRecommendations" || id === "repairSummary") return 2;
  if (/serial/i.test(id)) return 10;
  if (/ndt/i.test(id)) return 11;
  if (/dimensional/i.test(id)) return 12;
  if (/heattreat/i.test(id)) return 13;
  if (/coating|cert/i.test(id)) return 14;
  if (/airflow/i.test(id)) return 15;
  if (/photo/i.test(id)) return 30;
  return 20;
}

/** Their block order -- unless the tech rep dragged the blocks into an order of their own. */
export function combustionOrder<T extends { id: string }>(sections: T[]): T[] {
  return sections
    .map((s, i) => ({ s, i }))
    .sort((a, b) => blockRank(a.s.id) - blockRank(b.s.id) || a.i - b.i)
    .map(({ s }) => s);
}

/** Their photo page titles: everything from receiving under "Incoming Photos", the NDT shots under
 * "Inspection Photos", the finished parts under "Final Photos". A group the tech rep moved a photo
 * into keeps its own name. */
export function combustionPhotoGroups(paths: string[], overrides?: Record<string, string>): Array<{ label: string; paths: string[] }> {
  const groups = new Map<string, { rank: number; paths: string[] }>();
  for (const relativePath of paths) {
    const moved = overrides?.[relativePath];
    const g = photoGroupOf(relativePath);
    const label = moved
      ? moved
      : /final/i.test(g.label)
        ? "Final Photos"
        : /in-?process/i.test(g.label)
          ? "In-Process Photos"
          : g.rank === 1
            ? "Inspection Photos"
            : g.rank === 0 || g.rank === 2
              ? "Incoming Photos"
              : "Inspection Photos";
    const rank = /incoming/i.test(label) ? 0 : /inspection|ndt/i.test(label) ? 1 : /in-?process/i.test(label) ? 2 : /final/i.test(label) ? 3 : 1;
    const entry = groups.get(label) ?? { rank, paths: [] };
    entry.paths.push(relativePath);
    groups.set(label, entry);
  }
  return [...groups.entries()].sort((a, b) => a[1].rank - b[1].rank).map(([label, g]) => ({ label, paths: g.paths }));
}

// ---- The customer's logo --------------------------------------------------------------------

const logoCache = new Map<string, Promise<string | null>>();

/** The customer's logo off their deck's cover master: a picture in the top-right corner. */
async function logoFromDeck(file: string): Promise<string | null> {
  const zip = await JSZip.loadAsync(await fs.readFile(toLongPath(file)));
  // The master first; then its layouts and the first slides -- a logo saved as a Windows metafile
  // (.emf, which Chrome can't draw) is often repeated there as a picture it can.
  const parts = Object.keys(zip.files).filter((n) => /^ppt\/(slideMasters\/slideMaster|slideLayouts\/slideLayout|slides\/slide)\d+\.xml$/.test(n));
  const rank = (n: string) => (n.includes("slideMasters") ? 0 : n.includes("slideLayouts") ? 1 : 2) * 1000 + Number(n.match(/(\d+)\.xml$/)![1]);
  const masters = parts.sort((a, b) => rank(a) - rank(b)).filter((n) => !n.includes("/slides/") || rank(n) <= 2003);
  for (const master of masters) {
    const xml = (await zip.file(master)?.async("string")) ?? "";
    const rels = (await zip.file(master.replace(/\/([^/]+)$/, "/_rels/$1") + ".rels")?.async("string")) ?? "";
    for (const pic of xml.match(/<p:pic\b[\s\S]*?<\/p:pic>/g) ?? []) {
      const embed = pic.match(/r:embed="([^"]+)"/)?.[1];
      const off = pic.match(/<a:off x="(-?\d+)" y="(-?\d+)"\s*\/>\s*<a:ext cx="(\d+)" cy="(\d+)"/);
      if (!embed || !off) continue;
      const [x, y] = [Number(off[1]) / 12700, Number(off[2]) / 12700];
      if (x < 300 || y > 40) continue; // the APG logo sits left / centre; the customer's top right
      const target = rels.match(new RegExp(`<Relationship\\b[^>]*Id="${embed}"[^>]*>`))?.[0].match(/Target="([^"]+)"/)?.[1];
      if (!target) continue;
      const name = target.replace(/^\.\.\//, "ppt/");
      const ext = name.split(".").pop()!.toLowerCase();
      const mime = ext === "png" ? "image/png" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "gif" ? "image/gif" : ext === "svg" ? "image/svg+xml" : null;
      const data = mime ? await zip.file(name)?.async("base64") : undefined;
      if (mime && data) return `data:${mime};base64,${data}`;
      if (ext === "emf" || ext === "wmf") {
        const bytes = await zip.file(name)?.async("nodebuffer");
        const png = bytes ? await metafileToPng(bytes, ext, Number(off[3]) / 12700, Number(off[4]) / 12700).catch(() => null) : null;
        if (png) return `data:image/png;base64,${png.toString("base64")}`;
      }
    }
  }
  return null;
}

/** A Windows metafile logo (Chrome can't draw .emf/.wmf) drawn to a PNG by Windows itself, at 4x
 * its size on the slide so it prints sharp. */
async function metafileToPng(bytes: Buffer, ext: string, wPt: number, hPt: number): Promise<Buffer | null> {
  if (process.platform !== "win32") return null;
  const dir = path.join(os.tmpdir(), "VNReportApp-logos");
  await fs.mkdir(dir, { recursive: true });
  const base = path.join(dir, crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 16));
  const cached = await fs.readFile(`${base}.png`).catch(() => null);
  if (cached) return cached;
  await fs.writeFile(`${base}.${ext}`, bytes);
  const [w, h] = [Math.max(1, Math.round(wPt * 4)), Math.max(1, Math.round(hPt * 4))];
  const script = [
    "Add-Type -AssemblyName System.Drawing",
    `$m = [System.Drawing.Image]::FromFile('${base}.${ext}')`,
    `$b = New-Object System.Drawing.Bitmap ${w}, ${h}`,
    "$g = [System.Drawing.Graphics]::FromImage($b)",
    "$g.SmoothingMode = 'HighQuality'; $g.InterpolationMode = 'HighQualityBicubic'; $g.Clear([System.Drawing.Color]::Transparent)",
    `$g.DrawImage($m, 0, 0, ${w}, ${h})`,
    `$b.Save('${base}.png', [System.Drawing.Imaging.ImageFormat]::Png)`,
    "$g.Dispose(); $b.Dispose(); $m.Dispose()",
  ].join("; ");
  await new Promise<void>((resolve, reject) =>
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 30_000, windowsHide: true }, (e) => (e ? reject(e) : resolve()))
  );
  return fs.readFile(`${base}.png`).catch(() => null);
}

/** The customer's logo for this job: one added on the cover page, else the one on their last
 * report with us (or this job's own deck), looked up once per job for the server session; null
 * when none. */
export async function customerLogo(scan: Pick<JobScanResult, "jobRoot" | "metadata">): Promise<string | null> {
  // One the tech rep added for this customer (customerLogos.ts) wins over their old reports'.
  const saved = await savedCustomerLogo(scan.metadata.customer ?? "").catch(() => null);
  if (saved) return saved;
  return deckLogo(scan);
}

/** The logo on the customer's last report with us (or this job's own deck), or null. */
export function deckLogo(scan: Pick<JobScanResult, "jobRoot" | "metadata">): Promise<string | null> {
  let p = logoCache.get(scan.jobRoot);
  if (!p) {
    p = (async () => {
      const decks = [
        await findOwnReport(scan.jobRoot, scan.metadata.jobNumber, "ia").catch(() => null),
        await findCustomerReport(scan.jobRoot, scan.metadata).catch(() => null),
      ];
      for (const deck of decks) {
        if (!deck || !/\.pptx$/i.test(deck.file)) continue;
        const logo = await logoFromDeck(deck.file).catch(() => null);
        if (logo) return logo;
      }
      return null;
    })();
    logoCache.set(scan.jobRoot, p);
  }
  return p;
}
