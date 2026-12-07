/**
 * Where the usage log goes: a private GitHub repo (adamkanafani/APG-Usage) that only its owner
 * can see. Every PC already reaches GitHub for its updates, so this needs no shared drive and
 * no IT setup.
 *
 * Each PC appends to its own file per month, `usage/<pc id>/<yyyy-mm>.jsonl`, named by a hash,
 * not the person. The lines are already encrypted before they get here (see usageLog.ts), so
 * the repo holds nothing readable without the owner's private key.
 *
 * The token below can only read and write that one repo. It's scrambled so it isn't sitting in
 * this public repo as plain text, but anyone determined could recover it; the worst they could
 * do is read encrypted lines they can't open, or mess up that repo. If that ever happens, make
 * a new fine-grained token for APG-Usage and replace SCRAMBLED/SCRAMBLE_KEY (the token expires
 * Dec 6, 2027 and needs replacing then too).
 */
const OWNER = "adamkanafani";
const REPO = "APG-Usage";
const BRANCH = "main";
const API = `https://api.github.com/repos/${OWNER}/${REPO}`;
/** Start a new file for the month once the current one passes this, to stay well under GitHub's limits. */
const MAX_FILE_BYTES = 700_000;

const SCRAMBLE_KEY = "d491ffd13f8948e2c2d62b95fc49fac1";
const SCRAMBLED = [
  "n8dClYGnP8IKgsvHhJHNELXv",
  "ZaSogzn7V7OZwo3xgiKY9lGX",
  "gLEgxleXrqnihLg7t8wekrOU",
  "LuZ8vJnOovSVEZXPHJ2tqwDE",
  "D4iu3JyXtwrNpHSio5IX60q5",
  "i/iz",
];

function token(): string {
  if (process.env.APG_USAGE_TOKEN) return process.env.APG_USAGE_TOKEN;
  const key = Buffer.from(SCRAMBLE_KEY, "hex");
  const bytes = Buffer.from(SCRAMBLED.join(""), "base64").reverse();
  return Buffer.from(bytes.map((b, i) => b ^ key[i % key.length])).toString("utf8");
}

function headers(accept = "application/vnd.github+json"): Record<string, string> {
  return {
    Authorization: `Bearer ${token()}`,
    Accept: accept,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "APG-Report-Center",
  };
}

async function gh(url: string, init: RequestInit = {}, accept?: string): Promise<Response> {
  return fetch(url, { ...init, headers: { ...headers(accept), ...(init.headers as Record<string, string> | undefined) }, signal: AbortSignal.timeout(15_000) });
}

const filePath = (pcId: string, month: string, part: number) => `usage/${pcId}/${month}${part ? `-${part + 1}` : ""}.jsonl`;

/** Append already-encrypted lines to this PC's file for the month. Throws if GitHub can't be reached. */
export async function appendRemote(pcId: string, text: string, now = new Date()): Promise<void> {
  const month = now.toISOString().slice(0, 7);
  for (let part = 0; part < 50; part++) {
    const p = filePath(pcId, month, part);
    const meta = await gh(`${API}/contents/${p}?ref=${BRANCH}`);
    let existing = "";
    let sha: string | undefined;
    if (meta.ok) {
      const info = (await meta.json()) as { sha: string; size: number };
      if (info.size > MAX_FILE_BYTES) continue; // This month's file is full; use the next one.
      sha = info.sha;
      const raw = await gh(`${API}/contents/${p}?ref=${BRANCH}`, {}, "application/vnd.github.raw+json");
      if (!raw.ok) throw new Error(`GitHub ${raw.status} reading ${p}`);
      existing = await raw.text();
    } else if (meta.status !== 404) {
      throw new Error(`GitHub ${meta.status} checking ${p}`);
    }
    const res = await gh(`${API}/contents/${p}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "usage", branch: BRANCH, content: Buffer.from(existing + text, "utf8").toString("base64"), ...(sha ? { sha } : {}) }),
    });
    if (!res.ok) throw new Error(`GitHub ${res.status} writing ${p}`);
    return;
  }
  throw new Error("Too many usage files this month");
}

/** Every usage file's text from the repo. Throws if GitHub can't be reached. */
export async function readRemote(): Promise<string[]> {
  const tree = await gh(`${API}/git/trees/${BRANCH}?recursive=1`);
  if (!tree.ok) throw new Error(`GitHub ${tree.status} listing the usage repo`);
  const { tree: items } = (await tree.json()) as { tree: { path: string; type: string }[] };
  const paths = items.filter((i) => i.type === "blob" && i.path.startsWith("usage/") && i.path.endsWith(".jsonl")).map((i) => i.path);
  return Promise.all(
    paths.map(async (p) => {
      const res = await gh(`${API}/contents/${p}?ref=${BRANCH}`, {}, "application/vnd.github.raw+json");
      return res.ok ? res.text() : "";
    }),
  );
}
