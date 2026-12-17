import { promises as fs } from "fs";
import { toLongPath } from "../../util/longPath";
import { renderXlsxSheetToPdf as renderSheet } from "@/lib/ingest/parsers/xlsxToPdf";

/** Cheap, dependency-free check for embedded images/drawings in an .xlsx (which is itself a zip
 * archive) -- good enough to decide whether it's worth paying for a full Excel-COM render,
 * without pulling in a real zip-parsing library just for this one check. Zip local file headers
 * store entry names as plain text, so a raw substring search on the file's own bytes reliably
 * finds the "xl/media/..." entries Excel uses for embedded pictures. */
export async function xlsxHasEmbeddedImages(xlsxPath: string): Promise<boolean> {
  try {
    const buffer = await fs.readFile(toLongPath(xlsxPath));
    return buffer.toString("latin1").includes("xl/media/");
  } catch {
    return false;
  }
}

/** Renders one worksheet of an .xlsx to a standalone PDF via Excel COM automation -- the only
 * reliable way to preserve embedded drawings/pictures baked into a form like DS-0004, since
 * ExcelJS (used everywhere else in this app) can read a sheet's cell data but has no rendering or
 * export capability whatsoever. Requires a full desktop Excel install; gracefully returns null
 * (never throws) if that's unavailable or the conversion fails for any reason, so callers can
 * fall back to this app's own re-parsed table instead. Cached next to the source file (by
 * source-file mtime) so repeat report generations don't re-launch Excel every time. */
export async function renderXlsxSheetToPdf(xlsxPath: string, sheetNamePattern: RegExp, cacheDir: string): Promise<string | null> {
  // The same Excel print as the vanes & nozzles builder's -- one at a time, each from its own copy,
  // a hung Excel ended (see src/lib/ingest/parsers/xlsxToPdf.ts).
  return renderSheet(xlsxPath, sheetNamePattern, cacheDir);
}
