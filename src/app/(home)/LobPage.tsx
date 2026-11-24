import type { CSSProperties } from "react";
import { notFound } from "next/navigation";
import { HomeShell } from "./HomeShell";
import { TileLink } from "./TileLink";
import { lobById, type Builder, type Lob } from "./lobs";

function Tile({ b, lob }: { b: Builder; lob: Lob }) {
  return b.href ? (
    <TileLink
      className={`report-type-option lob-tile theme-${lob.theme}${b.icon ? " has-icon" : ""}`}
      // The part's own drawing takes the APG mark's place (see .lob-tile.has-icon).
      style={b.icon ? ({ "--tile-mark": `url("${b.icon}")` } as CSSProperties) : undefined}
      href={b.href}
    >
      <span className="report-type-option-label">{b.name}</span>
      <span className="report-type-option-description">{b.covers}</span>
    </TileLink>
  ) : (
    <div className={`report-type-option lob-tile soon theme-${lob.theme}`} aria-disabled="true">
      <span className="report-type-option-label">{b.name}</span>
      <span className="report-type-option-description">{b.covers}</span>
    </div>
  );
}

/** A line of business's own screen: one button per report builder under it -- under headings when
 *  the line groups them (Repair: Turbine & Compressor, Combustion). */
export function LobPage({ id }: { id: string }) {
  const lob = lobById(id);
  if (!lob) notFound();
  const groups: Array<{ title: string | undefined; builders: Builder[] }> = [];
  for (const b of lob.builders) {
    const last = groups[groups.length - 1];
    if (last && last.title === b.group) last.builders.push(b);
    else groups.push({ title: b.group, builders: [b] });
  }
  return (
    <HomeShell subtitle={`${lob.name}: which report are you building?`} back={{ href: "/", label: "All lines of business" }} theme={lob.theme} entrance={lob.theme === "ats" ? "flood" : undefined}>
      {groups.map((g) => (
        <section key={g.title ?? "all"} className="lob-group">
          {g.title && groups.length > 1 && <h2 className="lob-group-title">{g.title}</h2>}
          <div className="lob-grid">
            {g.builders.map((b) => (
              <Tile key={b.name} b={b} lob={lob} />
            ))}
          </div>
        </section>
      ))}
      {lob.note && <p className="lob-note">{lob.note}</p>}
    </HomeShell>
  );
}
