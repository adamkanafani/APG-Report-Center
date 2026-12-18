import { promises as fs } from "fs";
import { toLongPath } from "../util/longPath";

/** The job number a form was filled in for, when it's another job's -- a copy left in this job's
 * folder from the last one (21839's NDT sheet reads "Job# 20404"; 20278's Flange Face sheet
 * "Job #19500"). Read off the form's first page: the number beside a "Job #" label, or after it in
 * the text. Null when the form names this job anywhere, names no job, or can't be read (a scan). */
export async function otherJobOnForm(pdfPath: string, jobNumber: string): Promise<string | null> {
  if (!/^\d{4,6}$/.test(jobNumber)) return null;
  try {
    const bytes = new Uint8Array(await fs.readFile(toLongPath(pdfPath)));
    return await otherJobOnFormBytes(bytes, jobNumber);
  } catch {
    return null;
  }
}

/** How a skipped form filled in for another job is named in the skipped list (the review screen
 * tells these apart from files that couldn't be printed). */
export const otherJobNote = (job: string) => `(filled in for job ${job})`;

type Item = { str: string; x: number; y: number; w: number };

export async function otherJobOnFormBytes(bytes: Uint8Array, jobNumber: string): Promise<string | null> {
  if (!/^\d{4,6}$/.test(jobNumber)) return null;
  let items: Item[];
  try {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: true, isEvalSupported: false, verbosity: 0 }).promise;
    try {
      const content = await (await doc.getPage(1)).getTextContent();
      items = content.items
        .filter((i) => "str" in i && i.str.trim())
        .map((i) => {
          const t = i as { str: string; transform: number[]; width: number };
          return { str: t.str.trim(), x: t.transform[4], y: t.transform[5], w: t.width };
        });
    } finally {
      await doc.destroy();
    }
  } catch {
    return null;
  }
  const text = items.map((i) => i.str).join(" ");
  if (new RegExp(`(^|\\D)${jobNumber}(\\D|$)`).test(text)) return null;
  const JOB_NO = /^(\d{4,6})(?:-\d{2,3})?$/;
  const named = new Set<string>();
  // "Job # 20404" / "Job No: 20404" run together in the text.
  for (const m of text.matchAll(/\bJob\s*(?:#|No\.?|Number)\s*:?\s*(\d{4,6})\b/gi)) named.add(m[1]);
  // "Job#" a label with its value in a box beside it, on the same line to the right.
  for (const label of items.filter((i) => /^(?:APG\s*|NG\s*)?Job\s*(?:#|No\.?|Number)?\s*:?$/i.test(i.str))) {
    const beside = items
      .filter((i) => JOB_NO.test(i.str) && Math.abs(i.y - label.y) < 6 && i.x > label.x && i.x - (label.x + label.w) < 250)
      .sort((a, b) => a.x - b.x)[0];
    if (beside) named.add(beside.str.match(JOB_NO)![1]);
  }
  // Only numbers shaped like this job's: a coating vendor's cert gives its own job numbers
  // ("ROMCO ... 300321") or this job's with a suffix ("210521" for 21052) -- not another APG job.
  const others = [...named].filter((n) => n !== jobNumber && n.length === jobNumber.length);
  return others.length > 0 && others.length === named.size ? others[0] : null;
}
