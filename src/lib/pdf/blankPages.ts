/** Which pages of an exhibit PDF to put in the report: all of them, less the empty pages a form
 * runs on to at the end. Excel prints the whole of a long form, so an NDT sheet (F-306-01) saved as
 * PDF is its filled-in first page plus five pages of nothing but numbered blank rows (20-150) --
 * 21683's two heat shield sheets came out as twelve pages where the tech's own report used two.
 *
 * A trailing page is dropped only when everything printed on it is either also on the first page
 * (the form's heading, job #, inspector, footer) or one unbroken run of whole row numbers (20, 21,
 * 22, ...). Anything else -- a defect entry, a measurement, a signature date -- keeps the page, and
 * so does every page before it. Pages with no text at all (a scan, a photo) are kept too. */
export async function pagesToKeep(bytes: Uint8Array): Promise<number[] | null> {
  try {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    // pdfjs takes the buffer over -- give it its own copy so the caller's bytes stay usable.
    const doc = await pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: true, isEvalSupported: false }).promise;
    const words = async (n: number) => {
      const page = await doc.getPage(n);
      const text = await page.getTextContent();
      return text.items.map((item) => ("str" in item ? item.str.trim() : "")).filter(Boolean);
    };
    const count = doc.numPages;
    let last = count;
    if (count > 1) {
      const first = new Set(await words(1));
      while (last > 1) {
        const all = await words(last);
        if (all.length === 0 || !isRowNumberRun(all.filter((w) => !first.has(w)))) break;
        last--;
      }
    }
    await doc.destroy();
    return Array.from({ length: last }, (_, i) => i);
  } catch {
    return null; // couldn't read it this way -- the caller keeps every page
  }
}

/** Whole numbers counting up by one (row numbers down the side of a blank form), and nothing else. */
function isRowNumberRun(words: string[]): boolean {
  if (words.length < 3) return false;
  for (let i = 0; i < words.length; i++) {
    if (!/^\d{1,4}$/.test(words[i])) return false;
    if (i > 0 && Number(words[i]) !== Number(words[i - 1]) + 1) return false;
  }
  return true;
}
