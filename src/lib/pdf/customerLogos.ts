import { promises as fs } from "fs";
import os from "os";
import path from "path";

// Customer logos a tech rep added by hand (the cover page's "Customer logo" button), for a new
// customer whose logo isn't on any earlier report of ours. Saved on this PC under the customer's
// name, so every later job for them prints it too:
// %LOCALAPPDATA%\VNReportApp\logos\<customer>.<png|jpg|gif|svg>.

const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", svg: "image/svg+xml" };
const EXT_OF: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/svg+xml": "svg" };
export const MAX_LOGO_BYTES = 5 * 1024 * 1024;

function logoDir(): string {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(base, "VNReportApp", "logos");
}

/** "Dow (Plaquemine)" -> "dow-plaquemine": the customer as a file name. */
export function customerKey(customer: string): string {
  return customer.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

async function savedFiles(): Promise<string[]> {
  return fs.readdir(logoDir()).catch(() => []);
}

/** The saved file for this customer: their exact name first, else one saved for the same company
 * at another site ("Dow Seadrift" for "Dow Plaquemine" -- the first word of the name). */
async function fileFor(customer: string): Promise<string | null> {
  const key = customerKey(customer);
  if (!key) return null;
  const files = (await savedFiles()).filter((f) => TYPES[path.extname(f).slice(1).toLowerCase()]);
  const stem = (f: string) => f.slice(0, -path.extname(f).length);
  const exact = files.find((f) => stem(f) === key);
  if (exact) return exact;
  const first = key.split("-")[0];
  return files.find((f) => stem(f).split("-")[0] === first) ?? null;
}

/** This customer's saved logo as a data URI, or null when none was added. */
export async function savedCustomerLogo(customer: string): Promise<string | null> {
  const file = await fileFor(customer);
  if (!file) return null;
  const data = await fs.readFile(path.join(logoDir(), file)).catch(() => null);
  return data ? `data:${TYPES[path.extname(file).slice(1).toLowerCase()]};base64,${data.toString("base64")}` : null;
}

/** Saves a logo (a data URI from the browser) for this customer, replacing any they had. */
export async function saveCustomerLogo(customer: string, dataUri: string): Promise<void> {
  const key = customerKey(customer);
  const m = dataUri.match(/^data:(image\/(?:png|jpeg|gif|svg\+xml));base64,([A-Za-z0-9+/=]+)$/);
  if (!key) throw new Error("This job has no customer name to save the logo under.");
  if (!m) throw new Error("Pick a PNG, JPG, GIF or SVG picture.");
  const bytes = Buffer.from(m[2], "base64");
  if (bytes.length > MAX_LOGO_BYTES) throw new Error("That picture is over 5 MB.");
  await fs.mkdir(logoDir(), { recursive: true });
  await removeExact(key);
  await fs.writeFile(path.join(logoDir(), `${key}.${EXT_OF[m[1]]}`), bytes);
}

async function removeExact(key: string): Promise<boolean> {
  let removed = false;
  for (const f of await savedFiles()) {
    if (f.slice(0, -path.extname(f).length) === key) {
      await fs.unlink(path.join(logoDir(), f)).catch(() => {});
      removed = true;
    }
  }
  return removed;
}

/** Takes off the logo saved for this customer (or the one shared from the same company), so the
 * report goes back to the logo on their earlier report, if any. */
export async function removeCustomerLogo(customer: string): Promise<void> {
  const file = await fileFor(customer);
  if (file) await fs.unlink(path.join(logoDir(), file)).catch(() => {});
}
