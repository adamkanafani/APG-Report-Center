"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

type Field = { name: string; label: string; allLabel: string; options: { value: string; label: string }[] };

/** The dropdowns above both usage tabs. Choosing one reloads the page with the new filter in the address. */
export function UsageFilters({ fields, exportHref }: { fields: Field[]; exportHref: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const names = fields.map((f) => f.name);
  const set = (changes: Record<string, string>) => {
    const q = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(changes)) {
      if (v) q.set(k, v);
      else q.delete(k);
    }
    router.replace(q.size ? `${pathname}?${q}` : pathname, { scroll: false });
  };
  const anySet = names.some((n) => params.get(n));
  return (
    <div className="usage-filters">
      {fields.map((f) => (
        <label key={f.name}>
          {f.label}
          <select
            value={params.get(f.name) ?? ""}
            disabled={f.options.length === 0}
            // A new builder can make the chosen part meaningless, so it resets the part.
            onChange={(e) => set(f.name === "builder" ? { builder: e.target.value, part: "" } : { [f.name]: e.target.value })}
          >
            <option value="">{f.allLabel}</option>
            {f.options.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </label>
      ))}
      {anySet && (
        <button type="button" onClick={() => set(Object.fromEntries(names.map((n) => [n, ""])))}>Clear</button>
      )}
      <a className="usage-export" href={exportHref}>Download spreadsheet</a>
    </div>
  );
}
