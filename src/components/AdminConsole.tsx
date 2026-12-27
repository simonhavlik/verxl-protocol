// The admin console (API page → Admin). Overview, the free demo (its model and every conversation), the models Verxl
// publishes (any OpenAI-compatible endpoint or Verxl's own router), logs, provider requests, keys and users.
import React, { useCallback, useEffect, useState } from "react";
import { LayoutDashboard, MessageSquareText, Boxes, ScrollText, Inbox, KeyRound, Users, Plus, Trash2, Save, RefreshCw, Server } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { AdminLogs } from "./AdminLogs";
import { AdminRegistryTab } from "./AdminRegistryTab";
import { AdminUsersTab } from "./AdminUsersTab";

type RoutingProv = { id: string; name: string; preset: string; base_url: string; has_key: boolean; disabled: boolean; cached_models: string[] };
type RoutingRoute = { name: string; steps: { provider_id: string; model: string }[]; settings: any };
type ModelCfg = { model_id: string; name?: string; upstream_model?: string; context_window: number; prompt_rate: number; completion_rate: number; allow_thinking?: boolean; allow_tools?: boolean; description?: string };
type Provider = { id: string; name: string; base_url: string | null; has_key: boolean; is_official_bridge: boolean; status: string; models: ModelCfg[]; earned: number; api_key?: string; from_routing_provider_id?: string; _new?: boolean };
type Section = "overview" | "demo" | "models" | "logs" | "requests" | "keys" | "users";

const OFFICIAL_PRESETS: { label: string; name: string; base_url: string; official: boolean; model?: string; ctx?: number }[] = [
  { label: "DeepSeek", name: "DeepSeek Official", base_url: "https://api.deepseek.com/v1", official: true, model: "deepseek-chat", ctx: 128000 },
  { label: "OpenAI", name: "OpenAI Official", base_url: "https://api.openai.com/v1", official: true, model: "gpt-5", ctx: 400000 },
  { label: "Mistral", name: "Mistral Official", base_url: "https://api.mistral.ai/v1", official: true, model: "mistral-large-latest", ctx: 128000 },
  { label: "Gemini", name: "Google Gemini", base_url: "https://generativelanguage.googleapis.com/v1beta/openai", official: true, model: "gemini-2.5-pro", ctx: 1000000 },
  { label: "xAI", name: "xAI Grok", base_url: "https://api.x.ai/v1", official: true, model: "grok-3", ctx: 256000 },
  { label: "Moonshot", name: "Moonshot Kimi", base_url: "https://api.moonshot.ai/v1", official: true, model: "kimi-k2", ctx: 256000 },
  { label: "OpenRouter", name: "OpenRouter", base_url: "https://openrouter.ai/api/v1", official: false, model: "", ctx: 128000 },
  { label: "Kilo", name: "Kilo Gateway", base_url: "https://api.kilo.ai/api/gateway", official: false, model: "", ctx: 128000 },
  { label: "Self-hosted (non-Ollama)", name: "Self-hosted (bulbasaur)", base_url: "http://127.0.0.1:8095/v1", official: false, model: "deepseek-v4.1-flash-abliterated", ctx: 1048576 },
];

const NAV: { id: Section; label: string; icon: any }[] = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "demo", label: "Free demo", icon: MessageSquareText },
  { id: "models", label: "Published models", icon: Boxes },
  { id: "logs", label: "Logs", icon: ScrollText },
  { id: "requests", label: "Provider requests", icon: Inbox },
  { id: "keys", label: "Demo & grant keys", icon: KeyRound },
  { id: "users", label: "Users", icon: Users },
];
const input = "w-full border border-white/10 bg-[#05070b] px-2.5 py-1.5 text-[12.5px] text-white outline-none focus:border-[#b8f6dd]/50";
const Label: React.FC<{ children: React.ReactNode }> = ({ children }) => <div className="mb-1 text-[11px] text-[#65737b]">{children}</div>;
const Card: React.FC<{ title?: string; hint?: string; right?: React.ReactNode; children: React.ReactNode }> = ({ title, hint, right, children }) => (
  <div className="rounded-[6px] border border-white/10 bg-[#0a0f14]">
    {title && <div className="flex items-start justify-between gap-3 border-b border-white/[0.07] px-4 py-3"><div><div className="text-[14px] text-white">{title}</div>{hint && <div className="mt-0.5 text-[12px] text-[#8b989e]">{hint}</div>}</div>{right}</div>}
    <div className="p-4">{children}</div>
  </div>
);

export const AdminConsole: React.FC<{ keysPanel?: React.ReactNode }> = ({ keysPanel }) => {
  const { token } = useAuth();
  const [sec, setSec] = useState<Section>(() => { const h = (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("admin")) as Section; return NAV.some((n) => n.id === h) ? h : "overview"; });
  const [data, setData] = useState<{ demo_model: string; bonsai_price?: { in: number; out: number }; providers: Provider[]; node1_models: string[]; routing_providers?: RoutingProv[]; routing_routes?: RoutingRoute[] } | null>(null);
  const [stats, setStats] = useState<any>(null);
  const [devices, setDevices] = useState<any[]>([]);
  const [market, setMarket] = useState<any[]>([]);
  const [apps, setApps] = useState<any[]>([]);
  const [catalog, setCatalog] = useState<{ id: string; name: string; kind: string }[]>([]);
  const [msg, setMsg] = useState("");
  const auth = { Authorization: `Bearer ${token}` };

  const load = useCallback(async () => {
    if (!token) return;
    const get = (u: string): Promise<any> => fetch(u, { headers: auth }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const [m, l, d, mk, a, c] = await Promise.all([get("/api/admin/models"), get("/api/admin/logs?type=demo&limit=1"), get("/api/routing/devices"), get("/api/market"), get("/api/admin/providers/applications"), get("/api/catalog")]);
    if (m) setData(m); if (l?.stats) setStats(l.stats); if (d) setDevices(d.devices || []); if (mk) setMarket(mk.models || []); if (a) setApps(a.applications || []); if (c) setCatalog(c.models || []);
  }, [token]); // eslint-disable-line
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { try { const u = new URL(window.location.href); u.searchParams.set("admin", sec); history.replaceState(null, "", u.toString()); } catch {} }, [sec]);
  const flash = (t: string) => { setMsg(t); setTimeout(() => setMsg(""), 2500); };

  const setBonsaiPrice = async (price: { in: number; out: number }) => {
    const r = await fetch("/api/admin/models", { method: "PUT", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ bonsai_price: price }) });
    if (r.ok) { setData((d) => (d ? { ...d, bonsai_price: price } : d)); flash(price.in || price.out ? `Bonsai now costs $${price.in} in and $${price.out} out per 1M tokens.` : "Bonsai is free now."); } else flash("Couldn't change Bonsai's price.");
  };
  const setDemo = async (id: string) => {
    const r = await fetch("/api/admin/models", { method: "PUT", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ demo_model: id }) });
    if (r.ok) { setData((d) => (d ? { ...d, demo_model: id } : d)); flash(`Free demo now runs ${id}.`); } else flash("Couldn't change the demo model.");
  };

  const pending = apps.filter((a) => String(a.status).toUpperCase() === "PENDING").length;
  const sharedOnline = market.reduce((n, m) => n + (m.available || 0), 0);
  const published = (data?.providers || []).filter((p) => p.status === "ACTIVE").reduce((n, p) => n + p.models.length, 0);

  return (
    <div className="grid min-h-[640px] grid-cols-[210px_minmax(0,1fr)] overflow-hidden rounded-[8px] border border-white/10 bg-[#070a0f] font-sans max-md:grid-cols-1">
      <nav className="border-r border-white/[0.07] bg-[#080c10] p-2 max-md:flex max-md:overflow-x-auto max-md:border-b max-md:border-r-0">
        <div className="px-2 pb-2 pt-1 text-[11px] text-[#c9b8f6] max-md:hidden">Admin</div>
        {NAV.map((n) => (
          <button key={n.id} type="button" onClick={() => setSec(n.id)} className={`flex w-full shrink-0 items-center gap-2.5 rounded-[4px] px-2.5 py-2 text-left text-[13px] transition max-md:w-auto ${sec === n.id ? "bg-white/[0.08] text-white" : "text-[#8b989e] hover:bg-white/[0.04] hover:text-white"}`}>
            <n.icon className="h-4 w-4 shrink-0 opacity-80" /><span className="whitespace-nowrap">{n.label}</span>
            {n.id === "requests" && pending > 0 && <span className="ml-auto rounded-full bg-[#c9b8f6] px-1.5 text-[11.5px] text-[#0b0714]">{pending}</span>}
          </button>
        ))}
      </nav>
      <div className="min-w-0 space-y-4 p-5">
        {msg && <div className="rounded-[4px] border border-[#b8f6dd]/30 bg-[#b8f6dd]/[0.06] px-3 py-2 text-[12.5px] text-[#b8f6dd]">{msg}</div>}

        {sec === "overview" && (
          <>
            <div className="grid grid-cols-2 gap-px overflow-hidden rounded-[6px] border border-white/10 bg-white/10 lg:grid-cols-4">
              {[["Demo today", stats?.day ?? "—", `${stats?.ips_day ?? "—"} visitors`, "demo"], ["Demo all time", stats?.total ?? "—", "questions answered", "demo"],
                ["Published models", published, `${(data?.providers || []).length} providers`, "models"], ["Provider requests", pending, pending ? "waiting for you" : "none waiting", "requests"]].map(([k, v, s, go]) => (
                <button key={k as string} type="button" onClick={() => setSec(go as Section)} className="bg-[#0a0f14] p-4 text-left transition hover:bg-[#0d131a]">
                  <div className="text-[11px] text-[#65737b]">{k}</div>
                  <div className="mt-1.5 text-[26px] leading-none text-white">{v}</div>
                  <div className="mt-1.5 text-[11.5px] text-[#8b989e]">{s}</div>
                </button>
              ))}
            </div>
            <div className="grid gap-4 lg:grid-cols-2">
              <Card title="Your machines" hint="Devices that carry your routes. bulbasaur runs the headless node." right={<button type="button" onClick={() => void load()} className="text-[#8b989e] hover:text-white" aria-label="Refresh"><RefreshCw className="h-4 w-4" /></button>}>
                {devices.length ? devices.map((d) => (
                  <div key={d.id} className="flex items-center justify-between border-b border-white/[0.05] py-2 last:border-0">
                    <span className="flex items-center gap-2 text-[13px] text-white"><span className={`h-2 w-2 rounded-full ${d.online ? "bg-[#b8f6dd]" : "bg-white/20"}`} />{d.name}<span className="text-[12px] text-[#65737b]">{d.platform}</span></span>
                    <span className="text-[11px] text-[#8b989e]">{d.online ? "online" : "offline"} · {d.served || 0} carried</span>
                  </div>
                )) : <div className="text-[12.5px] text-[#8b989e]">No machines connected.</div>}
              </Card>
              <Card title="Free demo" hint="What strangers on verxl.com and simonhavlik.com talk to.">
                <div className="flex items-center justify-between"><span className="text-[13px] text-white">{data?.demo_model || "…"}</span><button type="button" onClick={() => setSec("demo")} className="text-[12px] text-[#b8f6dd] hover:underline">Change or read conversations →</button></div>
                <div className="mt-3 text-[12px] text-[#8b989e]">Shared by people right now: <span className="text-white">{sharedOnline}</span> live sharers across {market.filter((m) => m.available).length} models.</div>
              </Card>
            </div>
          </>
        )}

        {sec === "demo" && (
          <>
            <Card title="Demo model" hint="Signed-out visitors get this model, rate-limited per IP. Requests for the old demo ids follow it.">
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-[280px] flex-1">
                  <Label>Model</Label>
                  <select value={data?.demo_model || ""} onChange={(e) => void setDemo(e.target.value)} className={input}>
                    {data?.demo_model && !catalog.some((c) => c.id === data.demo_model) && <option value={data.demo_model}>{data.demo_model}</option>}
                    {["verxl", "official", "provider", "shared"].map((k) => { const items = catalog.filter((c) => c.kind === k && !c.id.startsWith("local/")); return items.length ? <optgroup key={k} label={k}>{items.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.id})</option>)}</optgroup> : null; })}
                  </select>
                </div>
                <div className="text-[12px] text-[#8b989e]">To demo something else, publish it under Published models first.</div>
              </div>
            </Card>
            <Card title="Bonsai price" hint="USD per 1M tokens for signed-in use. 0 and 0 makes it free, with no balance needed.">
              <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); void setBonsaiPrice({ in: Number(f.get("in")) || 0, out: Number(f.get("out")) || 0 }); }}>
                <div><Label>Input</Label><input name="in" key={`i${data?.bonsai_price?.in}`} defaultValue={data?.bonsai_price?.in ?? 0} inputMode="decimal" className={`${input} w-28`} /></div>
                <div><Label>Output</Label><input name="out" key={`o${data?.bonsai_price?.out}`} defaultValue={data?.bonsai_price?.out ?? 0} inputMode="decimal" className={`${input} w-28`} /></div>
                <button type="submit" className="border border-[#b8f6dd]/50 px-3 py-2 text-[12px] text-[#b8f6dd] hover:bg-[#b8f6dd]/10">Save price</button>
                <span className="text-[12px] text-[#8b989e]">{data?.bonsai_price && (data.bonsai_price.in || data.bonsai_price.out) ? "Billed" : "Free right now"}</span>
              </form>
            </Card>
            <div><div className="mb-2 text-[14px] text-white">Every demo conversation</div><AdminLogs initialType="demo" lockType /></div>
          </>
        )}

        {sec === "models" && data && <PublishedModels data={data} auth={auth} reload={load} flash={flash} />}
        {sec === "logs" && <AdminLogs />}
        {sec === "requests" && <AdminRegistryTab />}
        {sec === "keys" && (keysPanel || <div className="text-[13px] text-[#8b989e]">Keys load with your session.</div>)}
        {sec === "users" && <AdminUsersTab />}
      </div>
    </div>
  );
};

const PublishedModels: React.FC<{ data: { providers: Provider[]; node1_models: string[]; routing_providers?: RoutingProv[]; routing_routes?: RoutingRoute[] }; auth: Record<string, string>; reload: () => Promise<void>; flash: (t: string) => void }> = ({ data, auth, reload, flash }) => {
  const [list, setList] = useState<Provider[]>(data.providers);
  const [open, setOpen] = useState<string | null>(null);
  const [showRoutingPick, setShowRoutingPick] = useState(false);
  useEffect(() => setList(data.providers), [data.providers]);
  const upd = (id: string, patch: Partial<Provider>) => setList((l) => l.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  const updModel = (id: string, i: number, patch: Partial<ModelCfg>) => setList((l) => l.map((p) => (p.id === id ? { ...p, models: p.models.map((m, j) => (j === i ? { ...m, ...patch } : m)) } : p)));
  const add = (node1: boolean) => {
    const id = `new-${Date.now()}`;
    setList((l) => [{ id, _new: true, name: node1 ? "Verxl node1" : "New provider", base_url: node1 ? "node1" : "https://", has_key: false, is_official_bridge: !node1, status: "ACTIVE", earned: 0,
      models: [{ model_id: node1 ? "verxl-fast" : "", name: node1 ? "Verxl Fast" : "", upstream_model: node1 ? data.node1_models.find((m) => m === "fast") || data.node1_models[0] || "" : "", context_window: 32768, prompt_rate: 0.05, completion_rate: 0.1, allow_thinking: true, allow_tools: true }] }, ...l]);
    setOpen(id);
  };
  const addPreset = (pre: (typeof OFFICIAL_PRESETS)[number]) => {
    const id = `new-${Date.now()}`;
    setList((l) => [{ id, _new: true, name: pre.name, base_url: pre.base_url, has_key: false, is_official_bridge: pre.official, status: "ACTIVE", earned: 0,
      models: [{ model_id: pre.model || "", name: pre.model ? pre.model : "", upstream_model: pre.model || "", context_window: pre.ctx || 128000, prompt_rate: 0, completion_rate: 0, allow_thinking: true, allow_tools: true }] }, ...l]);
    setOpen(id);
  };
  const addFromRoutingProvider = (rp: RoutingProv) => {
    const id = `new-${Date.now()}`;
    const m0 = rp.cached_models[0] || (rp.preset === "local" && /8095|deepseek|flash/i.test(`${rp.name} ${rp.base_url}`) ? "deepseek-v4.1-flash-abliterated" : "");
    const ctx = /deepseek-v4/i.test(`${rp.name} ${m0}`) ? 1048576 : 128000;
    setList((l) => [{ id, _new: true, name: rp.name, base_url: rp.base_url, has_key: rp.has_key, from_routing_provider_id: rp.id, is_official_bridge: false, status: "ACTIVE", earned: 0,
      models: [{ model_id: m0, name: m0 || rp.name, upstream_model: m0, context_window: ctx, prompt_rate: 0, completion_rate: 0, allow_thinking: true, allow_tools: true }] }, ...l]);
    setShowRoutingPick(false);
    setOpen(id);
  };
  const addFromRoutingRoute = (rr: RoutingRoute) => {
    const id = `new-${Date.now()}`;
    setList((l) => [{ id, _new: true, name: `Route: ${rr.name}`, base_url: `route:${rr.name}`, has_key: true, is_official_bridge: false, status: "ACTIVE", earned: 0,
      models: [{ model_id: rr.name, name: rr.name, upstream_model: rr.name, context_window: 128000, prompt_rate: 0, completion_rate: 0, allow_thinking: true, allow_tools: true }] }, ...l]);
    setShowRoutingPick(false);
    setOpen(id);
  };
  const save = async (p: Provider) => {
    const r = await fetch("/api/admin/models", { method: "PUT", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ provider: { ...p, id: p._new ? undefined : p.id } }) });
    const j: any = await r.json().catch(() => ({}));
    if (r.ok) { flash(`Saved ${p.name}. Live on /v1 within 10 seconds.`); await reload(); } else flash(j.error || "Save failed.");
  };
  const del = async (p: Provider) => {
    if (p._new) { setList((l) => l.filter((x) => x.id !== p.id)); return; }
    if (!window.confirm(`Delete ${p.name} and its ${p.models.length} model(s)? This can't be undone.`)) return;
    const r = await fetch(`/api/admin/models?id=${encodeURIComponent(p.id)}`, { method: "DELETE", headers: auth });
    if (r.ok) { flash(`Deleted ${p.name}.`); await reload(); }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><div className="text-[15px] text-white">Published models</div><div className="text-[12.5px] text-[#8b989e]">Anything here is callable by everyone on /v1 at the price you set — including non-Ollama self-hosted models on your device, official bridges, node1, or your Routing providers/routes.</div></div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setShowRoutingPick((v) => !v)} className="flex items-center gap-1.5 bg-[#c9b8f6] px-3 py-1.5 text-[12.5px] font-medium text-[#0b0714] hover:bg-white"><Plus className="h-3.5 w-3.5" />From your Routing</button>
          <button type="button" onClick={() => add(true)} className="flex items-center gap-1.5 bg-[#b8f6dd] px-3 py-1.5 text-[12.5px] font-medium text-[#07110d] hover:bg-white"><Server className="h-3.5 w-3.5" />Publish from node1</button>
          <button type="button" onClick={() => add(false)} className="flex items-center gap-1.5 border border-white/15 px-3 py-1.5 text-[12.5px] text-white hover:border-white/40"><Plus className="h-3.5 w-3.5" />Any endpoint</button>
        </div>
      </div>
      {/* Quick official & self-hosted provider buttons */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] text-[#65737b] mr-1">Quick add:</span>
        {OFFICIAL_PRESETS.map((pre) => (
          <button key={pre.label} type="button" onClick={() => addPreset(pre)}
            className="rounded-[3px] border border-white/10 bg-[#0a0f14] px-2 py-1 text-[11.5px] text-[#c9d3d1] hover:border-[#b8f6dd]/50 hover:text-white">
            + {pre.label}
          </button>
        ))}
      </div>
      {showRoutingPick && (
        <div className="rounded-[6px] border border-[#c9b8f6]/35 bg-[#0a0f14] p-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[12.5px] text-white">Publish from your personal Routing (admin only)</span>
            <button type="button" onClick={() => setShowRoutingPick(false)} className="text-[12px] text-[#8b989e] hover:text-white">Close</button>
          </div>
          {(data.routing_providers || []).length > 0 && (
            <div>
              <Label>Personal providers (BYOK & non-Ollama self-hosted)</Label>
              <div className="flex flex-wrap gap-1.5">
                {(data.routing_providers || []).map((rp) => (
                  <button key={rp.id} type="button" onClick={() => addFromRoutingProvider(rp)}
                    className="rounded-[3px] border border-white/15 px-2.5 py-1.5 text-left text-[12px] text-white hover:border-[#b8f6dd]">
                    <span>{rp.name}</span> <span className="text-[11px] text-[#65737b]">({rp.preset === "local" ? rp.base_url : rp.preset})</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {(data.routing_routes || []).length > 0 && (
            <div>
              <Label>Personal routes</Label>
              <div className="flex flex-wrap gap-1.5">
                {(data.routing_routes || []).map((rr) => (
                  <button key={rr.name} type="button" onClick={() => addFromRoutingRoute(rr)}
                    className="rounded-[3px] border border-white/15 px-2.5 py-1.5 text-[12px] text-[#b8f6dd] hover:border-[#b8f6dd]">
                    route: {rr.name} <span className="text-[11px] text-[#65737b]">({rr.steps.length} steps)</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      {data.node1_models.length > 0 && <div className="text-[11px] text-[#65737b]">node1 serves: {data.node1_models.join(" · ")}</div>}
      {list.map((p) => {
        const isOpen = open === p.id;
        return (
          <div key={p.id} className="rounded-[6px] border border-white/10 bg-[#0a0f14]">
            <button type="button" onClick={() => setOpen(isOpen ? null : p.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left">
              <span className={`h-2 w-2 rounded-full ${p.status === "ACTIVE" ? "bg-[#b8f6dd]" : "bg-white/20"}`} />
              <span className="text-[13.5px] text-white">{p.name}</span>
              {p.is_official_bridge && <span className="bg-[#9ab8d9]/12 px-1.5 text-[11.5px] text-[#9ab8d9]">official</span>}
              <span className="truncate text-[11px] text-[#65737b]">{p.base_url === "node1" ? "node1 router" : p.base_url}</span>
              <span className="ml-auto truncate text-[11px] text-[#8b989e]">{p.models.map((m) => m.model_id).join(", ") || "no models"}</span>
            </button>
            {isOpen && (
              <div className="space-y-4 border-t border-white/[0.07] p-4">
                <div className="grid gap-3 md:grid-cols-[1fr_1.4fr_1fr_auto]">
                  <div><Label>Name</Label><input className={input} value={p.name} onChange={(e) => upd(p.id, { name: e.target.value })} /></div>
                  <div><Label>Endpoint</Label>
                    <select className={input} value={p.base_url === "node1" ? "node1" : (p.base_url || "").startsWith("route:") ? "route" : /^https?:\/\/(127\.0\.0\.1|localhost)/i.test(p.base_url || "") ? "local" : "url"}
                      onChange={(e) => {
                        const v = e.target.value;
                        upd(p.id, { base_url: v === "node1" ? "node1" : v === "local" ? "http://127.0.0.1:8095/v1" : v === "route" ? `route:${(data.routing_routes || [])[0]?.name || ""}` : "https://" });
                      }}>
                      <option value="node1">Verxl node1 router (bulbasaur)</option>
                      <option value="local">Self-hosted on your device (non-Ollama, via relay)</option>
                      <option value="route">Your personal route (route:name)</option>
                      <option value="url">OpenAI-compatible URL</option>
                    </select>
                    {p.base_url !== "node1" && <input className={`${input} mt-1.5`} value={p.base_url || ""} onChange={(e) => upd(p.id, { base_url: e.target.value })} placeholder="https://api.example.com/v1 or http://127.0.0.1:8095/v1" />}
                  </div>
                  <div><Label>API key {p.from_routing_provider_id ? "(from Routing)" : p.has_key ? "(stored)" : ""}</Label>{p.base_url === "node1" || (p.base_url || "").startsWith("route:") ? <div className="py-1.5 text-[12px] text-[#8b989e]">{p.base_url === "node1" ? "Uses the server's node1 key" : "Uses the route's own keys"}</div> : <input className={input} type="password" value={p.api_key || ""} onChange={(e) => upd(p.id, { api_key: e.target.value })} placeholder={p.from_routing_provider_id ? "copied from Routing on save" : p.has_key ? "leave empty to keep" : "sk-… (optional for local)"} />}</div>
                  <div><Label>Status</Label>
                    <select className={input} value={p.status} onChange={(e) => upd(p.id, { status: e.target.value })}><option value="ACTIVE">Live</option><option value="PAUSED">Paused</option></select>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => upd(p.id, { is_official_bridge: true })} className={`rounded-[3px] border px-2.5 py-1 text-[12px] ${p.is_official_bridge ? "border-[#9ab8d9] bg-[#9ab8d9]/15 text-[#9ab8d9]" : "border-white/10 text-[#8b989e] hover:text-white"}`}>Official provider</button>
                  <button type="button" onClick={() => upd(p.id, { is_official_bridge: false })} className={`rounded-[3px] border px-2.5 py-1 text-[12px] ${!p.is_official_bridge ? "border-[#b8f6dd] bg-[#b8f6dd]/15 text-[#b8f6dd]" : "border-white/10 text-[#8b989e] hover:text-white"}`}>Verxl / Community provider</button>
                </div>
                <div className="space-y-2">
                  <Label>Models</Label>
                  {p.models.map((m, i) => (
                    <div key={i} className="grid items-end gap-2 rounded-[4px] border border-white/[0.07] p-2.5 md:grid-cols-[1.2fr_1.2fr_1.2fr_.8fr_.7fr_.7fr_auto]">
                      <div><Label>Public id</Label><input className={input} value={m.model_id} onChange={(e) => updModel(p.id, i, { model_id: e.target.value })} placeholder="verxl-fast" /></div>
                      <div><Label>Display name</Label><input className={input} value={m.name || ""} onChange={(e) => updModel(p.id, i, { name: e.target.value })} /></div>
                      <div><Label>Upstream model</Label>
                        {p.base_url === "node1" && data.node1_models.length ? (
                          <select className={input} value={m.upstream_model || ""} onChange={(e) => updModel(p.id, i, { upstream_model: e.target.value })}>{data.node1_models.map((x) => <option key={x}>{x}</option>)}</select>
                        ) : <input className={input} value={m.upstream_model || ""} onChange={(e) => updModel(p.id, i, { upstream_model: e.target.value })} placeholder="same as public id" />}
                      </div>
                      <div><Label>Context</Label><input className={input} type="number" value={m.context_window} onChange={(e) => updModel(p.id, i, { context_window: Number(e.target.value) })} /></div>
                      <div><Label>In $/1M</Label><input className={input} type="number" step="0.01" value={m.prompt_rate} onChange={(e) => updModel(p.id, i, { prompt_rate: Number(e.target.value) })} /></div>
                      <div><Label>Out $/1M</Label><input className={input} type="number" step="0.01" value={m.completion_rate} onChange={(e) => updModel(p.id, i, { completion_rate: Number(e.target.value) })} /></div>
                      <div className="flex items-center gap-3 pb-1.5">
                        <label className="flex items-center gap-1 text-[11px] text-[#a9b6b2]"><input type="checkbox" checked={Boolean(m.allow_thinking)} onChange={(e) => updModel(p.id, i, { allow_thinking: e.target.checked })} />thinks</label>
                        <label className="flex items-center gap-1 text-[11px] text-[#a9b6b2]"><input type="checkbox" checked={Boolean(m.allow_tools)} onChange={(e) => updModel(p.id, i, { allow_tools: e.target.checked })} />tools</label>
                        <button type="button" onClick={() => setList((l) => l.map((x) => (x.id === p.id ? { ...x, models: x.models.filter((_, j) => j !== i) } : x)))} className="text-[#65737b] hover:text-[#e39a9a]" aria-label="Remove model"><Trash2 className="h-3.5 w-3.5" /></button>
                      </div>
                    </div>
                  ))}
                  <button type="button" onClick={() => upd(p.id, { models: [...p.models, { model_id: "", name: "", context_window: 32768, prompt_rate: 0.05, completion_rate: 0.1 }] })} className="text-[12px] text-[#b8f6dd] hover:underline">+ Add a model</button>
                </div>
                <div className="flex items-center gap-3 border-t border-white/[0.07] pt-3">
                  <button type="button" onClick={() => void save(p)} className="flex items-center gap-1.5 bg-[#b8f6dd] px-4 py-2 text-[13px] font-medium text-[#07110d] hover:bg-white"><Save className="h-3.5 w-3.5" />Save and publish</button>
                  <button type="button" onClick={() => void del(p)} className="ml-auto flex items-center gap-1.5 text-[12px] text-[#8b989e] hover:text-[#e39a9a]"><Trash2 className="h-3.5 w-3.5" />Delete provider</button>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
