import { promises as fs } from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { toLongPath } from "../../util/longPath";

const execFileAsync = promisify(execFile);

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

// Opens the workbook read-only, selects whichever sheet matches SheetPattern (falling back to
// the first sheet), and exports just that one sheet to PDF -- preserving embedded
// pictures/drawings, which ExcelJS has no ability to render at all (it only reads cell data).
const RENDER_SHEET_PS1 = `
param(
  [Parameter(Mandatory=$true)][string]$InputPath,
  [Parameter(Mandatory=$true)][string]$SheetPattern,
  [Parameter(Mandatory=$true)][string]$OutputPath,
  [string]$OwnSetup = "0"
)
$ErrorActionPreference = "Stop"
$excel = New-Object -ComObject Excel.Application
$excel.Visible = $false
$excel.DisplayAlerts = $false
$excel.AskToUpdateLinks = $false
$wb = $null
$sheet = $null
try {
  $wb = $excel.Workbooks.Open($InputPath, 0, $true, [Type]::Missing, [Type]::Missing, [Type]::Missing, $true)
  foreach ($ws in $wb.Worksheets) {
    if ($ws.Name -match $SheetPattern) { $sheet = $ws; break }
  }
  if (-not $sheet) { $sheet = $wb.Worksheets.Item(1) }
  $sheet.Select()
  # Force a single-page-WIDE fit regardless of whatever print setup the sheet was last saved with
  # -- without this, a form sized just slightly past its printable width exports with a near-blank
  # extra page holding just the sliver of columns that spilled over. Deliberately NOT also forcing
  # FitToPagesTall to 1: that squeezes every row onto one page no matter how many there are, which
  # is fine for a short form but crushes a long table (90+ rows) down to unreadably tiny text.
  # Leaving height unconstrained lets a tall sheet flow across as many pages as it actually needs.
  if ($OwnSetup -eq "1") {
    # A form placed under its own heading (the fuel nozzle reports): the sheet's own scaling and
    # page breaks, as its author set them up, near edge to edge and without Excel's page header
    # or footer ("Page 1 of 1") -- the report's own letterhead and footer go round it.
    $ps = $sheet.PageSetup
    $m = $excel.InchesToPoints(0.15)
    $ps.LeftMargin = $m; $ps.RightMargin = $m; $ps.TopMargin = $m; $ps.BottomMargin = $m
    $ps.HeaderMargin = 0; $ps.FooterMargin = 0
    $ps.LeftHeader = ""; $ps.CenterHeader = ""; $ps.RightHeader = ""
    $ps.LeftFooter = ""; $ps.CenterFooter = ""; $ps.RightFooter = ""
    # A line that closes a block of rows is often the TOP edge of the row after it, which prints
    # on the next page when a page break falls between them -- leaving that page's form open along
    # its bottom (20277's Gas Tip sheet, end covers 7-9). Copied onto the last row above each break
    # (in Excel's memory only -- the workbook is never saved).
    try {
      $last = $sheet.UsedRange.Column + $sheet.UsedRange.Columns.Count - 1
      foreach ($brk in @($sheet.HPageBreaks)) {
        $r = $brk.Location.Row
        if ($r -le 1) { continue }
        for ($c = 1; $c -le $last; $c++) {
          $top = $sheet.Cells.Item($r, $c).Borders.Item(8)
          if ($top.LineStyle -ne -4142 -and $top.LineStyle -ne $null) {
            $edge = $sheet.Cells.Item($r - 1, $c).Borders.Item(9)
            if ($edge.LineStyle -eq -4142) { $edge.LineStyle = $top.LineStyle; $edge.Weight = $top.Weight; $edge.Color = $top.Color }
          }
        }
      }
    } catch { }
    # No print area: the form ends at the first column that's empty and has no lines in it -- a
    # lookup list kept off to the right (the ID sheet's serial / Nexgen # pairs) doesn't print.
    if (-not $ps.PrintArea) {
      $ur = $sheet.UsedRange
      $r1 = $ur.Row; $c1 = $ur.Column; $rows = $ur.Rows.Count; $cols = $ur.Columns.Count
      for ($c = 1; $c -lt $cols; $c++) {
        $col = $sheet.Range($sheet.Cells($r1, $c1 + $c), $sheet.Cells($r1 + $rows - 1, $c1 + $c))
        if ($excel.WorksheetFunction.CountA($col) -ne 0) { continue }
        $lined = $false
        foreach ($b in 8, 9, 12) { if ($col.Borders.Item($b).LineStyle -ne -4142) { $lined = $true } }
        if ($lined -or $col.MergeCells -ne $false) { continue }
        $ps.PrintArea = $sheet.Range($sheet.Cells(1, 1), $sheet.Cells($r1 + $rows - 1, $c1 + $c - 1)).Address()
        break
      }
    }
  } else {
    $sheet.PageSetup.Zoom = $false
    $sheet.PageSetup.FitToPagesWide = 1
    $sheet.PageSetup.FitToPagesTall = $false
  }
  $wb.ActiveSheet.ExportAsFixedFormat(0, $OutputPath)
} finally {
  if ($wb) { $wb.Close($false) }
  $excel.Quit()
  if ($sheet) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($sheet) | Out-Null }
  if ($wb) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($wb) | Out-Null }
  [System.Runtime.InteropServices.Marshal]::ReleaseComObject($excel) | Out-Null
  [System.GC]::Collect()
  [System.GC]::WaitForPendingFinalizers()
}
`;

/** Renders one worksheet of an .xlsx to a standalone PDF via Excel COM automation -- the only
 * reliable way to preserve embedded drawings/pictures baked into a form like DS-0004, since
 * ExcelJS (used everywhere else in this app) can read a sheet's cell data but has no rendering or
 * export capability whatsoever. Requires a full desktop Excel install; gracefully returns null
 * (never throws) if that's unavailable or the conversion fails for any reason, so callers can
 * fall back to this app's own re-parsed table instead. Cached next to the source file (by
 * source-file mtime) so repeat report generations don't re-launch Excel every time. */
export async function renderXlsxSheetToPdf(xlsxPath: string, sheetNamePattern: RegExp, cacheDir: string, ownSetup = false): Promise<string | null> {
  const cacheName = `${path.basename(xlsxPath, path.extname(xlsxPath))}.pdf`;
  const outputPath = path.join(cacheDir, cacheName);

  try {
    const sourceStat = await fs.stat(toLongPath(xlsxPath));
    const cacheStat = await fs.stat(toLongPath(outputPath)).catch(() => null);
    if (cacheStat && cacheStat.mtimeMs >= sourceStat.mtimeMs) return outputPath;
  } catch {
    return null; // source file vanished mid-scan, etc.
  }

  await fs.mkdir(cacheDir, { recursive: true });
  const scriptPath = path.join(cacheDir, ".render-sheet.ps1");

  try {
    await fs.writeFile(scriptPath, RENDER_SHEET_PS1, "utf8");
    await execFileAsync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        scriptPath,
        "-InputPath",
        xlsxPath,
        "-SheetPattern",
        sheetNamePattern.source,
        "-OutputPath",
        outputPath,
        "-OwnSetup",
        ownSetup ? "1" : "0",
      ],
      { timeout: 60_000 }
    );
    await fs.access(outputPath);
    return outputPath;
  } catch (err) {
    console.error(`Excel render failed for "${xlsxPath}":`, err);
    return null; // no Excel installed, it hung/errored, etc. -- caller falls back to our own table
  } finally {
    await fs.rm(scriptPath, { force: true }).catch(() => {});
  }
}
