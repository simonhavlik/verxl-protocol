// Console → Routes. A user builds their own routes: named chains of providers/models. The route's name is the
// model id their apps call. Drag providers onto a route to add a step, drag steps to reorder or move them;
// everything saves on its own. VERXL DESIGN: mint on warm black, hairlines, square corners, mono labels.
import { contextOf, fmtCtx, routeContext } from "../../functions/api/lib/context";
import { Devices } from "./Devices";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ApiKeyItem } from "../context/AuthContext";

type Preset = { name: string; base_url: string; key_optional?: boolean; note?: string; signin?: boolean; local_only?: boolean };
type Provider = {
  id: string; name: string; preset: string; base_url: string; has_key: boolean; key_last4: string | null;
  per_min: number | null; per_hour: number | null; per_day: number | null; disabled: boolean; app_only?: boolean;
  last_test: null | { at: string; models_status?: number; model_count?: number | null; free_count?: number | null; chat_status?: number; chat_ms?: number; models_error?: string; cached_models?: string[] };
};
type Step = { provider_id: string; model: string; skip_if_busy?: boolean };
type Route = { name: string; api_key_id: string; steps: Step[]; settings: { timeout_s?: number; slow_s?: number; ctx_cap?: number }; position: number; _old?: string };
type Queue = { busy: boolean; waiting: number; active_for_s: number | null };
type Api = (p: string, i?: RequestInit) => Promise<any>;

const C = {
  box: "border border-white/10 rounded-[2px]",
  label: "text-[11.5px] text-[#65737B]",
  input: "bg-transparent border border-white/10 rounded-[2px] px-1.5 py-1 text-[11.5px] text-[#F3F6F5] font-mono focus:outline-none focus:border-[#B8F6DD]/60 min-w-0",
  btn: "px-2.5 py-1 text-[12px] border border-white/15 rounded-[2px] text-[#C9D3D1] hover:border-[#B8F6DD]/60 hover:text-[#F3F6F5] disabled:opacity-40",
  icon: "w-6 h-6 inline-flex items-center justify-center text-[12px] text-[#8B989E] hover:text-[#F3F6F5] border border-transparent hover:border-white/15 rounded-[2px]",
};
const PALETTE = ["#B8F6DD", "#7FAE9D", "#8FA39B", "#D9C99A", "#9AB8D9", "#C9A3D9", "#D99A9A"];
const colorOf = (i: number) => PALETTE[i % PALETTE.length];
const fmtMs = (v: any) => {
  if (v == null || v === "") return "—";
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return "—";
  return `${(n / 1000).toFixed(n < 10000 ? 1 : 0)}s`;
};

const DupIcon = () => (
  <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
    <rect x="5.5" y="5.5" width="8" height="8" rx="1" />
    <path d="M10.5 5.5V3.5A1 1 0 0 0 9.5 2.5H3.5A1 1 0 0 0 2.5 3.5V9.5A1 1 0 0 0 3.5 10.5H5.5" />
  </svg>
);
const CopyIdIcon = () => (
  <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
    <rect x="4" y="3.5" width="8" height="10" rx="1" />
    <path d="M6 3.5V2.5h4v1" />
  </svg>
);
const PublishIcon = () => (
  <svg viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
    <circle cx="8" cy="8" r="5.5" />
    <path d="M2.5 8h11M8 2.5c1.7 1.5 1.7 9.5 0 11M8 2.5c-1.7 1.5-1.7 9.5 0 11" />
  </svg>
);

export const Routing: React.FC<{ token: string | null; keys: ApiKeyItem[]; onSummary?: (s: { providers: number; routes: string[] }) => void }> = ({ token, onSummary }) => {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [presets, setPresets] = useState<Record<string, Preset>>({});
  const [routes, setRoutes] = useState<Route[]>([]);
  const [models, setModels] = useState<Record<string, string[]>>({});
  const [ctx, setCtx] = useState<Record<string, number>>({}); // context windows reported by providers
  const [queue, setQueue] = useState<Queue | null>(null);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [adminCfg, setAdminCfg] = useState<any>(null);
  const [publishing, setPublishing] = useState<null | { kind: "provider"; provider: Provider } | { kind: "route"; route: Route }>(null);
  const [showStats, setShowStats] = useState(false);
  const [stats, setStats] = useState<any>(null);
  const [period, setPeriod] = useState<number>(24 * 7);
  const [network, setNetwork] = useState<any>(null);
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
    if (!token) return;
    const get = () => api(`/api/routing/stats?hours=${period}`).then(setStats).catch((e: any) => setStats({ error: String(e?.message || e) }));
    get(); const t = setInterval(get, 60000);
    return () => clearInterval(t);
  }, [period, api, token]);

  // Admin check (hidden from non-admins): powers AdminPanel and 1-click publish-to-Verxl from Routing.
  useEffect(() => {
    if (!token) return;
    let stop = false;
    api("/api/routing/admin").then((a: any) => { if (!stop && a?.is_admin) setAdminCfg(a); }).catch(() => {});
    return () => { stop = true; };
  }, [api, token]);

  // Admin only: the verxl network's own router (free models it relies on, and which have died).
  useEffect(() => {
    if (!token || !showStats || !adminCfg?.is_admin) return;
    let stop = false;
    api(`/api/routing/network?hours=${Math.min(period, 168)}`).then((n) => { if (!stop) setNetwork(n); })
      .catch((e: any) => { if (!stop) setNetwork({ error: String(e?.message || e) }); });
    return () => { stop = true; };
  }, [showStats, period, api, token, adminCfg]);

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
  const duplicateRoute = async (src: Route) => {
    const taken = new Set(routes.map((r) => r.name));
    const base = src.name.replace(/-copy(-\d+)?$/, "").slice(0, 38) || "route";
    let name = `${base}-copy`, n = 2;
    while (taken.has(name)) name = `${base}-copy-${n++}`;
    const copy: Route = {
      name,
      api_key_id: src.api_key_id,
      steps: src.steps.map((s) => ({ ...s })),
      settings: { ...src.settings },
      position: src.position,
    };
    setRoutes((rs) => {
      const idx = rs.findIndex((x) => x.name === src.name);
      const next = [...rs];
      next.splice(idx >= 0 ? idx + 1 : next.length, 0, copy);
      return next;
    });
    setSaved((s) => ({ ...s, [copy.name]: "saving" }));
    try {
      await api("/api/routing/routes", { method: "PUT", body: JSON.stringify({ name: copy.name, steps: copy.steps, settings: copy.settings, position: copy.position }) });
      setSaved((s) => ({ ...s, [copy.name]: "saved" }));
    } catch (e: any) {
      setSaved((s) => ({ ...s, [copy.name]: "error" }));
      setNote({ err: true, text: `${copy.name}: ${e.message}` });
    }
  };
  const duplicateProvider = async (p: Provider) => {
    try {
      const r = await api("/api/routing/providers", { method: "POST", body: JSON.stringify({ clone_from: p.id }) });
      const created: Provider | undefined = r?.provider;
      if (created) {
        setProviders((ps) => {
          const idx = ps.findIndex((x) => x.id === p.id);
          const next = [...ps];
          next.splice(idx >= 0 ? idx + 1 : next.length, 0, { ...created, app_only: p.app_only });
          return next;
        });
      } else {
        await load();
      }
    } catch (e: any) {
      setNote({ err: true, text: e.message });
    }
  };
  const duplicateStep = (routeName: string, index: number) => {
    change(routeName, (r) => {
      const s = r.steps[index];
      if (s) r.steps.splice(index + 1, 0, { ...s });
      return r;
    });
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
      const liveList = p ? models[p.id] || [] : [];
      const cachedList = p?.last_test?.cached_models || [];
      const singleModel = liveList.length === 1 ? liveList[0] : cachedList.length === 1 ? cachedList[0] : "";
      change(route, (r) => { r.steps.splice(index, 0, { provider_id: d.id, model: p?.preset === "verxl" ? "bonsai-2.5-27b" : p?.preset === "chatgpt" ? "gpt-6-luna" : singleModel, skip_if_busy: false }); return r; });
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
      if (r.result?.models) {
        const ids: string[] = r.result.models.map((x: any) => String(x.id));
        setModels((m) => ({ ...m, [p.id]: ids }));
        setCtx((c) => ({ ...c, ...Object.fromEntries(r.result.models.filter((x: any) => x.ctx).map((x: any) => [String(x.id), Number(x.ctx)])) }));
        // If this provider serves a single model, auto-fill any empty steps using it (no manual model input needed).
        if (ids.length === 1) {
          setRoutes((rs) => rs.map((rt) => {
            if (!rt.steps.some((st) => st.provider_id === p.id && !st.model)) return rt;
            const next = { ...rt, steps: rt.steps.map((st) => (st.provider_id === p.id && !st.model ? { ...st, model: ids[0] } : st)) };
            persist(next);
            return next;
          }));
        }
      }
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
  const isAdmin = Boolean(adminCfg?.is_admin);
  const pIndex = new Map(providers.map((p, i) => [p.id, i]));

  return (
    <div className={`${C.box} bg-[#0A0F14] p-3 sm:p-4 space-y-3`} id="routes">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2"><span className="w-1.5 h-1.5 bg-[#B8F6DD]" /><span className="text-[13px] text-[#F3F6F5] font-medium">Routes</span></div>
        <span className="text-[11px] text-[#8B989E] flex-1 min-w-[200px]">Your own model chains. The route's name is the model your apps call; verxl tries its steps in order.</span>
        <span className="text-[11.5px] text-[#8B989E] flex items-center gap-1.5" title="Bonsai runs on one GPU; requests queue behind each other">
          <span className={`w-1.5 h-1.5 ${!queue ? "bg-[#65737B]" : queue.busy ? "bg-[#D99A9A]" : "bg-[#B8F6DD]"}`} />
          Bonsai {!queue ? "—" : queue.busy ? `busy · ${queue.waiting} waiting` : "free"}
        </span>
        <button type="button" className={`${C.btn} ${stats?.summary?.not_working ? "border-[#D99A9A]/60 text-[#D99A9A]" : ""}`} onClick={() => setShowStats((v) => !v)}
          title={stats?.summary?.not_working ? `${stats.summary.not_working} model(s) in your routes stopped working` : "Calls, success rate and history"}>
          {showStats ? "Hide stats" : stats?.summary?.not_working ? `Stats · ${stats.summary.not_working} not working` : "Stats"}
        </button>
        <button type="button" className={`${C.btn} ${editing === "new" ? "border-[#B8F6DD]/60 text-[#F3F6F5]" : ""}`} onClick={() => setEditing(editing === "new" ? null : "new")}>+ Provider</button>
        <button type="button" className={C.btn} onClick={addRoute}>+ Route</button>
      </div>
      {note && <div className={`text-[11px] ${note.err ? "text-[#D99A9A]" : "text-[#B8F6DD]"}`} onClick={() => setNote(null)}>{note.text}</div>}
      {token && <Devices token={token} />}

      {(!providers.length || !routes.length) && !editing && (
        <ol className="grid gap-2 sm:grid-cols-3">
          {[
            ["1", "Add a provider", "verxl's own models, your ChatGPT plan, or an API key you already pay for.", !providers.length ? () => setEditing("new") : null, providers.length > 0],
            ["2", "Create a route", "Put providers in the order you want. If one fails or is busy, the next one answers.", providers.length && !routes.length ? addRoute : null, routes.length > 0],
            ["3", "Call it by name", "Use the route's name as the model in any OpenAI-compatible app, with one verxl key.", null, false],
          ].map(([n, t, d, act, done]: any) => (
            <li key={n} className={`${C.box} p-3 ${act ? "border-[#B8F6DD]/40" : ""}`}>
              <div className="flex items-center gap-2">
                <span className={` text-[11.5px] w-5 h-5 inline-flex items-center justify-center border ${done ? "border-[#B8F6DD]/60 text-[#B8F6DD]" : "border-white/15 text-[#8B989E]"}`}>{done ? "✓" : n}</span>
                <span className="text-[12.5px] text-[#F3F6F5]">{t}</span>
              </div>
              <p className="text-[11px] text-[#8B989E] mt-1.5 leading-relaxed">{d}</p>
              {act && <button type="button" className="mt-2 px-2.5 py-1 text-[11.5px] rounded-[2px] bg-[#B8F6DD] text-[#070A0F] border border-[#B8F6DD] hover:bg-[#d2fbe9]" onClick={act}>{n === "1" ? "Add a provider" : "Create a route"}</button>}
            </li>
          ))}
        </ol>
      )}

      {editing && (
        <ProviderEditor key={editing} api={api} presets={presets} provider={providers.find((p) => p.id === editing) || null}
          hasVerxl={providers.some((p) => p.preset === "verxl")}
          onDone={async (msg) => { setEditing(null); if (msg) setNote({ text: msg }); await load(); }}
          onError={(m) => setNote({ err: true, text: m })} />
      )}

      {isAdmin && publishing && (
        <AdminPublishBox
          api={api}
          target={publishing}
          discoveredModels={publishing.kind === "provider" ? (models[publishing.provider.id] || publishing.provider.last_test?.cached_models || []) : []}
          ctxMap={ctx}
          onClose={() => setPublishing(null)}
          onPublished={(msg) => { setPublishing(null); setNote({ text: msg }); }}
          onError={(m) => setNote({ err: true, text: m })}
        />
      )}

      <div className="grid gap-3 md:grid-cols-[230px_1fr]">
        {/* providers palette */}
        <div className="space-y-1.5">
          <div className={C.label}>Your providers{providers.length ? " · drag onto a route" : ""}</div>
          {providers.map((p, i) => (
            <div key={p.id} draggable onDragStart={() => { drag.current = { kind: "provider", id: p.id }; }}
              className={`${C.box} px-2 py-1.5 cursor-grab active:cursor-grabbing flex items-center gap-2 hover:border-white/25 ${p.disabled ? "opacity-50" : ""}`}>
              <span className="w-1 self-stretch" style={{ background: colorOf(i) }} />
              <div className="min-w-0 flex-1">
                <div className="text-[11.5px] text-[#F3F6F5] truncate">{p.name}</div>
                <div className="text-[11.5px] text-[#65737B] truncate">{p.preset === "verxl" ? "verxl · billed" : p.preset === "chatgpt" ? (p.has_key ? "signed in · your plan" : "signed out") : p.preset === "local" ? "self-hosted · personal" : p.has_key ? `key ••${p.key_last4}` : "no key"}{p.app_only && <span className="text-[#D9C99A]"> · on your device</span>}</div>
              </div>
              {isAdmin && p.preset !== "verxl" && (
                <button type="button" className={`${C.icon} text-[#c9b8f6]/80 hover:text-[#c9b8f6]`} title="Admin · publish publicly to Verxl" aria-label={`Publish ${p.name} publicly`}
                  onClick={() => { setEditing(null); setPublishing({ kind: "provider", provider: p }); }}><PublishIcon /></button>
              )}
              {p.preset !== "verxl" && !presets[p.preset]?.signin && (
                <button type="button" className={C.icon} title="Duplicate provider" aria-label={`Duplicate ${p.name}`} onClick={() => void duplicateProvider(p)}><DupIcon /></button>
              )}
              <button type="button" className={C.icon} title="Edit" onClick={() => setEditing(editing === p.id ? null : p.id)}>⋯</button>
            </div>
          ))}
          <button type="button" onClick={() => setEditing(editing === "new" ? null : "new")}
            className={`w-full border border-dashed rounded-[2px] py-2 text-[11.5px] ${editing === "new" ? "border-[#B8F6DD]/60 text-[#B8F6DD]" : "border-white/20 text-[#C9D3D1] hover:border-[#B8F6DD]/60 hover:text-[#F3F6F5]"}`}>
            + Add provider
          </button>
          {providers.some((p) => p.app_only) && (
            <p className="text-[12px] text-[#8B989E]"><span className="text-[#D9C99A]">On your device</span>: runs only in Verxl chat or the Verxl app{providers.some((p) => p.app_only && p.preset === "chatgpt") ? " (ChatGPT: desktop or Android app)" : ""}. Apps using an API key skip it and use the route's next step.</p>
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
                  <span className="text-[11px] text-[#65737B] w-12 text-right">{saved[r.name] === "saving" ? "saving" : saved[r.name] === "error" ? "error" : ""}</span>
                  <button type="button" className={C.icon} title="Copy model id" aria-label="Copy model id" onClick={() => navigator.clipboard?.writeText(r.name).catch(() => {})}><CopyIdIcon /></button>
                  {isAdmin && (
                    <button type="button" className={`${C.icon} text-[#c9b8f6]/80 hover:text-[#c9b8f6]`} title="Admin · publish route publicly to Verxl" aria-label={`Publish route ${r.name}`}
                      onClick={() => { setEditing(null); setPublishing({ kind: "route", route: r }); }}><PublishIcon /></button>
                  )}
                  <button type="button" className={C.icon} title="Duplicate route" aria-label="Duplicate route" onClick={() => void duplicateRoute(r)}><DupIcon /></button>
                  <button type="button" className={C.icon} title="Delete route" aria-label="Delete route" onClick={() => removeRoute(r.name)}>×</button>
                </div>
                <ol className="space-y-1">
                  {r.steps.map((s, i) => {
                    const p = providers.find((x) => x.id === s.provider_id);
                    const st = statsFor.get(`${s.provider_id}|${s.model}`);
                    const listId = `m-${r.name}-${i}`;
                    const opts = p?.preset === "verxl" ? models.__verxl || [] : (models[s.provider_id]?.length ? models[s.provider_id] : p?.last_test?.cached_models || []);
                    const singleAuto = !typing[listId] && ((opts.length === 1 && (!s.model || s.model === opts[0])) || (opts.length === 0 && !s.model && p?.preset === "local"));
                    const optLabel = (m: string) => `${m} · ${fmtCtx(contextOf(m, ctx[m]))}`;
                    return (
                      <li key={i} draggable onDragStart={(e) => { e.stopPropagation(); drag.current = { kind: "step", route: r.name, index: i }; }}
                        onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setOver(r.name); }}
                        onDrop={(e) => { e.preventDefault(); e.stopPropagation(); dropAt(r.name, i); }}
                        className="flex items-center gap-1 bg-white/[0.02] border border-white/[0.06] rounded-[2px] pl-0 pr-1 py-0.5 cursor-grab active:cursor-grabbing">
                        <span className="w-1 self-stretch" style={{ background: colorOf(pIndex.get(s.provider_id) ?? 0) }} />
                        <span className="text-[11px] text-[#65737B] w-3 text-center">{i + 1}</span>
                        <div className="min-w-0 flex-1">
                          <div className="text-[11.5px] text-[#8B989E] truncate">{p?.name || "removed provider"}{s.model ? ` · ${fmtCtx(contextOf(s.model, ctx[s.model]))} ctx` : ""}{st ? ` · ${fmtMs(st.ttft_median_ms)} · ${st.attempts ? Math.round((100 * Number(st.ok)) / Number(st.attempts)) : 0}% answered` : ""}</div>
                          {st?.status === "not_working" ? (
                            <div className="text-[11.5px] text-[#D99A9A] truncate" title={st.status_reason}>✕ Not working · {st.status_reason}</div>
                          ) : st?.status === "failing" ? (
                            <div className="text-[11.5px] text-[#D9C99A] truncate" title={st.status_reason}>! Unreliable · {st.status_reason}</div>
                          ) : p && p.preset !== "verxl" && p.preset !== "chatgpt" && s.model && (models[p.id] || []).length > 0 && !(models[p.id] || []).includes(s.model) ? (
                            <div className="text-[11.5px] text-[#D9C99A] truncate" title="This model is missing from the provider's current model list: it was probably retired or renamed.">! No longer listed by {p.name}</div>
                          ) : null}
                          {singleAuto ? (
                            <div className="flex items-center gap-1 py-0.5">
                              <span className="text-[11.5px] font-mono text-[#C9D3D1] truncate flex-1">
                                {opts.length === 1 ? opts[0] : "single model · auto"}
                              </span>
                              <button type="button" className="text-[10.5px] text-[#65737B] hover:text-[#B8F6DD] shrink-0" title="Set custom model id"
                                onClick={() => setTyping((t) => ({ ...t, [listId]: true }))}>edit</button>
                            </div>
                          ) : opts.length > 0 && !typing[listId] && (!s.model || opts.includes(s.model)) ? (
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
                              <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[11px] text-[#B8F6DD]">▾</span>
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
                        <button type="button" className={C.icon} title="Duplicate step" aria-label="Duplicate step" onClick={() => duplicateStep(r.name, i)}><DupIcon /></button>
                        <button type="button" className={C.icon} title="Remove step" onClick={() => change(r.name, (x) => { x.steps.splice(i, 1); return x; })}>×</button>
                      </li>
                    );
                  })}
                </ol>
                <label className={`relative block text-[11.5px] border border-dashed rounded-[2px] ${over === r.name ? "border-[#B8F6DD]/50 text-[#B8F6DD]" : "border-white/15 text-[#8B989E]"}`}>
                  <span className="pointer-events-none block text-center py-1.5">+ Add model{providers.length ? " (or drag a provider here)" : ""}</span>
                  <select className="absolute inset-0 w-full opacity-0 cursor-pointer" value="" aria-label={`Add a model to ${r.name}`}
                    onChange={(e) => { if (e.target.value) addStep(r.name, e.target.value); }}>
                    <option value="">Add a step from…</option>
                    {providers.filter((p) => !p.disabled).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>
                <div className="flex items-center gap-2 text-[11.5px] text-[#65737B]">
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

      {showStats && <Stats stats={stats} period={period} setPeriod={setPeriod} network={network} />}
      <div className="text-[11.5px] text-[#65737B] border-t border-white/10 pt-2 overflow-x-auto whitespace-nowrap">
        curl https://verxl.com/v1/chat/completions -H "Authorization: Bearer $VERXL_API_KEY" -H "X-Title: my-app" -d '{`{"model": "${routes[0]?.name || "your-route"}", "messages": [...]}`}'
        <span className="ml-3">⇥ skip when busy · ⧗ wait · response header X-Verxl-Served-By names the model that answered</span>
      </div>
      <AdminPanel api={api} initial={adminCfg} onChange={load} />
    </div>
  );
};

/** Hidden admin-only publisher: turn any personal provider (including non-Ollama local) or route into a public Verxl model. */
const AdminPublishBox: React.FC<{
  api: Api;
  target: { kind: "provider"; provider: Provider } | { kind: "route"; route: Route };
  discoveredModels: string[];
  ctxMap: Record<string, number>;
  onClose: () => void;
  onPublished: (msg: string) => void;
  onError: (msg: string) => void;
}> = ({ api, target, discoveredModels, ctxMap, onClose, onPublished, onError }) => {
  const isProv = target.kind === "provider";
  const prov = isProv ? target.provider : null;
  const route = !isProv ? target.route : null;
  const guessModel = isProv
    ? (discoveredModels[0] || (prov!.preset === "local" && /8095|deepseek|flash/i.test(`${prov!.name} ${prov!.base_url}`) ? "deepseek-v4.1-flash-abliterated" : ""))
    : route!.name;
  const guessCtx = isProv
    ? contextOf(guessModel || prov!.name, ctxMap[guessModel])
    : routeContext(route!.steps, route!.settings, ctxMap);

  const [pubName, setPubName] = useState(isProv ? prov!.name : `Route: ${route!.name}`);
  const [modelId, setModelId] = useState(guessModel);
  const [upstreamModel, setUpstreamModel] = useState(guessModel);
  const [displayName, setDisplayName] = useState(guessModel || (isProv ? prov!.name : route!.name));
  const [ctxWindow, setCtxWindow] = useState(String(guessCtx || 128000));
  const [inPrice, setInPrice] = useState("0");
  const [outPrice, setOutPrice] = useState("0");
  const [official, setOfficial] = useState(false);
  const [thinks, setThinks] = useState(true);
  const [tools, setTools] = useState(true);
  const [busy, setBusy] = useState(false);

  const pickModel = (m: string) => {
    setModelId(m);
    setUpstreamModel(m);
    setDisplayName(m);
    setCtxWindow(String(contextOf(m, ctxMap[m])));
  };

  const publish = async () => {
    if (!modelId.trim()) { onError("Enter a public model ID."); return; }
    setBusy(true);
    try {
      await api("/api/admin/models", {
        method: "PUT",
        body: JSON.stringify({
          provider: {
            name: pubName.trim() || modelId.trim(),
            base_url: isProv ? prov!.base_url : `route:${route!.name}`,
            ...(isProv ? { from_routing_provider_id: prov!.id } : {}),
            is_official_bridge: official,
            status: "ACTIVE",
            models: [{
              model_id: modelId.trim(),
              name: displayName.trim() || modelId.trim(),
              upstream_model: upstreamModel.trim() || modelId.trim(),
              context_window: Math.max(1024, Number(ctxWindow) || 128000),
              prompt_rate: Math.max(0, Number(inPrice) || 0),
              completion_rate: Math.max(0, Number(outPrice) || 0),
              allow_thinking: thinks,
              allow_tools: tools,
            }],
          },
        }),
      });
      onPublished(`Published ${modelId.trim()} (${official ? "official provider" : "community provider"}). Live on /v1 within 10s.`);
    } catch (e: any) {
      onError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`${C.box} p-3 sm:p-4 space-y-2.5 bg-[#070A0F] border-[#c9b8f6]/45`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] px-1.5 py-0.5 bg-[#c9b8f6]/15 text-[#c9b8f6]">Admin</span>
        <span className="text-[13px] text-[#F3F6F5]">Publish {isProv ? prov!.name : `route ${route!.name}`} to Verxl</span>
        <span className="text-[11px] text-[#65737B] truncate">
          {isProv ? (prov!.preset === "local" ? `non-Ollama self-hosted (${prov!.base_url}) via your device relay` : prov!.base_url) : `route:${route!.name}`}
        </span>
        <button type="button" className={`${C.icon} ml-auto`} title="Close" aria-label="Close" onClick={onClose}>×</button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <button type="button" onClick={() => setOfficial(true)}
          className={`px-2.5 py-1 text-[11.5px] border rounded-[2px] ${official ? "border-[#9ab8d9] bg-[#9ab8d9]/15 text-[#9ab8d9]" : "border-white/10 text-[#8B989E] hover:text-[#F3F6F5]"}`}>
          Official provider
        </button>
        <button type="button" onClick={() => setOfficial(false)}
          className={`px-2.5 py-1 text-[11.5px] border rounded-[2px] ${!official ? "border-[#B8F6DD] bg-[#B8F6DD]/15 text-[#B8F6DD]" : "border-white/10 text-[#8B989E] hover:text-[#F3F6F5]"}`}>
          Verxl / Community provider
        </button>
        {discoveredModels.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 ml-auto">
            <span className="text-[11px] text-[#65737B]">detected:</span>
            {discoveredModels.slice(0, 6).map((m) => (
              <button key={m} type="button" onClick={() => pickModel(m)}
                className={`px-1.5 py-0.5 text-[11px] font-mono border rounded-[2px] ${modelId === m ? "border-[#B8F6DD]/60 text-[#B8F6DD]" : "border-white/10 text-[#8B989E] hover:text-white"}`}>
                {m}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <label className="space-y-0.5"><span className={C.label}>Provider label</span><input className={`${C.input} w-full`} value={pubName} onChange={(e) => setPubName(e.target.value)} /></label>
        <label className="space-y-0.5"><span className={C.label}>Public model ID</span><input className={`${C.input} w-full`} value={modelId} onChange={(e) => { setModelId(e.target.value); if (!displayName || displayName === modelId) setDisplayName(e.target.value); if (!upstreamModel || upstreamModel === modelId) setUpstreamModel(e.target.value); }} placeholder="deepseek-v4.1-flash-abliterated" /></label>
        <label className="space-y-0.5"><span className={C.label}>Upstream model</span><input className={`${C.input} w-full`} value={upstreamModel} onChange={(e) => setUpstreamModel(e.target.value)} /></label>
        <label className="space-y-0.5"><span className={C.label}>Context ({fmtCtx(Number(ctxWindow) || 0)})</span><input className={`${C.input} w-full`} inputMode="numeric" value={ctxWindow} onChange={(e) => setCtxWindow(e.target.value.replace(/\D/g, ""))} /></label>
        <label className="space-y-0.5"><span className={C.label}>In $/1M</span><input className={`${C.input} w-full`} inputMode="decimal" value={inPrice} onChange={(e) => setInPrice(e.target.value)} /></label>
        <label className="space-y-0.5"><span className={C.label}>Out $/1M</span><input className={`${C.input} w-full`} inputMode="decimal" value={outPrice} onChange={(e) => setOutPrice(e.target.value)} /></label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-1.5 text-[11.5px] text-[#C9D3D1]"><input type="checkbox" checked={thinks} onChange={(e) => setThinks(e.target.checked)} className="accent-[#B8F6DD]" />Thinks</label>
        <label className="flex items-center gap-1.5 text-[11.5px] text-[#C9D3D1]"><input type="checkbox" checked={tools} onChange={(e) => setTools(e.target.checked)} className="accent-[#B8F6DD]" />Tools</label>
        <button type="button" disabled={busy} onClick={() => void publish()}
          className="px-3 py-1 text-[11.5px] rounded-[2px] bg-[#B8F6DD] text-[#070A0F] border border-[#B8F6DD] hover:bg-[#d2fbe9] disabled:opacity-40">
          {busy ? "Publishing…" : "Publish to Verxl"}
        </button>
        <button type="button" className={C.btn} onClick={onClose}>Cancel</button>
        <a href="/console?admin=models" className="ml-auto text-[11.5px] text-[#8B989E] hover:text-[#B8F6DD] underline">Manage all published models →</a>
      </div>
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
  const [preset, setPreset] = useState(provider?.preset || "");
  const [name, setName] = useState(provider?.name || "");
  const [base, setBase] = useState(provider?.base_url || "");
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

  const choices = Object.entries(presets).filter(([k]) => k !== "verxl" || !hasVerxl);
  const groups: [string, string, [string, Preset][]][] = [
    ["Verxl", "Billed from your verxl balance. Nothing to set up.", choices.filter(([k]) => k === "verxl")],
    ["Sign in", "Use a subscription you already pay for.", choices.filter(([, v]) => v.signin)],
    ["API key", "Paste a key from the provider. It is encrypted and never shown again.", choices.filter(([k, v]) => k !== "verxl" && k !== "custom" && k !== "local" && !v.signin)],
    ["Self-hosted & custom", "Your own local model server (personal routes only) or any remote OpenAI-compatible URL.", choices.filter(([k]) => k === "local" || k === "custom")],
  ];
  const shell = (body: React.ReactNode) => (
    <div className={`${C.box} p-3 sm:p-4 space-y-3 bg-[#070A0F] border-[#B8F6DD]/30`}>
      <div className="flex items-center gap-2">
        {!provider && preset && <button type="button" className={C.btn} onClick={() => setPreset("")}>← All providers</button>}
        <span className="text-[13px] text-[#F3F6F5]">{provider ? `Edit ${provider.name}` : preset ? `Add ${pre?.name || "provider"}` : "Add a provider"}</span>
        <button type="button" className={`${C.icon} ml-auto`} title="Close" aria-label="Close" onClick={() => onDone()}>×</button>
      </div>
      {body}
    </div>
  );

  if (!provider && !preset) return shell(
    <div className="space-y-3">
      {groups.filter(([, , list]) => list.length).map(([title, hint, list]) => (
        <div key={title}>
          <div className="flex flex-wrap items-baseline gap-x-2"><span className={C.label}>{title}</span><span className="text-[12px] text-[#65737B]">{hint}</span></div>
          <div className="mt-1.5 grid gap-1.5 [grid-template-columns:repeat(auto-fill,minmax(160px,1fr))]">
            {list.map(([k, v]) => (
              <button key={k} type="button" onClick={() => setPreset(k)}
                className={`${C.box} text-left px-3 py-2 hover:border-[#B8F6DD]/60 hover:bg-white/[0.02]`}>
                <div className="text-[12px] text-[#F3F6F5]">{v.name}</div>
                <div className="text-[11.5px] text-[#65737B] truncate">{k === "verxl" ? "verxl models · billed" : v.signin ? "sign in" : k === "local" ? "localhost · personal only" : k === "custom" ? "your URL" : v.key_optional ? "key optional" : "API key"}</div>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );

  return shell(
    <div className="space-y-2 max-w-xl">
      {isSignin && (!provider ? (
        <SignIn api={api} note={pre?.note} onDone={onDone} onError={onError} onCancel={() => onDone()} />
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
      <input className={`${C.input} w-full`} placeholder={`Name (${pre?.name || "provider"})`} value={name} onChange={(e) => setName(e.target.value)} />
      {!isVerxl && <input className={`${C.input} w-full`} placeholder={(provider?.preset || preset) === "local" ? "http://127.0.0.1:8095/v1" : "https://…/v1"} value={base} onChange={(e) => setBase(e.target.value)} disabled={!provider && preset !== "custom" && preset !== "local" && Boolean(pre?.base_url)} />}
      {!isVerxl && <input className={`${C.input} w-full`} type="password" autoComplete="off" placeholder={provider?.has_key ? `key ••${provider.key_last4} (type to replace)` : pre?.key_optional ? "API key (optional)" : "API key"} value={key} onChange={(e) => setKey(e.target.value)} />}
      {!isVerxl && (
        <div className="flex items-center gap-1" title="Your own caps, so a free account isn't overused">
          <span className={`${C.label} whitespace-nowrap`}>optional limits</span>
          {(["per_min", "per_hour", "per_day"] as const).map((c) => (
            <input key={c} className={`${C.input} w-full`} inputMode="numeric" placeholder={c === "per_min" ? "/min" : c === "per_hour" ? "/h" : "/day"} value={caps[c]}
              onChange={(e) => setCaps((x) => ({ ...x, [c]: e.target.value.replace(/\D/g, "") }))} />
          ))}
        </div>
      )}
      {pre?.note && !provider && <p className="text-[11.5px] text-[#65737B]">{pre.note}</p>}
      <div className="flex gap-1.5">
        <button type="button" className="px-3 py-1 text-[11.5px] rounded-[2px] bg-[#B8F6DD] text-[#070A0F] border border-[#B8F6DD] hover:bg-[#d2fbe9] disabled:opacity-40" disabled={busy} onClick={save}>{provider ? "Save" : `Add ${pre?.name || "provider"}`}</button>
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
      {note && <p className="text-[11.5px] text-[#65737B]">{note}</p>}
      {state === "idle" && <button type="button" className={`${C.btn} bg-[#5F8A7A] text-[#070A0F] border-[#5F8A7A] w-full`} onClick={start}>{label}</button>}
      {state === "waiting" && code && (
        <div className="space-y-1">
          <p className="text-[12px] text-[#8B989E]">Open the link, sign in, and enter this code. It's valid for 15 minutes.</p>
          <a href={code.verify_url} target="_blank" rel="noreferrer" className="block font-mono text-[12px] text-[#B8F6DD] underline break-all">{code.verify_url}</a>
          <div className="font-mono text-[18px] text-[#F3F6F5] select-all">{code.user_code}</div>
          <p className="text-[11.5px] text-[#65737B]">Waiting for you to approve… If ChatGPT says device sign-in is off, enable it under ChatGPT → Settings → Security first.</p>
          <button type="button" className={C.btn} onClick={() => { stop.current = true; setState("idle"); setCode(null); onCancel(); }}>Cancel</button>
        </div>
      )}
    </div>
  );
};

/** Hidden unless the signed-in user is the admin: which provider types verxl's own servers may call. */
const AdminPanel: React.FC<{ api: Api; initial?: any; onChange: () => void }> = ({ api, initial, onChange }) => {
  type Adm = { disabled_presets: string[]; personal_admin: boolean; personal_emails: string[]; presets: Record<string, string> };
  const [a, setA] = useState<Adm | null>(initial || null);
  const [err, setErr] = useState<string | null>(null);
  const [friend, setFriend] = useState("");
  const save = async (patch: Partial<Adm>) => {
    if (!a) return;
    setA({ ...a, ...patch }); setErr(null);
    try { const j = await api("/api/routing/admin", { method: "PUT", body: JSON.stringify(patch) }); setA((x) => (x ? { ...x, ...j } : x)); onChange(); }
    catch (e: any) { setErr(e.message); }
  };
  useEffect(() => { if (initial?.is_admin) setA(initial); }, [initial]);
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
        <p className="text-[12px] text-[#8B989E]">Their provider calls (ChatGPT included) go through the relay, with Cloudflare as backup. Everyone else uses Cloudflare.</p>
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
      <p className="mt-1 text-[12px] text-[#8B989E]">For users on Cloudflare: unticked types stop running on verxl's servers and work only from their own device (Verxl chat and the app). ChatGPT is always on-device for them. You and people on the relay are not affected.</p>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {Object.entries(a.presets).filter(([k]) => k !== "custom" && k !== "chatgpt" && k !== "local").map(([k, name]) => {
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

// Stats: what happened to your calls, in plain words. Summary first, then anything that needs attention,
// then day-by-day history, then the detail tables.
const PERIODS: [number, string][] = [[24, "24 h"], [24 * 7, "7 days"], [24 * 30, "30 days"]];
const pctOf = (ok: any, n: any) => {
  const num = Number(n);
  const pass = Number(ok);
  if (!Number.isFinite(num) || num <= 0 || !Number.isFinite(pass)) return null;
  return Math.round((100 * pass) / num);
};
const ago = (v: any) => {
  if (!v) return "never";
  const t = typeof v === "number" ? v * 1000 : Date.parse(v);
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
};
const STATUS: Record<string, { label: string; color: string; glyph: string }> = {
  working: { label: "Working", color: "#B8F6DD", glyph: "●" },
  failing: { label: "Unreliable", color: "#D9C99A", glyph: "!" },
  not_working: { label: "Not working", color: "#D99A9A", glyph: "✕" },
  idle: { label: "Not used", color: "#65737B", glyph: "○" },
};
const Badge: React.FC<{ status?: string; reason?: string }> = ({ status, reason }) => {
  const s = STATUS[status || "idle"] || STATUS.idle;
  return <span className="text-[11.5px] whitespace-nowrap" style={{ color: s.color }} title={reason || s.label}>{s.glyph} {s.label}</span>;
};

const Tile: React.FC<{ label: string; value: React.ReactNode; hint?: string; tone?: string }> = ({ label, value, hint, tone }) => (
  <div className={`${C.box} px-3 py-2 min-w-0`} title={hint}>
    <div className={C.label}>{label}</div>
    <div className="text-[20px] leading-tight tracking-[-0.02em] font-medium" style={{ color: tone || "#F3F6F5" }}>{value}</div>
    {hint && <div className="text-[12px] text-[#65737B] truncate">{hint}</div>}
  </div>
);

const History: React.FC<{ rows: { label: string; ok: number; failed: number }[]; caption: string }> = ({ rows, caption }) => {
  const max = Math.max(1, ...rows.map((r) => r.ok + r.failed));
  if (!rows.length) return <p className="text-[11px] text-[#65737B]">No calls in this period yet.</p>;
  return (
    <div>
      <div className="flex items-end gap-[3px] h-24" role="img" aria-label={caption}>
        {rows.map((r) => (
          <div key={r.label} className="flex-1 min-w-[4px] flex flex-col justify-end h-full"
            title={`${r.label}: ${r.ok} answered, ${r.failed} failed`}>
            <div style={{ height: `${(100 * r.failed) / max}%`, background: "#D99A9A" }} />
            <div style={{ height: `${(100 * r.ok) / max}%`, background: "#7FAE9D" }} />
          </div>
        ))}
      </div>
      <div className="flex justify-between text-[11.5px] text-[#65737B] mt-1">
        <span>{rows[0].label}</span>
        <span><span style={{ color: "#7FAE9D" }}>■</span> answered <span className="ml-2" style={{ color: "#D99A9A" }}>■</span> failed</span>
        <span>{rows[rows.length - 1].label}</span>
      </div>
    </div>
  );
};

const Stats: React.FC<{ stats: any; period: number; setPeriod: (h: number) => void; network: any }> = ({ stats, period, setPeriod, network }) => {
  const th = "text-left text-[11.5px] text-[#65737B] font-normal py-1 pr-3 border-b border-white/10 whitespace-nowrap";
  const td = "py-1 pr-3 border-b border-white/[0.05] text-[11px] text-[#C9D3D1] whitespace-nowrap";
  const num = `${td} font-mono text-right`;
  const tabs = (
    <div className="flex items-center gap-1" role="tablist" aria-label="Period">
      {PERIODS.map(([h, label]) => (
        <button key={h} type="button" role="tab" aria-selected={period === h} onClick={() => setPeriod(h)}
          className={`${C.btn} ${period === h ? "border-[#B8F6DD]/60 text-[#F3F6F5]" : ""}`}>{label}</button>
      ))}
    </div>
  );
  if (!stats) return <div className="border-t border-white/10 pt-2 space-y-2">{tabs}<p className="text-[11px] text-[#65737B]">Loading stats…</p></div>;
  if (stats.error) return <div className="border-t border-white/10 pt-2 space-y-2">{tabs}<p className="text-[11px] text-[#D99A9A]">Couldn't load stats: {stats.error}</p></div>;

  const sum = stats.summary || {};
  const models: any[] = stats.models || [];
  const attention = models.filter((m) => m.status === "not_working" || m.status === "failing");
  const byDay = period > 48;
  const rows = byDay
    ? (stats.daily || []).map((d: any) => ({ label: new Date(d.day).toLocaleDateString(undefined, { day: "numeric", month: "short" }), ok: Number(d.ok), failed: Number(d.failed) }))
    : Object.values((stats.timeline || []).reduce((acc: any, t: any) => {
        const k = new Date(t.hour).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
        acc[k] = acc[k] || { label: k, ok: 0, failed: 0 };
        acc[k].ok += Number(t.ok); acc[k].failed += Number(t.failed);
        return acc;
      }, {})) as any[];
  const periodLabel = PERIODS.find(([h]) => h === period)?.[1] || `${period} h`;
  const success = sum.success_rate == null ? "—" : `${Math.round(100 * sum.success_rate)}%`;
  const netAlerts: any[] = network?.alerts || (network?.models || []).filter((m: any) => m.status === "not_working");

  return (
    <div className="border-t border-white/10 pt-3 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[13px] text-[#F3F6F5]">How your routes did · last {periodLabel}</div>
        {tabs}
      </div>

      <div className="grid gap-2 grid-cols-2 lg:grid-cols-4">
        <Tile label="Requests" value={sum.requests ?? 0} hint={`${sum.served ?? 0} answered · ${sum.failed ?? 0} got no answer`} />
        <Tile label="Answered" value={success} hint="Requests where some step of the route answered"
          tone={sum.success_rate != null && sum.success_rate < 0.9 ? "#D9C99A" : undefined} />
        <Tile label="Typical wait" value={fmtMs(sum.median_ms)} hint="Median time to the first word" />
        <Tile label="Models needing attention" value={attention.length}
          hint={attention.length ? `${sum.not_working || 0} not working · ${sum.failing || 0} unreliable` : "All models in use are answering"}
          tone={sum.not_working ? "#D99A9A" : attention.length ? "#D9C99A" : "#B8F6DD"} />
      </div>

      {attention.length > 0 && (
        <div className="border border-[#D99A9A]/30 bg-[#D99A9A]/[0.04] p-3 space-y-1.5">
          <div className="text-[12.5px] text-[#F3F6F5]">Needs attention</div>
          <p className="text-[11px] text-[#8B989E]">Routes already skip these and use the next step, but every skip costs a little time. Remove them from your routes or swap in another model.</p>
          {attention.map((m) => (
            <div key={`${m.provider_id}|${m.model}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 text-[11px]">
              <Badge status={m.status} reason={m.status_reason} />
              <span className="text-[#F3F6F5]">{m.model}</span>
              <span className="text-[#8B989E]">{m.provider}</span>
              <span className="text-[#C9D3D1]">{m.status_reason}</span>
              <span className="text-[#65737B]">last answer {ago(m.last_ok)}</span>
            </div>
          ))}
        </div>
      )}

      <div>
        <div className={C.label}>History · {byDay ? "per day" : "per hour"}</div>
        <History rows={rows} caption={`Answered and failed calls per ${byDay ? "day" : "hour"}`} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[2fr_1fr]">
        <div className="overflow-x-auto">
          <div className={C.label}>Models</div>
          <table className="w-full border-collapse">
            <thead><tr>
              {[["Model", ""], ["Provider", ""], ["Status", ""], ["Calls", "Tries sent to this model"], ["Answered", "Share of tries that got an answer"],
                ["Typical wait", "Median time to first word"], ["Slowest 10%", "90th percentile time to first word"], ["Rate-limited", "Provider said slow down (HTTP 429)"],
                ["Last answer", ""]].map(([h, t]) => <th key={h} className={th} title={t || undefined}>{h}</th>)}
            </tr></thead>
            <tbody>
              {models.map((m) => (
                <tr key={`${m.provider_id}|${m.model}`}>
                  <td className={`${td} text-[#F3F6F5]`}>{m.model}</td>
                  <td className={td}>{m.provider}</td>
                  <td className={td}><Badge status={m.status} reason={m.status_reason} /></td>
                  <td className={num}>{m.attempts}</td>
                  <td className={num}>{pctOf(m.ok, m.attempts) == null ? "—" : `${pctOf(m.ok, m.attempts)}%`}</td>
                  <td className={num}>{fmtMs(m.ttft_median_ms)}</td>
                  <td className={num}>{fmtMs(m.ttft_p90_ms)}</td>
                  <td className={num}>{Number(m.rate_limited) || "—"}</td>
                  <td className={`${td} text-[#8B989E]`}>{ago(m.last_ok)}</td>
                </tr>
              ))}
              {!models.length && <tr><td className={td} colSpan={9}>No calls through your routes in this period.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="space-y-3 min-w-0">
          <div className="overflow-x-auto">
            <div className={C.label}>Apps</div>
            <table className="w-full border-collapse">
              <thead><tr>{["App", "Answered", "No answer", "Typical wait"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
              <tbody>
                {(stats.apps || []).map((a: any) => (
                  <tr key={a.app}><td className={`${td} text-[#F3F6F5]`}>{a.app}</td><td className={num}>{a.served}</td><td className={num}>{a.failed}</td><td className={num}>{fmtMs(a.median_ms)}</td></tr>
                ))}
                {!(stats.apps || []).length && <tr><td className={td} colSpan={4}>No apps yet. Send an X-Title header to name yours.</td></tr>}
              </tbody>
            </table>
          </div>
          {(stats.recent_failures || []).length > 0 && (
            <div className="space-y-0.5">
              <div className={C.label}>Latest failures</div>
              {(stats.recent_failures || []).slice(0, 8).map((f: any, i: number) => (
                <div key={i} className="text-[12px] text-[#8B989E] truncate" title={f.detail || ""}>
                  <span className="text-[#65737B]">{ago(f.created_at)}</span> · <span className="text-[#D99A9A]">{String(f.outcome).replace(/_/g, " ")}</span> · {f.provider}:{f.model}{f.app ? ` · ${f.app}` : ""}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {network && (
        <div className="border-t border-white/10 pt-3 space-y-2">
          <div className="flex flex-wrap items-baseline gap-2">
            <div className="text-[12.5px] text-[#F3F6F5]">Verxl network · node1</div>
            <span className="text-[12px] text-[#65737B]">Admin only. The free and local models verxl itself runs on{network.updated ? ` · updated ${ago(network.updated)}` : ""}.</span>
          </div>
          {network.error ? <p className="text-[11px] text-[#D99A9A]">{network.error}</p> : (
            <>
              {netAlerts.length > 0 && (
                <div className="border border-[#D99A9A]/30 bg-[#D99A9A]/[0.04] p-2 space-y-1">
                  {netAlerts.map((a: any, i: number) => (
                    <div key={i} className="text-[11px] flex flex-wrap gap-x-2">
                      <Badge status="not_working" reason={a.status_reason} />
                      <span className="text-[#F3F6F5]">{a.model}</span>
                      {a.route && <span className="text-[#8B989E]">pinned in the {a.route} route</span>}
                      <span className="text-[#C9D3D1]">{a.status_reason}</span>
                    </div>
                  ))}
                </div>
              )}
              {(network.daily || []).length > 0 && (
                <History rows={(network.daily || []).map((d: any) => ({ label: new Date(d.day).toLocaleDateString(undefined, { day: "numeric", month: "short" }), ok: d.ok, failed: d.failed }))}
                  caption="node1 answered and failed tries per day" />
              )}
              <div className="overflow-x-auto">
                <table className="w-full border-collapse">
                  <thead><tr>{["Model", "Status", "Tries", "Answered", "Typical wait", "Last answer"].map((h) => <th key={h} className={th}>{h}</th>)}</tr></thead>
                  <tbody>
                    {(network.models || []).map((m: any) => (
                      <tr key={m.model}>
                        <td className={`${td} text-[#F3F6F5]`}>{m.model}</td>
                        <td className={td}><Badge status={m.status} reason={m.status_reason} /></td>
                        <td className={num}>{m.attempts}</td>
                        <td className={num}>{m.success_rate == null ? "—" : `${Math.round(100 * m.success_rate)}%`}</td>
                        <td className={num}>{m.ttft_median == null ? "—" : `${Number(m.ttft_median).toFixed(1)}s`}</td>
                        <td className={`${td} text-[#8B989E]`}>{ago(m.last_ok)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {(network.availability?.failing || []).length > 0 && (
                <p className="text-[12px] text-[#8B989E]">
                  Free models the 6-hourly check dropped ({ago(network.availability.checked)}):{" "}
                  {(network.availability.failing || []).map((f: any) => `${f.model} (${f.why})`).join(" · ")}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
