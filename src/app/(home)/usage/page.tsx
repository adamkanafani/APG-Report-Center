import { connection } from "next/server";
import { notFound } from "next/navigation";
import { HomeShell } from "../HomeShell";
import { readAllUsage, USAGE_HOME, type UsageLine } from "@/lib/usage/usageLog";
import { UsageFilters } from "./UsageFilters";

// Who is using which builder: read from the private usage repo on GitHub (plus this PC's own
// queue) every time it's opened.
// Not linked from the home screen; open /usage directly. Only works on the owner's PC.

const fmt = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

type Person = { user: string; name: string; computers: Set<string>; builders: Set<string>; jobs: Set<string>; reports: number; drafts: number; reviews: number; first: string; last: string };

function byPerson(lines: UsageLine[]): Person[] {
  const people = new Map<string, Person>();
  for (const l of lines) {
    const key = (l.windowsUser || "unknown").toLowerCase();
    let p = people.get(key);
    if (!p) {
      p = { user: l.windowsUser || "unknown", name: l.fullName || l.windowsUser || "unknown", computers: new Set(), builders: new Set(), jobs: new Set(), reports: 0, drafts: 0, reviews: 0, first: l.time, last: l.time };
      people.set(key, p);
    }
    if (l.fullName) p.name = l.fullName;
    p.computers.add(l.computer);
    p.builders.add(l.builder);
    if (l.jobNumber) p.jobs.add(`${l.builder}:${l.jobNumber}`);
    if (l.event === "generated report") p.reports++;
    if (l.event === "drafted section" || l.event === "revised section") p.drafts++;
    if (l.event === "review") p.reviews++;
    if (l.time < p.first) p.first = l.time;
    if (l.time > p.last) p.last = l.time;
  }
  return [...people.values()].sort((a, b) => (a.last < b.last ? 1 : -1));
}

const partOf = (l: UsageLine) => (typeof l.part === "string" ? l.part : "");
const sorted = (values: Iterable<string>) => [...new Set(values)].filter(Boolean).sort((a, b) => a.localeCompare(b));

export default async function UsagePage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  await connection();
  const { lines: all, reachable, allowed } = await readAllUsage();
  // Only the PC holding the usage log's private key can open this page; everyone else gets a 404.
  if (!allowed) notFound();
  const q = await searchParams;
  const builder = typeof q.builder === "string" ? q.builder : "";
  const part = typeof q.part === "string" ? q.part : "";
  const builders = sorted(all.map((l) => l.builder));
  // The part list follows the chosen builder.
  const parts = sorted(all.filter((l) => !builder || l.builder === builder).map(partOf));
  const lines = all.filter((l) => (!builder || l.builder === builder) && (!part || partOf(l) === part));
  const people = byPerson(lines);
  return (
    <HomeShell subtitle="Who's using the report builders" back={{ href: "/", label: "Report Center" }} wide>
      <div className="usage">
        {!reachable && (
          <p className="usage-note">Couldn&apos;t reach {USAGE_HOME}, so only this computer&apos;s own entries are shown.</p>
        )}
        {all.length > 0 && <UsageFilters builders={builders} parts={parts} builder={builder} part={part} />}
        {all.length > 0 && lines.length === 0 ? (
          <p>Nothing matches these filters.</p>
        ) : lines.length === 0 ? (
          <p>Nothing recorded yet. Entries show up here once someone opens a job in a builder.</p>
        ) : (
          <>
            <h2>By person</h2>
            <div className="usage-tablewrap"><table>
              <thead>
                <tr>
                  <th>Who</th>
                  <th>Builders used</th>
                  <th>Jobs worked on</th>
                  <th>Sections drafted</th>
                  <th>Reports generated</th>
                  <th>Reviews</th>
                  <th>First used</th>
                  <th>Last used</th>
                </tr>
              </thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.user}>
                    <td title={`${p.user} on ${[...p.computers].join(", ")}`}>{p.name}</td>
                    <td>{[...p.builders].join(", ")}</td>
                    <td>{p.jobs.size}</td>
                    <td>{p.drafts}</td>
                    <td>{p.reports}</td>
                    <td>{p.reviews}</td>
                    <td>{fmt(p.first)}</td>
                    <td>{fmt(p.last)}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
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
                {lines.slice(0, 300).map((l, i) => (
                  <tr key={i}>
                    <td>{fmt(l.time)}</td>
                    <td title={l.windowsUser}>{l.fullName || l.windowsUser}</td>
                    <td>{l.builder}</td>
                    <td>{l.event}</td>
                    <td>{l.jobNumber ?? ""}</td>
                    <td>{String(l.part ?? l.file ?? "")}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
            <p className="usage-note">
              {lines.length === all.length ? `${all.length} entries` : `${lines.length} of ${all.length} entries`} from {USAGE_HOME}. Each person&apos;s app uploads its own encrypted file there; nothing
              from the reports themselves is recorded.
            </p>
          </>
        )}
      </div>
    </HomeShell>
  );
}
