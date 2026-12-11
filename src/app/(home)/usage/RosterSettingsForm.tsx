"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/** Who the usage page expects to see: directory departments plus individual Windows user names. */
export function RosterSettingsForm({ departments, people, exclude }: { departments: string[]; people: string[]; exclude: string[] }) {
  const router = useRouter();
  const [deps, setDeps] = useState(departments.join("\n"));
  const [users, setUsers] = useState(people.join("\n"));
  const [leaveOut, setLeaveOut] = useState(exclude.join("\n"));
  const [state, setState] = useState<"" | "saving" | "saved" | "failed">("");
  const lines = (s: string) => s.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean);
  const save = async () => {
    setState("saving");
    try {
      const res = await fetch("/api/usage/roster", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ departments: lines(deps), people: lines(users), exclude: lines(leaveOut) }),
      });
      if (!res.ok) throw new Error();
      setState("saved");
      router.refresh();
    } catch {
      setState("failed");
    }
  };
  return (
    <details className="usage-roster-settings">
      <summary>Change who&apos;s on this list</summary>
      <div className="usage-roster-fields">
        <label>
          Company directory departments (one per line)
          <textarea rows={3} value={deps} onChange={(e) => setDeps(e.target.value)} placeholder="Turbine Tech Rep" />
        </label>
        <label>
          Also include these Windows user names (one per line)
          <textarea rows={3} value={users} onChange={(e) => setUsers(e.target.value)} placeholder="jslater" />
        </label>
        <label>
          Leave out these Windows user names (one per line)
          <textarea rows={3} value={leaveOut} onChange={(e) => setLeaveOut(e.target.value)} placeholder="jslater" />
        </label>
      </div>
      <button type="button" onClick={save} disabled={state === "saving"}>
        {state === "saving" ? "Saving…" : "Save"}
      </button>
      {state === "saved" && <span className="usage-roster-msg">Saved.</span>}
      {state === "failed" && <span className="usage-roster-msg">Couldn&apos;t save. Try again.</span>}
    </details>
  );
}
