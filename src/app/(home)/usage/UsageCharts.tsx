import type { UsageLine } from "@/lib/usage/usageLog";
import type { RosterPerson } from "@/lib/usage/roster";
import { activityOverTime, byJob, byPerson, formatMinutes, isWork, minutesToReport } from "@/lib/usage/usageView";

/**
 * The Charts tab of /usage. Plain SVG drawn on the server; hovering any bar shows its numbers
 * (the browser's own tooltip), and the Activity tab has every number as a table.
 */

// Builder colours, fixed so a builder keeps its colour whatever the filters leave on screen.
export const BUILDER_COLORS: Record<string, string> = {
  "Turbine & Compressor": "#257de0",
  Combustion: "#f47230",
  "ATS Borescope": "#00b894",
  "ATS Report Reviewer": "#f2a600",
  "Buckets & Blades": "#ee7fac",
};
const BLUE = "#257de0";
const ORANGE = "#f47230";
const GRID = "#e3e8ee";
const INK = "#1a2433";
const INK2 = "#5a6676";

function niceMax(n: number): { max: number; step: number } {
  if (n <= 0) return { max: 1, step: 1 };
  const raw = n / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw)!;
  return { max: Math.ceil(n / step) * step, step: Math.max(1, step) };
}

/** A bar growing up from the baseline with a 4px rounded top. */
function columnPath(x: number, y: number, w: number, h: number, round: boolean) {
  const r = round ? Math.min(4, h, w / 2) : 0;
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
/** A bar growing right from the baseline with a 4px rounded end. */
function barPath(x: number, y: number, w: number, h: number) {
  const r = Math.min(4, w, h / 2);
  return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`;
}

function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <div className="usage-legend">
      {items.map((i) => (
        <span key={i.label}>
          <i style={{ background: i.color }} />
          {i.label}
        </span>
      ))}
    </div>
  );
}

function ActivityChart({ lines }: { lines: UsageLine[] }) {
  const builders = Object.keys(BUILDER_COLORS).filter((b) => lines.some((l) => l.builder === b && isWork(l)));
  const { buckets, unit } = activityOverTime(lines, builders);
  if (!buckets.length) return <p className="usage-empty">No work recorded in this range.</p>;
  const W = 720, H = 230, L = 34, R = 8, T = 10, B = 26;
  const totals = buckets.map((b) => Object.values(b.counts).reduce((a, c) => a + c, 0));
  const { max, step } = niceMax(Math.max(...totals));
  const band = (W - L - R) / buckets.length;
  const colW = Math.min(24, Math.max(3, band - 4));
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const labelEvery = Math.ceil(buckets.length / 10);
  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} className="usage-svg" role="img" aria-label={`Work per ${unit}, by builder`}>
        {Array.from({ length: max / step + 1 }, (_, i) => i * step).map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke={GRID} strokeWidth={1} />
            <text x={L - 6} y={y(v) + 4} textAnchor="end" fontSize={11} fill={INK2}>{v}</text>
          </g>
        ))}
        {buckets.map((b, i) => {
          const x = L + band * i + (band - colW) / 2;
          let base = 0;
          const segs = builders.filter((name) => b.counts[name] > 0);
          return (
            <g key={b.start} className="usage-mark">
              <title>{`${unit === "week" ? "Week of " : ""}${b.label}: ${totals[i]} actions\n${segs.map((s) => `${s}: ${b.counts[s]}`).join("\n")}`}</title>
              <rect x={L + band * i} y={T} width={band} height={H - T - B} fill="transparent" />
              {segs.map((name, si) => {
                const v = b.counts[name];
                const top = y(base + v);
                const h = y(base) - top - (si > 0 ? 2 : 0); // 2px gap between stacked parts
                base += v;
                return h > 0 ? <path key={name} d={columnPath(x, top, colW, h, si === segs.length - 1)} fill={BUILDER_COLORS[name]} /> : null;
              })}
              {i % labelEvery === 0 && (
                <text x={L + band * i + band / 2} y={H - 8} textAnchor="middle" fontSize={11} fill={INK2}>{b.label}</text>
              )}
            </g>
          );
        })}
      </svg>
      <Legend items={builders.map((b) => ({ label: b, color: BUILDER_COLORS[b] }))} />
    </>
  );
}

type Row = { label: string; values: { value: number; color: string; name: string }[]; note?: string };

/** Horizontal bars, one row per item, one or two bars per row. */
function BarRows({ rows, unitLabel }: { rows: Row[]; unitLabel: string }) {
  if (!rows.length) return <p className="usage-empty">Nothing in this range.</p>;
  const per = rows[0].values.length;
  const barH = per > 1 ? 12 : 16;
  const rowH = per * barH + (per - 1) * 2 + 12;
  const W = 720, L = 170, R = 60;
  const H = rows.length * rowH + 4;
  const { max } = niceMax(Math.max(1, ...rows.flatMap((r) => r.values.map((v) => v.value))));
  const x = (v: number) => (W - L - R) * (v / max);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="usage-svg" role="img" aria-label={unitLabel}>
      <line x1={L} x2={L} y1={0} y2={H} stroke={GRID} strokeWidth={1} />
      {rows.map((r, i) => {
        const top = i * rowH + 6;
        return (
          <g key={r.label} className="usage-mark">
            <title>{`${r.label}\n${r.values.map((v) => `${v.name}: ${v.value}`).join("\n")}${r.note ? `\n${r.note}` : ""}`}</title>
            <rect x={0} y={i * rowH} width={W} height={rowH} fill="transparent" />
            <text x={L - 8} y={top + (per * barH + (per - 1) * 2) / 2 + 4} textAnchor="end" fontSize={12} fill={INK}>
              {r.label.length > 24 ? r.label.slice(0, 23) + "…" : r.label}
            </text>
            {r.values.map((v, vi) => {
              const by = top + vi * (barH + 2);
              const w = x(v.value);
              return (
                <g key={v.name}>
                  {w > 0 && <path d={barPath(L, by, w, barH)} fill={v.color} />}
                  <text x={L + w + 6} y={by + barH / 2 + 4} fontSize={11} fill={INK2}>{v.value}</text>
                </g>
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}

function Kpi({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="usage-kpi">
      <div className="usage-kpi-value">{value}</div>
      <div className="usage-kpi-label">{label}</div>
      {note && <div className="usage-kpi-note">{note}</div>}
    </div>
  );
}

export function UsageCharts({ lines, roster }: { lines: UsageLine[]; roster: RosterPerson[] }) {
  const people = byPerson(lines);
  const jobs = byJob(lines.filter((l) => l.event !== "error"));
  const working = people.filter((p) => p.builders.size > 0);
  const rosterUsers = new Set(roster.map((r) => r.user));
  const workingOnRoster = working.filter((p) => rosterUsers.has(p.user.toLowerCase())).length;
  const reports = lines.filter((l) => l.event === "generated report").length;
  const errors = lines.filter((l) => l.event === "error");
  const times = jobs.map(minutesToReport).filter((m): m is number => m !== undefined).sort((a, b) => a - b);
  const median = times.length ? times[Math.floor((times.length - 1) / 2)] : undefined;

  const personRows: Row[] = working
    .filter((p) => p.jobs.size > 0 || p.reports > 0)
    .map((p) => ({
      label: p.name,
      values: [
        { name: "Jobs opened", value: p.jobs.size, color: BLUE },
        { name: "Reports generated", value: p.reports, color: ORANGE },
      ],
    }))
    .sort((a, b) => b.values[0].value + b.values[1].value - (a.values[0].value + a.values[1].value));

  const reviewRows: Row[] = working
    .filter((p) => p.reviews > 0)
    .sort((a, b) => b.reviews - a.reviews)
    .map((p) => ({ label: p.name, values: [{ name: "Reviews", value: p.reviews, color: BLUE }] }));

  const versions = new Map<string, string[]>();
  for (const p of people) {
    const v = p.version ?? "Not recorded yet";
    versions.set(v, [...(versions.get(v) ?? []), p.name]);
  }
  const versionRows: Row[] = [...versions.entries()]
    .sort((a, b) => (a[0] === "Not recorded yet" ? 1 : b[0] === "Not recorded yet" ? -1 : b[0].localeCompare(a[0])))
    .map(([v, names]) => ({ label: v, values: [{ name: "People", value: names.length, color: BLUE }], note: names.join(", ") }));

  const steps = new Map<string, number>();
  for (const e of errors) steps.set(String(e.step ?? "other"), (steps.get(String(e.step ?? "other")) ?? 0) + 1);
  const errorRows: Row[] = [...steps.entries()].sort((a, b) => b[1] - a[1]).map(([s, n]) => ({ label: s, values: [{ name: "Problems", value: n, color: BLUE }] }));

  return (
    <div className="usage-charts">
      <div className="usage-kpis">
        <Kpi label="People using it" value={roster.length ? `${workingOnRoster} of ${roster.length}` : String(working.length)} note={roster.length ? "on your list" : undefined} />
        <Kpi label="Jobs opened" value={String(jobs.filter((j) => j.opens > 0).length)} />
        <Kpi label="Reports generated" value={String(reports)} />
        <Kpi label="Typical time to a report" value={median === undefined ? "–" : formatMinutes(median)} note={times.length ? `median of ${times.length} jobs` : undefined} />
        <Kpi label="Problems" value={String(errors.length)} />
      </div>

      <h2>Work over time</h2>
      <p className="usage-sub">Jobs opened, sections drafted, reports generated and reviews run, by builder.</p>
      <ActivityChart lines={lines} />

      <h2>Jobs and reports by person</h2>
      <Legend items={[{ label: "Jobs opened", color: BLUE }, { label: "Reports generated", color: ORANGE }]} />
      <BarRows rows={personRows} unitLabel="Jobs opened and reports generated per person" />

      {reviewRows.length > 0 && (
        <>
          <h2>Reviews by person</h2>
          <p className="usage-sub">Reports checked in the ATS Report Reviewer.</p>
          <BarRows rows={reviewRows} unitLabel="Reviews per person" />
        </>
      )}

      <h2>App version in use</h2>
      <p className="usage-sub">Each person&apos;s most recent version. Hover a bar to see who.</p>
      <BarRows rows={versionRows} unitLabel="People per app version" />

      {errorRows.length > 0 && (
        <>
          <h2>Problems by step</h2>
          <BarRows rows={errorRows} unitLabel="Problems per step" />
        </>
      )}
    </div>
  );
}
