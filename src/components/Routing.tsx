// Console → Routes. A user builds their own routes: named chains of providers/models. The route's name is the
// model id their apps call. Drag providers onto a route to add a step, drag steps to reorder or move them;
// everything saves on its own. VERXL DESIGN: mint on warm black, hairlines, square corners, mono labels.
import { contextOf, fmtCtx, routeContext } from "../../functions/api/lib/context";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApiKeyItem } from "../context/AuthContext";

type Preset = { name: string; base_url: string; key_optional?: boolean; note?: string; signin?: boolean };
type Provider = {
  id: string; name: string; preset: string; base_url: string; has_key: boolean; key_last4: string | null;
  per_min: number | null; per_hour: number | null; per_day: number | null; disabled: boolean; app_only?: boolean;
  last_test: null | { at: string; models_status?: number; model_count?: number | null; free_count?: number | null; chat_status?: number; chat_ms?: number; models_error?: string };
};
type Step = { provider_id: string; model: string; skip_if_busy?: boolean };
type Route = { name: string; api_key_id: string; steps: Step[]; settings: { timeout_s?: number; slow_s?: number; ctx_cap?: number }; position: number; _old?: string };
type Queue = { busy: boolean; waiting: number; active_for_s: number | null };
type Api = (p: string, i?: RequestInit) => Promise<any>;

const C = {
  box: "border border-white/10 rounded-[2px]",
  label: "font-mono text-[9px] uppercase tracking-[0.16em] text-[#65737B]",
  input: "bg-transparent border border-white/10 rounded-[2px] px-1.5 py-1 text-[11.5px] text-[#F3F6F5] font-mono focus:outline-none focus:border-[#B8F6DD]/60 min-w-0",
  btn: "px-2 py-1 text-[10px] font-mono uppercase tracking-[0.1em] border border-white/15 rounded-[2px] text-[#C9D3D1] hover:border-[#B8F6DD]/60 hover:text-[#F3F6F5] disabled:opacity-40",
  icon: "w-6 h-6 inline-flex items-center justify-center text-[12px] text-[#8B989E] hover:text-[#F3F6F5] border border-transparent hover:border-white/15 rounded-[2px]",
};
const PALETTE = ["#B8F6DD", "#7FAE9D", "#8FA39B", "#D9C99A", "#9AB8D9", "#C9A3D9", "#D99A9A"];
const colorOf = (i: number) => PALETTE[i % PALETTE.length];
const fmtMs = (v: any) => (v == null ? "—" : `${(Number(v) / 1000).toFixed(Number(v) < 10000 ? 1 : 0)}s`);

export const Routing: React.FC<{ token: string | null; keys: ApiKeyItem[]; onSummary?: (s: { providers: number; routes: string[] }) => void }> = ({ token, onSummary }) => {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [presets, setPresets] = useState<Record<string, Preset>>({});
  const [routes, setRoutes] = useState<Route[]>([]);
  const [models, setModels] = useState<Record<string, string[]>>({});
  const [ctx, setCtx] = useState<Record<string, number>>({}); // context windows reported by providers
  const [queue, setQueue] = useState<Queue | null>(null);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [showStats, setShowStats] = useState(false);
  const [stats, setStats] = useState<any>(null);
  const [note, setNote] = useState<{ err?: boolean; text: string } | null>(null);
  const [saved, setSaved] = useState<Record<string, "saving" | "saved" | "error">>({});
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const api: Api = useCallback(async (path, init = {}) => {
    const res = await fetch(path, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error?.message || data.error || `HTTP ${res.status}`);
    return data;
  }, [token]);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const [p, r] = await Promise.all([api("/api/routing/providers"), api("/api/routing/routes")]);
      setProviders(p.providers || []); setPresets(p.presets || {});
      setRoutes((r.routes || []).filter((x: Route) => !x.api_key_id));
    } catch (e: any) { setNote({ err: true, text: e.message }); }
  }, [api, token]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { onSummary?.({ providers: providers.length, routes: routes.map((r) => r.name) }); }, [providers, routes, onSummary]);

  useEffect(() => {
    fetch("/v1/models").then((r) => r.json()).then((j: any) => {
      setModels((m) => ({ ...m, __verxl: (j.data || []).filter((x: any) => !x.is_user_route).map((x: any) => String(x.id)) }));
    }).catch(() => {});
    let stop = false;
    const tick = () => fetch("https://node1.verxl.com/queue", { cache: "no-store" }).then((r) => r.json())
      .then((j: any) => { if (!stop) setQueue(j.bonsai || null); }).catch(() => { if (!stop) setQueue(null); });
    tick(); const t = setInterval(tick, 10000);
    return () => { stop = true; clearInterval(t); };
  }, []);

  useEffect(() => {
    if (!showStats) return;
    const get = () => api("/api/routing/stats?hours=24").then(setStats).catch((e: any) => setStats({ error: String(e?.message || e) }));
    get(); const t = setInterval(get, 60000);
    return () => clearInterval(t);
  }, [showStats, api]);

  // ---- saving: every change to a route is saved shortly after the last edit
  const persist = useCallback((r: Route) => {
    const key = r._old || r.name;
    clearTimeout(timers.current[key]);
    setSaved((s) => ({ ...s, [r.name]: "saving" }));
    timers.current[key] = setTimeout(async () => {
      try {
        await api("/api/routing/routes", { method: "PUT", body: JSON.stringify({ name: r.name, old_name: r._old, steps: r.steps, settings: r.settings, position: r.position }) });
        setRoutes((rs) => rs.map((x) => (x.name === r.name ? { ...x, _old: undefined } : x)));
        setSaved((s) => ({ ...s, [r.name]: "saved" }));
      } catch (e: any) {
        setSaved((s) => ({ ...s, [r.name]: "error" })); setNote({ err: true, text: `${r.name}: ${e.message}` });
      }
    }, 600);
  }, [api]);

  const change = (name: string, fn: (r: Route) => Route) => setRoutes((rs) => rs.map((r) => {
    if (r.name !== name) return r;
    const next = fn({ ...r, steps: [...r.steps] });
    persist(next);
    return next;
  }));

  const addRoute = () => {
    let i = routes.length + 1, name = `route-${i}`;
    while (routes.some((r) => r.name === name)) name = `route-${++i}`;
    const r: Route = { name, api_key_id: "", steps: [], settings: {}, position: routes.length };
    setRoutes((rs) => [...rs, r]); persist(r);
  };
  const removeRoute = async (name: string) => {
    try { await api(`/api/routing/routes?name=${encodeURIComponent(name)}`, { method: "DELETE" }); } catch { /* never saved */ }
    setRoutes((rs) => rs.filter((r) => r.name !== name));
  };

  // ---- drag and drop
  const drag = useRef<{ kind: "provider"; id: string } | { kind: "step"; route: string; index: number } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const dropAt = (route: string, index: number) => {
    const d = drag.current; drag.current = null; setOver(null);
    if (!d) return;
    if (d.kind === "provider") {
      const p = providers.find((x) => x.id === d.id);
      change(route, (r) => { r.steps.splice(index, 0, { provider_id: d.id, model: p?.preset === "verxl" ? "bonsai-2.5-27b" : p?.preset === "chatgpt" ? "gpt-6-luna" : "", skip_if_busy: false }); return r; });
      if (p && p.preset !== "verxl" && !models[p.id]) loadModels(p);
      return;
    }
    if (d.route === route) {
      change(route, (r) => { const [s] = r.steps.splice(d.index, 1); r.steps.splice(index > d.index ? index - 1 : index, 0, s); return r; });
    } else {
      const src = routes.find((r) => r.name === d.route);
      const s = src?.steps[d.index];
      if (!s) return;
      change(d.route, (r) => { r.steps.splice(d.index, 1); return r; });
      change(route, (r) => { r.steps.splice(index, 0, s); return r; });
    }
  };

  const loadModels = async (p: Provider) => {
    try {
      const r = await api("/api/routing/test", { method: "POST", body: JSON.stringify({ id: p.id }) });
      if (r.result?.models) setModels((m) => ({ ...m, [p.id]: r.result.models.map((x: any) => x.id) }));
      if (r.result?.models) setCtx((c) => ({ ...c, ...Object.fromEntries(r.result.models.filter((x: any) => x.ctx).map((x: any) => [String(x.id), Number(x.ctx)])) }));
    } catch { /* suggestions are optional */ }
  };

  // fill each step's model dropdown: load the model list of every provider used in a route (only /models, no chat)
  const asked = useRef<Set<string>>(new Set());
  useEffect(() => {
    for (const r of routes) for (const st of r.steps) {
      const p = providers.find((x) => x.id === st.provider_id);
      if (p && p.preset !== "verxl" && !models[p.id] && !asked.current.has(p.id)) { asked.current.add(p.id); loadModels(p); }
    }
  }, [routes, providers]); // eslint-disable-line react-hooks/exhaustive-deps
  const [typing, setTyping] = useState<Record<string, boolean>>({});
  const addStep = (route: string, providerId: string) => { drag.current = { kind: "provider", id: providerId }; dropAt(route, Number.MAX_SAFE_INTEGER); };

  const statsFor = useMemo(() => {
    const m = new Map<string, any>();
    for (const row of stats?.models || []) m.set(`${row.provider_id}|${row.model}`, row);
    return m;
  }, [stats]);
  const routeStats = useMemo(() => {
    const m = new Map<string, any>();
    for (const row of stats?.profiles || []) m.set(row.profile, row);
    return m;
  }, [stats]);

  if (!token) return null;
  const pIndex = new Map(providers.map((p, i) => [p.id, i]));

  return (
    <div className={`${C.box} bg-[#0A0F14] p-3 sm:p-4 space-y-3`} id="routes">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2"><span className="w-1.5 h-1.5 bg-[#B8F6DD]" /><span className="text-[13px] text-[#F3F6F5] font-medium">Routes</span></div>
        <span className="text-[11px] text-[#8B989E] flex-1 min-w-[200px]">Your own model chains. The route's name is the model your apps call; verxl tries its steps in order.</span>
        <span className="font-mono text-[10px] text-[#8B989E] flex items-center gap-1.5" title="Bonsai runs on one GPU; requests queue behind each other">
          <span className={`w-1.5 h-1.5 ${!queue ? "bg-[#65737B]" : queue.busy ? "bg-[#D99A9A]" : "bg-[#B8F6DD]"}`} />
          Bonsai {!queue ? "—" : queue.busy ? `busy · ${queue.waiting} waiting` : "free"}
        </span>
        <button type="button" className={C.btn} onClick={() => setShowStats((v) => !v)}>{showStats ? "Hide stats" : "Stats"}</button>
        <button type="button" className={C.btn} onClick={addRoute}>+ Route</button>
      </div>
      {note && <div className={`text-[11px] ${note.err ? "text-[#D99A9A]" : "text-[#B8F6DD]"}`} onClick={() => setNote(null)}>{note.text}</div>}

      <div className="grid gap-3 md:grid-cols-[200px_1fr]">
        {/* providers palette */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between"><span className={C.label}>Providers · drag onto a route</span>
            <button type="button" className={C.icon} title="Add provider" onClick={() => setEditing(editing === "new" ? null : "new")}>+</button></div>
          {providers.map((p, i) => (
            <div key={p.id} draggable onDragStart={() => { drag.current = { kind: "provider", id: p.id }; }}
              className={`${C.box} px-2 py-1.5 cursor-grab active:cursor-grabbing flex items-center gap-2 hover:border-white/25 ${p.disabled ? "opacity-50" : ""}`}>
              <span className="w-1 self-stretch" style={{ background: colorOf(i) }} />
              <div className="min-w-0 flex-1">
                <div className="text-[11.5px] text-[#F3F6F5] truncate">{p.name}</div>
                <div className="font-mono text-[9.5px] text-[#65737B] truncate">{p.preset === "verxl" ? "verxl · billed" : p.preset === "chatgpt" ? (p.has_key ? "signed in · your plan" : "signed out") : p.has_key ? `key ••${p.key_last4}` : "no key"}{p.app_only && <span className="text-[#D9C99A]"> · on your device</span>}</div>
              </div>
              <button type="button" className={C.icon} title="Edit" onClick={() => setEditing(editing === p.id ? null : p.id)}>⋯</button>
            </div>
          ))}
          {!providers.length && <p className="text-[11px] text-[#65737B]">Add a provider to start: verxl's models, a key you have, or any OpenAI-compatible URL.</p>}
          {providers.some((p) => p.app_only) && (
            <p className="text-[10.5px] text-[#8B989E]"><span className="text-[#D9C99A]">On your device</span>: runs only in Verxl chat or the Verxl app{providers.some((p) => p.app_only && p.preset === "chatgpt") ? " (ChatGPT: desktop or Android app)" : ""}. Apps using an API key skip it and use the route's next step.</p>
          )}
          {editing && (
            <ProviderEditor key={editing} api={api} presets={presets} provider={providers.find((p) => p.id === editing) || null}
              hasVerxl={providers.some((p) => p.preset === "verxl")}
              onDone={async (msg) => { setEditing(null); if (msg) setNote({ text: msg }); await load(); }}
              onError={(m) => setNote({ err: true, text: m })} />
          )}
        </div>

        {/* routes */}
        <div className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(250px,1fr))] content-start">
          {routes.map((r) => {
            const rs = routeStats.get(r.name);
            return (
              <div key={r.name} className={`${C.box} p-2 space-y-1.5 ${over === r.name ? "border-[#B8F6DD]/50" : ""}`}
                onDragOver={(e) => { e.preventDefault(); setOver(r.name); }} onDragLeave={() => setOver(null)}
                onDrop={(e) => { e.preventDefault(); dropAt(r.name, r.steps.length); }}>
                <div className="flex items-center gap-1">
                  <RouteName route={r} taken={routes.map((x) => x.name)} onRename={(name) => setRoutes((rs2) => rs2.map((x) => {
                    if (x.name !== r.name) return x;
                    const next = { ...x, name, _old: x._old || x.name }; persist(next); return next;
                  }))} />
                  <span className="font-mono text-[9px] text-[#65737B] w-12 text-right">{saved[r.name] === "saving" ? "saving" : saved[r.name] === "error" ? "error" : ""}</span>
                  <button type="button" className={C.icon} title="Copy model id" onClick={() => navigator.clipboard?.writeText(r.name).catch(() => {})}>⧉</button>
                  <button type="button" className={C.icon} title="Delete route" onClick={() => removeRoute(r.name)}>×</button>
                </div>
                <ol className="space-y-1">
                  {r.steps.map((s, i) => {
                    const p = providers.find((x) => x.id === s.provider_id);
                    const st = statsFor.get(`${s.provider_id}|${s.model}`);
                    const listId = `m-${r.name}-${i}`;
                    const opts = p?.preset === "verxl" ? models.__verxl || [] : models[s.provider_id] || [];
                    const optLabel = (m: string) => `${m} · ${fmtCtx(contextOf(m, ctx[m]))}`;
                    return (
                      <li key={i} draggable onDragStart={(e) => { e.stopPropagation(); drag.current = { kind: "step", route: r.name, index: i }; }}
                        onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setOver(r.name); }}
                        onDrop={(e) => { e.preventDefault(); e.stopPropagation(); dropAt(r.name, i); }}
                        className="flex items-center gap-1 bg-white/[0.02] border border-white/[0.06] rounded-[2px] pl-0 pr-1 py-0.5 cursor-grab active:cursor-grabbing">
                        <span className="w-1 self-stretch" style={{ background: colorOf(pIndex.get(s.provider_id) ?? 0) }} />
                        <span className="font-mono text-[9px] text-[#65737B] w-3 text-center">{i + 1}</span>
                        <div className="min-w-0 flex-1">
                          <div className="text-[9.5px] font-mono text-[#8B989E] truncate">{p?.name || "removed provider"}{s.model ? ` · ${fmtCtx(contextOf(s.model, ctx[s.model]))} ctx` : ""}{st ? ` · ${fmtMs(st.ttft_median_ms)} · ${st.attempts ? Math.round((100 * Number(st.ok)) / Number(st.attempts)) : 0}%` : ""}</div>
                          {opts.length > 0 && !typing[listId] && (!s.model || opts.includes(s.model)) ? (
                            <div className="relative">
                              <select className={`${C.input} w-full appearance-none py-1 pr-5`} value={s.model} aria-label="Model"
                                onChange={(e) => {
                                  if (e.target.value === "\u0000other") { setTyping((t) => ({ ...t, [listId]: true })); return; }
                                  change(r.name, (x) => { x.steps[i] = { ...x.steps[i], model: e.target.value }; return x; });
                                }}>
                                {!s.model && <option value="">choose a model…</option>}
                                {opts.map((m) => <option key={m} value={m}>{optLabel(m)}</option>)}
                                <option value={"\u0000other"}>other: type a model id…</option>
                              </select>
                              <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[9px] text-[#B8F6DD]">▾</span>
                            </div>
                          ) : (
                            <>
                              <input className={`${C.input} w-full py-1`} list={listId} placeholder="model id" value={s.model}
                                onFocus={() => { if (p && p.preset !== "verxl" && !models[p.id]) loadModels(p); }}
                                onChange={(e) => change(r.name, (x) => { x.steps[i] = { ...x.steps[i], model: e.target.value }; return x; })} />
                              <datalist id={listId}>{opts.map((m) => <option key={m} value={m} />)}</datalist>
                            </>
                          )}
                        </div>
                        {i > 0 && (
                          <button type="button" className={C.icon} title="Move up" aria-label="Move up"
                            onClick={() => change(r.name, (x) => { const [m] = x.steps.splice(i, 1); x.steps.splice(i - 1, 0, m); return x; })}>↑</button>
                        )}
                        <button type="button" title={s.skip_if_busy ? "If busy: skip to next (click to wait instead)" : "If busy: wait (click to skip to next)"}
                          className={`${C.icon} ${s.skip_if_busy ? "text-[#B8F6DD]" : ""}`}
                          onClick={() => change(r.name, (x) => { x.steps[i] = { ...x.steps[i], skip_if_busy: !x.steps[i].skip_if_busy }; return x; })}>{s.skip_if_busy ? "⇥" : "⧗"}</button>
                        <button type="button" className={C.icon} title="Remove step" onClick={() => change(r.name, (x) => { x.steps.splice(i, 1); return x; })}>×</button>
                      </li>
                    );
                  })}
                </ol>
                <label className={`relative block font-mono text-[10px] border border-dashed rounded-[2px] ${over === r.name ? "border-[#B8F6DD]/50 text-[#B8F6DD]" : "border-white/15 text-[#8B989E]"}`}>
                  <span className="pointer-events-none block text-center py-1.5">+ Add model{providers.length ? " (or drag a provider here)" : ""}</span>
                  <select className="absolute inset-0 w-full opacity-0 cursor-pointer" value="" aria-label={`Add a model to ${r.name}`}
                    onChange={(e) => { if (e.target.value) addStep(r.name, e.target.value); }}>
                    <option value="">Add a step from…</option>
                    {providers.filter((p) => !p.disabled).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>
                <div className="flex items-center gap-2 font-mono text-[9.5px] text-[#65737B]">
                  <label className="flex items-center gap-1" title="How long to wait for a step's first byte before trying the next">
                    wait
                    <input className={`${C.input} w-11 py-0`} inputMode="numeric" placeholder="90" value={r.settings.timeout_s ?? ""}
                      onChange={(e) => change(r.name, (x) => ({ ...x, settings: { ...x.settings, timeout_s: Number(e.target.value.replace(/\D/g, "")) || undefined } }))} />s
                  </label>
                  <label className="flex items-center gap-1" title="Context window this route offers to apps (e.g. coding agents compact to fit it). Default: the first model's; set a cap to fit every step.">
                    ctx {fmtCtx(routeContext(r.steps, r.settings, ctx))} · cap
                    <input className={`${C.input} w-14 py-0`} inputMode="numeric" placeholder="none" value={r.settings.ctx_cap ? Math.round(r.settings.ctx_cap / 1000) : ""}
                      onChange={(e) => change(r.name, (x) => ({ ...x, settings: { ...x.settings, ctx_cap: (Number(e.target.value.replace(/\D/g, "")) || 0) * 1000 || undefined } }))} />k
                  </label>
                  {rs && <span className="ml-auto">24h: {Number(rs.served)} served · {fmtMs(rs.median_ms)}{Number(rs.failed) ? ` · ${rs.failed} failed` : ""}</span>}
                </div>
              </div>
            );
          })}
          {!routes.length && (
            <button type="button" onClick={addRoute} className={`${C.box} border-dashed p-4 text-[11px] text-[#8B989E] hover:text-[#F3F6F5]`}>
              + Create your first route
            </button>
          )}
        </div>
      </div>

      {showStats && <Stats stats={stats} />}
      <div className="font-mono text-[10px] text-[#65737B] border-t border-white/10 pt-2 overflow-x-auto whitespace-nowrap">
        curl https://verxl.com/v1/chat/completions -H "Authorization: Bearer $VERXL_API_KEY" -H "X-Title: my-app" -d '{`{"model": "${routes[0]?.name || "your-route"}", "messages": [...]}`}'
        <span className="ml-3">⇥ skip when busy · ⧗ wait · response header X-Verxl-Served-By names the model that answered</span>
      </div>
      <AdminPanel api={api} onChange={load} />
    </div>
  );
};

const RouteName: React.FC<{ route: Route; taken: string[]; onRename: (n: string) => void }> = ({ route, taken, onRename }) => {
  const [v, setV] = useState(route.name);
  useEffect(() => setV(route.name), [route.name]);
  const commit = () => {
    const n = v.trim().toLowerCase();
    if (!n || n === route.name) { setV(route.name); return; }
    if (!/^[a-z0-9][a-z0-9._/-]{0,47}$/.test(n) || taken.includes(n)) { setV(route.name); return; }
    onRename(n);
  };
  return (
    <input className={`${C.input} flex-1 border-transparent hover:border-white/10 text-[12.5px] text-[#B8F6DD]`} value={v} aria-label="Route name (model id)"
      onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
  );
};

const ProviderEditor: React.FC<{
  api: Api; presets: Record<string, Preset>; provider: Provider | null; hasVerxl: boolean;
  onDone: (msg?: string) => void; onError: (m: string) => void;
}> = ({ api, presets, provider, hasVerxl, onDone, onError }) => {
  const [preset, setPreset] = useState(provider?.preset || "kilo");
  const [name, setName] = useState(provider?.name || "");
  const [base, setBase] = useState(provider?.base_url || presets.kilo?.base_url || "");
  const [key, setKey] = useState("");
  const [caps, setCaps] = useState({ per_min: provider?.per_min ?? "", per_hour: provider?.per_hour ?? "", per_day: provider?.per_day ?? "" } as Record<string, any>);
  const [busy, setBusy] = useState(false);
  const pre = presets[preset];
  useEffect(() => { if (!provider) { setBase(pre?.base_url || ""); } }, [preset, pre, provider]);

  const save = async () => {
    setBusy(true);
    try {
      const capVals = { per_min: Number(caps.per_min) || null, per_hour: Number(caps.per_hour) || null, per_day: Number(caps.per_day) || null };
      if (provider) {
        await api("/api/routing/providers", { method: "PATCH", body: JSON.stringify({ id: provider.id, name, ...(provider.preset !== "verxl" ? { base_url: base } : {}), ...(key ? { api_key: key } : {}), ...capVals }) });
        onDone(`Saved ${name}.`);
      } else {
        await api("/api/routing/providers", { method: "POST", body: JSON.stringify({ preset, name: name || undefined, base_url: base, api_key: key, ...capVals }) });
        onDone("Provider added; its key is encrypted and never shown again.");
      }
    } catch (e: any) { onError(e.message); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!provider) return;
    setBusy(true);
    try { await api(`/api/routing/providers?id=${encodeURIComponent(provider.id)}`, { method: "DELETE" }); onDone(`Removed ${provider.name} from your providers and routes.`); }
    catch (e: any) { onError(e.message); } finally { setBusy(false); }
  };
  const isVerxl = (provider?.preset || preset) === "verxl";
  const isSignin = Boolean(presets[provider?.preset || preset]?.signin);

  return (
    <div className={`${C.box} p-2 space-y-1.5 bg-[#070A0F]`}>
      {isSignin && (!provider ? (
        <>
          <select className={`${C.input} w-full`} value={preset} onChange={(e) => setPreset(e.target.value)}>
            {Object.entries(presets).filter(([k]) => k !== "verxl" || !hasVerxl).map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}
          </select>
          <SignIn api={api} note={pre?.note} onDone={onDone} onError={onError} onCancel={() => onDone()} />
        </>
      ) : (
        <>
          <div className="text-[11px] text-[#C9D3D1]">{provider.name}</div>
          <SignIn api={api} providerId={provider.id} label="Sign in again" onDone={onDone} onError={onError} onCancel={() => onDone()} />
          <div className="flex gap-1.5">
            <button type="button" className={C.btn} disabled={busy} onClick={remove}>Remove</button>
          </div>
        </>
      ))}
      {!isSignin && <>
      {!provider && (
        <select className={`${C.input} w-full`} value={preset} onChange={(e) => setPreset(e.target.value)}>
          {Object.entries(presets).filter(([k]) => k !== "verxl" || !hasVerxl).map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}
        </select>
      )}
      <input className={`${C.input} w-full`} placeholder={`Name (${pre?.name || "provider"})`} value={name} onChange={(e) => setName(e.target.value)} />
      {!isVerxl && <input className={`${C.input} w-full`} placeholder="https://…/v1" value={base} onChange={(e) => setBase(e.target.value)} disabled={!provider && preset !== "custom" && Boolean(pre?.base_url)} />}
      {!isVerxl && <input className={`${C.input} w-full`} type="password" autoComplete="off" placeholder={provider?.has_key ? `key ••${provider.key_last4} (type to replace)` : pre?.key_optional ? "API key (optional)" : "API key"} value={key} onChange={(e) => setKey(e.target.value)} />}
      {!isVerxl && (
        <div className="flex items-center gap-1" title="Your own caps, so a free account isn't overused">
          <span className={C.label}>caps</span>
          {(["per_min", "per_hour", "per_day"] as const).map((c) => (
            <input key={c} className={`${C.input} w-full`} inputMode="numeric" placeholder={c === "per_min" ? "/min" : c === "per_hour" ? "/h" : "/day"} value={caps[c]}
              onChange={(e) => setCaps((x) => ({ ...x, [c]: e.target.value.replace(/\D/g, "") }))} />
          ))}
        </div>
      )}
      {pre?.note && !provider && <p className="text-[10px] text-[#65737B]">{pre.note}</p>}
      <div className="flex gap-1.5">
        <button type="button" className={`${C.btn} bg-[#5F8A7A] text-[#070A0F] border-[#5F8A7A]`} disabled={busy} onClick={save}>{provider ? "Save" : "Add"}</button>
        {provider && <button type="button" className={C.btn} disabled={busy} onClick={remove}>Remove</button>}
        <button type="button" className={C.btn} onClick={() => onDone()}>Cancel</button>
      </div>
      </>}
    </div>
  );
};

/** Device-code sign-in: show a code, the user approves it at the provider, we poll until it's done. */
const SignIn: React.FC<{ api: Api; providerId?: string; label?: string; note?: string; onDone: (m?: string) => void; onError: (m: string) => void; onCancel: () => void }> =
  ({ api, providerId, label = "Sign in with ChatGPT", note, onDone, onError, onCancel }) => {
  const [code, setCode] = useState<{ device_auth_id: string; user_code: string; interval: number; verify_url: string } | null>(null);
  const [state, setState] = useState<"idle" | "waiting" | "done">("idle");
  const stop = useRef(false);
  useEffect(() => () => { stop.current = true; }, []);

  const start = async () => {
    try {
      const c = await api("/api/routing/signin", { method: "POST", body: JSON.stringify({ action: "start", service: "chatgpt" }) });
      setCode(c); setState("waiting"); stop.current = false;
      const deadline = Date.now() + 15 * 60 * 1000;
      while (!stop.current && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, Math.max(3, c.interval) * 1000));
        if (stop.current) return;
        const r = await api("/api/routing/signin", { method: "POST", body: JSON.stringify({ action: "poll", service: "chatgpt", device_auth_id: c.device_auth_id, user_code: c.user_code, provider_id: providerId }) });
        if (!r.pending) { setState("done"); onDone(`Signed in${r.signed_in_as ? ` as ${r.signed_in_as}` : ""}. Drag it onto a route to use it.`); return; }
      }
      if (!stop.current) { setState("idle"); setCode(null); onError("The sign-in code expired; start again."); }
    } catch (e: any) { setState("idle"); onError(e.message); }
  };

  return (
    <div className="space-y-1.5">
      {note && <p className="text-[10px] text-[#65737B]">{note}</p>}
      {state === "idle" && <button type="button" className={`${C.btn} bg-[#5F8A7A] text-[#070A0F] border-[#5F8A7A] w-full`} onClick={start}>{label}</button>}
      {state === "waiting" && code && (
        <div className="space-y-1">
          <p className="text-[10.5px] text-[#8B989E]">Open the link, sign in, and enter this code. It's valid for 15 minutes.</p>
          <a href={code.verify_url} target="_blank" rel="noreferrer" className="block font-mono text-[10.5px] text-[#B8F6DD] underline break-all">{code.verify_url}</a>
          <div className="font-mono text-[18px] tracking-[0.12em] text-[#F3F6F5] select-all">{code.user_code}</div>
          <p className="text-[10px] text-[#65737B]">Waiting for you to approve… If ChatGPT says device sign-in is off, enable it under ChatGPT → Settings → Security first.</p>
          <button type="button" className={C.btn} onClick={() => { stop.current = true; setState("idle"); setCode(null); onCancel(); }}>Cancel</button>
        </div>
      )}
    </div>
  );
};

/** Hidden unless the signed-in user is the admin: which provider types verxl's own servers may call. */
const AdminPanel: React.FC<{ api: Api; onChange: () => void }> = ({ api, onChange }) => {
  type Adm = { disabled_presets: string[]; personal_admin: boolean; personal_emails: string[]; presets: Record<string, string> };
  const [a, setA] = useState<Adm | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [friend, setFriend] = useState("");
  const save = async (patch: Partial<Adm>) => {
    if (!a) return;
    setA({ ...a, ...patch }); setErr(null);
    try { const j = await api("/api/routing/admin", { method: "PUT", body: JSON.stringify(patch) }); setA((x) => (x ? { ...x, ...j } : x)); onChange(); }
    catch (e: any) { setErr(e.message); }
  };
  useEffect(() => { api("/api/routing/admin").then((j) => { if (j.is_admin) setA(j); }).catch(() => {}); }, [api]);
  if (!a) return null;
  const toggle = (k: string) =>
    save({ disabled_presets: a.disabled_presets.includes(k) ? a.disabled_presets.filter((x) => x !== k) : [...a.disabled_presets, k] });
  const addFriend = () => {
    const e = friend.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) { setErr("Enter an email address."); return; }
    setFriend(""); save({ personal_emails: [...new Set([...a.personal_emails, e])] });
  };
  const pathBtn = (on: boolean) => `px-2 py-1 text-[11px] border rounded-[2px] ${on ? "border-[#B8F6DD]/60 text-[#B8F6DD]" : "border-white/10 text-[#8B989E] hover:text-[#F3F6F5]"}`;
  return (
    <details className="border-t border-white/10 pt-2">
      <summary className={`${C.label} cursor-pointer select-none`}>Admin · routing</summary>
      <div className="mt-2 space-y-1.5">
        <div className="text-[11.5px] text-[#F3F6F5]">Where your calls leave from</div>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" className={pathBtn(a.personal_admin)} onClick={() => save({ personal_admin: true })}>Personal relay · Cloudflare as backup</button>
          <button type="button" className={pathBtn(!a.personal_admin)} onClick={() => save({ personal_admin: false })}>Cloudflare (general)</button>
        </div>
        <div className="text-[11.5px] text-[#F3F6F5] pt-1">People on the personal relay</div>
        <p className="text-[10.5px] text-[#8B989E]">Their provider calls (ChatGPT included) go through the relay, with Cloudflare as backup. Everyone else uses Cloudflare.</p>
        <div className="flex flex-wrap gap-1.5">
          {a.personal_emails.map((e) => (
            <span key={e} className={`${C.box} px-2 py-1 text-[11px] text-[#C9D3D1] flex items-center gap-1.5`}>
              {e}<button type="button" className="text-[#8B989E] hover:text-[#D99A9A]" aria-label={`Remove ${e}`}
                onClick={() => save({ personal_emails: a.personal_emails.filter((x) => x !== e) })}>×</button>
            </span>
          ))}
          {!a.personal_emails.length && <span className="text-[11px] text-[#65737B]">None yet.</span>}
        </div>
        <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); addFriend(); }}>
          <input className={`${C.input} flex-1 py-1`} type="email" placeholder="friend@example.com" value={friend} onChange={(e) => setFriend(e.target.value)} />
          <button type="submit" className={C.btn}>Add</button>
        </form>
      </div>
      <div className="mt-3 text-[11.5px] text-[#F3F6F5]">Providers on verxl's servers</div>
      <p className="mt-1 text-[10.5px] text-[#8B989E]">For users on Cloudflare: unticked types stop running on verxl's servers and work only from their own device (Verxl chat and the app). ChatGPT is always on-device for them. You and people on the relay are not affected.</p>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {Object.entries(a.presets).filter(([k]) => k !== "custom" && k !== "chatgpt").map(([k, name]) => {
          const on = !a.disabled_presets.includes(k);
          return (
            <label key={k} className={`${C.box} px-2 py-1 text-[11px] flex items-center gap-1.5 cursor-pointer ${on ? "text-[#F3F6F5]" : "text-[#65737B]"}`}>
              <input type="checkbox" checked={on} onChange={() => toggle(k)} className="accent-[#B8F6DD]" />{name}
            </label>
          );
        })}
      </div>
      {err && <p className="mt-1 text-[11px] text-[#D99A9A]">{err}</p>}
    </details>
  );
};

const Stats: React.FC<{ stats: any }> = ({ stats }) => {
  if (!stats) return <p className="text-[11px] text-[#65737B]">Loading stats…</p>;
  if (stats.error) return <p className="text-[11px] text-[#D99A9A]">Couldn't load stats: {stats.error}</p>;
  const th = "text-left font-mono text-[9px] uppercase tracking-[0.12em] text-[#65737B] font-normal py-1 pr-3 border-b border-white/10 whitespace-nowrap";
  const td = "py-1 pr-3 border-b border-white/[0.05] text-[11px] text-[#C9D3D1] whitespace-nowrap";
  const num = `${td} font-mono text-right`;
  const pct = (ok: any, n: any) => (Number(n) ? `${Math.round((100 * Number(ok)) / Number(n))}%` : "—");
  return (
    <div className="grid gap-3 lg:grid-cols-[2fr_1fr] border-t border-white/10 pt-2">
      <div className="overflow-x-auto">
        <div className={C.label}>Models · last 24 h</div>
        <table className="w-full border-collapse">
          <thead><tr>{["Model", "Provider", "Calls", "OK", "429", "Err", "Busy", "Held", "Median", "Avg", "p90"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
          <tbody>
            {(stats.models || []).map((m: any) => (
              <tr key={`${m.provider_id}|${m.model}`}>
                <td className={`${td} font-mono text-[#F3F6F5]`}>{m.model}</td><td className={td}>{m.provider}</td>
                <td className={num}>{m.attempts}</td><td className={num}>{pct(m.ok, m.attempts)}</td><td className={num}>{m.rate_limited}</td>
                <td className={num}>{Number(m.errors) + Number(m.timeouts) + Number(m.refused) + Number(m.bad_answers)}</td><td className={num}>{m.busy}</td><td className={num}>{m.skipped}</td>
                <td className={num}>{fmtMs(m.ttft_median_ms)}</td><td className={num}>{fmtMs(m.ttft_avg_ms)}</td><td className={num}>{fmtMs(m.ttft_p90_ms)}</td>
              </tr>
            ))}
            {!(stats.models || []).length && <tr><td className={td} colSpan={11}>No routed calls yet.</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="overflow-x-auto">
        <div className={C.label}>Apps · last 24 h</div>
        <table className="w-full border-collapse">
          <thead><tr>{["App", "Served", "Failed", "Median"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
          <tbody>
            {(stats.apps || []).map((a: any) => (
              <tr key={a.app}><td className={`${td} font-mono text-[#F3F6F5]`}>{a.app}</td><td className={num}>{a.served}</td><td className={num}>{a.failed}</td><td className={num}>{fmtMs(a.median_ms)}</td></tr>
            ))}
            {!(stats.apps || []).length && <tr><td className={td} colSpan={4}>No apps yet.</td></tr>}
          </tbody>
        </table>
        {(stats.recent_failures || []).length > 0 && (
          <div className="mt-2 space-y-0.5">
            <div className={C.label}>Recent failures</div>
            {(stats.recent_failures || []).slice(0, 6).map((f: any, i: number) => (
              <div key={i} className="text-[10.5px] text-[#8B989E] truncate" title={f.detail || ""}>
                <span className="text-[#D99A9A]">{f.outcome}</span> · {f.provider}:{f.model} · {f.app}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
