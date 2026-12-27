// "Your devices" on /share: every computer signed in to your account, whether it shares right now and, if not,
// exactly why (off, waiting until you're away, a model still being checked, Ollama not running, app too old).
// Refreshes every few seconds, and at once when the app changes a setting (window event "verxl:share-changed").
import React, { useCallback, useEffect, useState } from "react";

type Model = { id: string; ok: boolean; reason: string };
type Device = { id: string; name: string; platform: string; version: string; allow_local?: boolean; code?: boolean; online: boolean; last_seen: number | null;
  share?: { state: string; reason?: string; update?: boolean; models?: Model[] } };

const OS: Record<string, string> = { darwin: "Mac", win32: "Windows", linux: "Linux", android: "Android", "linux-node": "Linux server", "darwin-node": "Mac server", "win32-node": "Windows server" };
const STATE: Record<string, { dot: string; text: string }> = {
  sharing: { dot: "#b8f6dd", text: "Sharing" },
  waiting: { dot: "#e9c98a", text: "Shares once you're away for 3 minutes" },
  paused: { dot: "#e9c98a", text: "Paused" },
  checking: { dot: "#e9c98a", text: "Checking the model files…" },
  blocked: { dot: "#e3a3a3", text: "Not sharing" },
  update: { dot: "#e3a3a3", text: "Needs an update" },
  off: { dot: "rgba(255,255,255,0.3)", text: "Sharing is off" },
  node: { dot: "#b8f6dd", text: "Server node · carries your routes" },
  offline: { dot: "rgba(255,255,255,0.18)", text: "Offline" },
};
const ago = (t: number | null) => {
  if (!t) return "";
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

export const ShareDevices: React.FC<{ token: string | null; latest: string | null }> = ({ token, latest }) => {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const load = useCallback(async () => {
    if (!token) return;
    try {
      const r = await fetch("/api/routing/devices", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
      if (r.ok) setDevices((((await r.json()) as any).devices || []));
    } catch {}
  }, [token]);
  useEffect(() => {
    void load();
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 5000);
    const now = () => { void load(); setTimeout(load, 1500); setTimeout(load, 5000); };
    window.addEventListener("verxl:share-changed", now);
    return () => { clearInterval(t); window.removeEventListener("verxl:share-changed", now); };
  }, [load]);

  if (!token) return null;
  const older = (v: string) => latest && (!v || v.localeCompare(latest, undefined, { numeric: true }) < 0);
  return (
    <section className="mt-6 rounded-lg border border-white/10 bg-[#0a0f14] p-5 sm:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[18px] font-medium text-white">Your devices</h2>
        <span className="text-[12px] text-white/40">Updates every few seconds</span>
      </div>
      {devices === null ? <p className="mt-3 text-[13px] text-white/45">Loading…</p>
        : devices.length === 0 ? <p className="mt-3 text-[13.5px] leading-6 text-white/55">No computer is signed in yet. Install the Verxl app on the computer you want to share, sign in, and it shows up here.</p>
        : (
          <ul className="mt-3 divide-y divide-white/[0.06]">
            {devices.map((d) => {
              const s = d.share?.state || (d.online ? "off" : "offline");
              const look = STATE[s] || STATE.off;
              const needsUpdate = s === "update" || d.share?.update || (d.online && !String(d.platform).endsWith("-node") && older(d.version));
              const nodeStatus = s === "node" ? [
                "Server node · routes",
                d.allow_local ? "self-hosted" : "",
                d.code ? "Code" : "",
              ].filter(Boolean).join(" · ") : look.text;
              return (
                <li key={d.id} className="py-3">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: look.dot }} />
                    <span className="text-[14px] text-white">{d.name}</span>
                    <span className="text-[12.5px] text-white/40">{OS[d.platform] || d.platform}{d.version ? ` · Verxl ${d.version}` : ""}{!d.online && d.last_seen ? ` · seen ${ago(d.last_seen)}` : ""}</span>
                    <span className="ml-auto text-[13px]" style={{ color: s === "sharing" || s === "node" ? "#b8f6dd" : "rgba(255,255,255,0.6)" }}>{nodeStatus}</span>
                  </div>
                  {(d.share?.models || []).length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5 pl-5">
                      {d.share!.models!.map((m) => (
                        <span key={m.id} title={m.reason} className={`rounded-md border px-2 py-0.5 text-[12px] ${m.ok ? "border-[#b8f6dd]/30 text-[#b8f6dd]" : "border-white/10 text-white/50"}`}>{m.id}{!m.ok && m.reason ? ` · ${m.reason}` : ""}</span>
                      ))}
                    </div>
                  )}
                  {d.share?.reason && <p className="mt-1 pl-5 text-[12.5px] leading-5 text-white/55">{d.share.reason}</p>}
                  {needsUpdate && (
                    <p className="mt-1 pl-5 text-[12.5px] leading-5 text-[#e9c98a]">
                      {latest ? `Verxl ${latest} is out. ` : ""}Update once from <a href="/products#downloads" className="underline underline-offset-2">Downloads</a> or with the install command there; newer versions update themselves.
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
    </section>
  );
};
