// "Where your calls run": your own Verxl apps carry your routes' provider calls (your ChatGPT plan, your API keys),
// from your own connection. Keep one device, or set your own order. Lives at the top of Routes.
import React, { useCallback, useEffect, useRef, useState } from "react";
import { ago, machineTint, platformLabel } from "../lib/machines";

type Device = { id: string; name: string; platform: string; node: boolean; allow_local?: boolean; online: boolean; last_seen: number | null; last_ok: number | null; served: number };
type Settings = { own_hardware: boolean; mode: "sticky" | "order"; order: string[]; cloud_fallback: boolean };
type View = { settings: Settings; sticky: string | null; devices: Device[]; unavailable?: boolean };

const Toggle: React.FC<{ on: boolean; onChange: (v: boolean) => void; label: string }> = ({ on, onChange, label }) => (
  <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}
    className={`relative h-[18px] w-8 shrink-0 rounded-full transition ${on ? "bg-[#B8F6DD]" : "bg-white/15"}`}>
    <span className={`absolute top-[2px] h-[14px] w-[14px] rounded-full bg-[#070A0F] transition-all ${on ? "left-[16px]" : "left-[2px]"}`} />
  </button>
);

export const Devices: React.FC<{ token: string }> = ({ token }) => {
  const [v, setV] = useState<View | null>(null);
  const [err, setErr] = useState("");
  const [thisDevice, setThisDevice] = useState<{ name: string; node: boolean; localModels: boolean } | null>(null);
  useEffect(() => {
    const n = typeof window !== "undefined" ? (window as any).verxlNative?.node : null;
    if (!n?.info) return;
    n.info().then((i: any) => { if (i) setThisDevice({ name: i.name || "This computer", node: i.node !== false, localModels: Boolean(i.localModels) }); }).catch(() => {});
  }, []);
  const toggleLocalHere = async (on: boolean) => {
    const a = typeof window !== "undefined" ? (window as any).verxlNative?.agent : null;
    if (!a?.settings) return;
    setThisDevice((cur) => (cur ? { ...cur, localModels: on } : cur));
    try { await a.settings({ localModels: on }); setTimeout(() => call().catch(() => {}), 500); } catch (e: any) { setErr(e.message); }
  };
  const reqSeq = useRef(0);
  const call = useCallback(async (init?: RequestInit, q = "") => {
    const seq = ++reqSeq.current;
    const r = await fetch(`/api/routing/devices${q}`, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` } });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    if (seq === reqSeq.current) { setV(j); setErr(""); }
  }, [token]);
  useEffect(() => {
    call().catch((e) => setErr(e.message));
    const t = setInterval(() => { if (document.visibilityState === "visible") call().catch(() => {}); }, 20000);
    return () => clearInterval(t);
  }, [call]);
  const save = (patch: Partial<Settings>) => {
    if (!v) return;
    setV({ ...v, settings: { ...v.settings, ...patch } }); // feels instant; the server answer replaces it
    call({ method: "PUT", body: JSON.stringify(patch) }).catch((e) => setErr(e.message));
  };
  if (!v) return err ? <div className="text-[11px] text-[#D99A9A]">Devices: {err}</div> : null;

  const s = v.settings;
  const list = [...v.devices];
  if (s.mode === "order") {
    const pos = (id: string) => { const i = s.order.indexOf(id); return i < 0 ? 999 : i; };
    list.sort((a, z) => pos(a.id) - pos(z.id));
  }
  const ids = list.map((d) => d.id);
  const move = (id: string, by: number) => {
    const o = [...ids]; const i = o.indexOf(id); const j = i + by;
    if (j < 0 || j >= o.length) return;
    [o[i], o[j]] = [o[j], o[i]];
    save({ order: o, mode: "order" });
  };
  const usable = v.devices.filter((d) => d.online && d.node);
  const inUse = s.mode === "sticky" ? (usable.find((d) => d.id === v.sticky) || usable[0]) : list.find((d) => d.online && d.node);
  const forget = (id: string) => call({ method: "DELETE" }, `?id=${id}`).catch((e) => setErr(e.message));

  return (
    <div className="rounded-[2px] border border-white/10 bg-[#070A0F]/60 p-3 space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Toggle on={s.own_hardware} onChange={(on) => save({ own_hardware: on })} label="Run on my own devices" />
        <div className="min-w-[220px] flex-1">
          <div className="text-[12.5px] text-[#F3F6F5]">Run on my own devices</div>
          <div className="text-[11px] text-[#8B989E]">
            {!s.own_hardware ? "Off: your calls leave from verxl's servers. ChatGPT then only works inside the Verxl app."
              : inUse ? <>Your calls leave from <span style={{ color: machineTint(inUse.id).accent }}>{inUse.name}</span>, your own connection, so your ChatGPT plan works from any app.</>
              : "None of your devices is online right now."}
          </div>
        </div>
        {s.own_hardware && (
          <div className="flex border border-white/15 text-[11.5px]" role="radiogroup" aria-label="Which device">
            <button type="button" role="radio" aria-checked={s.mode === "sticky"} onClick={() => save({ mode: "sticky" })}
              className={`px-2.5 py-1 ${s.mode === "sticky" ? "bg-[#B8F6DD] text-[#070A0F]" : "text-[#8B989E] hover:text-white"}`}
              title="Keep using the device that worked last; switch only when it is offline, rate-limited or blocked">Keep one</button>
            <button type="button" role="radio" aria-checked={s.mode === "order"} onClick={() => save({ mode: "order", order: s.order.length ? s.order : ids })}
              className={`px-2.5 py-1 ${s.mode === "order" ? "bg-[#B8F6DD] text-[#070A0F]" : "text-[#8B989E] hover:text-white"}`}
              title="Always try your devices in your order">My order</button>
          </div>
        )}
      </div>

      {s.own_hardware && (
        <>
          <p className="text-[12px] text-[#65737B]">
            {s.mode === "sticky"
              ? "Keep one: verxl sticks with the device that worked last and only moves on when it goes offline, hits a rate limit or is blocked on its network (a school or shared IP, for example)."
              : "My order: verxl tries your devices top to bottom and uses the first one that is online and not rate-limited. Use the arrows to reorder."}
          </p>
          {list.length === 0 ? (
            <div className="rounded-[2px] border border-dashed border-white/15 p-3 text-[11.5px] text-[#8B989E]">
              No devices yet. Install the Verxl app on a computer and sign in: it starts with the computer, runs in the background and shows up here.{" "}
              <a href="/products#downloads" className="text-[#B8F6DD] underline">Get the app</a>
            </div>
          ) : (
            <ol className="space-y-1">
              {list.map((d, i) => {
                const t = machineTint(d.id);
                const live = inUse && inUse.id === d.id;
                return (
                  <li key={d.id} className="flex items-center gap-2.5 rounded-[2px] border px-2.5 py-2"
                    style={{ borderColor: live ? t.line : "rgba(255,255,255,0.08)", background: live ? t.soft : "transparent" }}>
                    {s.mode === "order" && <span className="w-4 text-center text-[11.5px] text-[#65737B]">{i + 1}</span>}
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: d.online ? t.accent : "transparent", border: `1.5px solid ${t.accent}` }} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <span className="truncate text-[12px] text-[#F3F6F5]">{d.name}</span>
                        <span className="text-[11.5px] text-[#65737B]">{platformLabel(d.platform)}</span>
                        {live && <span className="text-[11px]" style={{ color: t.accent }}>in use</span>}
                      </div>
                      <div className="text-[11.5px] text-[#65737B]">
                        {d.online ? (d.node ? (d.allow_local ? "online · self-hosted on" : "online") : "online · switched off in its app") : `offline · seen ${ago(d.last_seen)}`}
                        {d.served ? ` · ${d.served} calls carried · last ${ago(d.last_ok)}` : ""}
                      </div>
                    </div>
                    {s.mode === "order" && (
                      <span className="flex">
                        <button type="button" className="h-6 w-6 text-[#8B989E] hover:text-white disabled:opacity-25" disabled={i === 0} onClick={() => move(d.id, -1)} aria-label={`Move ${d.name} up`}>↑</button>
                        <button type="button" className="h-6 w-6 text-[#8B989E] hover:text-white disabled:opacity-25" disabled={i === list.length - 1} onClick={() => move(d.id, 1)} aria-label={`Move ${d.name} down`}>↓</button>
                      </span>
                    )}
                    {!d.online && <button type="button" className="text-[11.5px] text-[#65737B] hover:text-[#D99A9A]" onClick={() => forget(d.id)}>forget</button>}
                  </li>
                );
              })}
            </ol>
          )}
          {thisDevice && thisDevice.node && (
            <label className="flex items-center gap-2 text-[11px] text-[#8B989E]" title="Let your own routes call self-hosted OpenAI-compatible models running on this computer (localhost / 127.0.0.1). Personal use only — public market sharing still requires verified Ollama.">
              <input type="checkbox" checked={thisDevice.localModels} onChange={(e) => void toggleLocalHere(e.target.checked)} />
              Allow self-hosted models on {thisDevice.name} (personal routes only, never shared publicly)
            </label>
          )}
          <label className="flex items-center gap-2 text-[11px] text-[#8B989E]">
            <input type="checkbox" checked={s.cloud_fallback} onChange={(e) => save({ cloud_fallback: e.target.checked })} />
            When none of my devices can, use verxl's servers (ChatGPT waits for a device)
          </label>
        </>
      )}
      {v.unavailable && <div className="text-[12px] text-[#D9C99A]">Device list is unavailable right now; your settings still apply.</div>}
      {err && <div className="text-[12px] text-[#D99A9A]">{err}</div>}
    </div>
  );
};
