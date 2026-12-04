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
 * Lines go first to a small local queue in %LOCALAPPDATA%\APGReportCenter, then are moved to
 * one file per person in the shared usage folder on T: (APG_USAGE_DIR overrides it). If T:
 * isn't reachable they wait in the queue and go up with the next event. None of this can
 * throw into a route or hold one up: callers don't await it, and a hung network share only
 * ever ties up one write at a time.
 *
 * Only the log's owner can read it. Every line is encrypted (AES-256-GCM, its key wrapped with
 * the RSA public key below) before it's queued, so the queue and the T: files are unreadable to
 * anyone else, and the files are named by a hash, not the person. The matching private key lives
 * only on the owner's PC (%LOCALAPPDATA%\APGReportCenter\usage-private-key.pem), never in this
 * repo; /usage shows nothing on any computer without it.
 */
export const SHARED_USAGE_DIR = process.env.APG_USAGE_DIR || "T:\\APG Report Center\\Usage";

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

export function sharedUsageFile(): string {
  const id = createHash("sha256").update(`${os.hostname()}-${os.userInfo().username}`.toLowerCase()).digest("hex").slice(0, 16);
  return path.join(SHARED_USAGE_DIR, `${id}.jsonl`);
}

const USAGE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAvs1Kp8JRBofJtVFpNuEJ
uaTG+LT+MInSqVjXIhV8uGChQHPcqnH8iyqB0es6SQKygr2fcxY6K5nTa+a4VgWN
9HfMx2O0PwLsswo0YQMpiMeM6f5LJ6b/Pe+mOm5AZVaqm5VEz8rKt27vgFofVGeP
3HARFFp5Q9ewEkEIBwtmzD7sBNfhVj0k/Bt0fZBd0GPQhI1I1eo4uGIuLDejxfeE
YtmeKCvkAuwmNrZ5vvxgVbEcrGke1HC7PrvyL7udoYseQkweM29gPezmnwH0pVSP
Cvt15m8AuWw4kL+wz/GUC5BM0pxqhH2zv+bHouT4sIyRU0EPi6vv+cZJM1q/x4EQ
/iEHHV2zNqUo8d1SnDNYnKOPl8/bT2inh9UWcYxerw34UiALyzMqxVwt/+h9koJY
Zq3JUd3umOt5xwqs/QFP8ObkmU6cb+rlVzytd9FFB7VEVs5ze6Hlq7+9RGWjJV+o
1th0mmZ9HHfmkChsrjt7my/i2jTvI8HiQ78/ar9AjbkdAgMBAAE=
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

/**
 * Every line in the shared usage folder (for the usage page), opened with the owner's private
 * key. `allowed` is false on any computer without that key, and then nothing is read at all.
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
  let names: string[];
  try {
    names = (await fs.readdir(SHARED_USAGE_DIR)).filter((n) => n.endsWith(".jsonl"));
  } catch (err) {
    // No folder yet just means nobody's app has written to it yet.
    const notMadeYet = (err as NodeJS.ErrnoException).code === "ENOENT" && (await fs.stat(path.dirname(path.dirname(SHARED_USAGE_DIR))).then(() => true, () => false));
    return { lines: [], reachable: notMadeYet, allowed: true };
  }
  const lines: UsageLine[] = [];
  for (const name of names) {
    try {
      const text = await fs.readFile(path.join(SHARED_USAGE_DIR, name), "utf8");
      for (const raw of text.split("\n")) {
        if (!raw.trim()) continue;
        try {
          lines.push(openLine(raw, privateKey));
        } catch {}
      }
    } catch {}
  }
  lines.sort((a, b) => (a.time < b.time ? 1 : -1));
  return { lines, reachable: true, allowed: true };
}
