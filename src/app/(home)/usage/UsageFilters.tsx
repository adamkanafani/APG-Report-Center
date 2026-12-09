"use client";

import { usePathname, useRouter } from "next/navigation";

/** Builder and part dropdowns for /usage. Choosing one reloads the page with ?builder=&part=. */
export function UsageFilters({ builders, parts, builder, part }: { builders: string[]; parts: string[]; builder: string; part: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const go = (next: { builder: string; part: string }) => {
    const q = new URLSearchParams();
    if (next.builder) q.set("builder", next.builder);
    if (next.part) q.set("part", next.part);
    router.replace(q.size ? `${pathname}?${q}` : pathname, { scroll: false });
  };
  return (
    <div className="usage-filters">
      <label>
        Builder
        <select value={builder} onChange={(e) => go({ builder: e.target.value, part: "" })}>
          <option value="">All builders</option>
          {builders.map((b) => (
            <option key={b} value={b}>{b}</option>
          ))}
        </select>
      </label>
      <label>
        Part
        <select value={part} onChange={(e) => go({ builder, part: e.target.value })} disabled={parts.length === 0}>
          <option value="">All parts</option>
          {parts.map((p) => (
            <option key={p} value={p}>{p}</option>
          ))}
        </select>
      </label>
      {(builder || part) && (
        <button type="button" onClick={() => go({ builder: "", part: "" })}>Clear</button>
      )}
    </div>
  );
}
