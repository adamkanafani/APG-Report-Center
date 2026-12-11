import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { HomeShell } from "../HomeShell";
import { readAllUsage, USAGE_HOME, type UsageLine } from "@/lib/usage/usageLog";
import { loadRoster } from "@/lib/usage/roster";
import { applyFilter, byJob, byPerson, formatMinutes, isWork, minutesToReport, nameOf, partOf, RANGES, readFilter, userOf } from "@/lib/usage/usageView";
import { UsageFilters } from "./UsageFilters";
import { UsageCharts } from "./UsageCharts";
import { RosterSettingsForm } from "./RosterSettingsForm";

// Who is using which builder: read from the private usage repo on GitHub (plus this PC's own
// queue) every time it's opened.
// Not linked from the home screen; open /usage directly. Only works on the owner's PC.

const fmt = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const sorted = (values: Iterable<string>) => [...new Set(values)].filter(Boolean).sort((a, b) => a.localeCompare(b));
const LATEST_ROWS = 300;

const describe = (event: string, l: UsageLine) => (event === "error" ? `problem${l.step ? ` (${String(l.step)})` : ""}` : event);

export default async function UsagePage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  await connection();
  const { lines: all, reachable, allowed } = await readAllUsage();
  // Only the PC holding the usage log's private key can open this page; everyone else gets a 404.
  if (!allowed) notFound();
  const q = await searchParams;
  const filter = readFilter(q);
  const tab = q.tab === "charts" ? "charts" : "activity";
  const showAll = q.rows === "all";
  const roster = await loadRoster();

  // Dropdown choices come from everything recorded; the part list follows the chosen builder.
  const builders = sorted(all.filter((l) => l.builder !== "Report Center").map((l) => l.builder));
  const parts = sorted(all.filter((l) => !filter.builder || l.builder === filter.builder).map(partOf));
  const peopleOptions = new Map<string, string>();
  for (const l of all) peopleOptions.set(userOf(l), nameOf(l));
  const lines = applyFilter(all, filter);
  const people = byPerson(lines);
  const jobs = byJob(lines.filter((l) => l.event !== "error"));
  const problems = lines.filter((l) => l.event === "error");

  // Roster people with no work in the chosen range (the builder/part/person filters don't apply here).
  const rangeOnly = applyFilter(all, { builder: "", part: "", person: "", range: filter.range });
  const workedInRange = new Set(rangeOnly.filter(isWork).map(userOf));
  const latest = (rows: typeof all, keep: (l: (typeof all)[number]) => boolean) => {
    const m = new Map<string, string>();
    for (const l of rows) if (keep(l) && l.time > (m.get(userOf(l)) ?? "")) m.set(userOf(l), l.time);
    return m;
  };
  const everWorked = latest(all, isWork);
  const openedApp = latest(rangeOnly, (l) => l.event === "opened app");
  const notUsing = roster.people.filter((p) => !workedInRange.has(p.user));

  const href = (changes: Record<string, string>) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (typeof v === "string" && v) p.set(k, v);
    for (const [k, v] of Object.entries(changes)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    return p.size ? `/usage?${p}` : "/usage";
  };
  const exportQuery = new URLSearchParams(Object.entries(filter).filter(([, v]) => v) as [string, string][]);

  return (
    <HomeShell subtitle="Who's using the report builders" back={{ href: "/", label: "Report Center" }} wide>
      <div className="usage">
        {!reachable && (
          <p className="usage-note">Couldn&apos;t reach {USAGE_HOME}, so only this computer&apos;s own entries are shown.</p>
        )}
        <nav className="usage-tabs" aria-label="Usage views">
          <Link href={href({ tab: "" })} aria-current={tab === "activity" ? "page" : undefined}>Activity</Link>
          <Link href={href({ tab: "charts" })} aria-current={tab === "charts" ? "page" : undefined}>Charts</Link>
        </nav>
        {all.length > 0 && (
          <Suspense>
            <UsageFilters
              exportHref={`/api/usage/export${exportQuery.size ? `?${exportQuery}` : ""}`}
              fields={[
                { name: "range", label: "When", allLabel: "All time", options: RANGES.filter((r) => r.value).map((r) => ({ value: r.value, label: r.label })) },
                { name: "builder", label: "Builder", allLabel: "All builders", options: builders.map((b) => ({ value: b, label: b })) },
                { name: "part", label: "Part", allLabel: "All parts", options: parts.map((p) => ({ value: p, label: p })) },
                {
                  name: "person",
                  label: "Person",
                  allLabel: "Everyone",
                  options: [...peopleOptions.entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([value, label]) => ({ value, label })),
                },
              ]}
            />
          </Suspense>
        )}

        {all.length === 0 ? (
          <p>Nothing recorded yet. Entries show up here once someone opens the app.</p>
        ) : tab === "charts" ? (
          <UsageCharts lines={lines} roster={roster.people} />
        ) : (
          <>
            <h2>Not using it yet</h2>
            {!roster.reachable ? (
              <p className="usage-sub">Couldn&apos;t reach the company directory to see who should be on this list.</p>
            ) : roster.people.length === 0 ? (
              <p className="usage-sub">No one is on the list yet. Add a department or a person below.</p>
            ) : notUsing.length === 0 ? (
              <p className="usage-sub">Everyone on the list has used a builder {filter.range ? "in this range" : "so far"}.</p>
            ) : (
              <div className="usage-tablewrap"><table>
                <thead>
                  <tr>
                    <th>Who</th>
                    <th>Department</th>
                    <th>Opened the app</th>
                    <th>Last used a builder</th>
                  </tr>
                </thead>
                <tbody>
                  {notUsing.map((p) => (
                    <tr key={p.user}>
                      <td title={p.user}>{p.name}</td>
                      <td>{p.department}</td>
                      <td>{openedApp.has(p.user) ? fmt(openedApp.get(p.user)!) : "No"}</td>
                      <td>{everWorked.has(p.user) ? fmt(everWorked.get(p.user)!) : "Never"}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
            <p className="usage-sub">
              {roster.people.length} people on the list ({[...roster.settings.departments, ...roster.settings.people].join(", ") || "none"}).
            </p>
            <RosterSettingsForm departments={roster.settings.departments} people={roster.settings.people} exclude={roster.settings.exclude} />

            {lines.length === 0 ? (
              <p>Nothing matches these filters.</p>
            ) : (
              <>
                <h2>By person</h2>
                <div className="usage-tablewrap"><table>
                  <thead>
                    <tr>
                      <th>Who</th>
                      <th>App version</th>
                      <th>Builders used</th>
                      <th>Times opened</th>
                      <th>Jobs</th>
                      <th>Sections drafted</th>
                      <th>Reports</th>
                      <th>Reviews</th>
                      <th>Problems</th>
                      <th>First used</th>
                      <th>Last used</th>
                    </tr>
                  </thead>
                  <tbody>
                    {people.map((p) => (
                      <tr key={p.user}>
                        <td title={`${p.user} on ${[...p.computers].join(", ")}`}>{p.name}</td>
                        <td>{p.version ?? <span className="usage-dim" title="Recorded once they restart on the new version">–</span>}</td>
                        <td>{[...p.builders].join(", ")}</td>
                        <td>{p.opens}</td>
                        <td>{p.jobs.size}</td>
                        <td>{p.drafts}</td>
                        <td>{p.reports}</td>
                        <td>{p.reviews}</td>
                        <td>{p.errors}</td>
                        <td>{fmt(p.first)}</td>
                        <td>{fmt(p.last)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>

                {jobs.length > 0 && (
                  <>
                    <h2>By job</h2>
                    <div className="usage-tablewrap"><table>
                      <thead>
                        <tr>
                          <th>Job</th>
                          <th>Builder</th>
                          <th>Part</th>
                          <th>Who</th>
                          <th>Times opened</th>
                          <th>Sections drafted</th>
                          <th>Reports</th>
                          <th>Opened to first report</th>
                          <th>Last activity</th>
                        </tr>
                      </thead>
                      <tbody>
                        {jobs.map((j) => (
                          <tr key={j.key}>
                            <td>{j.jobNumber}</td>
                            <td>{j.builder}</td>
                            <td>{j.part}</td>
                            <td>{[...j.people].join(", ")}</td>
                            <td>{j.opens}</td>
                            <td>{j.drafts}</td>
                            <td>{j.reports}</td>
                            <td>{formatMinutes(minutesToReport(j)) || <span className="usage-dim">no report yet</span>}</td>
                            <td>{fmt(j.last)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table></div>
                  </>
                )}

                {problems.length > 0 && (
                  <>
                    <h2>Problems</h2>
                    <div className="usage-tablewrap"><table>
                      <thead>
                        <tr>
                          <th>When</th>
                          <th>Who</th>
                          <th>Builder</th>
                          <th>Step</th>
                          <th>Job</th>
                          <th>What went wrong</th>
                        </tr>
                      </thead>
                      <tbody>
                        {problems.slice(0, LATEST_ROWS).map((l, i) => (
                          <tr key={i}>
                            <td>{fmt(l.time)}</td>
                            <td title={l.windowsUser}>{nameOf(l)}</td>
                            <td>{l.builder}</td>
                            <td>{String(l.step ?? "")}</td>
                            <td>{l.jobNumber ?? ""}</td>
                            <td>{String(l.message ?? "")}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table></div>
                  </>
                )}

                <h2>Latest activity</h2>
                <div className="usage-tablewrap"><table>
                  <thead>
                    <tr>
                      <th>When</th>
                      <th>Who</th>
                      <th>Builder</th>
                      <th>What</th>
                      <th>Job</th>
                      <th>Part / file</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(showAll ? lines : lines.slice(0, LATEST_ROWS)).map((l, i) => (
                      <tr key={i}>
                        <td>{fmt(l.time)}</td>
                        <td title={l.windowsUser}>{nameOf(l)}</td>
                        <td>{l.builder}</td>
                        <td>{describe(l.event, l)}</td>
                        <td>{l.jobNumber ?? ""}</td>
                        <td>{String(l.part ?? l.file ?? "")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
                {!showAll && lines.length > LATEST_ROWS && (
                  <p className="usage-sub">
                    Showing the latest {LATEST_ROWS} of {lines.length}. <Link href={href({ rows: "all" })}>Show all</Link>
                  </p>
                )}
              </>
            )}
          </>
        )}
        <p className="usage-note">
          {lines.length === all.length ? `${all.length} entries` : `${lines.length} of ${all.length} entries`} from {USAGE_HOME}. Each
          person&apos;s app uploads its own encrypted file there; nothing from the reports themselves is recorded.
        </p>
      </div>
    </HomeShell>
  );
}
