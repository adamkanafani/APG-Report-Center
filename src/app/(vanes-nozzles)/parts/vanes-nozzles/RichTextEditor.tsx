"use client";

import { useEffect, useRef, useState } from "react";
import { inlineHtml, isHeadingLine, listHtml, listLine, listLineMarkup, TEXT_COLORS, type ListLine } from "@/lib/draft/inlineFormat";

// A Word-style box for the narrative sections: Bold / Underline / Italic (buttons or Ctrl+B / U /
// I), bullet lists and subheadings, shown as they'll print. What's saved is still the app's
// line-based markup (a "- " bullet, a "Heading:" line, plain paragraphs) with **bold** /
// __underline__ / //italic// markers inside lines (see inlineFormat.ts), so the PDF, the
// PowerPoint and Claude's revisions all keep working on the same text.

type Style = { b: boolean; u: boolean; i: boolean; c?: string };

/** A CSS colour ("rgb(51, 51, 204)", "#33c", "#3333cc") as "#RRGGBB"; black and unknowns → undefined. */
function toHex(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const v = value.trim().toLowerCase();
  let hex: string | undefined;
  const rgb = v.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (rgb) hex = "#" + rgb.slice(1, 4).map((n) => Number(n).toString(16).padStart(2, "0")).join("");
  else if (/^#[0-9a-f]{6}$/.test(v)) hex = v;
  else if (/^#[0-9a-f]{3}$/.test(v)) hex = "#" + [...v.slice(1)].map((ch) => ch + ch).join("");
  if (!hex || hex === "#000000") return undefined;
  return hex.toUpperCase();
}
type Run = Style & { text: string };

/** Markup → the editor's HTML: <ul><li> for bullets, <p class="rt-heading"> for subheadings. */
export function markupToHtml(markup: string): string {
  const out: string[] = [];
  // Consecutive list lines (bullets, numbers, indented ones) become one nested list.
  let items: ListLine[] = [];
  const flush = () => {
    if (items.length) out.push(listHtml(items, inlineHtml));
    items = [];
  };
  for (const raw of markup.split("\n")) {
    const item = listLine(raw.trimEnd());
    if (item) {
      items.push(item);
      continue;
    }
    flush();
    const line = raw.trim();
    if (!line) continue;
    out.push(`<p${isHeadingLine(line) ? ' class="rt-heading"' : ""}>${inlineHtml(line)}</p>`);
  }
  flush();
  return out.join("") || "<p><br></p>";
}

function styleOf(el: HTMLElement, st: Style): Style {
  let { b, u, i, c } = st;
  const tag = el.tagName;
  if (tag === "B" || tag === "STRONG") b = true;
  if (tag === "U") u = true;
  if (tag === "I" || tag === "EM") i = true;
  const s = el.style;
  if (s.fontWeight) b = s.fontWeight === "bold" || s.fontWeight === "bolder" || Number(s.fontWeight) >= 600;
  const deco = `${s.textDecoration} ${s.textDecorationLine}`;
  if (deco.trim()) u = /underline/.test(deco);
  if (s.fontStyle) i = s.fontStyle === "italic";
  // <font color> (execCommand's own) or a CSS colour (pasted text, styleWithCSS).
  const color = s.color || (tag === "FONT" ? el.getAttribute("color") : null);
  if (color) c = toHex(color);
  return { b, u, i, c };
}

const isList = (n: Node) => n.nodeName === "UL" || n.nodeName === "OL";

function collectRuns(node: Node, st: Style, runs: Run[]) {
  node.childNodes.forEach((child) => {
    if (child.nodeType === Node.TEXT_NODE) runs.push({ text: (child.textContent ?? "").replace(/ /g, " "), ...st });
    else if (child.nodeType === Node.ELEMENT_NODE && !isList(child)) {
      const el = child as HTMLElement;
      if (el.tagName === "BR") runs.push({ text: "\n", ...st });
      else collectRuns(el, styleOf(el, st), runs);
    }
  });
}

/** Runs → text with a marker wherever a style turns on or off (whitespace never toggles one). */
function runsToMarkup(runs: Run[]): string {
  let out = "";
  const cur: Style = { b: false, u: false, i: false, c: undefined };
  const set = (key: "b" | "u" | "i", on: boolean, marker: string) => {
    if (cur[key] !== on) {
      out += marker;
      cur[key] = on;
    }
  };
  for (const r of runs) {
    if (!r.text) continue;
    if (r.text.trim()) {
      if (cur.c !== r.c) {
        if (cur.c) out += "{{/}}";
        if (r.c) out += `{{${r.c}}}`;
        cur.c = r.c;
      }
      set("i", r.i, "//");
      set("u", r.u, "__");
      set("b", r.b, "**");
    }
    out += r.text;
  }
  set("i", false, "//");
  set("u", false, "__");
  set("b", false, "**");
  if (cur.c) out += "{{/}}";
  return out;
}

const BLOCKS = new Set(["P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE"]);

/** The editor's HTML → markup. */
export function editorToMarkup(root: HTMLElement): string {
  const lines: string[] = [];
  const push = (line: string) => {
    if (line.trim()) lines.push(line.trim());
  };
  const blockText = (el: HTMLElement) => {
    const runs: Run[] = [];
    collectRuns(el, styleOf(el, { b: false, u: false, i: false, c: undefined }), runs);
    return runsToMarkup(runs);
  };
  const walk = (parent: Node) => {
    parent.childNodes.forEach((node) => {
      if (node.nodeType === Node.TEXT_NODE) return push(node.textContent ?? "");
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node as HTMLElement;
      if (isList(el)) {
        if (lines.length > 0 && lines[lines.length - 1] !== "") lines.push("");
        // Nested lists one level in per list -- inside an item, or (Chrome's own Tab / indent)
        // straight inside the outer list.
        const walkList = (list: HTMLElement, level: number) => {
          const ordered = list.nodeName === "OL";
          let n = Number(list.getAttribute("start") ?? 1) || 1;
          list.childNodes.forEach((child) => {
            if (child.nodeType !== Node.ELEMENT_NODE) return;
            const c = child as HTMLElement;
            if (isList(c)) return walkList(c, level + 1);
            if (c.nodeName !== "LI") return;
            const text = blockText(c).replace(/\s*\n\s*/g, " ").trim();
            if (text) lines.push(listLineMarkup({ level, ordered, number: n++, text }));
            c.querySelectorAll(":scope > ul, :scope > ol").forEach((nested) => walkList(nested as HTMLElement, level + 1));
          });
        };
        walkList(el, 0);
        lines.push("");
        return;
      }
      if (BLOCKS.has(el.tagName) && [...el.children].some((c) => BLOCKS.has(c.tagName) || isList(c))) return walk(el);
      const heading = el.classList.contains("rt-heading");
      for (const part of blockText(el).split("\n")) {
        let line = part.trim();
        if (!line) continue;
        if (heading && !line.replace(/\*\*|__|\/\/|\{\{(#[0-9a-fA-F]{6}|\/)\}\}/g, "").trim().endsWith(":")) line = `${line}:`;
        if (heading && lines.length > 0 && lines[lines.length - 1] !== "") lines.push("");
        push(line);
      }
    });
  };
  walk(root);
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}

export function RichTextEditor({ initialValue, onChange, placeholder }: { initialValue: string; onChange: (markup: string) => void; placeholder?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<Style & { list: boolean; numbered?: boolean }>({ b: false, u: false, i: false, list: false });

  useEffect(() => {
    // Set once per mount -- the parent remounts this (by key) when the text is replaced wholesale.
    if (ref.current) ref.current.innerHTML = initialValue.trim() ? markupToHtml(initialValue) : "";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const update = () => {
      if (!ref.current || !ref.current.contains(document.getSelection()?.anchorNode ?? null)) return;
      setActive({
        b: document.queryCommandState("bold"),
        u: document.queryCommandState("underline"),
        i: document.queryCommandState("italic"),
        list: document.queryCommandState("insertUnorderedList"),
        numbered: document.queryCommandState("insertOrderedList"),
      });
    };
    document.addEventListener("selectionchange", update);
    return () => document.removeEventListener("selectionchange", update);
  }, []);

  const changed = () => ref.current && onChange(editorToMarkup(ref.current));
  const command = (name: string) => {
    ref.current?.focus();
    document.execCommand(name);
    changed();
  };
  // Subheading on / off for the paragraph the cursor is in (bold + underlined, ends in a colon).
  // Colour the selected text (or what's typed next); "Black" takes the colour off.
  const color = (hex: string) => {
    ref.current?.focus();
    document.execCommand("styleWithCSS", false, "false");
    document.execCommand("foreColor", false, hex);
    changed();
  };
  const toggleHeading = () => {
    const node = document.getSelection()?.anchorNode ?? null;
    const block = (node?.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node?.parentElement)?.closest("p, div");
    if (!block || !ref.current?.contains(block) || block === ref.current) return;
    block.classList.toggle("rt-heading");
    changed();
  };

  const button = (label: React.ReactNode, title: string, on: boolean, act: () => void) => (
    <button
      type="button"
      className={`rt-button ${on ? "on" : ""}`}
      title={title}
      // mousedown, not click: keeps the text selection in the editor.
      onMouseDown={(e) => {
        e.preventDefault();
        act();
      }}
    >
      {label}
    </button>
  );

  return (
    <div className="rt-wrap">
      <div className="rt-toolbar">
        {button(<strong>B</strong>, "Bold (Ctrl+B)", active.b, () => command("bold"))}
        {button(<u>U</u>, "Underline (Ctrl+U)", active.u, () => command("underline"))}
        {button(<em>I</em>, "Italic (Ctrl+I)", active.i, () => command("italic"))}
        <span className="rt-sep" />
        {button("• Bullets", "Bulleted list on / off", active.list, () => command("insertUnorderedList"))}
        {button("1. Numbers", "Numbered list on / off (Tab / Shift+Tab moves a line in or out)", Boolean(active.numbered), () => command("insertOrderedList"))}
        {button("Heading", "Make this line a subheading (bold, underlined, ends with a colon)", false, toggleHeading)}
        <span className="rt-sep" />
        {button(<span className="rt-swatch" style={{ background: "#000000" }} />, "Black text", false, () => color("#000000"))}
        {TEXT_COLORS.map((c) => (
          <span key={c.hex}>{button(<span className="rt-swatch" style={{ background: c.hex }} />, `${c.name} text`, false, () => color(c.hex))}</span>
        ))}
      </div>
      <div
        ref={ref}
        className="rt-editor"
        contentEditable
        suppressContentEditableWarning
        data-placeholder={placeholder}
        onFocus={() => document.execCommand("defaultParagraphSeparator", false, "p")}
        onInput={changed}
        onKeyDown={(e) => {
          // Tab / Shift+Tab moves a list line in or out a level (the browser would leave the box).
          if (e.key !== "Tab" || e.ctrlKey || e.altKey || e.metaKey) return;
          if (!document.queryCommandState("insertUnorderedList") && !document.queryCommandState("insertOrderedList")) return;
          e.preventDefault();
          document.execCommand(e.shiftKey ? "outdent" : "indent");
          changed();
        }}
        onPaste={(e) => {
          // Pasted Word / Outlook text keeps its bold, underline, italics, colours and bullets, nothing
          // else (fonts, sizes) -- run through the same markup the report prints from.
          e.preventDefault();
          const html = e.clipboardData.getData("text/html");
          const text = e.clipboardData.getData("text/plain");
          let markup = text;
          if (html) {
            const holder = document.createElement("div");
            holder.innerHTML = html;
            holder.querySelectorAll("style, script, meta, title").forEach((n) => n.remove());
            markup = editorToMarkup(holder);
          }
          const pasted = markup.includes("\n") ? markupToHtml(markup) : markupToHtml(markup).replace(/^<p>|<\/p>$/g, "");
          document.execCommand("insertHTML", false, pasted);
          changed();
        }}
      />
    </div>
  );
}
