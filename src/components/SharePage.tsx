// /share — share the models on your own computer with everyone on Verxl, and earn per token.
// In a browser: what it is, the live market (who shares what, at what price, price history) and the app download.
// In the Verxl app: the same page becomes the control panel for this computer: hardware check, Ollama (install,
// start), model downloads with progress, what to share, when, and at what price.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { contextOf, fmtCtx } from "../../functions/api/lib/context";
import {
  LOCAL_MODELS,
  SMARTNESS_TIERS,
  canShare,
  contextFor,
  fits,
  usableMem,
  type Hardware,
  type LocalModel,
  type SmartnessTier,
} from "../../functions/api/lib/localModels";
import { useAuth } from "../context/AuthContext";
import { ShareDevices } from "./ShareDevices";
import { PriceChart, Spark, fmtUsdPrice, type PricePoint } from "./PriceSpark";
import { ExpertModeToggle, SmartnessBadge, SmartnessMeter, TIER_COLORS, useExpertMode } from "../lib/expertMode";

export { PriceChart, Spark };

type Point = PricePoint;
type MarketModel = LocalModel & { market_in: number; market_out: number; online: number; available: number; best_in: number | null; best_out: number | null;
  sellers: { name: string; available: boolean; price_in: number; price_out: number; mode: string; spec?: { params: string; quant: string; ctx: number } | null }[]; history: Point[] };
type TierSummary = {
  id: SmartnessTier;
  level: 1 | 2 | 3 | 4;
  label: string;
  short: string;
  blurb: string;
  model_id: string;
  models: string[];
  online: number;
  available: number;
  best_in: number | null;
  best_out: number | null;
  min_market_out: number;
  max_market_out: number;
  max_ctx: number;
};
type Info = { hardware: Hardware; ollama: { installed: boolean; running: boolean; version: string }; local: { name: string; size: number }[];
  share: { enabled: boolean; idleOnly: boolean; optimise: boolean; models: { id: string; tag: string; ctx: number }[] }; state: { serves: string[]; available: boolean }; platform: string; compliance?: Compliance };
type Check = { ok: boolean; state: "checking" | "verified" | "failed"; reason: string; params: string; quant: string; ctx: number; max_ctx: number; format: string };
type Compliance = { build: { ok: boolean; state: string; reason: string; method: string; version: string; kv: string }; models: Record<string, Check> };
type Offer = { model_id: string; mode: "under" | "market" | "fixed"; price_in: number; price_out: number };
type Mine = { offers: Offer[]; earnings: { calls: number; earned: number; calls_24h: number; earned_24h: number; tokens: number } };
type Pull = { total: number; completed: number; status: string; error?: string };

const prov = (): any => (typeof window !== "undefined" ? (window as any).verxlNative?.provider : null);
const usd = fmtUsdPrice;
const gb = (n: number) => `${n < 10 ? n.toFixed(1) : Math.round(n)} GB`;
const kctx = (n: number) => `${Math.round(n / 1024)}k`;
const sameTag = (a: string, b: string) => {
  const n = (t: string) => { const x = t.toLowerCase(); return x.includes(":") ? x : `${x}:latest`; };
  return n(a) === n(b);
};
const FILTERS: { id: string; label: string; test: (m: LocalModel) => boolean }[] = [
  { id: "all", label: "All", test: () => true },
  { id: "pick", label: "Top picks", test: (m) => Boolean(m.pick) },
  { id: "tier:quick", label: "L1 Quick", test: (m) => m.tier === "quick" },
  { id: "tier:balanced", label: "L2 Balanced", test: (m) => m.tier === "balanced" },
  { id: "tier:smart", label: "L3 Smart", test: (m) => m.tier === "smart" },
  { id: "tier:flagship", label: "L4 Max", test: (m) => m.tier === "flagship" },
  { id: "coding", label: "Coding", test: (m) => m.kinds.includes("coding") },
  { id: "reasoning", label: "Reasoning", test: (m) => m.kinds.includes("reasoning") },
  { id: "vision", label: "Vision", test: (m) => m.kinds.includes("vision") },
  { id: "uncensored", label: "Uncensored", test: (m) => Boolean(m.uncensored) },
];

const Switch: React.FC<{ on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }> = ({ on, onChange, label, disabled }) => (
  <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
    className={`relative h-5 w-9 shrink-0 rounded-full transition disabled:opacity-40 ${on ? "bg-[#b8f6dd]" : "bg-white/15"}`}>
    <span className={`absolute top-[3px] h-[14px] w-[14px] rounded-full bg-[#070a0f] transition-all ${on ? "left-[19px]" : "left-[3px]"}`} />
  </button>
);

// ---------------------------------------------------------------- page
export const SharePage: React.FC = () => {
  const { token } = useAuth();
  const [expert, setExpert] = useExpertMode();
  const [market, setMarket] = useState<MarketModel[] | null>(null);
  const [tiers, setTiers] = useState<TierSummary[] | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [mine, setMine] = useState<Mine | null>(null);
  const [pulls, setPulls] = useState<Record<string, Pull>>({});
  const [install, setInstall] = useState<{ stage: string; completed?: number; total?: number; manual?: string; error?: string } | null>(null);
  const [filter, setFilter] = useState("all");
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const inApp = Boolean(prov());
  const [latest, setLatest] = useState<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [showAdminDrawer, setShowAdminDrawer] = useState(false);
  useEffect(() => { fetch("/api/app/latest").then((r) => r.json()).then((j: any) => setLatest(j.version || null)).catch(() => {}); }, []);
  useEffect(() => {
    if (!token) { setIsAdmin(false); return; }
    fetch("/api/routing/admin", { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => r.json()).then((j: any) => setIsAdmin(Boolean(j?.is_admin))).catch(() => setIsAdmin(false));
  }, [token]);

  const loadMarket = useCallback(async () => {
    try {
      const r = await fetch("/api/market", { cache: "no-store" });
      const j: any = await r.json();
      setMarket(j.models || []);
      if (Array.isArray(j.tiers)) setTiers(j.tiers);
    } catch {
      setMarket((x) => x || []);
    }
  }, []);
  const loadInfo = useCallback(async () => { if (prov()) try { setInfo(await prov().info()); } catch (e: any) { setErr(String(e?.message || e)); } }, []);
  const loadMine = useCallback(async () => {
    if (!token) return;
    try { const r = await fetch("/api/market/mine", { headers: { Authorization: `Bearer ${token}` } }); if (r.ok) setMine(await r.json()); } catch {}
  }, [token]);
  useEffect(() => { void loadMarket(); void loadInfo(); const t = setInterval(() => { if (document.visibilityState === "visible") { void loadMarket(); void loadInfo(); } }, 8000); return () => clearInterval(t); }, [loadMarket, loadInfo]);
  useEffect(() => { void loadMine(); }, [loadMine]);
  useEffect(() => {
    const p = prov(); if (!p?.onProgress) return;
    return p.onProgress((e: any) => {
      if (e.ch === "pull") {
        setPulls((cur) => ({ ...cur, [e.tag]: { total: e.total || cur[e.tag]?.total || 0, completed: e.completed ?? cur[e.tag]?.completed ?? 0, status: e.status, error: e.error } }));
        if (e.done) { void loadInfo(); setTimeout(() => setPulls((cur) => { const n = { ...cur }; if (n[e.tag]?.status === "success") delete n[e.tag]; return n; }), 1500); }
      }
      if (e.ch === "install") setInstall((cur) => ({ ...(cur || {}), ...e }));
      if (e.ch === "compliance" && e.compliance) setInfo((cur) => (cur ? { ...cur, compliance: e.compliance } : cur));
    });
  }, [loadInfo]);

  const hw = info?.hardware || null;
  const eligible = hw ? canShare(hw) : null;
  const shared = new Set((info?.share.models || []).map((m) => m.id));
  const has = (m: LocalModel) => Boolean(info?.local.some((l) => sameTag(l.name, m.tag)));
  const list = useMemo(() => {
    const base = market || LOCAL_MODELS.map((m) => ({ ...m, market_in: m.ref[0], market_out: m.ref[1], online: 0, available: 0, best_in: null, best_out: null, sellers: [], history: [] } as MarketModel));
    const f = FILTERS.find((x) => x.id === filter) || FILTERS[0];
    const rows = base.filter((m) => (filter === "fits" ? hw && fits(m, hw) : f.test(m)));
    // in the app: what fits this computer first; everywhere: most shared, then recommended
    return rows.sort((a, b) => (hw ? Number(fits(b, hw)) - Number(fits(a, hw)) : 0) || b.available - a.available || Number(Boolean(b.pick)) - Number(Boolean(a.pick)) || a.mem - b.mem);
  }, [market, filter, hw]);

  const saveShare = async (patch: any) => {
    setErr("");
    try {
      const r = await prov().share(patch); setInfo((cur) => (cur ? { ...cur, share: r.share, state: r.state, compliance: r.compliance || cur.compliance } : cur));
      // show the change in the market and in "Your devices" right away, not on the next poll
      window.dispatchEvent(new Event("verxl:share-changed"));
      for (const ms of [1500, 4000, 9000]) setTimeout(() => void loadMarket(), ms);
    } catch (e: any) { setErr(String(e?.message || e)); }
  };
  const toggleModel = async (m: LocalModel, on: boolean) => {
    if (!info || !hw) return;
    const next = on ? [...info.share.models.filter((x) => x.id !== m.id), { id: m.id, tag: m.tag, ctx: contextFor(m, hw) }] : info.share.models.filter((x) => x.id !== m.id);
    await saveShare({ models: next, ...(on ? { enabled: true } : {}) });
  };
  const offerOf = (id: string): Offer => mine?.offers.find((o) => o.model_id === id) || { model_id: id, mode: "under", price_in: 0, price_out: 0 };
  const saveOffer = async (o: Offer) => {
    if (!token) return;
    setMine((cur) => (cur ? { ...cur, offers: [...cur.offers.filter((x) => x.model_id !== o.model_id), o] } : cur));
    const r = await fetch("/api/market/mine", { method: "PUT", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(o) });
    const j: any = await r.json().catch(() => ({}));
    if (r.ok) setMine(j); else setErr(j.error || "Couldn't save the price.");
    void loadMarket();
  };
  const run = async (label: string, f: () => Promise<any>) => {
    setBusy(label); setErr("");
    try { const r = await f(); if (r?.manual) setInstall({ stage: "manual", manual: r.manual }); await loadInfo(); }
    catch (e: any) { setErr(String(e?.message || e)); setInstall((c) => (c ? { ...c, error: String(e?.message || e) } : c)); }
    finally { setBusy(""); }
  };

  // ---------------- inside the Verxl app: a three-pane control panel, no page scrolling
  if (inApp) {
    const cur = list.find((m) => m.id === open) || list[0];
    const stateOf = (m: MarketModel) => { const p = pulls[m.tag]; if (p && !["success", "error", "cancelled"].includes(p.status)) return "pulling"; if (shared.has(m.id)) return "shared"; if (has(m)) return "downloaded"; return "none"; };
    const live = Boolean(info?.state.available);
    const comp = info?.compliance;
    const checkOf = (id: string) => comp?.models[id];
    const recheck = () => run("recheck", async () => { const c = await prov().recheck(); setInfo((cur) => (cur ? { ...cur, compliance: c } : cur)); });
    const offered = (info?.share.models || []).filter((m) => checkOf(m.id)?.ok).length;
    const Row = ({ m }: { m: MarketModel }) => {
      const st = stateOf(m); const p = pulls[m.tag]; const ok = hw ? fits(m, hw) : true;
      return (
        <button type="button" onClick={() => setOpen(m.id)} className={`grid w-full grid-cols-[1fr_70px_74px] items-center gap-3 border-b border-white/[0.04] px-3 py-2 text-left transition ${cur?.id === m.id ? "bg-[#b8f6dd]/[0.07]" : "hover:bg-white/[0.03]"} ${ok ? "" : "opacity-50"}`}>
          <span className="min-w-0">
            <span className="flex items-center gap-1.5">
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${st === "shared" ? (checkOf(m.id)?.state === "failed" ? "bg-[#d99a9a]" : live && checkOf(m.id)?.ok ? "bg-[#b8f6dd]" : "bg-[#d9c99a]") : st === "downloaded" ? "bg-white/50" : "bg-white/10"}`} />
              <span className="truncate text-[13px] text-white">{m.name}</span>
              <SmartnessBadge tier={m.tier} level={m.smartness} compact />
              {m.pick && <span className="shrink-0 bg-[#b8f6dd]/12 px-1 text-[10.5px] text-[#b8f6dd]">pick</span>}
              {m.uncensored && <span className="shrink-0 bg-[#d9c99a]/12 px-1 text-[10.5px] text-[#d9c99a]">uncensored</span>}
            </span>
            {st === "pulling" ? <span className="mt-1 block"><span className="block h-1 bg-white/10"><span className="block h-full bg-[#b8f6dd]" style={{ width: `${p.total ? (p.completed / p.total) * 100 : 6}%` }} /></span></span>
              : <span className="mt-0.5 block truncate text-[11.5px] text-[#65737b]">{st === "shared" ? (checkOf(m.id)?.ok ? "Shared · verified" : checkOf(m.id)?.state === "failed" ? "Not offered · see why" : "Shared · checking") : st === "downloaded" ? "Downloaded" : ok ? m.maker : `Needs ${gb(m.mem)}`}{m.available ? ` · ${m.available} sharing` : ""}</span>}
          </span>
          <span className="text-right text-[11px] text-[#a9b6b2]">{gb(m.size)}</span>
          <span className="text-right text-[11.5px] text-white">{usd(m.best_out ?? m.market_out)}</span>
        </button>
      );
    };
    const offer = cur ? offerOf(cur.id) : null;
    const st = cur ? stateOf(cur) : "none";
    return (
      <div className="grid h-full min-h-[560px] grid-cols-[280px_minmax(0,1fr)_380px] overflow-hidden bg-[#070a0f] max-xl:grid-cols-[260px_minmax(0,1fr)_320px]">
        {/* left: this computer */}
        <aside className="flex min-h-0 flex-col overflow-y-auto border-r border-white/[0.07] p-4">
          <div className="text-[11px] text-[#65737b]">This computer</div>
          <div className="mt-1 text-[15px] leading-snug text-white">{hw ? (hw.kind === "apple" ? `${hw.gpu}` : hw.kind === "none" ? "No suitable graphics card" : hw.gpu) : "Checking…"}</div>
          <div className="text-[12px] text-[#8b989e]">{hw ? (hw.kind === "apple" ? `${hw.ram} GB unified memory` : hw.kind === "none" ? `${hw.ram} GB RAM` : `${hw.memGB} GB video memory`) : ""}</div>
          {hw && eligible && <div className={`mt-2 text-[12px] leading-5 ${eligible.ok ? "text-[#b8f6dd]" : "text-[#d9c99a]"}`}>{eligible.ok ? `About ${gb(usableMem(hw))} free for models.` : eligible.why}</div>}

          {info && eligible?.ok && (
            <div className={`mt-4 rounded-[4px] border p-3 transition ${live ? "border-[#b8f6dd]/45 bg-[#b8f6dd]/[0.05]" : "border-white/10"}`}>
              <div className="flex items-center justify-between gap-3">
                <div><div className="text-[13.5px] text-white">Share this computer</div>
                  <div className="text-[11px] text-[#8b989e]">{!info.share.enabled ? "Off" : !info.ollama.running ? "Waiting for Ollama" : !info.share.models.length ? "Pick a model to share" : !comp ? "Update the Verxl app to keep sharing" : !offered ? (comp.build.ok === false ? "Ollama didn't pass the check" : Object.values(comp.models).some((c) => c.state === "checking") ? "Checking your models…" : "No model passed the check") : live ? `Live · ${offered} model${offered === 1 ? "" : "s"}` : "Paused while you're using it"}</div></div>
                <Switch on={info.share.enabled} onChange={(v) => saveShare({ enabled: v })} label="Share this computer" />
              </div>
            </div>
          )}

          {info && (
            <div className="mt-3 flex items-center gap-2 rounded-[4px] border border-white/10 px-3 py-2">
              <span className={`h-2 w-2 rounded-full ${info.ollama.running ? "bg-[#b8f6dd]" : info.ollama.installed ? "bg-[#d9c99a]" : "bg-[#d99a9a]"}`} />
              <span className="text-[12.5px] text-white">Ollama</span>
              <span className="truncate text-[11.5px] text-[#8b989e]">{info.ollama.running ? `v${info.ollama.version}` : info.ollama.installed ? "stopped" : "not installed"}</span>
              {!info.ollama.installed && <button type="button" disabled={Boolean(busy)} onClick={() => run("install", () => prov().install())} className="ml-auto bg-[#b8f6dd] px-2 py-1 text-[11px] font-medium text-[#070a0f] disabled:opacity-50">{busy === "install" ? "Installing…" : "Install"}</button>}
              {info.ollama.installed && !info.ollama.running && <button type="button" disabled={Boolean(busy)} onClick={() => run("start", () => prov().start())} className="ml-auto bg-[#b8f6dd] px-2 py-1 text-[11px] font-medium text-[#070a0f] disabled:opacity-50">{busy === "start" ? "Starting…" : "Start"}</button>}
            </div>
          )}
          {info?.ollama.running && comp && (
            <div className={`mt-2 rounded-[4px] border px-3 py-2 ${comp.build.ok ? "border-white/10" : "border-[#d99a9a]/40 bg-[#d99a9a]/[0.05]"}`}>
              <div className="flex items-center gap-2">
                <span className={` text-[11px] ${comp.build.ok ? "text-[#b8f6dd]" : comp.build.state === "checking" ? "text-[#d9c99a]" : "text-[#d99a9a]"}`}>{comp.build.ok ? "Official build" : comp.build.state === "checking" ? "Checking build" : "Not the official build"}</span>
                <button type="button" disabled={Boolean(busy)} onClick={recheck} className="ml-auto text-[11.5px] text-[#65737b] hover:text-white disabled:opacity-50">{busy === "recheck" ? "checking…" : "check again"}</button>
              </div>
              <div className="mt-1 text-[11px] leading-[1.45] text-[#8b989e]">
                {comp.build.ok ? (comp.build.method === "signature" ? `Signed by Ollama, checked on this computer${comp.build.kv === "q8_0" ? " · 8-bit KV cache" : ""}.` : "Official install path and a released version. Linux builds carry no signature, so this is a lighter check.") : comp.build.reason}
              </div>
            </div>
          )}
          {install?.stage === "download" && install.total ? <div className="mt-2"><Bar done={install.completed || 0} total={install.total} label="Downloading Ollama" /></div> : null}
          {install?.manual && <pre className="mt-2 select-all whitespace-pre-wrap break-all rounded-[3px] border border-white/10 bg-[#05070b] p-2 font-mono text-[12px] text-white">{install.manual}</pre>}

          {info && eligible?.ok && (
            <div className="mt-4 space-y-3">
              <label className="flex items-start gap-2.5"><Switch on={info.share.idleOnly} onChange={(v) => saveShare({ idleOnly: v })} label="Only when I'm away" /><span><span className="block text-[12.5px] text-white">Only when I'm away</span><span className="text-[11px] leading-4 text-[#8b989e]">After 3 minutes idle; stops when you're back.</span></span></label>
              <label className="flex items-start gap-2.5"><Switch on={info.share.optimise} onChange={(v) => saveShare({ optimise: v })} label="Optimise Ollama" /><span><span className="block text-[12.5px] text-white">Optimise Ollama</span><span className="text-[11px] leading-4 text-[#8b989e]">Flash attention, 8-bit cache. Next Ollama start.</span></span></label>
            </div>
          )}
          {info && (
            <p className="mt-3 text-[11px] leading-[1.45] text-[#65737b]">
              Public sharing requires verified Ollama. For other self-hosted models (llama.cpp, vLLM…), enable self-hosted access on this device and add it in <a href="/routes" className="text-[#8b989e] underline hover:text-white">Routes</a> for personal use only.
            </p>
          )}
          {isAdmin && token && (
            <button type="button" onClick={() => setShowAdminDrawer((v) => !v)}
              className="mt-3 w-full rounded-[3px] border border-[#c9b8f6]/40 bg-[#c9b8f6]/10 px-3 py-1.5 text-left text-[11.5px] text-[#c9b8f6] hover:bg-[#c9b8f6]/20">
              Admin · share any model (non-Ollama & Routing)
            </button>
          )}
          {isAdmin && token && showAdminDrawer && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4" onClick={() => setShowAdminDrawer(false)}>
              <div className="max-h-[85vh] w-full max-w-4xl overflow-y-auto rounded-[4px] border border-[#c9b8f6]/40 bg-[#070a0f] p-5" onClick={(e) => e.stopPropagation()}>
                <div className="mb-3 flex items-center justify-between">
                  <span className="text-[14px] text-white">Admin · Share any model publicly</span>
                  <button type="button" onClick={() => setShowAdminDrawer(false)} className="text-[12px] text-[#8b989e] hover:text-white">Close ×</button>
                </div>
                <AdminShareSection token={token} compact />
              </div>
            </div>
          )}

          <div className="mt-auto pt-4">
            {mine ? (
              <div className="grid grid-cols-2 gap-px overflow-hidden border border-white/10 bg-white/10">
                {[["Today", usd(mine.earnings.earned_24h, 4)], ["All time", usd(mine.earnings.earned, 4)], ["Calls today", String(mine.earnings.calls_24h)], ["Tokens", mine.earnings.tokens.toLocaleString()]].map(([k, v]) => (
                  <div key={k} className="bg-[#070a0f] px-2.5 py-2"><div className="text-[11px] text-[#65737b]">{k}</div><div className="mt-0.5 text-[13px] text-white">{v}</div></div>
                ))}
              </div>
            ) : !token ? <p className="text-[12px] text-[#d9c99a]">Sign in so your earnings go to your Verxl account.</p> : null}
            <div className="mt-2 text-[11.5px] text-[#65737b]">You keep 95% · verxl keeps 5%</div>
          </div>
        </aside>

        {/* middle: models */}
        <section className="flex min-h-0 flex-col">
          <div className="flex flex-wrap gap-1 border-b border-white/[0.07] px-3 py-2">
            {[...(hw ? [{ id: "fits", label: "Fits" }] : []), ...FILTERS].map((f) => (
              <button key={f.id} type="button" onClick={() => setFilter(f.id)} className={`px-2 py-0.5 font-mono text-[10.5px] ${filter === f.id ? "bg-[#b8f6dd] text-[#070a0f]" : "text-[#8b989e] hover:text-white"}`}>{f.label}</button>
            ))}
          </div>
          <div className="grid grid-cols-[1fr_70px_74px] gap-3 border-b border-white/[0.05] px-3 py-1.5 text-[11px] text-[#4c585e]"><span>{list.length} models</span><span className="text-right">Download</span><span className="text-right">Out / 1M</span></div>
          <div className="min-h-0 flex-1 overflow-y-auto">{list.map((m) => <Row key={m.id} m={m} />)}</div>
          {err && <div className="border-t border-white/[0.07] px-3 py-2 text-[12px] text-[#d99a9a]">{err}</div>}
        </section>

        {/* right: the selected model */}
        {cur ? (
          <aside className="flex min-h-0 flex-col border-l border-white/[0.07]">
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <div className="flex flex-wrap items-center gap-2">
                <div className="text-[17px] leading-tight text-white">{cur.name}</div>
                <SmartnessBadge tier={cur.tier} level={cur.smartness} />
              </div>
              <div className="mt-1 text-[12px] text-[#65737b]">{cur.maker} · {cur.tag}</div>
              <p className="mt-2 text-[12.5px] leading-5 text-[#8b989e]">{cur.blurb}</p>
              <div className="mt-3 grid grid-cols-3 gap-px overflow-hidden border border-white/[0.07] bg-white/[0.07]">
                {[["Download", gb(cur.size)], ["Needs", gb(cur.mem)], ["Context here", hw ? kctx(contextFor(cur, hw)) : "—"], ["Market", usd(cur.market_out)], ["Cheapest", usd(cur.best_out)], ["Sharing", String(cur.available)]].map(([k, v]) => (
                  <div key={k} className="bg-[#080b10] px-2.5 py-2"><div className="text-[11px] text-[#4c585e]">{k}</div><div className="mt-0.5 text-[12.5px] text-white">{v}</div></div>
                ))}
              </div>
              <div className="mb-1 mt-4 text-[11px] text-[#65737b]">Price · 30 days</div>
              <PriceChart m={cur} />
              {cur.sellers.length > 0 && (
                <>
                  <div className="mb-1 mt-4 text-[11px] text-[#65737b]">Sharing now</div>
                  {cur.sellers.slice(0, 6).map((x, i) => <div key={i} className="flex justify-between py-0.5 text-[11px]"><span className={x.available ? "text-white" : "text-[#65737b]"}>{x.name}{x.spec?.quant ? <span className="ml-1.5 text-[#65737b]">{x.spec.quant}</span> : null}</span><span className="text-[#8b989e]">{usd(x.price_out)}</span></div>)}
                </>
              )}
            </div>
            {/* actions */}
            <div className="space-y-2.5 border-t border-white/[0.07] p-4">
              {!info?.ollama.running ? <div className="text-[12px] text-[#8b989e]">Start Ollama to download models.</div>
                : st === "pulling" ? (
                  <div className="flex items-center gap-3"><div className="flex-1"><Bar done={pulls[cur.tag].completed} total={pulls[cur.tag].total} label={pulls[cur.tag].total ? "Downloading" : pulls[cur.tag].status || "Preparing"} /></div><button type="button" onClick={() => prov().cancel(cur.tag)} className="font-mono text-[10px] text-[#8b989e] hover:text-[#d99a9a]">cancel</button></div>
                ) : st === "none" ? (
                  <button type="button" onClick={() => { setPulls((c) => ({ ...c, [cur.tag]: { total: 0, completed: 0, status: "starting" } })); prov().pull(cur.tag); }} disabled={hw ? !fits(cur, hw) : false}
                    className="w-full bg-[#b8f6dd] py-2.5 text-[13px] font-medium text-[#070a0f] hover:bg-white disabled:bg-white/10 disabled:text-[#65737b]">{hw && !fits(cur, hw) ? `Needs ${gb(cur.mem)} of memory` : `Download ${gb(cur.size)}`}</button>
                ) : (
                  <>
                    <div className="flex items-center gap-3">
                      <Switch on={st === "shared"} onChange={(v) => toggleModel(cur, v)} label={`Share ${cur.name}`} disabled={!eligible?.ok} />
                      <span className="text-[13px] text-white">{st === "shared" ? "Shared" : "Share this model"}</span>
                      {st !== "shared" && <button type="button" onClick={async () => { await prov().remove(cur.tag); void loadInfo(); }} className="ml-auto font-mono text-[10px] text-[#65737b] hover:text-[#d99a9a]">delete</button>}
                    </div>
                    {st === "shared" && (() => {
                      const c = checkOf(cur.id);
                      if (!c || c.state === "checking") return <div className="rounded-[3px] border border-white/10 px-3 py-2 text-[11.5px] text-[#d9c99a]">Checking this model against ollama.com…</div>;
                      return c.ok ? (
                        <div className="rounded-[3px] border border-[#b8f6dd]/30 bg-[#b8f6dd]/[0.04] px-3 py-2">
                          <div className="text-[11px] text-[#b8f6dd]">Verified</div>
                          <div className="mt-0.5 text-[11.5px] leading-[1.45] text-[#a9b6b2]">Same files ollama.com publishes for {cur.tag}. {[c.params, c.quant, `${kctx(c.ctx)} context`].filter(Boolean).join(" · ")}.</div>
                        </div>
                      ) : (
                        <div className="rounded-[3px] border border-[#d99a9a]/40 bg-[#d99a9a]/[0.05] px-3 py-2">
                          <div className="text-[11px] text-[#d99a9a]">Not offered to anyone</div>
                          <div className="mt-0.5 text-[11.5px] leading-[1.45] text-[#a9b6b2]">{c.reason}</div>
                        </div>
                      );
                    })()}
                    {st === "shared" && token && offer && (
                      <div className="flex flex-wrap items-center gap-2">
                        <select value={offer.mode} onChange={(e) => saveOffer({ ...offer, mode: e.target.value as Offer["mode"], ...(e.target.value === "fixed" && !offer.price_out ? { price_in: cur.market_in, price_out: cur.market_out } : {}) })} className="flex-1 border border-white/15 bg-[#070a0f] px-2 py-1.5 text-[12px] text-white">
                          <option value="under">5% under market · {usd(cur.market_out * 0.95)}</option>
                          <option value="market">At market · {usd(cur.market_out)}</option>
                          <option value="fixed">My own price</option>
                        </select>
                        {offer.mode === "fixed" && <><PriceInput label="in" value={offer.price_in} onSave={(v) => saveOffer({ ...offer, price_in: v })} /><PriceInput label="out" value={offer.price_out} onSave={(v) => saveOffer({ ...offer, price_out: v })} /></>}
                      </div>
                    )}
                  </>
                )}
            </div>
          </aside>
        ) : <aside className="border-l border-white/[0.07]" />}
      </div>
    );
  }

  const sharingNow = (market || []).reduce((n, m) => n + m.online, 0);
  const modelsLive = (market || []).filter((m) => m.available > 0).length;
  const cheapest = (market || []).filter((m) => m.best_out != null).sort((a, b) => (a.best_out! - b.best_out!))[0];
  const tierCards: TierSummary[] = useMemo(() => {
    if (tiers && tiers.length > 0) return tiers;
    const base = market || [];
    return SMARTNESS_TIERS.map((t) => {
      const tModels = LOCAL_MODELS.filter((m) => m.tier === t.id);
      const mks = tModels.map((m) => base.find((x) => x.id === m.id)).filter(Boolean) as MarketModel[];
      const online = mks.reduce((s, x) => s + x.online, 0);
      const available = mks.reduce((s, x) => s + x.available, 0);
      const bestOut = mks.map((x) => x.best_out).filter((v): v is number => v != null).sort((a, b) => a - b)[0] ?? null;
      const bestIn = mks.map((x) => x.best_in).filter((v): v is number => v != null).sort((a, b) => a - b)[0] ?? null;
      const outs = mks.length ? mks.map((x) => x.market_out) : tModels.map((m) => m.ref[1]);
      return {
        id: t.id,
        level: t.level,
        label: t.label,
        short: t.short,
        blurb: t.blurb,
        model_id: t.modelId,
        models: tModels.map((m) => m.id),
        online,
        available,
        best_in: bestIn,
        best_out: bestOut,
        min_market_out: Math.min(...outs),
        max_market_out: Math.max(...outs),
        max_ctx: Math.max(...tModels.map((m) => m.maxCtx)),
      };
    });
  }, [tiers, market]);
  const copyId = (id: string) => {
    navigator.clipboard?.writeText(id);
    setCopiedId(id);
    setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1400);
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-4 pb-24 pt-8 sm:px-6">
      {/* ---------------- hero */}
      <section className="relative overflow-hidden rounded-[4px] border border-white/10 bg-[radial-gradient(900px_320px_at_20%_-80px,rgba(184,246,221,0.12),transparent_70%),radial-gradient(700px_300px_at_90%_0,rgba(154,184,217,0.08),transparent_70%)] p-6 sm:p-10">
        <div className="text-[11.5px] text-[#b8f6dd]/80">Verxl Share</div>
        <h1 className="mt-3 max-w-3xl text-[34px] font-medium leading-[1.08] text-white sm:text-[48px]">Share the models on your computer and earn per token</h1>
        <p className="mt-5 max-w-2xl text-[15px] leading-7 text-[#a9b6b2]">
          Share the models on your own Mac or PC with everyone on Verxl. Ollama runs them, the Verxl app carries the calls, and you keep
          <span className="text-white"> 95% of every token</span>. Price it 5% under the market and win the traffic, or set your own. Share only while you're away, so it never slows you down.
        </p>
        <div className="mt-7 flex flex-wrap gap-3">
          {inApp ? <a href="#this-computer" className="bg-[#b8f6dd] px-5 py-2.5 text-[14px] font-medium text-[#070a0f] hover:bg-white">Set up this computer</a>
            : <a href="/products#downloads" className="bg-[#b8f6dd] px-5 py-2.5 text-[14px] font-medium text-[#070a0f] hover:bg-white">Get the Verxl app</a>}
          <a href="#market" className="border border-white/20 px-5 py-2.5 text-[14px] text-white hover:border-white/40">See the market</a>
        </div>
        <dl className="mt-9 grid grid-cols-2 gap-px overflow-hidden border border-white/10 bg-white/10 sm:grid-cols-4">
          {[
            ["Sharing now", !market ? "…" : sharingNow ? String(sharingNow) : "None yet", market && !sharingNow ? "be the first to share" : "computers online"],
            ["Models", market && modelsLive ? `${modelsLive} live` : String(LOCAL_MODELS.length), market && modelsLive ? `of ${LOCAL_MODELS.length} in the catalogue` : "in the catalogue, ready to share"],
            ["Cheapest now", cheapest ? usd(cheapest.best_out) : "—", cheapest ? `${cheapest.name} · per 1M out` : "per 1M output tokens"],
            ["Your cut", "95%", "verxl keeps 5%"],
          ].map(([k, v, s]) => (
            <div key={k} className="bg-[#070a0f] p-4">
              <dt className="text-[11px] text-[#65737b]">{k}</dt>
              <dd className="mt-1 text-[24px] text-white">{v}</dd>
              <dd className="text-[11px] text-[#65737b]">{s}</dd>
            </div>
          ))}
        </dl>
      </section>

      {/* ---------------- how */}
      <section className="mt-6 grid gap-3 sm:grid-cols-3">
        {[
          ["1", "Pick models", "A gallery of current open models, from 1 GB LFM3 to Bonsai 2.5 27B, with uncensored and standard builds. Verxl checks your graphics card or Apple chip and shows what runs well."],
          ["2", "Share them", "One switch. Verxl sets the context to fit your memory, turns on flash attention and a compact cache, and can share only while you're away."],
          ["3", "Get paid per token", "Callers use local/<model> with their Verxl key. The cheapest available computer answers; your earnings land in your Verxl balance."],
        ].map(([n, t, d]) => (
          <div key={n} className="rounded-[3px] border border-white/10 bg-[#0a0f14] p-5">
            <div className="text-[11px] text-[#b8f6dd]">{n}</div>
            <div className="mt-2 text-[16px] text-white">{t}</div>
            <p className="mt-2 text-[13px] leading-6 text-[#8b989e]">{d}</p>
          </div>
        ))}
      </section>

      {/* ---------------- this computer (app only) */}
      {inApp && (
        <section id="this-computer" className="mt-6 rounded-[4px] border border-white/10 bg-[#0a0f14] p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="text-[11px] text-[#65737b]">This computer</div>
              <div className="mt-1 text-[20px] text-white">{hw ? (hw.kind === "apple" ? `${hw.gpu} · ${hw.ram} GB unified memory` : hw.kind === "none" ? `No suitable graphics card · ${hw.ram} GB RAM` : `${hw.gpu} · ${hw.memGB} GB`) : "Checking…"}</div>
              {hw && eligible && (
                <div className={`mt-1 text-[12.5px] ${eligible.ok ? "text-[#b8f6dd]" : "text-[#d9c99a]"}`}>
                  {eligible.ok ? `Good for sharing: about ${gb(usableMem(hw))} free for models.` : eligible.why}
                </div>
              )}
            </div>
            {info && eligible?.ok && (
              <div className="flex items-center gap-3 rounded-[3px] border px-4 py-3" style={{ borderColor: info.state.available ? "rgba(184,246,221,0.4)" : "rgba(255,255,255,0.12)" }}>
                <Switch on={info.share.enabled} onChange={(v) => saveShare({ enabled: v })} label="Share this computer" />
                <div>
                  <div className="text-[13.5px] text-white">Share this computer</div>
                  <div className="text-[11px] text-[#8b989e]">
                    {!info.share.enabled ? "Off" : !info.ollama.running ? "Waiting for Ollama" : !info.share.models.length ? "Pick a model below" : info.state.available ? `Live · ${info.share.models.length} model${info.share.models.length === 1 ? "" : "s"}` : "Paused while you're using it"}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Ollama */}
          {info && (
            <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-white/10 pt-4">
              <span className={`h-2 w-2 rounded-full ${info.ollama.running ? "bg-[#b8f6dd]" : info.ollama.installed ? "bg-[#d9c99a]" : "bg-[#d99a9a]"}`} />
              <span className="text-[13px] text-white">Ollama</span>
              <span className="text-[12px] text-[#8b989e]">{info.ollama.running ? `running · v${info.ollama.version}` : info.ollama.installed ? "installed, not running" : "not installed"}</span>
              {!info.ollama.installed && <button type="button" disabled={Boolean(busy)} onClick={() => run("install", () => prov().install())} className="ml-auto bg-[#b8f6dd] px-3 py-1.5 text-[12px] font-medium text-[#070a0f] disabled:opacity-50">{busy === "install" ? "Installing…" : "Install Ollama"}</button>}
              {info.ollama.installed && !info.ollama.running && <button type="button" disabled={Boolean(busy)} onClick={() => run("start", () => prov().start())} className="ml-auto bg-[#b8f6dd] px-3 py-1.5 text-[12px] font-medium text-[#070a0f] disabled:opacity-50">{busy === "start" ? "Starting…" : "Start Ollama"}</button>}
              {install && install.stage === "download" && install.total ? (
                <div className="w-full"><Bar done={install.completed || 0} total={install.total} label="Downloading Ollama" /></div>
              ) : install?.stage === "install" ? <div className="w-full text-[12px] text-[#8b989e]">Installing…</div> : null}
              {install?.manual && (
                <div className="w-full rounded-[3px] border border-white/10 bg-[#070a0f] p-3 text-[12px] text-[#a9b6b2]">
                  On Linux, Ollama installs with this command (it asks for your password):
                  <pre className="mt-2 select-all overflow-x-auto font-mono text-[12px] text-white">{install.manual}</pre>
                </div>
              )}
            </div>
          )}
          {info && eligible?.ok && (
            <div className="mt-4 grid gap-3 border-t border-white/10 pt-4 sm:grid-cols-2">
              <label className="flex items-start gap-3">
                <Switch on={info.share.idleOnly} onChange={(v) => saveShare({ idleOnly: v })} label="Only when I'm away" />
                <span><span className="block text-[13px] text-white">Only when I'm away</span><span className="text-[11.5px] text-[#8b989e]">Shares after 3 minutes without keyboard or mouse; stops the moment you're back.</span></span>
              </label>
              <label className="flex items-start gap-3">
                <Switch on={info.share.optimise} onChange={(v) => saveShare({ optimise: v })} label="Optimise Ollama" />
                <span><span className="block text-[13px] text-white">Optimise Ollama</span><span className="text-[11.5px] text-[#8b989e]">Flash attention and an 8-bit cache: about half the memory for context. Applies the next time Ollama starts.</span></span>
              </label>
            </div>
          )}
          {mine && (
            <div className="mt-4 grid grid-cols-2 gap-px overflow-hidden border border-white/10 bg-white/10 sm:grid-cols-4">
              {[["Earned today", usd(mine.earnings.earned_24h, 4)], ["Earned in total", usd(mine.earnings.earned, 4)], ["Calls today", String(mine.earnings.calls_24h)], ["Tokens served", mine.earnings.tokens.toLocaleString()]].map(([k, v]) => (
                <div key={k} className="bg-[#070a0f] px-4 py-3"><div className="text-[11px] text-[#65737b]">{k}</div><div className="mt-1 text-[18px] text-white">{v}</div></div>
              ))}
            </div>
          )}
          {!token && <p className="mt-4 text-[12.5px] text-[#d9c99a]">Sign in to share: your earnings go to your Verxl account.</p>}
        </section>
      )}

      {!inApp && <ShareDevices token={token} latest={latest} />}

      {/* ---------------- market / gallery */}
      <section id="market" className="mt-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-[24px] text-white">{inApp ? "Models for this computer" : expert ? "Curated shared models" : "Pick by smartness level"}</h2>
            <p className="mt-1 text-[13px] text-[#8b989e]">
              {inApp
                ? "Download, share and price. What fits your memory comes first."
                : expert
                ? "Only the best open-weight models worth sharing. Call any of them directly as local/<model>."
                : "Skip model jargon: pick a smartness level and Verxl routes to the best available shared model automatically."}
            </p>
          </div>
          {!inApp && <ExpertModeToggle expert={expert} onChange={setExpert} />}
        </div>

        {/* Simple (Casual) view: 4 clean Smartness Level cards */}
        {!inApp && !expert && (
          <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {tierCards.map((t) => {
              const col = TIER_COLORS[t.id];
              const priceRange =
                t.best_out != null
                  ? `${usd(t.best_out)} / 1M`
                  : t.min_market_out === t.max_market_out
                  ? `${usd(t.min_market_out)} / 1M`
                  : `${usd(t.min_market_out)}–${usd(t.max_market_out)}`;
              const tierModelNames = t.models
                .map((id) => LOCAL_MODELS.find((m) => m.id === id)?.name)
                .filter(Boolean);
              return (
                <article
                  key={t.id}
                  className="flex flex-col justify-between rounded-[3px] border border-white/10 bg-[#0a0f14] p-4 transition hover:border-white/25"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className={`inline-flex items-center gap-1.5 font-mono text-[10.5px] ${col.text}`}>
                        <SmartnessMeter level={t.level} tier={t.id} />
                        <span>{t.short}</span>
                      </span>
                      <span className="text-[11px] text-[#8b989e]">
                        <span className={`mr-1 inline-block h-1.5 w-1.5 rounded-full ${t.available ? "bg-[#b8f6dd]" : "bg-white/20"}`} />
                        {t.available ? `${t.available} live` : t.online ? `${t.online} paused` : "0 online"}
                      </span>
                    </div>
                    <h3 className="mt-2.5 text-[18px] font-medium text-white">{t.label}</h3>
                    <p className="mt-1 text-[12.5px] leading-5 text-[#8b989e]">{t.blurb}</p>
                    <div className="mt-3 flex flex-wrap gap-1">
                      {tierModelNames.map((nm) => (
                        <span key={nm} className="border border-white/[0.07] bg-white/[0.02] px-1.5 py-0.5 text-[10.5px] text-[#a9b6b2]">
                          {nm}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="mt-4 space-y-2 border-t border-white/[0.07] pt-3">
                    <div className="flex items-baseline justify-between text-[12px]">
                      <span className="text-[#65737b]">{t.best_out != null ? "Cheapest live" : "Market est."}</span>
                      <span className="font-mono text-white">{priceRange}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <code className="min-w-0 flex-1 truncate border border-white/10 bg-[#070a0f] px-2 py-1 font-mono text-[11px] text-[#c9d3d1]">
                        {t.model_id}
                      </code>
                      <button
                        type="button"
                        onClick={() => copyId(t.model_id)}
                        className="shrink-0 border border-white/15 px-2 py-1 font-mono text-[10.5px] text-[#b8f6dd] hover:border-[#b8f6dd]"
                      >
                        {copiedId === t.model_id ? "Copied" : "Copy"}
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        <div className={`flex flex-wrap items-center justify-between gap-2 ${!inApp && !expert ? "mt-7 border-t border-white/[0.07] pt-5" : "mt-4"}`}>
          {!inApp && !expert && (
            <div className="text-[12.5px] text-[#8b989e]">
              {LOCAL_MODELS.length} curated open-weight models power these 4 levels.{" "}
              <button type="button" onClick={() => setExpert(true)} className="text-[#b8f6dd] underline hover:text-white">
                Switch to Expert view
              </button>{" "}
              for exact model IDs, VRAM requirements, and 30-day pricing history.
            </div>
          )}
          {(inApp || expert) && (
            <div className="flex flex-wrap gap-1.5">
              {[...(hw ? [{ id: "fits", label: "Fits this computer" }] : []), ...FILTERS].map((f) => (
                <button key={f.id} type="button" onClick={() => setFilter(f.id)}
                  className={`border px-2.5 py-1 font-mono text-[10.5px] ${filter === f.id ? "border-[#b8f6dd] bg-[#b8f6dd] text-[#070a0f]" : "border-white/15 text-[#a9b6b2] hover:border-white/35"}`}>{f.label}</button>
              ))}
            </div>
          )}
        </div>
        {err && <div className="mt-3 text-[12.5px] text-[#d99a9a]">{err}</div>}
        {(inApp || expert) && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.map((m) => {
            const ok = hw ? fits(m, hw) : true;
            const p = pulls[m.tag];
            const got = has(m);
            const isShared = shared.has(m.id);
            const offer = offerOf(m.id);
            const expanded = open === m.id;
            return (
              <article key={m.id} className={`flex flex-col rounded-[3px] border bg-[#0a0f14] transition ${expanded ? "sm:col-span-2 lg:col-span-3" : ""} ${isShared ? "border-[#b8f6dd]/45" : "border-white/10 hover:border-white/25"}`}>
                <button type="button" onClick={() => setOpen(expanded ? null : m.id)} className="p-4 text-left" aria-expanded={expanded}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[15px] text-white">{m.name}</span>
                        <SmartnessBadge tier={m.tier} level={m.smartness} compact />
                        {m.pick && <span className="bg-[#b8f6dd]/15 px-1.5 py-0.5 text-[10.5px] text-[#b8f6dd]">Pick</span>}
                        {m.uncensored && <span className="bg-[#d9c99a]/15 px-1.5 py-0.5 text-[10.5px] text-[#d9c99a]">Uncensored</span>}
                      </div>
                      <div className="mt-0.5 text-[12px] text-[#65737b]">{m.maker} · {gb(m.size)} download · needs {gb(m.mem)}</div>
                    </div>
                    <div className="shrink-0 whitespace-nowrap text-right">
                      <div className="text-[13px] text-white">{usd(m.best_out ?? m.market_out)}</div>
                      <div className="text-[11px] text-[#65737b]">per 1M out</div>
                    </div>
                  </div>
                  <p className="mt-2 text-[12.5px] leading-5 text-[#8b989e]">{m.blurb}</p>
                  <div className="mt-3 flex items-end gap-3">
                    <div className="flex-1"><Spark pts={m.history} now={m.market_out} /></div>
                    <div className="shrink-0 text-[11.5px] text-[#8b989e]">
                      <span className={`mr-1 inline-block h-1.5 w-1.5 rounded-full ${m.available ? "bg-[#b8f6dd]" : "bg-white/20"}`} />
                      {m.available ? `${m.available} sharing` : m.online ? `${m.online} paused` : "nobody yet"}
                    </div>
                  </div>
                </button>

                {inApp && (
                  <div className="border-t border-white/10 px-4 py-3">
                    {!info?.ollama.running ? (
                      <span className="text-[11.5px] text-[#65737b]">Start Ollama above to download.</span>
                    ) : p && !["success", "error", "cancelled"].includes(p.status) ? (
                      <div className="flex items-center gap-3">
                        <div className="flex-1"><Bar done={p.completed} total={p.total} label={p.total ? "Downloading" : p.status || "Preparing"} /></div>
                        <button type="button" onClick={() => prov().cancel(m.tag)} className="font-mono text-[10px] text-[#8b989e] hover:text-[#d99a9a]">cancel</button>
                      </div>
                    ) : !got ? (
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-[11.5px] text-[#8b989e]">{ok ? (hw ? `Runs here with ${kctx(contextFor(m, hw))} context` : "") : `Needs ${gb(m.mem)}; this computer has about ${gb(hw ? usableMem(hw) : 0)}`}{p?.error ? ` · ${p.error}` : ""}</span>
                        <button type="button" onClick={() => { setPulls((c) => ({ ...c, [m.tag]: { total: 0, completed: 0, status: "starting" } })); prov().pull(m.tag); }}
                          className={`shrink-0 px-3 py-1.5 text-[12px] font-medium ${ok ? "bg-[#b8f6dd] text-[#070a0f] hover:bg-white" : "border border-white/15 text-[#a9b6b2]"}`}>Download {gb(m.size)}</button>
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        <div className="flex items-center gap-3">
                          <Switch on={isShared} onChange={(v) => toggleModel(m, v)} label={`Share ${m.name}`} disabled={!eligible?.ok || !ok} />
                          <span className="text-[12.5px] text-white">{isShared ? "Shared" : "Downloaded"}</span>
                          <span className="text-[12px] text-[#65737b]">{hw ? `${kctx(contextFor(m, hw))} context` : ""}</span>
                          {!isShared && <button type="button" onClick={async () => { await prov().remove(m.tag); void loadInfo(); }} className="ml-auto font-mono text-[10px] text-[#65737b] hover:text-[#d99a9a]">delete</button>}
                        </div>
                        {isShared && token && (
                          <div className="flex flex-wrap items-center gap-2">
                            <select value={offer.mode} onChange={(e) => saveOffer({ ...offer, mode: e.target.value as Offer["mode"], ...(e.target.value === "fixed" && !offer.price_out ? { price_in: m.market_in, price_out: m.market_out } : {}) })}
                              className="border border-white/15 bg-[#070a0f] px-2 py-1 text-[12px] text-white">
                              <option value="under">5% under market · {usd(m.market_out * 0.95)}</option>
                              <option value="market">At market · {usd(m.market_out)}</option>
                              <option value="fixed">My own price</option>
                            </select>
                            {offer.mode === "fixed" && (
                              <>
                                <PriceInput label="in" value={offer.price_in} onSave={(v) => saveOffer({ ...offer, price_in: v })} />
                                <PriceInput label="out" value={offer.price_out} onSave={(v) => saveOffer({ ...offer, price_out: v })} />
                                <span className="text-[11.5px] text-[#65737b]">$ per 1M</span>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {expanded && (
                  <div className="grid gap-5 border-t border-white/10 p-4 lg:grid-cols-[2fr_1fr]">
                    <div>
                      <div className="mb-2 text-[11px] text-[#65737b]">Price history · 30 days</div>
                      <PriceChart m={m} />
                    </div>
                    <div className="space-y-3">
                      <div>
                        <div className="text-[11px] text-[#65737b]">Market price</div>
                        <div className="mt-1 text-[13px] text-white">{usd(m.market_in)} in · {usd(m.market_out)} out <span className="text-[#65737b]">per 1M</span></div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#65737b]">Sharing now</div>
                        {m.sellers.length === 0 ? <div className="mt-1 text-[12px] text-[#8b989e]">Nobody yet. Be the first: the first sharer sets the pace.</div> : (
                          <ul className="mt-1 space-y-1">{m.sellers.slice(0, 8).map((s, i) => (
                            <li key={i} className="flex justify-between text-[11px]"><span className={s.available ? "text-white" : "text-[#65737b]"}>{s.name}{s.available ? "" : " · paused"}</span><span className="text-[#8b989e]">{usd(s.price_out)}</span></li>
                          ))}</ul>
                        )}
                      </div>
                      <div>
                        <div className="text-[11px] text-[#65737b]">Use it</div>
                        <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-[2px] border border-white/10 bg-[#070a0f] p-2 font-mono text-[12px] text-[#c9d3d1]">{`curl https://verxl.com/v1/chat/completions \\\n -H "Authorization: Bearer $VERXL_API_KEY" \\\n -d '{"model":"local/${m.id}","messages":[{"role":"user","content":"hi"}]}'`}</pre>
                      </div>
                      <div className="text-[11.5px] text-[#65737b]">Ollama: {m.tag}</div>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
        )}
      </section>

      {/* ---------------- hidden admin-only: share non-Ollama, Routing providers/routes, and official providers */}
      {isAdmin && token && <AdminShareSection token={token} />}

      {/* ---------------- fine print */}
      <section className="mt-10 grid gap-3 text-[12.5px] leading-6 text-[#8b989e] sm:grid-cols-3">
        <div><div className="text-white">What runs on your computer</div>Only the models you switch on, inside your own Ollama. Callers can't run code, read files or reach anything else on your machine or network.</div>
        <div><div className="text-white">Pricing</div>The market price is the median of everyone's own prices (or the starting price). "5% under" follows it automatically. The cheapest available computer gets the call.</div>
        <div><div className="text-white">Uncensored models</div>Some builds answer without refusals. You choose whether to share them; callers choose whether to use them. Verxl's terms still apply to both.</div>
      </section>
    </div>
  );
};

const Bar: React.FC<{ done: number; total: number; label: string }> = ({ done, total, label }) => {
  const pct = total ? Math.min(100, (done / total) * 100) : 0;
  return (
    <div>
      <div className="flex justify-between text-[11.5px] text-[#8b989e]"><span>{label}</span><span>{total ? `${gb(done / 1e9)} / ${gb(total / 1e9)} · ${pct.toFixed(0)}%` : ""}</span></div>
      <div className="mt-1 h-1.5 overflow-hidden bg-white/10"><div className="h-full bg-[#b8f6dd] transition-[width] duration-300" style={{ width: `${total ? pct : 8}%` }} /></div>
    </div>
  );
};

const PriceInput: React.FC<{ label: string; value: number; onSave: (v: number) => void }> = ({ label, value, onSave }) => {
  const [v, setV] = useState(String(value || ""));
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } setV(String(value || "")); }, [value]);
  return (
    <label className="flex items-center gap-1 text-[11px] text-[#8b989e]">{label}
      <input value={v} onChange={(e) => setV(e.target.value)} onBlur={() => { const n = Number(v); if (Number.isFinite(n) && n >= 0) onSave(n); }}
        inputMode="decimal" className="w-16 border border-white/15 bg-[#070a0f] px-1.5 py-1 text-white outline-none focus:border-[#b8f6dd]/60" />
    </label>
  );
};

const ADMIN_OFFICIAL_PRESETS: { label: string; name: string; base_url: string; official: boolean; model?: string }[] = [
  { label: "Self-hosted (non-Ollama)", name: "Self-hosted (bulbasaur)", base_url: "http://127.0.0.1:8095/v1", official: false, model: "deepseek-v4.1-flash-abliterated" },
  { label: "DeepSeek", name: "DeepSeek Official", base_url: "https://api.deepseek.com/v1", official: true, model: "deepseek-chat" },
  { label: "OpenAI", name: "OpenAI Official", base_url: "https://api.openai.com/v1", official: true, model: "gpt-4o" },
  { label: "Mistral", name: "Mistral Official", base_url: "https://api.mistral.ai/v1", official: true, model: "mistral-large-latest" },
  { label: "Gemini", name: "Google Gemini", base_url: "https://generativelanguage.googleapis.com/v1beta/openai", official: true, model: "gemini-2.5-flash" },
  { label: "xAI", name: "xAI Grok", base_url: "https://api.x.ai/v1", official: true, model: "grok-3" },
  { label: "Moonshot", name: "Moonshot Kimi", base_url: "https://api.moonshot.ai/v1", official: true, model: "kimi-k2.5" },
  { label: "OpenRouter", name: "OpenRouter", base_url: "https://openrouter.ai/api/v1", official: true },
  { label: "Kilo", name: "Kilo Gateway", base_url: "https://api.kilo.ai/api/gateway", official: true },
];

/** Strictly hidden unless the signed-in user is admin. Lets admin publish ANY model (non-Ollama self-hosted, Routing providers/routes, or official providers) publicly in 1 click. */
const AdminShareSection: React.FC<{ token: string; compact?: boolean }> = ({ token, compact }) => {
  type RProv = { id: string; name: string; preset: string; base_url: string; has_key: boolean; cached_models: string[] };
  type RRoute = { name: string; steps: any[] };
  type PubProv = { id: string; name: string; base_url: string; is_official_bridge: boolean; status: string; models: { model_id: string; context_window: number }[] };

  const [data, setData] = useState<{ providers: PubProv[]; routing_providers: RProv[]; routing_routes: RRoute[] } | null>(null);
  const [draft, setDraft] = useState<{
    name: string; base_url: string; from_routing_provider_id?: string; api_key: string;
    model_id: string; context_window: string; prompt_rate: string; completion_rate: string; official: boolean;
  } | null>(null);
  const [msg, setMsg] = useState<{ err?: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const auth = useMemo(() => ({ Authorization: `Bearer ${token}`, "Content-Type": "application/json" }), [token]);
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/admin/models", { headers: { Authorization: `Bearer ${token}` } });
      if (r.ok) setData(await r.json());
    } catch {}
  }, [token]);
  useEffect(() => { void load(); }, [load]);

  const publish = async (payload: {
    name: string; base_url: string; from_routing_provider_id?: string; api_key?: string;
    model_id: string; context_window: number; prompt_rate: number; completion_rate: number; official: boolean;
  }) => {
    if (!payload.model_id.trim()) { setMsg({ err: true, text: "Enter a model ID first." }); return; }
    setBusy(true); setMsg(null);
    try {
      const r = await fetch("/api/admin/models", {
        method: "PUT",
        headers: auth,
        body: JSON.stringify({
          provider: {
            name: payload.name.trim(),
            base_url: payload.base_url.trim(),
            ...(payload.from_routing_provider_id ? { from_routing_provider_id: payload.from_routing_provider_id } : {}),
            ...(payload.api_key ? { api_key: payload.api_key.trim() } : {}),
            is_official_bridge: payload.official,
            status: "ACTIVE",
            models: [{
              model_id: payload.model_id.trim(),
              name: payload.model_id.trim(),
              upstream_model: payload.model_id.trim(),
              context_window: Math.max(1024, payload.context_window || 128000),
              prompt_rate: Math.max(0, payload.prompt_rate || 0),
              completion_rate: Math.max(0, payload.completion_rate || 0),
              allow_thinking: true,
              allow_tools: true,
            }],
          },
        }),
      });
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setDraft(null);
      setMsg({ text: `Shared ${payload.model_id.trim()} (${payload.official ? "Official provider" : "Verxl / Community"}). Live on /v1 within 10s.` });
      await load();
    } catch (e: any) {
      setMsg({ err: true, text: String(e?.message || e) });
    } finally {
      setBusy(false);
    }
  };

  const removePublished = async (p: PubProv) => {
    if (!window.confirm(`Unpublish ${p.name}?`)) return;
    const r = await fetch(`/api/admin/models?id=${encodeURIComponent(p.id)}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
    if (r.ok) { setMsg({ text: `Unpublished ${p.name}.` }); await load(); }
  };

  const openFromRouting = (rp: RProv, official: boolean) => {
    const m0 = rp.cached_models[0] || (rp.preset === "local" && /8095|deepseek|flash/i.test(`${rp.name} ${rp.base_url}`) ? "deepseek-v4.1-flash-abliterated" : "");
    setDraft({
      name: rp.name, base_url: rp.base_url, from_routing_provider_id: rp.id, api_key: "",
      model_id: m0, context_window: String(contextOf(m0 || rp.name)), prompt_rate: "0", completion_rate: "0", official,
    });
  };
  const openFromRoute = (rr: RRoute, official: boolean) => {
    setDraft({
      name: `Route: ${rr.name}`, base_url: `route:${rr.name}`, api_key: "",
      model_id: rr.name, context_window: "128000", prompt_rate: "0", completion_rate: "0", official,
    });
  };
  const openPreset = (pre: (typeof ADMIN_OFFICIAL_PRESETS)[number]) => {
    const m0 = pre.model || "";
    setDraft({
      name: pre.name, base_url: pre.base_url, api_key: "",
      model_id: m0, context_window: String(contextOf(m0 || pre.name)), prompt_rate: "0", completion_rate: "0", official: pre.official,
    });
  };

  const inp = "border border-white/15 bg-[#070a0f] px-2 py-1 text-[12px] text-white font-mono outline-none focus:border-[#b8f6dd]/60 min-w-0";

  return (
    <section className={compact ? "space-y-4" : "mt-10 rounded-[4px] border border-[#c9b8f6]/35 bg-[#0a0f14] p-5 space-y-4"}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <span className="bg-[#c9b8f6]/15 px-1.5 py-0.5 text-[10.5px] font-mono text-[#c9b8f6]">ADMIN ONLY</span>
            <h2 className="text-[16px] text-white">Share any model publicly (non-Ollama, Routing & Official providers)</h2>
          </div>
          <p className="mt-0.5 text-[12px] text-[#8b989e]">Hidden from non-admins. Publish non-Ollama self-hosted servers on your devices, personal Routing providers/routes, or Official providers straight to /v1.</p>
        </div>
        <div className="flex gap-2">
          <a href="/routes" className="border border-white/15 px-2.5 py-1 text-[11.5px] text-[#c9d3d1] hover:border-[#b8f6dd]/60 hover:text-white">Open Routing →</a>
          <a href="/console?admin=models" className="border border-white/15 px-2.5 py-1 text-[11.5px] text-[#c9d3d1] hover:border-[#b8f6dd]/60 hover:text-white">Full Admin Models →</a>
        </div>
      </div>

      {msg && <div className={`text-[12px] ${msg.err ? "text-[#d99a9a]" : "text-[#b8f6dd]"}`}>{msg.text}</div>}

      {/* Official & non-Ollama quick buttons */}
      <div>
        <div className="text-[11px] text-[#65737b] mb-1.5">Official & non-Ollama provider quick add</div>
        <div className="flex flex-wrap gap-1.5">
          {ADMIN_OFFICIAL_PRESETS.map((pre) => (
            <button key={pre.label} type="button" onClick={() => openPreset(pre)}
              className={`rounded-[2px] border px-2.5 py-1 text-[11.5px] ${pre.official ? "border-[#9ab8d9]/30 text-[#9ab8d9] hover:border-[#9ab8d9]" : "border-[#b8f6dd]/35 text-[#b8f6dd] hover:border-[#b8f6dd]"}`}>
              + {pre.label}
            </button>
          ))}
        </div>
      </div>

      {/* From personal Routing (non-Ollama local + BYOK + routes) */}
      {data && (data.routing_providers.length > 0 || data.routing_routes.length > 0) && (
        <div className="space-y-2">
          <div className="text-[11px] text-[#65737b]">From your Routing (click to share publicly)</div>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {data.routing_providers.map((rp) => {
              const m0 = rp.cached_models[0] || (rp.preset === "local" && /8095|deepseek|flash/i.test(`${rp.name} ${rp.base_url}`) ? "deepseek-v4.1-flash-abliterated" : "");
              return (
                <div key={rp.id} className="flex items-center gap-2 rounded-[2px] border border-white/10 bg-[#070a0f] px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[12.5px] text-white">{rp.name}</div>
                    <div className="truncate text-[11px] text-[#65737b] font-mono">{rp.preset === "local" ? `non-Ollama · ${rp.base_url}` : rp.base_url}{m0 ? ` · ${m0}` : ""}</div>
                  </div>
                  <button type="button" onClick={() => openFromRouting(rp, false)} className="shrink-0 border border-[#b8f6dd]/40 px-2 py-1 text-[11px] text-[#b8f6dd] hover:bg-[#b8f6dd]/10">Share</button>
                  <button type="button" onClick={() => openFromRouting(rp, true)} className="shrink-0 border border-[#9ab8d9]/40 px-2 py-1 text-[11px] text-[#9ab8d9] hover:bg-[#9ab8d9]/10">Official</button>
                </div>
              );
            })}
            {data.routing_routes.map((rr) => (
              <div key={rr.name} className="flex items-center gap-2 rounded-[2px] border border-white/10 bg-[#070a0f] px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[12.5px] text-[#b8f6dd]">route: {rr.name}</div>
                  <div className="truncate text-[11px] text-[#65737b]">{rr.steps.length} step{rr.steps.length === 1 ? "" : "s"}</div>
                </div>
                <button type="button" onClick={() => openFromRoute(rr, false)} className="shrink-0 border border-[#b8f6dd]/40 px-2 py-1 text-[11px] text-[#b8f6dd] hover:bg-[#b8f6dd]/10">Share</button>
                <button type="button" onClick={() => openFromRoute(rr, true)} className="shrink-0 border border-[#9ab8d9]/40 px-2 py-1 text-[11px] text-[#9ab8d9] hover:bg-[#9ab8d9]/10">Official</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Inline quick publish form */}
      {draft && (
        <div className="rounded-[3px] border border-[#b8f6dd]/40 bg-[#070a0f] p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12.5px] text-white">Publish {draft.name}</span>
            <button type="button" onClick={() => setDraft({ ...draft, official: true })}
              className={`rounded-[2px] border px-2 py-0.5 text-[11px] ${draft.official ? "border-[#9ab8d9] bg-[#9ab8d9]/15 text-[#9ab8d9]" : "border-white/10 text-[#8b989e]"}`}>Official provider</button>
            <button type="button" onClick={() => setDraft({ ...draft, official: false })}
              className={`rounded-[2px] border px-2 py-0.5 text-[11px] ${!draft.official ? "border-[#b8f6dd] bg-[#b8f6dd]/15 text-[#b8f6dd]" : "border-white/10 text-[#8b989e]"}`}>Verxl / Community</button>
            <button type="button" onClick={() => setDraft(null)} className="ml-auto text-[11.5px] text-[#8b989e] hover:text-white">Cancel ×</button>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            <label className="space-y-0.5"><span className="text-[11px] text-[#65737b]">Provider name</span><input className={`${inp} w-full`} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></label>
            <label className="space-y-0.5"><span className="text-[11px] text-[#65737b]">Endpoint URL (127.0.0.1 = your device relay)</span><input className={`${inp} w-full`} value={draft.base_url} onChange={(e) => setDraft({ ...draft, base_url: e.target.value })} /></label>
            <label className="space-y-0.5"><span className="text-[11px] text-[#65737b]">Model ID</span><input className={`${inp} w-full`} value={draft.model_id} onChange={(e) => setDraft({ ...draft, model_id: e.target.value, context_window: String(contextOf(e.target.value)) })} placeholder="deepseek-v4.1-flash-abliterated" /></label>
            <label className="space-y-0.5"><span className="text-[11px] text-[#65737b]">Context ({fmtCtx(Number(draft.context_window) || 0)})</span><input className={`${inp} w-full`} inputMode="numeric" value={draft.context_window} onChange={(e) => setDraft({ ...draft, context_window: e.target.value.replace(/\D/g, "") })} /></label>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-0.5"><span className="text-[11px] text-[#65737b]">In $/1M</span><input className={`${inp} w-full`} inputMode="decimal" value={draft.prompt_rate} onChange={(e) => setDraft({ ...draft, prompt_rate: e.target.value })} /></label>
              <label className="space-y-0.5"><span className="text-[11px] text-[#65737b]">Out $/1M</span><input className={`${inp} w-full`} inputMode="decimal" value={draft.completion_rate} onChange={(e) => setDraft({ ...draft, completion_rate: e.target.value })} /></label>
            </div>
            {!draft.from_routing_provider_id && !draft.base_url.startsWith("route:") && (
              <label className="space-y-0.5"><span className="text-[11px] text-[#65737b]">API key (optional for local)</span><input className={`${inp} w-full`} type="password" value={draft.api_key} onChange={(e) => setDraft({ ...draft, api_key: e.target.value })} placeholder="sk-…" /></label>
            )}
          </div>
          <button type="button" disabled={busy} onClick={() => void publish({
            name: draft.name, base_url: draft.base_url, from_routing_provider_id: draft.from_routing_provider_id, api_key: draft.api_key,
            model_id: draft.model_id, context_window: Number(draft.context_window) || 128000, prompt_rate: Number(draft.prompt_rate) || 0, completion_rate: Number(draft.completion_rate) || 0, official: draft.official,
          })} className="bg-[#b8f6dd] px-3.5 py-1.5 text-[12px] font-medium text-[#070a0f] hover:bg-white disabled:opacity-40">
            {busy ? "Publishing…" : "Publish publicly now"}
          </button>
        </div>
      )}

      {/* Currently published admin providers */}
      {data && data.providers.length > 0 && (
        <div className="space-y-1">
          <div className="text-[11px] text-[#65737b]">Currently published ({data.providers.length})</div>
          <div className="divide-y divide-white/[0.06] border border-white/10 bg-[#070a0f]">
            {data.providers.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center gap-2 px-3 py-1.5 text-[11.5px]">
                <span className={`h-1.5 w-1.5 rounded-full ${p.status === "ACTIVE" ? "bg-[#b8f6dd]" : "bg-white/25"}`} />
                <span className="text-white">{p.name}</span>
                {p.is_official_bridge && <span className="bg-[#9ab8d9]/15 px-1 text-[10.5px] text-[#9ab8d9]">official</span>}
                <span className="font-mono text-[#65737b] truncate">{p.models.map((m) => `${m.model_id} (${fmtCtx(m.context_window)})`).join(", ")}</span>
                <button type="button" onClick={() => void removePublished(p)} className="ml-auto text-[11px] text-[#65737b] hover:text-[#d99a9a]">remove</button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};
