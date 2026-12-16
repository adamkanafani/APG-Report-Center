// Inline formatting inside the narrative markup (see renderNarrative): **bold**, __underline__ and
// //italic//, nestable ("**__Note:__**"), and a text colour: {{#3333CC}}blue text{{/}}. The review screen's editor shows them as real
// formatting and writes them back as these markers, and the PDF and PowerPoint both read them, so
// what the tech rep bolds or underlines in the app is what prints. Plain text with none of them
// renders exactly as before. Kept free of server-only imports -- the editor uses it too.

export interface InlineRun {
  text: string;
  bold: boolean;
  underline: boolean;
  italic: boolean;
  /** "#RRGGBB", or undefined for the normal text colour. */
  color?: string;
}

/** The colours the editor offers (APG's report blue is the one their "Required:" lines use). */
export const TEXT_COLORS: Array<{ name: string; hex: string }> = [
  { name: "Blue", hex: "#3333CC" },
  { name: "Red", hex: "#CC0000" },
  { name: "Green", hex: "#008000" },
];

const COLOR_OPEN = /^\{\{(#[0-9a-fA-F]{6})\}\}/;
const COLOR_CLOSE = "{{/}}";

const MARKERS: Array<[string, "bold" | "underline" | "italic"]> = [
  ["**", "bold"],
  ["__", "underline"],
  ["//", "italic"],
];

/** A line's text split into runs, each marker toggling its style on or off. */
export function parseInline(text: string): InlineRun[] {
  const runs: InlineRun[] = [];
  const style: Omit<InlineRun, "text"> = { bold: false, underline: false, italic: false, color: undefined };
  let buf = "";
  const flush = () => {
    if (buf) runs.push({ text: buf, ...style });
    buf = "";
  };
  for (let i = 0; i < text.length; ) {
    const open = text.startsWith("{{", i) ? text.slice(i).match(COLOR_OPEN) : null;
    if (open) {
      flush();
      style.color = open[1].toUpperCase();
      i += open[0].length;
      continue;
    }
    if (text.startsWith(COLOR_CLOSE, i)) {
      flush();
      style.color = undefined;
      i += COLOR_CLOSE.length;
      continue;
    }
    const marker = MARKERS.find(([m]) => text.startsWith(m, i));
    // "//" right after a colon is a URL ("https://"), not italic.
    if (marker && !(marker[0] === "//" && text[i - 1] === ":")) {
      flush();
      style[marker[1]] = !style[marker[1]];
      i += 2;
    } else {
      buf += text[i++];
    }
  }
  flush();
  return runs;
}

/** The text with the markers taken out -- for length checks and "ends with a colon" tests. */
export function stripInline(text: string): string {
  return parseInline(text)
    .map((r) => r.text)
    .join("");
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The line as HTML: escaped text in <strong> / <u> / <em>. */
export function inlineHtml(text: string): string {
  return parseInline(text)
    .map((r) => {
      let html = escapeHtml(r.text);
      if (r.italic) html = `<em>${html}</em>`;
      if (r.underline) html = `<u>${html}</u>`;
      if (r.bold) html = `<strong>${html}</strong>`;
      if (r.color) html = `<span style="color:${r.color}">${html}</span>`;
      return html;
    })
    .join("");
}

/** A short line ending in a colon is a subheading ("Dimensional:") -- see renderNarrative. */
export function isHeadingLine(line: string): boolean {
  const plain = stripInline(line).trim();
  // Lead-in sentences that end in a colon aren't headings ("The results are as follows:").
  if (/^(the results are as follows|parts were (identified|processed)|apg recommends)/i.test(plain)) return false;
  return plain.endsWith(":") && plain.length <= 60;
}

/** "Required: ...", "Recommend: ...", "Optional: ..." -- the call-outs the combustion reports set
 * apart in blue italics with the label underlined, never as a bullet. */
export const CALLOUT = /^(required|recommend(?:ed)?|optional)\s*:\s*/i;

/** A call-out line in that style, as markup ("{{#3333CC}}//__Required__: ...//{{/}}"); any other
 * line comes back unchanged, and so does one that already has a colour of its own. */
export function calloutMarkup(line: string): string {
  const bare = line.replace(/^- /, "");
  const m = stripInline(bare).match(CALLOUT);
  if (!m || bare.includes("{{#")) return line;
  const plain = stripInline(bare);
  const label = plain.slice(0, m[1].length);
  const rest = plain.slice(m[0].length);
  return `{{${TEXT_COLORS[0].hex}}}//__${label}__: ${rest}//{{/}}`;
}

/** Combustion summaries' opening, as their reports set it: the lead-in sentences as plain lines,
 * the work "processed for" one bullet per item, a gap before "The results are as follows:", and
 * the call-outs (calloutMarkup) out of the bullet lists. Everything else is left as it is. */
export function combustionStructure(text: string): string {
  const out: string[] = [];
  let processed = false;
  const gap = () => {
    if (out.length && out[out.length - 1] !== "") out.push("");
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const bare = line.replace(/^- /, "");
    const plain = stripInline(bare);
    if (/^the results are as follows/i.test(plain)) {
      processed = false;
      gap();
      out.push(bare, "");
      continue;
    }
    if (/^parts (were )?(identified|processed)|processed for/i.test(plain) && plain.endsWith(":")) {
      // Straight under the "received" line, no gap.
      if (out[out.length - 1] === "" && /(was|were) received/i.test(stripInline(out[out.length - 2] ?? ""))) out.pop();
      out.push(bare);
      processed = true;
      continue;
    }
    if (processed) {
      if (!line) {
        processed = false;
        out.push("");
        continue;
      }
      // "Incoming airflow test, dimensional inspection, disassembly, and VPI/ visual inspections."
      if (/,/.test(plain) && !/:$/.test(plain)) {
        const items = plain.replace(/\.$/, "").split(/,\s*(?:and\s+)?|\s+and\s+(?=[^,]*$)/).map((x) => x.trim()).filter(Boolean);
        for (const item of items) out.push(`- ${item[0].toUpperCase()}${item.slice(1)}`);
        continue;
      }
      if (line.startsWith("- ")) {
        out.push(line);
        continue;
      }
      processed = false;
      gap();
    }
    if (/(was|were) received/i.test(plain)) {
      out.push(bare);
      continue;
    }
    out.push(CALLOUT.test(plain) ? calloutMarkup(line) : line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// ---- Lists: indented and numbered ------------------------------------------------------------
// A list line is "- text" (a bullet) or "1. text" (numbered), two spaces in front per level of
// indent: "1. Disassemble;" / "  - Match mark gas tip and end cover" / "    - OD". Flat "- " lists
// read exactly as before.

export interface ListLine {
  level: number;
  ordered: boolean;
  number?: number;
  text: string;
}

export function listLine(raw: string): ListLine | null {
  const m = raw.replace(/\t/g, "  ").match(/^( *)(?:- |(\d{1,3})\. )(.*)$/);
  if (!m) return null;
  return { level: Math.min(4, Math.floor(m[1].length / 2)), ordered: m[2] !== undefined, number: m[2] ? Number(m[2]) : undefined, text: m[3] };
}

export function listLineMarkup(item: Pick<ListLine, "level" | "ordered" | "number" | "text">): string {
  return `${"  ".repeat(item.level)}${item.ordered ? `${item.number ?? 1}. ` : "- "}${item.text}`;
}

/** A run of list lines as nested <ul> / <ol> HTML, each item's text through `render`. */
export function listHtml(items: ListLine[], render: (text: string) => string, listClass = ""): string {
  const cls = listClass ? ` class="${listClass}"` : "";
  const open = (it: ListLine) => (it.ordered ? `<ol${cls}${it.number && it.number !== 1 ? ` start="${it.number}"` : ""}>` : `<ul${cls}>`);
  const close = (s: { ordered: boolean }) => (s.ordered ? "</ol>" : "</ul>");
  const stack: Array<{ level: number; ordered: boolean }> = [];
  let html = "";
  for (const it of items) {
    while (stack.length && stack[stack.length - 1].level > it.level) html += `</li>${close(stack.pop()!)}`;
    const top = stack[stack.length - 1];
    if (top && top.level === it.level) {
      html += "</li>";
      if (top.ordered !== it.ordered) {
        html += close(stack.pop()!) + open(it);
        stack.push({ level: it.level, ordered: it.ordered });
      }
    } else {
      html += open(it);
      stack.push({ level: it.level, ordered: it.ordered });
    }
    html += `<li>${render(it.text) || "<br>"}`;
  }
  while (stack.length) html += `</li>${close(stack.pop()!)}`;
  return html;
}
