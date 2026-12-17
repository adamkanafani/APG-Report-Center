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

/** The pages of a printed form that hold no entries -- left off a Nexgen report, the way their
 * techs leave them out of the Word report (21683: the unfilled Receiving Identification sheet, and
 * the leak test's "Water" page whose rows carry only the pre-filled "110 PSI" / "30 mim").
 *
 * A page is empty when nothing is printed in its body (between the form's heading band at the top
 * and its sign-off line at the bottom), or -- for a page after the first -- when everything in the
 * body is a value repeated down the rows (three times or more) with no one-off entry such as a
 * serial number beside it. Indices from 0; an empty set when every page holds something or the PDF
 * can't be read. */
export async function emptyFormPages(bytes: Uint8Array): Promise<Set<number>> {
  const empty = new Set<number>();
  try {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: true, isEvalSupported: false }).promise;
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const view = page.getViewport({ scale: 1 });
      const text = await page.getTextContent();
      const items = text.items.flatMap((item) => ("str" in item && item.str.trim() ? [{ s: item.str.trim(), y: 1 - item.transform[5] / view.height }] : []));
      if (items.length === 0) continue; // a scan or a picture -- nothing to judge by
      const body = items.filter((i) => i.y > 0.2 && i.y < 0.8).map((i) => i.s);
      const times = new Map<string, number>();
      for (const s of body) times.set(s, (times.get(s) ?? 0) + 1);
      if (body.length === 0 || (n > 1 && body.every((s) => (times.get(s) ?? 0) >= 3))) empty.add(n - 1);
    }
    await doc.destroy();
  } catch {
    empty.clear(); // couldn't read it -- keep every page
  }
  return empty;
}
