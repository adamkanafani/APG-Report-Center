import { REQUIRED_VERSION } from "./requiredVersion";

/**
 * Has a required update come out since this copy was built? Reads requiredVersion.ts from the
 * public repo's main branch (no sign-in needed) at most every few minutes. Any failure (no
 * internet, GitHub down) means "no": the app never locks anyone out because it couldn't check.
 */
const SOURCE_URL =
  process.env.APG_REQUIRED_VERSION_URL ||
  "https://raw.githubusercontent.com/adamkanafani/APG-Report-Center/main/src/lib/update/requiredVersion.ts";
const CHECK_EVERY_MS = 5 * 60 * 1000;

let last: { at: number; latest: number | null } | undefined;
let inFlight: Promise<number | null> | undefined;

async function fetchLatest(): Promise<number | null> {
  try {
    const res = await fetch(SOURCE_URL, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const m = (await res.text()).match(/REQUIRED_VERSION\s*=\s*(\d+)/);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

export async function updateStatus(): Promise<{ current: number; latest: number | null; updateRequired: boolean }> {
  if (!last || Date.now() - last.at > CHECK_EVERY_MS) {
    inFlight ??= fetchLatest().finally(() => (inFlight = undefined));
    const latest = await inFlight;
    // A failed check keeps the last good answer, so a blip doesn't lift (or cause) a lock.
    last = { at: Date.now(), latest: latest ?? last?.latest ?? null };
  }
  const latest = last.latest;
  return { current: REQUIRED_VERSION, latest, updateRequired: latest !== null && latest > REQUIRED_VERSION };
}
