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
  [string]$OwnSetup = "0",
  [string]$PidPath = ""
)
$ErrorActionPreference = "Stop"
$before = @(Get-Process EXCEL -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
$excel = New-Object -ComObject Excel.Application
# Which Excel this is, so the app can end it if it hangs (renders run one at a time, so the one new
# EXCEL process is ours).
if ($PidPath) { @(Get-Process EXCEL -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id } | ForEach-Object { $_.Id }) -join "," | Set-Content -Path $PidPath }
$excel.Visible = $false
$excel.DisplayAlerts = $false
$excel.AskToUpdateLinks = $false
$wb = $null
$sheet = $null
# Excel started from the app's icon (by Explorer) can stop on a hidden "Printer Setup" box at the
# print, and no key press or click sent to it is taken (21839, 21611, December 2026). A watcher
# closes that box as soon as it appears; the print then fails at once and the sheet is saved as a
# web page instead (below), which the app prints through Chrome -- no printer involved.
$box = [hashtable]::Synchronized(@{ seen = $false })
$ours = @(Get-Process EXCEL -ErrorAction SilentlyContinue | Where-Object { $before -notcontains $_.Id } | ForEach-Object { $_.Id })
$watch = [PowerShell]::Create()
[void]$watch.AddScript({
  param($ids, $box)
  Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class PrinterSetupBox {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc p, IntPtr l);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
  [DllImport("user32.dll")] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  public static bool Close(int[] pids) {
    bool found = false;
    EnumWindows((h, l) => {
      int pid; GetWindowThreadProcessId(h, out pid);
      if (Array.IndexOf(pids, pid) < 0) return true;
      var c = new StringBuilder(64); GetClassName(h, c, 64);
      var t = new StringBuilder(128); GetWindowText(h, t, 128);
      if (c.ToString() == "bosa_sdm_XL9" && t.ToString() == "Printer Setup") { PostMessage(h, 0x0010, IntPtr.Zero, IntPtr.Zero); found = true; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
  while ($true) { if ([PrinterSetupBox]::Close([int[]]$ids)) { $box.seen = $true }; Start-Sleep -Milliseconds 250 }
}).AddArgument([int[]]$ours).AddArgument($box)
$watching = $watch.BeginInvoke()
try {
  # Print through "Microsoft Print to PDF" rather than the computer's default printer: page setup
  # and export go through the printer's driver, and a slow or offline default (OneNote's "Protected"
  # printer) has left Excel stuck on a hidden "Printer Setup" box until the print timed out (21839,
  # 21611). Excel only -- the Windows default printer isn't changed. Needs a workbook open first.
  try {
    $port = (Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Devices' -ErrorAction Stop).'Microsoft Print to PDF'
    if ($port) {
      $blank = $excel.Workbooks.Add()
      $excel.ActivePrinter = "Microsoft Print to PDF on " + ($port -split ",")[-1]
      $blank.Close($false)
    }
  } catch { }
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
  # Setting up the page can stop on the "Printer Setup" box too: then straight to the web page.
  $noPrinter = $false
  try {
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
  } catch {
    if (-not $box.seen) { throw }
    $noPrinter = $true
  }
  if (-not $noPrinter) {
    try {
      $wb.ActiveSheet.ExportAsFixedFormat(0, $OutputPath)
    } catch {
      if (-not $box.seen) { throw }
      $noPrinter = $true
    }
  }
  if ($noPrinter) {
    # The print was stopped at the "Printer Setup" box: the sheet (or its print area) as a web
    # page instead, with its orientation for the app's Chrome print. Reading the page setup can
    # stop on the box as well -- then the whole sheet, upright.
    $area = $null; $landscape = $false
    try { $area = $sheet.PageSetup.PrintArea } catch { }
    try { $landscape = $sheet.PageSetup.Orientation -eq 2 } catch { }
    $htm = $OutputPath + ".htm"
    if ($area) { $pub = $wb.PublishObjects.Add(4, $htm, $sheet.Name, $area, 0, "", "") } else { $pub = $wb.PublishObjects.Add(1, $htm, $sheet.Name, "", 0, "", "") }
    $pub.Publish($true)
    $(if ($landscape) { "landscape" } else { "portrait" }) | Set-Content -Path ($htm + ".layout")
  }
} finally {
  try { $watch.Stop(); $watch.Dispose() } catch { }
  if ($wb) { $wb.Close($false) }
  $excel.Quit()
  if ($sheet) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($sheet) | Out-Null }
  if ($wb) { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($wb) | Out-Null }
  [System.Runtime.InteropServices.Marshal]::ReleaseComObject($excel) | Out-Null
  [System.GC]::Collect()
  [System.GC]::WaitForPendingFinalizers()
  # Excel lingers after Quit (it can't finish closing while this script still holds it), and the
  # next print starting beside it is asking for trouble. The PDF is written by now, so end it.
  if ($PidPath -and (Test-Path $PidPath)) {
    foreach ($id in ((Get-Content $PidPath) -split ",")) {
      if ($id -match '^[0-9]+$') { Stop-Process -Id ([int]$id) -Force -ErrorAction SilentlyContinue }
    }
  }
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

  // One retry: Excel now and then stalls on a print that goes through fine the next time (21839's
  // Serial Number List, printed in 3-20 s on every try after the one that hung).
  for (let attempt = 1; attempt <= 2; attempt++) {
    const pdf = await oneAtATime(() => renderOnce(xlsxPath, sheetNamePattern, outputPath, cacheDir, ownSetup));
    if (pdf) return pdf;
  }
  return null;
}

async function renderOnce(xlsxPath: string, sheetNamePattern: RegExp, outputPath: string, cacheDir: string, ownSetup: boolean): Promise<string | null> {
  await fs.mkdir(cacheDir, { recursive: true });
  // Excel opens its own throwaway copy: a copy of Excel that hung on an earlier print can hold
  // the file it had open, and a second Excel opening that same file then waits on it ("file in
  // use") until it too times out -- every print after the first hang failing one by one.
  const tag = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const scriptPath = path.join(cacheDir, `.render-sheet-${tag}.ps1`);
  const pidPath = path.join(cacheDir, `.render-sheet-${tag}.pid`);
  const working = path.join(cacheDir, `render-${tag}${path.extname(xlsxPath)}`);
  try {
    await fs.copyFile(toLongPath(xlsxPath), working);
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
        working,
        "-SheetPattern",
        sheetNamePattern.source,
        "-OutputPath",
        outputPath,
        "-OwnSetup",
        ownSetup ? "1" : "0",
        "-PidPath",
        pidPath,
      ],
      { timeout: 60_000 }
    );
    if (await fs.access(outputPath).then(() => true, () => false)) return outputPath;
    // Stopped at Excel's "Printer Setup" box: the web page it saved instead, through Chrome.
    if (await printSavedWebPage(`${outputPath}.htm`, outputPath)) return outputPath;
    throw new Error("Excel wrote no PDF");
  } catch (err) {
    console.error(`Excel render failed for "${xlsxPath}":`, err);
    await endHungExcel(pidPath);
    return null; // no Excel installed, it hung/errored, etc. -- caller falls back to our own table
  } finally {
    for (const f of [scriptPath, pidPath, working]) await fs.rm(f, { force: true }).catch(() => {});
  }
}

/** A sheet Excel saved as a web page (when its print was stopped by the "Printer Setup" box),
 * printed to PDF through Chrome: Letter, the sheet's own orientation, scaled to fit the page's
 * width the way the Excel print fits one page wide. */
async function printSavedWebPage(htmPath: string, outputPath: string): Promise<boolean> {
  const html = await fs.readFile(htmPath, "latin1").catch(() => null);
  if (!html) return false;
  const files = `${htmPath.replace(/\.htm$/i, "")}_files`;
  try {
    const landscape = (await fs.readFile(`${htmPath}.layout`, "utf8").catch(() => "")).trim() === "landscape";
    const widthPx = (landscape ? 11 : 8.5) * 96 - 2 * 0.3 * 96;
    // Its pictures (the logo) inline, as Chrome won't load files beside a page given as text.
    let page = html;
    for (const m of [...new Set(html.match(/\b(?:src|href)="([^"]+_files\/[^"]+\.(?:png|jpe?g|gif))"/gi) ?? [])]) {
      const rel = m.replace(/^\w+="|"$/g, "");
      const data = await fs.readFile(path.join(path.dirname(htmPath), decodeURIComponent(rel))).catch(() => null);
      const type = /\.png$/i.test(rel) ? "image/png" : /\.gif$/i.test(rel) ? "image/gif" : "image/jpeg";
      if (data) page = page.split(`"${rel}"`).join(`"data:${type};base64,${data.toString("base64")}"`);
    }
    const fit = `<script>addEventListener("load",()=>{const w=document.body.scrollWidth;if(w>${Math.round(widthPx)})document.body.style.zoom=String(${Math.round(widthPx)}/w);});</script>`;
    page = page.replace(/<head[^>]*>/i, (m) => `${m}<style>body{margin:0}</style>`).replace(/<\/body>/i, `${fit}</body>`);
    const { renderPdf } = await import("../../pdf/htmlToPdf");
    const pdf = await renderPdf(page, { format: "Letter", landscape, margin: { top: "0.3in", bottom: "0.3in", left: "0.3in", right: "0.3in" }, printBackground: true });
    await fs.writeFile(toLongPath(outputPath), pdf);
    return true;
  } catch (err) {
    console.error(`Printing the saved web page "${htmPath}" failed:`, err);
    return false;
  } finally {
    for (const f of [htmPath, `${htmPath}.layout`]) await fs.rm(f, { force: true }).catch(() => {});
    await fs.rm(files, { recursive: true, force: true }).catch(() => {});
  }
}

/** Prints run one after another, so two reports generated at once never have two Excels printing
 * side by side. */
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

/** Ends the Excel a timed-out print started, so it doesn't sit in the background holding files. */
async function endHungExcel(pidPath: string) {
  const ids = (await fs.readFile(pidPath, "utf8").catch(() => "")).split(/[,\s]+/).filter((id) => /^\d+$/.test(id));
  for (const id of ids) await execFileAsync("taskkill.exe", ["/F", "/PID", id]).catch(() => {});
}
