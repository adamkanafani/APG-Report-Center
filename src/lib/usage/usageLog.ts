import { constants, createCipheriv, createDecipheriv, createHash, createPrivateKey, privateDecrypt, publicEncrypt, randomBytes } from "crypto";
import { existsSync, readFileSync, promises as fs } from "fs";
import os from "os";
import path from "path";
import { REPAIR_PARTS } from "../repairParts";
import { fullNamesFor, myFullName } from "./fullName";
import { appendRemote, readRemote } from "./githubSink";
import { REQUIRED_VERSION } from "../update/requiredVersion";

/**
 * Who is using which builder, so we can see who has picked the app up and who hasn't.
 *
 * One JSON line per event (job opened, section drafted, report generated, review run): the
 * Windows user, the computer, the builder, the job number and the time. No report content.
 *
 * Lines go first to a small local queue in %LOCALAPPDATA%\APGReportCenter, then up to the
 * owner's private GitHub repo (see githubSink.ts), one file per PC per month. If GitHub can't
 * be reached they wait in the queue and go up with a later event. Nothing is written to T: or
 * any shared drive. None of this can throw into a route or hold one up: callers don't await
 * it, and only one upload runs at a time.
 *
 * Only the log's owner can read it. Every line is encrypted (AES-256-GCM, its key wrapped with
 * the RSA public key below) before it's queued, so the queue and the GitHub files are unreadable to
 * anyone else, and the files are named by a hash, not the person. The matching private key lives
 * only on the owner's PC (%LOCALAPPDATA%\APGReportCenter\usage-private-key.pem), never in this
 * repo; /usage shows nothing on any computer without it.
 */
/** Where the log ends up, for the usage page. */
export const USAGE_HOME = "the private APG-Usage repo on GitHub";

export const LOCAL_DIR = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "APGReportCenter");
const PENDING = path.join(LOCAL_DIR, "usage-pending.jsonl");
const SENDING = path.join(LOCAL_DIR, "usage-sending.jsonl");
const PRIVATE_KEY_FILE = path.join(LOCAL_DIR, "usage-private-key.pem");
const SHARED_TIMEOUT_MS = 30_000;
const RETRY_AFTER_MS = 5 * 60 * 1000;

export type Builder =
  | "Report Center"
  | "Turbine & Compressor"
  | "Combustion"
  | "Buckets & Blades"
  | "ATS Borescope"
  | "ATS Report Reviewer";

/** This PC and Windows user, as a hash (the usage files are named by this, not the person). */
export function usageId(): string {
  return createHash("sha256").update(`${os.hostname()}-${os.userInfo().username}`.toLowerCase()).digest("hex").slice(0, 16);
}

const USAGE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAqcuZ3Mj90TqWXVDBCPaW
PPh5OppaRyHUfvQ16LbT/WtkO5V9frR+KiiEDpZ996sAvIVNNBzC+HX2A8WaW+xe
aHK5VFI5rulRj3wNpPUrl31k0hxomSPXnUV+ZiujQbdUB39k5ZFLVzypZCnL+lqZ
fGDgzoO3CqHWVwbYxpo74nVmFtQowR5NR3OswyMsM0giphOeIuC5R3GuekGRjl8z
/h+lNiAIMzsfZlxqPHGtzLGZ5lZsp65/lOgyHuXfR/JkYXXh2ZNHQ2ugOrNLIf+R
URUPVclkMz3hSgD27OgA4oHeMlnCovhATNJQKHgKLDhoZf8Vy1RHPVULgIiUsj3+
9OotApYgxqDzisYgK8m/pnETz/l+pwiPvNWZH4wdHWTBkH3eHYDFlj040hzIPcZm
oUt1B4ebvxKU2HhPmOdp1sbVLMhyb0EyvUClMUV/LTqeLF+VhPjiC8OPW3029Q0D
1lVvBSvBm9YSYelyeMxHTTjwJ7AHNQw1Sse6Sbnt0Iv1AgMBAAE=
-----END PUBLIC KEY-----`;

/** One event, sealed so only the private key's holder can open it. */
export function sealLine(event: Record<string, unknown>): string {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(event), "utf8"), cipher.final()]);
  const k = publicEncrypt({ key: USAGE_PUBLIC_KEY, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, key);
  return JSON.stringify({ v: 1, k: k.toString("base64"), iv: iv.toString("base64"), t: cipher.getAuthTag().toString("base64"), d: data.toString("base64") });
}

function openLine(raw: string, privateKey: ReturnType<typeof createPrivateKey>): UsageLine {
  const box = JSON.parse(raw);
  const key = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, Buffer.from(box.k, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(box.iv, "base64"));
  decipher.setAuthTag(Buffer.from(box.t, "base64"));
  return JSON.parse(Buffer.concat([decipher.update(Buffer.from(box.d, "base64")), decipher.final()]).toString("utf8"));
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

/** Which build this copy is running: the required-update number plus the git commit it was built from. */
let commit: string | undefined;
try {
  commit = readFileSync(path.join(process.cwd(), ".next", "APG_COMMIT"), "utf8").trim().slice(0, 7) || undefined;
} catch {}
export const APP_VERSION = commit ? `v${REQUIRED_VERSION} (${commit})` : `v${REQUIRED_VERSION}`;

let sending = false;
let lastFailure = 0;
let chain: Promise<void> = Promise.resolve();

/** The owner's own PC (the one holding the usage log's private key): its use isn't recorded. */
let ownerPc: boolean | undefined;
function isOwnerPc(): boolean {
  if (ownerPc === undefined) {
    ownerPc = [PRIVATE_KEY_FILE, path.join(os.homedir(), "AppData", "Local", "APGReportCenter", "usage-private-key.pem")].some((f) => {
      try {
        return existsSync(f);
      } catch {
        return false;
      }
    });
  }
  return ownerPc;
}

/** Record one event. Fire and forget: never awaited by routes, never throws. */
export function recordUsage(builder: Builder, event: string, fields: Record<string, unknown> = {}): void {
  if (isOwnerPc()) return;
  let user = "unknown";
  try {
    user = os.userInfo().username;
  } catch {}
  const time = new Date().toISOString();
  // Local appends run one after another so lines never interleave.
  chain = chain
    .then(async () => {
      const fullName = await myFullName();
      let line: string;
      try {
        line = sealLine({ time, windowsUser: user, fullName, computer: os.hostname(), appVersion: APP_VERSION, builder, event, ...fields }) + "\n";
      } catch (err) {
        console.error("Couldn't seal a usage line:", err);
        return;
      }
      await fs.mkdir(LOCAL_DIR, { recursive: true });
      await fs.appendFile(PENDING, line);
    })
    .catch((err) => console.error("Couldn't queue a usage line:", err))
    .then(() => void flush());
}

/** Record something that failed for the person (a scan, a report, a draft), with a short reason. */
export function recordError(builder: Builder, step: string, err: unknown, fields: Record<string, unknown> = {}): void {
  const message = (err instanceof Error ? err.message : String(err ?? "")).replace(/\s+/g, " ").slice(0, 200);
  recordUsage(builder, "error", { step, message, ...fields });
}

/** Move queued lines up to GitHub. Exported for tests; resolves when this try is done. */
export async function flush(force = false): Promise<void> {
  if (process.env.APG_USAGE_OFF) return; // Keep everything in the local queue (tests, offline use).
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
    if (text) await appendRemote(usageId(), text);
    await fs.unlink(SENDING);
    // Lines that came in while this ran go up too.
    // (If a new line is being written right now the rename fails; it goes up next time.)
    if (await fs.rename(PENDING, SENDING).then(() => true, () => false)) {
      const more = await fs.readFile(SENDING, "utf8");
      if (more) await appendRemote(usageId(), more);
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
      // Keep `sending` set until the stuck upload actually settles, so uploads never pile up.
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
  /** The person's full name: recorded with the line, or looked up when the page is read. */
  fullName?: string;
  computer: string;
  /** Which build recorded the line ("v2 (8b1fe76)"); missing on lines from before it was recorded. */
  appVersion?: string;
  builder: string;
  event: string;
  jobNumber?: string;
  [key: string]: unknown;
};

/**
 * Every usage line (for the usage page): everyone's uploaded lines from GitHub plus this PC's own
 * queue, opened with the owner's private key. `allowed` is false on any computer without that
 * key, and then nothing is read at all. `reachable` is false when GitHub couldn't be read (the
 * page then shows only this PC's queue).
 */
async function loadPrivateKey(): Promise<ReturnType<typeof createPrivateKey> | undefined> {
  // The usual place, then the same folder found from the home folder (in case this process's
  // LOCALAPPDATA points somewhere else), then APG_USAGE_KEY if set.
  const candidates = [...new Set([
    PRIVATE_KEY_FILE,
    path.join(os.homedir(), "AppData", "Local", "APGReportCenter", "usage-private-key.pem"),
    ...(process.env.APG_USAGE_KEY ? [process.env.APG_USAGE_KEY] : []),
  ])];
  let privateKey: ReturnType<typeof createPrivateKey> | undefined;
  const tried: string[] = [];
  for (const file of candidates) {
    try {
      privateKey = createPrivateKey(await fs.readFile(file, "utf8"));
      break;
    } catch (err) {
      tried.push(`${file}: ${(err as NodeJS.ErrnoException).code ?? (err as Error).message}`);
    }
  }
  if (!privateKey) {
    // Only in this PC's own server window; the page itself still just says "not found".
    console.error(`/usage: no usage key found (LOCALAPPDATA=${process.env.LOCALAPPDATA ?? "(not set)"}).\n  ${tried.join("\n  ")}`);
  }
  return privateKey;
}

/** Is this the owner's PC (the one holding the usage log's private key)? */
export async function canReadUsage(): Promise<boolean> {
  return Boolean(await loadPrivateKey());
}

export async function readAllUsage(): Promise<{ lines: UsageLine[]; reachable: boolean; allowed: boolean }> {
  const privateKey = await loadPrivateKey();
  if (!privateKey) return { lines: [], reachable: false, allowed: false };
  // Everyone's uploaded lines from GitHub, plus this PC's own queue (lines not uploaded yet).
  const texts: string[] = [];
  let reachable = true;
  try {
    texts.push(...(await readRemote()));
  } catch (err) {
    console.error("/usage: couldn't read the usage repo:", err);
    reachable = false;
  }
  texts.push(await fs.readFile(PENDING, "utf8").catch(() => ""));
  texts.push(await fs.readFile(SENDING, "utf8").catch(() => ""));
  const lines: UsageLine[] = [];
  for (const text of texts) {
    for (const raw of text.split("\n")) {
      if (!raw.trim()) continue;
      try {
        lines.push(openLine(raw, privateKey));
      } catch {}
    }
  }
  // The owner's own use isn't shown (or recorded any more -- see isOwnerPc): their lines from
  // before that are dropped here, matched on the Windows user reading the page.
  let me = "";
  try {
    me = os.userInfo().username.toLowerCase();
  } catch {}
  const others = me ? lines.filter((l) => (l.windowsUser || "").toLowerCase() !== me) : lines;
  lines.length = 0;
  lines.push(...others);
  lines.sort((a, b) => (a.time < b.time ? 1 : -1));
  // Older lines (and anyone off the domain) have no full name: ask the company directory.
  const missing = lines.filter((l) => !l.fullName && l.windowsUser).map((l) => l.windowsUser);
  if (missing.length) {
    const names = await fullNamesFor(missing);
    for (const l of lines) if (!l.fullName) l.fullName = names.get((l.windowsUser || "").toLowerCase());
  }
  return { lines, reachable, allowed: true };
}
