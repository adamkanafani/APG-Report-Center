import { execFile } from "child_process";

/**
 * People's full names (e.g. "Jonathan Slater") from the company directory, for the usage log.
 * Every lookup is best effort: on any failure the Windows user name is used instead.
 */

function run(file: string, args: string[], timeout = 10_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });
}

let mine: Promise<string | undefined> | undefined;

/** This PC's signed-in user's full name ("CN=Adam Kanafani,OU=..." from whoami /fqdn). Looked up once. */
export function myFullName(): Promise<string | undefined> {
  mine ??= run("whoami", ["/fqdn"])
    .then((out) => {
      const m = out.trim().match(/^CN=((?:\\.|[^,])+)/);
      return m ? m[1].replace(/\\(.)/g, "$1").trim() || undefined : undefined;
    })
    .catch(() => undefined);
  return mine;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const known = new Map<string, { name: string | undefined; at: number }>();

/**
 * Full names for Windows user names ("jslater" -> "Jonathan Slater"), asked of the directory in
 * one PowerShell call and remembered for a day. Users it can't find are left out of the result.
 */
export async function fullNamesFor(users: string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(users.map((u) => u.toLowerCase()))].filter((u) => /^[a-z0-9._-]+$/.test(u));
  const todo = wanted.filter((u) => !known.has(u) || Date.now() - known.get(u)!.at > DAY_MS);
  if (todo.length && process.platform === "win32") {
    const script =
      `$o=@{};foreach($u in @(${todo.map((u) => `'${u}'`).join(",")})){` +
      `try{$r=([adsisearcher]"(samaccountname=$u)").FindOne();if($r){$o[$u]=[string]$r.Properties.displayname[0]}}catch{}};` +
      `$o|ConvertTo-Json -Compress`;
    try {
      const out = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], 20_000);
      const found = (out.trim() ? JSON.parse(out) : {}) as Record<string, string>;
      for (const u of todo) known.set(u, { name: found[u]?.trim() || undefined, at: Date.now() });
    } catch (err) {
      // Directory not reachable (off the network): try again on the next page load.
      console.error("/usage: couldn't look up full names:", err);
    }
  }
  const names = new Map<string, string>();
  for (const u of wanted) {
    const name = known.get(u)?.name;
    if (name) names.set(u, name);
  }
  return names;
}
