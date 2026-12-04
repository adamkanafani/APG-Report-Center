import { promises as fs } from "fs";
import os from "os";
import path from "path";
import { REPAIR_PARTS } from "../repairParts";

/**
 * Who is using which builder, so we can see who has picked the app up and who hasn't.
 *
 * One JSON line per event (job opened, section drafted, report generated, review run): the
 * Windows user, the computer, the builder, the job number and the time. No report content.
 *
 * Lines go first to a small local queue in %LOCALAPPDATA%\APGReportCenter, then are moved to
 * one file per person in the shared usage folder on T: (APG_USAGE_DIR overrides it). If T:
 * isn't reachable they wait in the queue and go up with the next event. None of this can
 * throw into a route or hold one up: callers don't await it, and a hung network share only
 * ever ties up one write at a time.
 */
export const SHARED_USAGE_DIR = process.env.APG_USAGE_DIR || "T:\\APG Report Center\\Usage";

const LOCAL_DIR = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "APGReportCenter");
const PENDING = path.join(LOCAL_DIR, "usage-pending.jsonl");
const SENDING = path.join(LOCAL_DIR, "usage-sending.jsonl");
const SHARED_TIMEOUT_MS = 5000;
const RETRY_AFTER_MS = 5 * 60 * 1000;

export type Builder =
  | "Turbine & Compressor"
  | "Combustion"
  | "Buckets & Blades"
  | "ATS Borescope"
  | "ATS Report Reviewer";

function safeName(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]+/g, "_");
}

export function sharedUsageFile(): string {
  return path.join(SHARED_USAGE_DIR, `${safeName(os.hostname())}-${safeName(os.userInfo().username)}.jsonl`);
}

/**
 * Which Repair button the tech rep came in through, from the builder page's address
 * ("/parts/vanes-nozzles?part=transition-pieces" -> Combustion, Transition Pieces). The
 * builders never change their URL, so the page's address rides along on every request.
 */
export function repairContext(referer: string | null, fallbackPart: string): { builder: Builder; part: string } {
  let slug: string | null = null;
  try {
    if (referer) slug = new URL(referer).searchParams.get("part");
  } catch {}
  const part = REPAIR_PARTS.find((p) => p.slug === slug);
  return { builder: part?.group === "Combustion" ? "Combustion" : "Turbine & Compressor", part: part?.name ?? fallbackPart };
}

/** The job number at the start of a job folder's name ("21392 - Calpine ..." -> "21392"). */
export function jobNumberOf(jobRoot: string | undefined): string | undefined {
  if (!jobRoot) return undefined;
  const parts = jobRoot.split(/[\\/]+/).filter(Boolean).reverse();
  for (const part of parts) {
    const m = part.match(/^(?:APG)?(\d{4,6})\b/i);
    if (m) return m[1];
  }
  return undefined;
}

let sending = false;
let lastFailure = 0;
let chain: Promise<void> = Promise.resolve();

/** Record one event. Fire and forget: never awaited by routes, never throws. */
export function recordUsage(builder: Builder, event: string, fields: Record<string, unknown> = {}): void {
  let user = "unknown";
  try {
    user = os.userInfo().username;
  } catch {}
  const line =
    JSON.stringify({ time: new Date().toISOString(), windowsUser: user, computer: os.hostname(), builder, event, ...fields }) + "\n";
  // Local appends run one after another so lines never interleave.
  chain = chain
    .then(async () => {
      await fs.mkdir(LOCAL_DIR, { recursive: true });
      await fs.appendFile(PENDING, line);
    })
    .catch((err) => console.error("Couldn't queue a usage line:", err))
    .then(() => void flush());
}

/** Move queued lines up to the shared folder. Exported for tests; resolves when this try is done. */
export async function flush(force = false): Promise<void> {
  if (sending) return;
  if (!force && lastFailure && Date.now() - lastFailure < RETRY_AFTER_MS) return;
  sending = true;
  let timer: NodeJS.Timeout | undefined;
  const work = (async () => {
    // Anything left in SENDING from a failed try goes first; new lines keep landing in PENDING.
    const hasSending = await fs.stat(SENDING).then(() => true, () => false);
    if (!hasSending) {
      const moved = await fs.rename(PENDING, SENDING).then(() => true, () => false);
      if (!moved) return;
    }
    const text = await fs.readFile(SENDING, "utf8");
    if (text) {
      await fs.mkdir(SHARED_USAGE_DIR, { recursive: true });
      await fs.appendFile(sharedUsageFile(), text);
    }
    await fs.unlink(SENDING);
    // Lines that came in while this ran go up too.
    // (If a new line is being written right now the rename fails; it goes up next time.)
    if (await fs.rename(PENDING, SENDING).then(() => true, () => false)) {
      const more = await fs.readFile(SENDING, "utf8");
      if (more) await fs.appendFile(sharedUsageFile(), more);
      await fs.unlink(SENDING);
    }
  })();
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), SHARED_TIMEOUT_MS);
  });
  try {
    const result = await Promise.race([work.then(() => "ok" as const), timeout]);
    if (result === "timeout") {
      lastFailure = Date.now();
      // Keep `sending` set until the stuck write actually settles, so writes never pile up
      // behind a hung share.
      work.catch(() => {}).finally(() => (sending = false));
      return;
    }
    lastFailure = 0;
  } catch {
    lastFailure = Date.now();
  } finally {
    if (timer) clearTimeout(timer);
  }
  sending = false;
}

export type UsageLine = {
  time: string;
  windowsUser: string;
  computer: string;
  builder: string;
  event: string;
  jobNumber?: string;
  [key: string]: unknown;
};

/** Every line in the shared usage folder (for the usage page). Unreadable files are skipped. */
export async function readAllUsage(): Promise<{ lines: UsageLine[]; reachable: boolean }> {
  let names: string[];
  try {
    names = (await fs.readdir(SHARED_USAGE_DIR)).filter((n) => n.endsWith(".jsonl"));
  } catch (err) {
    // No folder yet just means nobody's app has written to it yet.
    const notMadeYet = (err as NodeJS.ErrnoException).code === "ENOENT" && (await fs.stat(path.dirname(path.dirname(SHARED_USAGE_DIR))).then(() => true, () => false));
    return { lines: [], reachable: notMadeYet };
  }
  const lines: UsageLine[] = [];
  for (const name of names) {
    try {
      const text = await fs.readFile(path.join(SHARED_USAGE_DIR, name), "utf8");
      for (const raw of text.split("\n")) {
        if (!raw.trim()) continue;
        try {
          lines.push(JSON.parse(raw));
        } catch {}
      }
    } catch {}
  }
  lines.sort((a, b) => (a.time < b.time ? 1 : -1));
  return { lines, reachable: true };
}
