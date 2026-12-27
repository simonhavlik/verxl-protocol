// The model browser: every model you can call on Verxl, filtered by who runs it, its size, how many people share it,
// what it can do and what it costs, with the price history where there is one. Used as the model picker in Chat and
// Code (modal) and as the model list on the Registry page (inline).
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Search, X, Check, Copy, Users, Cpu, ShieldCheck, Server, Route as RouteIcon, Sparkles, KeyRound, RefreshCw } from "lucide-react";
import { PriceChart, Spark } from "./SharePage";
import { isTempDisabled, TEMP_DISABLED_LABEL } from "../lib/tempModels";
import { contextOf } from "../../functions/api/lib/context";

export type CatalogModel = {
  id: string; name: string; maker: string; kind: "official" | "verxl" | "shared" | "provider" | "route" | "byok";
  params_b: number | null; context: number | null; price_in: number | null; price_out: number | null;
  market_in?: number; market_out?: number; sharers: number; available: boolean;
  history: { at: string; price_in: number; price_out: number; providers: number }[];
  sellers?: { name: string; available: boolean; price_in: number; price_out: number }[];
  uncensored: boolean; tags: string[]; blurb?: string; tier?: string; size_gb?: number; mem_gb?: number; ollama?: string; pick?: boolean;
  reasoning?: boolean; tools?: boolean;
  provider_id?: string; provider_preset?: string; host?: string; live?: boolean;
};

type PersonalProvider = {
  id: string; name: string; preset: string; base_url: string; host: string; online: boolean; error: string | null;
  models: { id: string; ctx: number | null; free: boolean; live: boolean }[];
};

const KINDS: { id: CatalogModel["kind"]; label: string; icon: any; hint: string }[] = [
  { id: "official", label: "Official", icon: ShieldCheck, hint: "Bridges to the model maker's own API." },
  { id: "verxl", label: "Verxl", icon: Server, hint: "Run by Verxl on its own hardware." },
  { id: "shared", label: "Shared by people", icon: Users, hint: "Served from people's own computers. Cheapest sharer answers." },
  { id: "provider", label: "Community providers", icon: Cpu, hint: "Reviewed and approved providers." },
  { id: "route", label: "Your routes", icon: RouteIcon, hint: "Your own providers, in your order. Verxl bills nothing." },
  { id: "byok", label: "Your providers", icon: KeyRound, hint: "Specific models on your own providers (BYOK, ChatGPT, or self-hosted). Verxl bills nothing." },
];
const SIZES: { id: string; label: string; test: (b: number | null) => boolean }[] = [
  { id: "any", label: "Any size", test: () => true },
  { id: "s", label: "Up to 4B", test: (b) => b != null && b <= 4.5 },
  { id: "m", label: "5–12B", test: (b) => b != null && b > 4.5 && b <= 12.5 },
  { id: "l", label: "13–35B", test: (b) => b != null && b > 12.5 && b <= 35 },
  { id: "xl", label: "Over 35B", test: (b) => b != null && b > 35 },
];
const SORTS = [
  { id: "rec", label: "Recommended" }, { id: "cheap", label: "Cheapest" }, { id: "shared", label: "Most shared" },
  { id: "big", label: "Largest" }, { id: "ctx", label: "Longest context" },
] as const;

const usd = (v: number | null | undefined) => (v == null ? "—" : v === 0 ? "free" : `$${v < 0.1 ? v.toFixed(3) : v.toFixed(2)}`);
const ctxLabel = (n: number | null) => (!n ? "—" : n >= 1e6 ? `${(n / 1e6).toFixed(n % 1e6 ? 1 : 0)}M` : `${Math.round(n / 1024)}k`);
const paramLabel = (b: number | null) => (b == null ? "—" : b >= 100 ? `${Math.round(b)}B` : `${b}B`);
const KIND_STYLE: Record<CatalogModel["kind"], string> = {
  official: "text-[#9ab8d9] bg-[#9ab8d9]/10", verxl: "text-[#b8f6dd] bg-[#b8f6dd]/10", shared: "text-[#e8d38a] bg-[#e8d38a]/10",
  provider: "text-[#c9b8f6] bg-[#c9b8f6]/10", route: "text-white bg-white/10", byok: "text-[#b8f6dd] bg-[#b8f6dd]/12",
};

const guessParamsB = (id: string): number | null => {
  const m = id.match(/(?:^|[-_/:\s])(\d+(?:\.\d+)?)b(?=$|[-_/:\s])/i);
  return m ? Number(m[1]) : null;
};

let personalCache: { at: number; token: string; providers: PersonalProvider[] } | null = null;
function usePersonalProviders(token?: string | null) {
  const [providers, setProviders] = useState<PersonalProvider[]>(
    token && personalCache && personalCache.token === token ? personalCache.providers : [],
  );
  const [loading, setLoading] = useState(false);
  const fetchNow = useCallback((force = false) => {
    if (!token) { setProviders([]); return; }
    if (!force && personalCache && personalCache.token === token && Date.now() - personalCache.at < 60000) {
      setProviders(personalCache.providers);
      return;
    }
    setLoading(true);
    fetch("/api/routing/models", { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : { providers: [] }))
      .then((j: any) => {
        const list: PersonalProvider[] = j.providers || [];
        personalCache = { at: Date.now(), token, providers: list };
        setProviders(list);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [token]);
  useEffect(() => { fetchNow(false); }, [fetchNow]);
  return { providers, loading, refresh: () => fetchNow(true) };
}

let cache: { at: number; token: string; models: CatalogModel[] } | null = null;
export function useCatalog(token?: string | null) {
  const [models, setModels] = useState<CatalogModel[] | null>(cache && cache.token === (token || "") ? cache.models : null);
  const [error, setError] = useState("");
  useEffect(() => {
    let dead = false;
    const load = () => fetch("/api/catalog", { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((j: any) => { if (dead) return; cache = { at: Date.now(), token: token || "", models: j.models || [] }; setModels(j.models || []); setError(""); })
      .catch((e) => { if (!dead) setError(String(e.message || e)); });
    if (!cache || cache.token !== (token || "") || Date.now() - cache.at > 20000) void load();
    const t = setInterval(load, 60000);
    return () => { dead = true; clearInterval(t); };
  }, [token]);
  return { models, error };
}

type Props = {
  mode: "modal" | "page";
  token?: string | null;
  value?: string;
  recent?: string[];
  /** Extra models only this page knows (e.g. Chat's built-in list when the catalogue is offline). */
  onPick?: (m: CatalogModel) => void;
  onClose?: () => void;
  pickLabel?: string;
};

export const ModelBrowser: React.FC<Props> = ({ mode, token, value, recent = [], onPick, onClose, pickLabel = "Use this model" }) => {
  const { models, error } = useCatalog(token);
  const { providers: personalProviders, loading: loadingPersonal, refresh: refreshPersonal } = usePersonalProviders(token);
  const [q, setQ] = useState("");
  const [kinds, setKinds] = useState<Set<string>>(new Set());
  const [hostFilter, setHostFilter] = useState<string>(""); // personal provider id
  const [customModelId, setCustomModelId] = useState("");
  const [size, setSize] = useState("any");
  const [availableOnly, setAvailableOnly] = useState(false);
  const [minSharers, setMinSharers] = useState(0);
  const [content, setContent] = useState<"any" | "uncensored" | "standard">("any");
  const [caps, setCaps] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<(typeof SORTS)[number]["id"]>("rec");
  const [sel, setSel] = useState<string | null>(value || null);
  const [copied, setCopied] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (mode === "modal") setTimeout(() => searchRef.current?.focus(), 30); }, [mode]);
  useEffect(() => {
    if (mode !== "modal") return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose?.(); };
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  }, [mode, onClose]);

  const sortedPersonalProviders = useMemo(
    () => [...personalProviders].sort((a, b) => Number(b.preset === "local") - Number(a.preset === "local") || Number(b.online) - Number(a.online)),
    [personalProviders],
  );

  const personalModels = useMemo<CatalogModel[]>(() => {
    const out: CatalogModel[] = [];
    for (const p of sortedPersonalProviders) {
      const list = p.models || [];
      if (list.length === 0) {
        // Always show offline / unprobed providers (e.g. local servers when turned off) so they remain findable and selectable.
        const fallbackModel = p.preset === "local" && /8095|deepseek|flash/i.test(`${p.name} ${p.base_url}`)
          ? "deepseek-v4.1-flash-abliterated"
          : "default";
        out.push({
          id: `byok/${p.id}/${fallbackModel}`,
          name: fallbackModel === "default" ? p.name : fallbackModel,
          maker: p.name,
          kind: "byok",
          params_b: guessParamsB(fallbackModel),
          context: contextOf(fallbackModel, null),
          price_in: null,
          price_out: null,
          sharers: 0,
          available: false,
          history: [],
          uncensored: /uncensored|abliterated|heretic|dolphin/i.test(`${p.name} ${fallbackModel}`),
          tags: [p.preset, p.host, "offline"],
          blurb: p.preset === "local"
            ? `Self-hosted on your own device (${p.host}) — currently offline${p.error ? ` (${p.error})` : ""}. Turn it on (e.g. 'ai on') to answer calls.`
            : `${p.name} (${p.host}) — currently offline${p.error ? ` (${p.error})` : ""}.`,
          reasoning: /deepseek|flash|r1|v4/i.test(`${p.name} ${fallbackModel}`),
          tools: true,
          provider_id: p.id,
          provider_preset: p.preset,
          host: p.host,
          live: false,
        });
        continue;
      }
      for (const m of list) {
        out.push({
          id: `byok/${p.id}/${m.id}`,
          name: m.id,
          maker: p.name,
          kind: "byok",
          params_b: guessParamsB(m.id),
          context: contextOf(m.id, m.ctx),
          price_in: null,
          price_out: null,
          sharers: 0,
          available: Boolean(p.online && m.live),
          history: [],
          uncensored: /uncensored|abliterated|heretic|dolphin/i.test(m.id),
          tags: [p.preset, p.host, ...(m.free ? ["free"] : [])],
          blurb: p.preset === "local"
            ? `Self-hosted on your own device (${p.host}). Personal routing only — never shared publicly.`
            : `Called directly through your ${p.name} provider (${p.host}). Verxl bills nothing.`,
          reasoning: /reason|r1|think|v4|gpt-6|o1|o3|o4|qwen3|qwen4/i.test(m.id),
          tools: true,
          provider_id: p.id,
          provider_preset: p.preset,
          host: p.host,
          live: m.live,
        });
      }
    }
    return out;
  }, [sortedPersonalProviders]);

  const all = useMemo(() => [...(models || []), ...personalModels], [models, personalModels]);
  const selectedHost = sortedPersonalProviders.find((p) => p.id === hostFilter) || null;
  const capTest = (m: CatalogModel, c: string) => (c === "reasoning" ? m.reasoning || m.tags.includes("reasoning") : c === "tools" ? m.tools || m.tags.includes("agent") : m.tags.includes(c));
  const base = (m: CatalogModel, skip?: string) => {
    const s = q.trim().toLowerCase();
    if (s && !`${m.id} ${m.name} ${m.maker} ${m.host || ""} ${m.tags.join(" ")} ${m.blurb || ""}`.toLowerCase().includes(s)) return false;
    if (skip !== "host" && hostFilter && m.provider_id !== hostFilter) return false;
    if (skip !== "kind" && kinds.size && !kinds.has(m.kind)) return false;
    if (skip !== "size" && !SIZES.find((x) => x.id === size)!.test(m.params_b)) return false;
    if (availableOnly && !m.available) return false;
    if (minSharers && m.sharers < minSharers) return false;
    if (content === "uncensored" && !m.uncensored) return false;
    if (content === "standard" && m.uncensored) return false;
    for (const c of caps) if (!capTest(m, c)) return false;
    return true;
  };
  const list = useMemo(() => {
    const rows = all.filter((m) => base(m));
    const score = (m: CatalogModel) => (m.id === value ? 1e6 : 0) + (recent.includes(m.id) ? 1e5 - recent.indexOf(m.id) : 0) + (isTempDisabled(m.id) ? -1e5 : 0) + (m.kind === "route" ? 5e4 : m.kind === "byok" ? (m.provider_preset === "local" ? 4.5e4 : 2e4) : 0) + (m.available ? 1e4 : 0) + (m.pick ? 500 : 0) + m.sharers * 100;
    const by: Record<string, (a: CatalogModel, b: CatalogModel) => number> = {
      rec: (a, b) => score(b) - score(a),
      cheap: (a, b) => (a.price_out ?? 1e9) - (b.price_out ?? 1e9),
      shared: (a, b) => b.sharers - a.sharers || score(b) - score(a),
      big: (a, b) => (b.params_b ?? -1) - (a.params_b ?? -1),
      ctx: (a, b) => (b.context ?? 0) - (a.context ?? 0),
    };
    return rows.sort(by[sort]);
  }, [all, q, kinds, hostFilter, size, availableOnly, minSharers, content, caps, sort, value]);
  const pick = all.find((m) => m.id === sel) || list[0] || null;
  useEffect(() => { if (!sel && list[0]) setSel(list[0].id); }, [list.length]);

  const toggle = (set: Set<string>, v: string, put: (s: Set<string>) => void) => { const n = new Set(set); n.has(v) ? n.delete(v) : n.add(v); put(n); };
  const count = (pred: (m: CatalogModel) => boolean, skip: string) => all.filter((m) => base(m, skip) && pred(m)).length;
  const anyFilter = q || kinds.size || hostFilter || size !== "any" || availableOnly || minSharers || content !== "any" || caps.size;
  const reset = () => { setQ(""); setKinds(new Set()); setHostFilter(""); setSize("any"); setAvailableOnly(false); setMinSharers(0); setContent("any"); setCaps(new Set()); };
  const disabled = pick ? isTempDisabled(pick.id) || (pick.kind === "shared" && !pick.available) : true;
  const pickCustomOnHost = (p: PersonalProvider, rawId: string) => {
    const mid = rawId.trim();
    if (!mid || !onPick) return;
    onPick({
      id: `byok/${p.id}/${mid}`,
      name: mid,
      maker: p.name,
      kind: "byok",
      params_b: guessParamsB(mid),
      context: contextOf(mid, null),
      price_in: null,
      price_out: null,
      sharers: 0,
      available: p.online,
      history: [],
      uncensored: /uncensored|abliterated|heretic|dolphin/i.test(mid),
      tags: [p.preset, p.host],
      blurb: p.preset === "local" ? `Self-hosted on your own device (${p.host}).` : `Direct model on ${p.name} (${p.host}).`,
      reasoning: true,
      tools: true,
      provider_id: p.id,
      provider_preset: p.preset,
      host: p.host,
      live: p.online,
    });
  };

  const Chip: React.FC<{ on: boolean; onClick: () => void; children: React.ReactNode; n?: number }> = ({ on, onClick, children, n }) => (
    <button type="button" onClick={onClick} className={`flex w-full items-center justify-between rounded-[3px] px-2 py-1.5 text-left text-[12.5px] transition ${on ? "bg-[#b8f6dd]/12 text-white ring-1 ring-[#b8f6dd]/40" : "text-[#a9b6b2] hover:bg-white/[0.04] hover:text-white"}`}>
      <span className="flex items-center gap-2">{children}</span>{n != null && <span className="text-[11.5px] text-[#65737b]">{n}</span>}
    </button>
  );
  const H: React.FC<{ children: React.ReactNode }> = ({ children }) => <div className="mb-1.5 mt-4 px-2 text-[11px] text-[#65737b] first:mt-0">{children}</div>;

  const filters = (
    <div className="min-h-0 overflow-y-auto border-r border-white/[0.07] p-3 max-md:hidden">
      <H>Who runs it</H>
      {KINDS.map((k) => { const n = count((m) => m.kind === k.id, "kind"); if (!n && (k.id === "route" || (k.id === "byok" && !personalProviders.length))) return null; return (
        <Chip key={k.id} on={kinds.has(k.id)} onClick={() => toggle(kinds, k.id, setKinds)} n={n}><k.icon className="h-3.5 w-3.5 opacity-70" />{k.label}</Chip>
      ); })}
      {sortedPersonalProviders.length > 0 && (
        <>
          <div className="mb-1.5 mt-4 flex items-center justify-between px-2 text-[11px] text-[#65737b]">
            <span>By host</span>
            <button type="button" onClick={refreshPersonal} disabled={loadingPersonal} title="Refresh provider models" className="text-[#65737b] hover:text-white disabled:opacity-40" aria-label="Refresh provider models">
              <RefreshCw className={`h-3 w-3 ${loadingPersonal ? "animate-spin" : ""}`} />
            </button>
          </div>
          {sortedPersonalProviders.map((p) => {
            const on = hostFilter === p.id;
            const n = p.models?.length || 0;
            return (
              <button key={p.id} type="button" title={`${p.name} · ${p.host}${p.online ? " (online)" : p.error ? ` (${p.error})` : " (offline)"}`}
                onClick={() => { setHostFilter(on ? "" : p.id); if (!on) setKinds(new Set()); setCustomModelId(""); }}
                className={`flex w-full items-center justify-between gap-1.5 rounded-[3px] px-2 py-1.5 text-left text-[12px] transition ${on ? "bg-[#b8f6dd]/12 text-white ring-1 ring-[#b8f6dd]/40" : "text-[#a9b6b2] hover:bg-white/[0.04] hover:text-white"}`}>
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${p.online ? "bg-[#b8f6dd]" : "bg-[#65737b]"}`} />
                  <span className="truncate">{p.name}</span>
                </span>
                <span className="shrink-0 text-[11px] text-[#65737b]">{p.online ? n : "off"}</span>
              </button>
            );
          })}
        </>
      )}
      <H>Size</H>
      {SIZES.map((s) => <Chip key={s.id} on={size === s.id} onClick={() => setSize(s.id)} n={s.id === "any" ? undefined : count((m) => s.test(m.params_b), "size")}>{s.label}</Chip>)}
      <H>Market</H>
      <Chip on={availableOnly} onClick={() => setAvailableOnly(!availableOnly)}>Answering right now</Chip>
      {[1, 2, 5].map((n) => <Chip key={n} on={minSharers === n} onClick={() => setMinSharers(minSharers === n ? 0 : n)}>Shared by {n}+ {n === 1 ? "person" : "people"}</Chip>)}
      <H>Content</H>
      {(["any", "standard", "uncensored"] as const).map((c) => <Chip key={c} on={content === c} onClick={() => setContent(c)}>{c === "any" ? "Any" : c === "standard" ? "Standard" : "Uncensored"}</Chip>)}
      <H>Can</H>
      {[["reasoning", "Reason"], ["tools", "Use tools"], ["coding", "Code"], ["vision", "See images"]].map(([id, l]) => <Chip key={id} on={caps.has(id)} onClick={() => toggle(caps, id, setCaps)}>{l}</Chip>)}
      {anyFilter ? <button type="button" onClick={reset} className="mt-4 w-full px-2 text-left text-[12px] text-[#8b989e] hover:text-white">Clear filters</button> : null}
    </div>
  );

  const rows = (
    <div className="flex min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-white/[0.07] px-3 py-2.5">
        <Search className="h-4 w-4 text-[#65737b]" />
        <input ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search models, makers, abilities" className="min-w-0 flex-1 bg-transparent text-[13.5px] text-white outline-none placeholder:text-[#4c585e]" />
        <select value={sort} onChange={(e) => setSort(e.target.value as any)} className="border border-white/10 bg-[#070a0f] px-1.5 py-1 font-mono text-[10.5px] text-[#a9b6b2] outline-none" aria-label="Sort">
          {SORTS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      </div>
      {/* mobile filters */}
      <div className="flex gap-1.5 overflow-x-auto border-b border-white/[0.07] px-3 py-2 md:hidden">
        {KINDS.map((k) => <button key={k.id} type="button" onClick={() => toggle(kinds, k.id, setKinds)} className={`shrink-0 border px-2 py-1 font-mono text-[10px] ${kinds.has(k.id) ? "border-[#b8f6dd] text-white" : "border-white/15 text-[#8b989e]"}`}>{k.label}</button>)}
        {sortedPersonalProviders.map((p) => <button key={p.id} type="button" onClick={() => { const next = hostFilter === p.id ? "" : p.id; setHostFilter(next); if (next) setKinds(new Set()); }} className={`shrink-0 border px-2 py-1 font-mono text-[10px] ${hostFilter === p.id ? "border-[#b8f6dd] text-white" : "border-white/15 text-[#8b989e]"}`}>{p.name}</button>)}
        {SIZES.slice(1).map((s) => <button key={s.id} type="button" onClick={() => setSize(size === s.id ? "any" : s.id)} className={`shrink-0 border px-2 py-1 font-mono text-[10px] ${size === s.id ? "border-[#b8f6dd] text-white" : "border-white/15 text-[#8b989e]"}`}>{s.label}</button>)}
      </div>
      <div className="grid grid-cols-[1fr_52px_48px_58px_64px] gap-2 border-b border-white/[0.05] px-3 py-1.5 text-[11px] text-[#4c585e] max-sm:grid-cols-[1fr_64px]">
        <span>{models ? `${list.length} model${list.length === 1 ? "" : "s"}` : "Loading…"}</span><span className="text-right max-sm:hidden">Size</span><span className="text-right max-sm:hidden">Context</span><span className="text-right max-sm:hidden">Sharing</span><span className="text-right">Out / 1M</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" role="listbox" aria-label="Models">
        {error && !models && <div className="p-4 text-[12.5px] text-[#d99a9a]">Couldn't load the model list ({error}).</div>}
        {selectedHost && !list.length && (
          <div className="p-5 space-y-2.5 text-[12.5px] text-[#8b989e]">
            <div>
              <span className="text-white">{selectedHost.name}</span> ({selectedHost.host}) — {selectedHost.online ? "returned no model list" : `offline right now${selectedHost.error ? ` (${selectedHost.error})` : ""}`}.
            </div>
            {onPick && (
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); pickCustomOnHost(selectedHost, customModelId || (selectedHost.preset === "local" ? "deepseek-v4.1-flash-abliterated" : "")); }}>
                <input value={customModelId} onChange={(e) => setCustomModelId(e.target.value)}
                  placeholder={selectedHost.preset === "local" ? "deepseek-v4.1-flash-abliterated" : "Enter model id on this host…"}
                  className="min-w-0 flex-1 border border-white/15 bg-[#070a0f] px-2.5 py-1.5 font-mono text-[12px] text-white outline-none focus:border-[#b8f6dd]" />
                <button type="submit" className="bg-[#b8f6dd] px-3 py-1.5 text-[12px] font-medium text-[#07110d]">Use</button>
              </form>
            )}
          </div>
        )}
        {models && !list.length && !selectedHost && <div className="p-6 text-center text-[13px] text-[#8b989e]">Nothing matches. <button type="button" onClick={reset} className="text-[#b8f6dd] underline">Clear filters</button></div>}
        {list.map((m) => {
          const on = pick?.id === m.id; const off = isTempDisabled(m.id);
          return (
            <button key={m.id} type="button" role="option" aria-selected={on} onClick={() => setSel(m.id)} onDoubleClick={() => !off && onPick?.(m)}
              className={`grid w-full grid-cols-[1fr_52px_48px_58px_64px] items-center gap-2 border-b border-white/[0.04] px-3 py-2 text-left transition max-sm:grid-cols-[1fr_64px] ${on ? "bg-[#b8f6dd]/[0.07]" : "hover:bg-white/[0.03]"} ${off ? "opacity-45" : ""}`}>
              <span className="min-w-0">
                <span className="flex items-center gap-1.5">
                  {m.id === value && <Check className="h-3.5 w-3.5 shrink-0 text-[#b8f6dd]" />}
                  <span className="truncate text-[13px] text-white">{m.name}</span>
                  {m.uncensored && <span className="shrink-0 bg-[#d9c99a]/12 px-1 text-[11px] text-[#d9c99a]">uncensored</span>}
                </span>
                <span className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-[#65737b]">
                  <span className={`px-1 ${KIND_STYLE[m.kind]}`}>{m.kind === "byok" ? (m.provider_preset === "local" ? "Self-hosted" : "Personal") : KINDS.find((k) => k.id === m.kind)?.label}</span>
                  <span className="truncate">{off ? TEMP_DISABLED_LABEL : m.kind === "byok" ? `${m.maker} · ${m.host}` : m.maker}</span>
                </span>
              </span>
              <span className="text-right text-[11px] text-[#a9b6b2] max-sm:hidden">{paramLabel(m.params_b)}</span>
              <span className="text-right text-[11px] text-[#a9b6b2] max-sm:hidden">{ctxLabel(m.context)}</span>
              <span className="flex items-center justify-end gap-1 text-[11px] max-sm:hidden">
                {m.kind === "shared" ? <><span className={`h-1.5 w-1.5 rounded-full ${m.available ? "bg-[#b8f6dd]" : m.sharers ? "bg-[#d9c99a]" : "bg-white/15"}`} /><span className={m.sharers ? "text-white" : "text-[#4c585e]"}>{m.sharers}</span></> : m.kind === "byok" ? <span className={`h-1.5 w-1.5 rounded-full ${m.available ? "bg-[#b8f6dd]" : "bg-[#65737b]"}`} title={m.available ? "Online" : "Offline"} /> : <span className="text-[#4c585e]">—</span>}
              </span>
              <span className="text-right text-[11.5px] text-white">{m.kind === "byok" ? (m.provider_preset === "local" ? "local" : "yours") : usd(m.price_out)}</span>
            </button>
          );
        })}
        {selectedHost && list.length > 0 && onPick && (
          <form className="flex items-center gap-2 border-t border-white/[0.07] px-3 py-2" onSubmit={(e) => { e.preventDefault(); pickCustomOnHost(selectedHost, customModelId); }}>
            <input value={customModelId} onChange={(e) => setCustomModelId(e.target.value)}
              placeholder={`Or type any model id on ${selectedHost.name}…`}
              className="min-w-0 flex-1 bg-transparent font-mono text-[11.5px] text-white outline-none placeholder:text-[#4c585e]" />
            {customModelId.trim() && <button type="submit" className="bg-[#b8f6dd] px-2.5 py-1 text-[11px] font-medium text-[#07110d]">Use</button>}
          </form>
        )}
      </div>
    </div>
  );

  const detail = pick ? (
    <div className="flex min-h-0 flex-col border-l border-white/[0.07] max-lg:hidden">
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[17px] leading-tight text-white">{pick.name}</div>
            <div className="mt-1 text-[12px] text-[#65737b]">{pick.maker}</div>
          </div>
          <span className={`shrink-0 px-1.5 py-0.5 text-[11.5px] ${KIND_STYLE[pick.kind]}`}>{KINDS.find((k) => k.id === pick.kind)?.label}</span>
        </div>
        <p className="mt-2 text-[12px] leading-5 text-[#8b989e]">{pick.blurb || KINDS.find((k) => k.id === pick.kind)?.hint}</p>
        <div className="mt-3 grid grid-cols-3 gap-px overflow-hidden border border-white/[0.07] bg-white/[0.07]">
          {[["In / 1M", usd(pick.price_in)], ["Out / 1M", usd(pick.price_out)], ["Context", ctxLabel(pick.context)], ["Size", paramLabel(pick.params_b)],
            ["Sharing", pick.kind === "shared" ? `${pick.sharers}${pick.available ? " live" : ""}` : "—"], [pick.kind === "shared" ? "Download" : "Thinks", pick.kind === "shared" ? (pick.size_gb ? `${pick.size_gb} GB` : "—") : pick.reasoning ? "yes" : "no"]].map(([k, v]) => (
            <div key={k} className="bg-[#080b10] px-2.5 py-2"><div className="text-[11px] text-[#4c585e]">{k}</div><div className="mt-0.5 text-[12.5px] text-white">{v}</div></div>
          ))}
        </div>
        {pick.kind === "shared" ? (
          <>
            <div className="mb-1 mt-4 flex justify-between text-[11px] text-[#65737b]"><span>Price · 30 days</span><span className="normal-case tracking-normal">cheapest sharer answers · Verxl keeps 5%</span></div>
            <PriceChart m={{ name: pick.name, history: pick.history, market_in: pick.market_in ?? pick.price_in ?? 0, market_out: pick.market_out ?? pick.price_out ?? 0, online: pick.sharers }} />
            <div className="mb-1 mt-4 text-[11px] text-[#65737b]">Who shares it</div>
            {(pick.sellers || []).length ? (pick.sellers || []).slice(0, 8).map((s, i) => (
              <div key={i} className="flex justify-between py-0.5 text-[11px]"><span className={s.available ? "text-white" : "text-[#65737b]"}>{s.name}{s.available ? "" : " · paused"}</span><span className="text-[#8b989e]">{usd(s.price_out)}</span></div>
            )) : <div className="text-[12px] text-[#8b989e]">Nobody right now. <a href="/share" className="text-[#b8f6dd] underline">Share it yourself</a> and set the price.</div>}
          </>
        ) : pick.kind === "byok" ? (
          <div className="mt-4 rounded-[3px] border border-white/[0.07] p-3 text-[12px] leading-5 text-[#8b989e]">
            <div className="mb-1 text-[11px] text-[#65737b]">Host · {pick.host}</div>
            Calls <span className="text-white">{pick.maker}</span> directly through your personal routing{pick.provider_preset === "local" ? " (on your own device only, never shared publicly)" : ""}. Verxl bills nothing.
          </div>
        ) : pick.kind !== "route" && (
          <div className="mt-4 rounded-[3px] border border-white/[0.07] p-3 text-[12px] leading-5 text-[#8b989e]">
            <div className="mb-1 text-[11px] text-[#65737b]">Price</div>
            Set by {pick.kind === "official" ? "the model maker's API" : pick.kind === "verxl" ? "Verxl" : "the provider"}; it doesn't move with a market. Verxl adds 0.5%.
          </div>
        )}
        <div className="mb-1 mt-4 text-[11px] text-[#65737b]">Call it</div>
        <div className="flex items-center gap-2 border border-white/[0.07] bg-[#070a0f] px-2.5 py-1.5">
          <code className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-[#c9d3d1]">"model": "{pick.id}"</code>
          <button type="button" onClick={() => { navigator.clipboard?.writeText(pick.id); setCopied(true); setTimeout(() => setCopied(false), 1200); }} className="text-[#8b989e] hover:text-white" aria-label="Copy model id">{copied ? <Check className="h-3.5 w-3.5 text-[#b8f6dd]" /> : <Copy className="h-3.5 w-3.5" />}</button>
        </div>
      </div>
      {onPick && (
        <div className="border-t border-white/[0.07] p-3">
          <button type="button" disabled={disabled} onClick={() => onPick(pick)} className="w-full bg-[#b8f6dd] py-2.5 text-[13px] font-medium text-[#07110d] transition hover:bg-white disabled:cursor-not-allowed disabled:bg-white/10 disabled:text-[#65737b]">
            {isTempDisabled(pick.id) ? TEMP_DISABLED_LABEL : pick.kind === "shared" && !pick.available ? "Nobody is sharing it right now" : pick.id === value ? "In use" : pickLabel}
          </button>
        </div>
      )}
    </div>
  ) : <div className="border-l border-white/[0.07] max-lg:hidden" />;

  const body = (
    <div className={`grid min-h-0 grid-cols-[200px_minmax(0,1fr)_340px] max-lg:grid-cols-[200px_minmax(0,1fr)] max-md:grid-cols-1 ${mode === "modal" ? "h-full" : "h-[min(760px,78vh)]"}`}>
      {filters}{rows}{detail}
    </div>
  );

  if (mode === "page") return <div className="overflow-hidden rounded-[4px] border border-white/10 bg-[#0a0f14]">{body}</div>;
  return createPortal(
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm sm:p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose?.(); }} role="dialog" aria-modal="true" aria-label="Choose a model">
      <div className="flex h-[min(820px,92vh)] w-full max-w-[1180px] flex-col overflow-hidden rounded-[8px] border border-white/[0.12] bg-[#0a0f14] shadow-[0_40px_120px_-20px_rgba(0,0,0,.9)]">
        <div className="flex items-center gap-3 border-b border-white/[0.07] px-4 py-2.5">
          <Sparkles className="h-4 w-4 text-[#b8f6dd]" />
          <span className="text-[14px] text-white">Choose a model</span>
          <span className="text-[12px] text-[#65737b]">double-click to use · Esc to close</span>
          <button type="button" onClick={onClose} className="ml-auto text-[#8b989e] hover:text-white" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
        <div className="min-h-0 flex-1">{body}</div>
        {/* phones: the picked model's action bar (the detail pane is hidden there) */}
        {onPick && pick && (
          <div className="flex items-center gap-3 border-t border-white/[0.07] p-3 lg:hidden">
            <div className="min-w-0 flex-1"><div className="truncate text-[13px] text-white">{pick.name}</div><div className="text-[11.5px] text-[#65737b]">{usd(pick.price_out)} out / 1M · {ctxLabel(pick.context)}</div></div>
            <button type="button" disabled={disabled} onClick={() => onPick(pick)} className="bg-[#b8f6dd] px-4 py-2 text-[13px] font-medium text-[#07110d] disabled:bg-white/10 disabled:text-[#65737b]">{disabled ? "Unavailable" : "Use"}</button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
};

export { Spark };
