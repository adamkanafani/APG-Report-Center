import { connection } from "next/server";
import { notFound } from "next/navigation";
import { HomeShell } from "../HomeShell";
import { readAllUsage, SHARED_USAGE_DIR, type UsageLine } from "@/lib/usage/usageLog";

// Who is using which builder: read from this PC's usage queue (and the shared usage folder, once
// one is set) every time it's opened.
// Not linked from the home screen; open /usage directly. Only works on the owner's PC.

const fmt = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

type Person = { user: string; computers: Set<string>; builders: Set<string>; jobs: Set<string>; reports: number; drafts: number; reviews: number; first: string; last: string };

function byPerson(lines: UsageLine[]): Person[] {
  const people = new Map<string, Person>();
  for (const l of lines) {
    const key = (l.windowsUser || "unknown").toLowerCase();
    let p = people.get(key);
    if (!p) {
      p = { user: l.windowsUser || "unknown", computers: new Set(), builders: new Set(), jobs: new Set(), reports: 0, drafts: 0, reviews: 0, first: l.time, last: l.time };
      people.set(key, p);
    }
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

export default async function UsagePage() {
  await connection();
  const { lines, reachable, allowed } = await readAllUsage();
  // Only the PC holding the usage log's private key can open this page; everyone else gets a 404.
  if (!allowed) notFound();
  const people = byPerson(lines);
  return (
    <HomeShell subtitle="Who's using the report builders" back={{ href: "/", label: "Report Center" }} wide>
      <div className="usage">
        {!reachable ? (
          <p>Can&apos;t reach the usage folder ({SHARED_USAGE_DIR}).</p>
        ) : lines.length === 0 ? (
          <p>
            Nothing recorded yet{SHARED_USAGE_DIR ? "" : " on this computer"}.
            {SHARED_USAGE_DIR ? "" : " There's no shared usage folder yet, so each person's entries stay on their own PC for now."}
          </p>
        ) : (
          <>
            <h2>By person</h2>
            <div className="usage-tablewrap"><table>
              <thead>
                <tr>
                  <th>Windows user</th>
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
                    <td title={[...p.computers].join(", ")}>{p.user}</td>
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
                    <td>{l.windowsUser}</td>
                    <td>{l.builder}</td>
                    <td>{l.event}</td>
                    <td>{l.jobNumber ?? ""}</td>
                    <td>{String(l.part ?? l.file ?? "")}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
            <p className="usage-note">
              {SHARED_USAGE_DIR
                ? `${lines.length} entries from ${SHARED_USAGE_DIR} and this computer. Each person's app writes its own file there;`
                : `${lines.length} entries from this computer only. There's no shared usage folder yet, so other people's entries stay on their own PCs for now;`}{" "}
              nothing from the reports themselves is recorded.
            </p>
          </>
        )}
      </div>
    </HomeShell>
  );
}
