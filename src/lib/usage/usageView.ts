import type { UsageLine } from "./usageLog";

/**
 * Turns usage lines into what the usage page shows: filtering, per-person and per-job rows, and
 * the numbers behind the charts. Plain functions, no I/O.
 */

export type UsageFilter = { builder: string; part: string; person: string; range: string };

export const RANGES: { value: string; label: string; days?: number }[] = [
  { value: "", label: "All time" },
  { value: "7", label: "Last 7 days", days: 7 },
  { value: "30", label: "Last 30 days", days: 30 },
  { value: "90", label: "Last 90 days", days: 90 },
];

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : "");

export function readFilter(q: { [key: string]: string | string[] | undefined }): UsageFilter {
  const range = one(q.range);
  return {
    builder: one(q.builder),
    part: one(q.part),
    person: one(q.person).toLowerCase(),
    range: RANGES.some((r) => r.value === range) ? range : "",
  };
}

export const partOf = (l: UsageLine) => (typeof l.part === "string" ? l.part : "");
export const userOf = (l: UsageLine) => (l.windowsUser || "unknown").toLowerCase();
export const nameOf = (l: UsageLine) => l.fullName || l.windowsUser || "unknown";

/** Events that are someone actually working, as opposed to opening the app or signing in. */
export const isWork = (l: UsageLine) => !["opened app", "signed in", "signed out", "error"].includes(l.event) && l.builder !== "Report Center";

export function since(range: string, now = Date.now()): string | undefined {
  const days = RANGES.find((r) => r.value === range)?.days;
  return days ? new Date(now - days * 24 * 60 * 60 * 1000).toISOString() : undefined;
}

export function applyFilter(lines: UsageLine[], f: UsageFilter): UsageLine[] {
  const from = since(f.range);
  return lines.filter(
    (l) =>
      (!f.builder || l.builder === f.builder) &&
      (!f.part || partOf(l) === f.part) &&
      (!f.person || userOf(l) === f.person) &&
      (!from || l.time >= from),
  );
}

export type Person = {
  user: string;
  name: string;
  computers: Set<string>;
  builders: Set<string>;
  jobs: Set<string>;
  reports: number;
  drafts: number;
  reviews: number;
  opens: number;
  errors: number;
  version?: string;
  versionAt?: string;
  first: string;
  last: string;
};

export function byPerson(lines: UsageLine[]): Person[] {
  const people = new Map<string, Person>();
  for (const l of lines) {
    const key = userOf(l);
    let p = people.get(key);
    if (!p) {
      p = { user: l.windowsUser || "unknown", name: nameOf(l), computers: new Set(), builders: new Set(), jobs: new Set(), reports: 0, drafts: 0, reviews: 0, opens: 0, errors: 0, first: l.time, last: l.time };
      people.set(key, p);
    }
    if (l.fullName) p.name = l.fullName;
    p.computers.add(l.computer);
    if (isWork(l)) p.builders.add(l.builder);
    if (l.jobNumber && isWork(l)) p.jobs.add(`${l.builder}:${l.jobNumber}`);
    if (l.event === "generated report") p.reports++;
    if (l.event === "drafted section" || l.event === "revised section") p.drafts++;
    if (l.event === "review") p.reviews++;
    if (l.event === "opened app") p.opens++;
    if (l.event === "error") p.errors++;
    if (l.appVersion && (!p.versionAt || l.time > p.versionAt)) {
      p.version = l.appVersion;
      p.versionAt = l.time;
    }
    if (l.time < p.first) p.first = l.time;
    if (l.time > p.last) p.last = l.time;
  }
  return [...people.values()].sort((a, b) => (a.last < b.last ? 1 : -1));
}

export type Job = {
  key: string;
  builder: string;
  jobNumber: string;
  part: string;
  people: Set<string>;
  opens: number;
  drafts: number;
  reports: number;
  errors: number;
  first: string;
  last: string;
  firstOpened?: string;
  firstReport?: string;
};

/** One row per job (builder + job number), for the jobs table. */
export function byJob(lines: UsageLine[]): Job[] {
  const jobs = new Map<string, Job>();
  for (const l of lines) {
    if (!l.jobNumber) continue;
    const key = `${l.builder}:${l.jobNumber}`;
    let j = jobs.get(key);
    if (!j) {
      j = { key, builder: l.builder, jobNumber: l.jobNumber, part: partOf(l), people: new Set(), opens: 0, drafts: 0, reports: 0, errors: 0, first: l.time, last: l.time };
      jobs.set(key, j);
    }
    if (!j.part) j.part = partOf(l);
    j.people.add(nameOf(l));
    if (l.event === "opened job" || l.event === "scanned raw file") {
      j.opens++;
      if (!j.firstOpened || l.time < j.firstOpened) j.firstOpened = l.time;
    }
    if (l.event === "drafted section" || l.event === "revised section") j.drafts++;
    if (l.event === "generated report") {
      j.reports++;
      if (!j.firstReport || l.time < j.firstReport) j.firstReport = l.time;
    }
    if (l.event === "error") j.errors++;
    if (l.time < j.first) j.first = l.time;
    if (l.time > j.last) j.last = l.time;
  }
  return [...jobs.values()].sort((a, b) => (a.last < b.last ? 1 : -1));
}

/** Minutes from first opening a job to its first report, when both happened. */
export function minutesToReport(j: Job): number | undefined {
  if (!j.firstOpened || !j.firstReport || j.firstReport < j.firstOpened) return undefined;
  return Math.round((Date.parse(j.firstReport) - Date.parse(j.firstOpened)) / 60000);
}

export function formatMinutes(m: number | undefined): string {
  if (m === undefined) return "";
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ${m % 60} min` : `${Math.round(h / 24)} days`;
}

/** Work events per day or week, split by builder, for the activity chart. */
export function activityOverTime(lines: UsageLine[], builders: string[]): { buckets: { label: string; start: string; counts: Record<string, number> }[]; unit: "day" | "week" } {
  const work = lines.filter(isWork);
  if (!work.length) return { buckets: [], unit: "day" };
  const times = work.map((l) => Date.parse(l.time));
  const min = Math.min(...times);
  const max = Math.max(...times, Date.now());
  const DAY = 24 * 60 * 60 * 1000;
  const unit = (max - min) / DAY > 45 ? "week" : "day";
  const startOf = (t: number) => {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    if (unit === "week") d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // Monday
    return d.getTime();
  };
  const step = unit === "week" ? 7 * DAY : DAY;
  const buckets: { label: string; start: string; counts: Record<string, number> }[] = [];
  const index = new Map<number, number>();
  for (let t = startOf(min); t <= startOf(max); t = startOf(t + step + 2 * 60 * 60 * 1000)) {
    index.set(t, buckets.length);
    const d = new Date(t);
    buckets.push({ label: d.toLocaleDateString("en-US", { month: "short", day: "numeric" }), start: d.toISOString(), counts: Object.fromEntries(builders.map((b) => [b, 0])) });
  }
  for (const l of work) {
    const i = index.get(startOf(Date.parse(l.time)));
    if (i !== undefined && l.builder in buckets[i].counts) buckets[i].counts[l.builder]++;
  }
  return { buckets, unit };
}

/** A CSV cell, quoted when it needs to be. */
export const csvCell = (v: unknown) => {
  const s = v === undefined || v === null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
