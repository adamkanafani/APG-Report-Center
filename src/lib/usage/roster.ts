import { execFile } from "child_process";
import { promises as fs } from "fs";
import path from "path";
import { LOCAL_DIR } from "./usageLog";

/**
 * Who *should* be using the app, so the usage page can show who hasn't started yet: everyone in
 * the chosen company-directory departments, plus anyone named on their own. Kept only on the
 * owner's PC (%LOCALAPPDATA%\APGReportCenter\usage-roster.json), never in the repo.
 */
export type RosterSettings = { departments: string[]; people: string[]; exclude: string[] };
export type RosterPerson = { user: string; name: string; department: string };

const SETTINGS_FILE = path.join(LOCAL_DIR, "usage-roster.json");
const DEFAULTS: RosterSettings = { departments: ["Turbine Tech Rep"], people: ["hroy", "bfuller"], exclude: [] };

const cleanDepartment = (d: string) => d.trim().replace(/\s+/g, " ");
const okDepartment = (d: string) => /^[A-Za-z0-9 &.,\-/]{1,80}$/.test(d);
const okUser = (u: string) => /^[a-z0-9._-]{1,64}$/.test(u);

export function normalizeSettings(raw: Partial<RosterSettings> | undefined): RosterSettings {
  const departments = [...new Set((raw?.departments ?? []).map((d) => cleanDepartment(String(d))).filter(okDepartment))];
  const users = (list: unknown[] | undefined) => [...new Set((list ?? []).map((u) => String(u).trim().toLowerCase()).filter(okUser))];
  return { departments, people: users(raw?.people), exclude: users(raw?.exclude) };
}

export async function loadRosterSettings(): Promise<RosterSettings> {
  try {
    return normalizeSettings(JSON.parse(await fs.readFile(SETTINGS_FILE, "utf8")));
  } catch {
    return DEFAULTS;
  }
}

export async function saveRosterSettings(settings: RosterSettings): Promise<void> {
  await fs.mkdir(LOCAL_DIR, { recursive: true });
  await fs.writeFile(SETTINGS_FILE, JSON.stringify(normalizeSettings(settings), null, 2));
  cached = undefined;
}

let cached: { key: string; at: number; people: RosterPerson[] } | undefined;
const HOUR_MS = 60 * 60 * 1000;

/** The roster, from the company directory (cached for an hour). Empty if the directory can't be reached. */
export async function loadRoster(): Promise<{ settings: RosterSettings; people: RosterPerson[]; reachable: boolean }> {
  const settings = await loadRosterSettings();
  const key = JSON.stringify(settings);
  if (cached && cached.key === key && Date.now() - cached.at < HOUR_MS) return { settings, people: cached.people, reachable: true };
  if (process.platform !== "win32" || (!settings.departments.length && !settings.people.length)) {
    return { settings, people: [], reachable: true };
  }
  const q = (v: string) => `'${v.replace(/'/g, "''")}'`;
  const script =
    // Departments list only enabled accounts; anyone named on their own is always included.
    `$o=@();$f=@();` +
    `foreach($d in @(${settings.departments.map(q).join(",") || "@()"})){$f+=,@("(&(objectCategory=person)(department=$d))",$true)};` +
    `foreach($u in @(${settings.people.map(q).join(",") || "@()"})){$f+=,@("(samaccountname=$u)",$false)};` +
    `foreach($x in $f){$s=[adsisearcher]$x[0];[void]$s.PropertiesToLoad.AddRange(@('displayname','samaccountname','department','useraccountcontrol'));` +
    `foreach($r in $s.FindAll()){$p=$r.Properties;if($x[1] -and ([int]$p.useraccountcontrol[0] -band 2)){continue};` +
    `$o+=[pscustomobject]@{user=[string]$p.samaccountname;name=[string]$p.displayname;department=[string]$p.department}}};` +
    `ConvertTo-Json -InputObject @($o) -Compress`;
  try {
    const out = await new Promise<string>((resolve, reject) =>
      execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 30_000, windowsHide: true }, (err, stdout) =>
        err ? reject(err) : resolve(String(stdout)),
      ),
    );
    const found = JSON.parse(out.trim() || "[]") as RosterPerson[];
    const people = new Map<string, RosterPerson>();
    const leaveOut = new Set(settings.exclude);
    for (const p of found) {
      if (!p.user || leaveOut.has(p.user.toLowerCase())) continue;
      people.set(p.user.toLowerCase(), { user: p.user.toLowerCase(), name: p.name || p.user, department: p.department || "" });
    }
    const list = [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
    cached = { key, at: Date.now(), people: list };
    return { settings, people: list, reachable: true };
  } catch (err) {
    console.error("/usage: couldn't read the roster from the company directory:", err);
    return { settings, people: [], reachable: false };
  }
}
