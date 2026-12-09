"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Covers the whole page with a "restart to update" message once a required update is out (see
 * lib/update/requiredVersion.ts). Checks when the page opens, every few minutes, and whenever the
 * window comes back into focus. Styled inline so it looks the same in every builder.
 */
const CHECK_EVERY_MS = 5 * 60 * 1000;

export function UpdateGate() {
  const [required, setRequired] = useState(false);

  // Once per browser session: note in the usage log that the app was opened (see api/usage/opened).
  useEffect(() => {
    try {
      if (location.pathname.startsWith("/usage") || sessionStorage.getItem("apg-opened")) return;
      sessionStorage.setItem("apg-opened", "1");
      void fetch("/api/usage/opened", { method: "POST", body: JSON.stringify({ page: location.pathname }), keepalive: true }).catch(() => {});
    } catch {}
  }, []);

  useEffect(() => {
    let stopped = false;
    const check = async () => {
      try {
        const res = await fetch("/api/update-status", { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { updateRequired?: boolean };
        if (!stopped && data.updateRequired) setRequired(true);
      } catch {}
    };
    void check();
    const timer = setInterval(check, CHECK_EVERY_MS);
    window.addEventListener("focus", check);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, []);

  // Everything else on the page stops responding (mouse and keyboard) while the message is up.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!required) return;
    const lock = () => {
      for (const el of Array.from(document.body.children)) {
        if (el !== box.current && el instanceof HTMLElement) el.inert = true;
      }
      (document.activeElement as HTMLElement | null)?.blur?.();
    };
    lock();
    // Pages that add things to the body later (dialogs, menus) get locked too.
    const watcher = new MutationObserver(lock);
    watcher.observe(document.body, { childList: true });
    return () => watcher.disconnect();
  }, [required]);

  if (!required) return null;
  return (
    <div
      ref={box}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="apg-update-title"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 2147483647,
        background: "rgba(10, 30, 70, 0.82)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "1.5rem",
        fontFamily: "var(--font-geist-sans), system-ui, sans-serif",
      }}
    >
      <div style={{ background: "#fff", color: "#0f1e3d", borderRadius: 12, padding: "2rem 2.25rem", maxWidth: 460, boxShadow: "0 20px 60px rgba(0,0,0,0.35)" }}>
        <h2 id="apg-update-title" style={{ margin: "0 0 0.75rem", fontSize: "1.35rem" }}>
          An update is required
        </h2>
        <p style={{ margin: "0 0 0.75rem", lineHeight: 1.5 }}>
          Close the Report Center (the black server window and this browser tab), then open it again from the desktop icon.
          It will install the update and start back up.
        </p>
        <p style={{ margin: 0, lineHeight: 1.5, color: "#4a5a78", fontSize: "0.92rem" }}>
          If this message is still here after reopening, contact Adam.
        </p>
      </div>
    </div>
  );
}
