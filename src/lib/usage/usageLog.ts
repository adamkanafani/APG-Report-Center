import { constants, createCipheriv, createDecipheriv, createHash, createPrivateKey, privateDecrypt, publicEncrypt, randomBytes } from "crypto";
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
 * Lines go to a small local queue in %LOCALAPPDATA%\APGReportCenter. For now that's where they
 * stay: there is no shared folder until one is chosen (the T: drive is deliberately not used).
 * If APG_USAGE_DIR names an existing folder, queued lines are moved up to one file per person
 * there; the app never creates that folder. None of this can throw into a route or hold one
 * up: callers don't await it, and a hung network share only ever ties up one write at a time.
 *
 * Only the log's owner can read it. Every line is encrypted (AES-256-GCM, its key wrapped with
 * the RSA public key below) before it's queued, so the queue and the T: files are unreadable to
 * anyone else, and the files are named by a hash, not the person. The matching private key lives
 * only on the owner's PC (%LOCALAPPDATA%\APGReportCenter\usage-private-key.pem), never in this
 * repo; /usage shows nothing on any computer without it.
 */
/** The shared usage folder, or undefined when none is set (the default: lines stay queued locally). */
export const SHARED_USAGE_DIR: string | undefined = process.env.APG_USAGE_DIR || undefined;

const LOCAL_DIR = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "APGReportCenter");
const PENDING = path.join(LOCAL_DIR, "usage-pending.jsonl");
const SENDING = path.join(LOCAL_DIR, "usage-sending.jsonl");
const PRIVATE_KEY_FILE = path.join(LOCAL_DIR, "usage-private-key.pem");
const SHARED_TIMEOUT_MS = 5000;
const RETRY_AFTER_MS = 5 * 60 * 1000;

export type Builder =
  | "Turbine & Compressor"
  | "Combustion"
  | "Buckets & Blades"
  | "ATS Borescope"
  | "ATS Report Reviewer";

export function sharedUsageFile(dir: string): string {
  const id = createHash("sha256").update(`${os.hostname()}-${os.userInfo().username}`.toLowerCase()).digest("hex").slice(0, 16);
  return path.join(dir, `${id}.jsonl`);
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

let sending = false;
let lastFailure = 0;
let chain: Promise<void> = Promise.resolve();

/** Record one event. Fire and forget: never awaited by routes, never throws. */
export function recordUsage(builder: Builder, event: string, fields: Record<string, unknown> = {}): void {
  let user = "unknown";
  try {
    user = os.userInfo().username;
  } catch {}
  let line: string;
  try {
    line = sealLine({ time: new Date().toISOString(), windowsUser: user, computer: os.hostname(), builder, event, ...fields }) + "\n";
  } catch (err) {
    console.error("Couldn't seal a usage line:", err);
    return;
  }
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
  const dir = SHARED_USAGE_DIR;
  if (!dir) return; // No shared folder chosen: everything stays in the local queue.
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
      // Never create the shared folder: if it isn't there, the lines wait in the queue.
      if (!(await fs.stat(dir)).isDirectory()) throw new Error(`${dir} is not a folder`);
      await fs.appendFile(sharedUsageFile(dir), text);
    }
    await fs.unlink(SENDING);
    // Lines that came in while this ran go up too.
    // (If a new line is being written right now the rename fails; it goes up next time.)
    if (await fs.rename(PENDING, SENDING).then(() => true, () => false)) {
      const more = await fs.readFile(SENDING, "utf8");
      if (more) await fs.appendFile(sharedUsageFile(dir), more);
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

/**
 * Every usage line this PC can see (for the usage page): its own local queue, plus the shared
 * folder when one is set. Opened with the owner's private key. `allowed` is false on any
 * computer without that key, and then nothing is read at all. `reachable` is false only when a
 * shared folder is set but can't be read.
 */
export async function readAllUsage(): Promise<{ lines: UsageLine[]; reachable: boolean; allowed: boolean }> {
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
    return { lines: [], reachable: false, allowed: false };
  }
  // This PC's own queue (lines not yet moved anywhere), then the shared folder if one is set.
  const files = [PENDING, SENDING];
  let reachable = true;
  if (SHARED_USAGE_DIR) {
    try {
      files.push(...(await fs.readdir(SHARED_USAGE_DIR)).filter((n) => n.endsWith(".jsonl")).map((n) => path.join(SHARED_USAGE_DIR!, n)));
    } catch {
      reachable = false;
    }
  }
  const lines: UsageLine[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = await fs.readFile(file, "utf8");
    } catch {
      continue;
    }
    for (const raw of text.split("\n")) {
      if (!raw.trim()) continue;
      try {
        lines.push(openLine(raw, privateKey));
      } catch {}
    }
  }
  lines.sort((a, b) => (a.time < b.time ? 1 : -1));
  return { lines, reachable, allowed: true };
}
