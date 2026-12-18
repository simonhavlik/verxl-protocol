// /share — share the models on your own computer with everyone on Verxl, and earn per token.
// In a browser: what it is, the live market (who shares what, at what price, price history) and the app download.
// In the Verxl app: the same page becomes the control panel for this computer: hardware check, Ollama (install,
// start), model downloads with progress, what to share, when, and at what price.
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LOCAL_MODELS, canShare, contextFor, fits, usableMem, type Hardware, type LocalModel } from "../../functions/api/lib/localModels";
import { useAuth } from "../context/AuthContext";

type Point = { at: string; price_in: number; price_out: number; providers: number };
type MarketModel = LocalModel & { market_in: number; market_out: number; online: number; available: number; best_in: number | null; best_out: number | null;
  sellers: { name: string; available: boolean; price_in: number; price_out: number; mode: string }[]; history: Point[] };
type Info = { hardware: Hardware; ollama: { installed: boolean; running: boolean; version: string }; local: { name: string; size: number }[];
  share: { enabled: boolean; idleOnly: boolean; optimise: boolean; models: { id: string; tag: string; ctx: number }[] }; state: { serves: string[]; available: boolean }; platform: string };
type Offer = { model_id: string; mode: "under" | "market" | "fixed"; price_in: number; price_out: number };
type Mine = { offers: Offer[]; earnings: { calls: number; earned: number; calls_24h: number; earned_24h: number; tokens: number } };
type Pull = { total: number; completed: number; status: string; error?: string };

const MINT = "#b8f6dd";
const prov = (): any => (typeof window !== "undefined" ? (window as any).verxlNative?.provider : null);
const usd = (v: number | null | undefined, d = 3) => (v == null ? "—" : `$${Number(v).toFixed(v < 0.01 && v > 0 ? 4 : d)}`);
const gb = (n: number) => `${n < 10 ? n.toFixed(1) : Math.round(n)} GB`;
const kctx = (n: number) => `${Math.round(n / 1024)}k`;
const sameTag = (a: string, b: string) => {
  const n = (t: string) => { const x = t.toLowerCase(); return x.includes(":") ? x : `${x}:latest`; };
  return n(a) === n(b);
};
const FILTERS: { id: string; label: string; test: (m: LocalModel) => boolean }[] = [
  { id: "all", label: "All", test: () => true },
  { id: "pick", label: "Recommended", test: (m) => Boolean(m.pick) },
  { id: "uncensored", label: "Uncensored", test: (m) => Boolean(m.uncensored) },
  { id: "standard", label: "Standard", test: (m) => !m.uncensored },
  { id: "small", label: "Small & fast", test: (m) => m.kinds.includes("small") },
  { id: "coding", label: "Coding", test: (m) => m.kinds.includes("coding") },
  { id: "reasoning", label: "Reasoning", test: (m) => m.kinds.includes("reasoning") },
  { id: "vision", label: "Sees images", test: (m) => m.kinds.includes("vision") },
];

// ---------------------------------------------------------------- charts
const Spark: React.FC<{ pts: Point[]; now: number }> = ({ pts, now }) => {
  const vals = pts.length >= 2 ? pts.map((p) => p.price_out) : [now, now];
  const lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || hi * 0.2 || 1;
  const d = vals.map((v, i) => `${i ? "L" : "M"}${(i / (vals.length - 1)) * 100},${28 - ((v - lo) / span) * 24 - 2}`).join(" ");
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="h-7 w-full" aria-hidden>
      <path d={`${d} L100,30 L0,30 Z`} fill="rgba(184,246,221,0.08)" />
      <path d={d} fill="none" stroke={MINT} strokeWidth="1.2" vectorEffect="non-scaling-stroke" strokeDasharray={pts.length >= 2 ? undefined : "3 3"} />
    </svg>
  );
};

/** OpenRouter-style price history: output and input price per 1M tokens over 30 days, people sharing as bars. */
const PriceChart: React.FC<{ m: MarketModel }> = ({ m }) => {
  const [hover, setHover] = useState<number | null>(null);
  const pts: Point[] = m.history.length ? m.history : [{ at: new Date().toISOString(), price_in: m.market_in, price_out: m.market_out, providers: m.online }];
  const W = 640, H = 200, P = { l: 48, r: 12, t: 12, b: 26 };
  const t0 = Date.parse(pts[0].at), t1 = Math.max(Date.parse(pts[pts.length - 1].at), t0 + 3600e3);
  const hi = Math.max(...pts.map((p) => Math.max(p.price_out, p.price_in))) * 1.15 || 1;
  const maxProv = Math.max(1, ...pts.map((p) => p.providers));
  const x = (t: string) => P.l + ((Date.parse(t) - t0) / (t1 - t0)) * (W - P.l - P.r);
  const y = (v: number) => H - P.b - (v / hi) * (H - P.t - P.b);
  const line = (k: "price_in" | "price_out") => pts.map((p, i) => `${i ? "L" : "M"}${pts.length === 1 ? (i ? W - P.r : P.l) : x(p.at)},${y(p[k])}`).join(" ") + (pts.length === 1 ? ` L${W - P.r},${y(pts[0][k])}` : "");
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => hi * f);
  const hp = hover != null ? pts[hover] : null;
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`${m.name} price history`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * W;
          let best = 0, bd = Infinity; pts.forEach((p, i) => { const dd = Math.abs(x(p.at) - px); if (dd < bd) { bd = dd; best = i; } });
          setHover(best);
        }}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={P.l} x2={W - P.r} y1={y(v)} y2={y(v)} stroke="rgba(255,255,255,0.06)" />
            <text x={P.l - 6} y={y(v) + 3} textAnchor="end" fontSize="9" fill="#65737b" fontFamily="monospace">${v.toFixed(v < 0.1 ? 3 : 2)}</text>
          </g>
        ))}
        {pts.map((p, i) => (
          <rect key={i} x={(pts.length === 1 ? P.l : x(p.at)) - 2} width={4} y={H - P.b - (p.providers / maxProv) * 30} height={(p.providers / maxProv) * 30} fill="rgba(154,184,217,0.25)" />
        ))}
        <path d={line("price_in")} fill="none" stroke="#9ab8d9" strokeWidth="1.5" />
        <path d={line("price_out")} fill="none" stroke={MINT} strokeWidth="2" />
        {hp && <line x1={x(hp.at)} x2={x(hp.at)} y1={P.t} y2={H - P.b} stroke="rgba(255,255,255,0.25)" strokeDasharray="2 3" />}
        <text x={P.l} y={H - 8} fontSize="9" fill="#65737b" fontFamily="monospace">{new Date(t0).toLocaleDateString()}</text>
        <text x={W - P.r} y={H - 8} textAnchor="end" fontSize="9" fill="#65737b" fontFamily="monospace">{pts.length > 1 ? new Date(t1).toLocaleDateString() : "now"}</text>
      </svg>
      <div className="mt-1 flex flex-wrap gap-4 font-mono text-[10px] text-[#8b989e]">
        <span><span className="mr-1 inline-block h-[2px] w-3 align-middle" style={{ background: MINT }} />output / 1M</span>
        <span><span className="mr-1 inline-block h-[2px] w-3 align-middle bg-[#9ab8d9]" />input / 1M</span>
        <span><span className="mr-1 inline-block h-2 w-2 align-middle bg-[#9ab8d9]/30" />people sharing</span>
        {hp ? <span className="text-white">{new Date(hp.at).toLocaleString()} · {usd(hp.price_in)} in · {usd(hp.price_out)} out · {hp.providers} sharing</span>
          : m.history.length < 2 && <span>History builds up hour by hour while people share it.</span>}
      </div>
    </div>
  );
};

const Switch: React.FC<{ on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }> = ({ on, onChange, label, disabled }) => (
  <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
    className={`relative h-5 w-9 shrink-0 rounded-full transition disabled:opacity-40 ${on ? "bg-[#b8f6dd]" : "bg-white/15"}`}>
    <span className={`absolute top-[3px] h-[14px] w-[14px] rounded-full bg-[#070a0f] transition-all ${on ? "left-[19px]" : "left-[3px]"}`} />
  </button>
);

// ---------------------------------------------------------------- page
export const SharePage: React.FC = () => {
  const { token } = useAuth();
  const [market, setMarket] = useState<MarketModel[] | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [mine, setMine] = useState<Mine | null>(null);
  const [pulls, setPulls] = useState<Record<string, Pull>>({});
  const [install, setInstall] = useState<{ stage: string; completed?: number; total?: number; manual?: string; error?: string } | null>(null);
  const [filter, setFilter] = useState("all");
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const inApp = Boolean(prov());

  const loadMarket = useCallback(async () => {
    try { const r = await fetch("/api/market"); const j: any = await r.json(); setMarket(j.models || []); } catch { setMarket((x) => x || []); }
  }, []);
  const loadInfo = useCallback(async () => { if (prov()) try { setInfo(await prov().info()); } catch (e: any) { setErr(String(e?.message || e)); } }, []);
  const loadMine = useCallback(async () => {
    if (!token) return;
    try { const r = await fetch("/api/market/mine", { headers: { Authorization: `Bearer ${token}` } }); if (r.ok) setMine(await r.json()); } catch {}
  }, [token]);
  useEffect(() => { void loadMarket(); void loadInfo(); const t = setInterval(() => { void loadMarket(); void loadInfo(); }, 30000); return () => clearInterval(t); }, [loadMarket, loadInfo]);
  useEffect(() => { void loadMine(); }, [loadMine]);
  useEffect(() => {
    const p = prov(); if (!p?.onProgress) return;
    return p.onProgress((e: any) => {
      if (e.ch === "pull") {
        setPulls((cur) => ({ ...cur, [e.tag]: { total: e.total || cur[e.tag]?.total || 0, completed: e.completed ?? cur[e.tag]?.completed ?? 0, status: e.status, error: e.error } }));
        if (e.done) { void loadInfo(); setTimeout(() => setPulls((cur) => { const n = { ...cur }; if (n[e.tag]?.status === "success") delete n[e.tag]; return n; }), 1500); }
      }
      if (e.ch === "install") setInstall((cur) => ({ ...(cur || {}), ...e }));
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
    try { const r = await prov().share(patch); setInfo((cur) => (cur ? { ...cur, share: r.share, state: r.state } : cur)); } catch (e: any) { setErr(String(e?.message || e)); }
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

  const sharingNow = (market || []).reduce((n, m) => n + m.online, 0);
  const modelsLive = (market || []).filter((m) => m.available > 0).length;
  const cheapest = (market || []).filter((m) => m.best_out != null).sort((a, b) => (a.best_out! - b.best_out!))[0];

  return (
    <div className="mx-auto w-full max-w-6xl px-4 pb-24 pt-8 sm:px-6">
      {/* ---------------- hero */}
      <section className="relative overflow-hidden rounded-[4px] border border-white/10 bg-[radial-gradient(900px_320px_at_20%_-80px,rgba(184,246,221,0.12),transparent_70%),radial-gradient(700px_300px_at_90%_0,rgba(154,184,217,0.08),transparent_70%)] p-6 sm:p-10">
        <div className="font-mono text-[10px] uppercase tracking-[0.2em] text-[#b8f6dd]/80">Verxl Share</div>
        <h1 className="mt-3 max-w-3xl text-[34px] font-medium leading-[1.08] text-white sm:text-[52px]">Your computer is an AI provider.<span className="block text-[#8b989e]">It just didn't know yet.</span></h1>
        <p className="mt-5 max-w-2xl text-[15px] leading-7 text-[#a9b6b2]">
          Share the models on your own Mac or PC with everyone on Verxl. Ollama runs them, the Verxl app carries the calls, and you keep
          <span className="text-white"> 99.5% of every token</span>. Price it 5% under the market and win the traffic, or set your own. Share only while you're away, so it never slows you down.
        </p>
        <div className="mt-7 flex flex-wrap gap-3">
          {inApp ? <a href="#this-computer" className="bg-[#b8f6dd] px-5 py-2.5 text-[14px] font-medium text-[#070a0f] hover:bg-white">Set up this computer</a>
            : <a href="/products#downloads" className="bg-[#b8f6dd] px-5 py-2.5 text-[14px] font-medium text-[#070a0f] hover:bg-white">Get the Verxl app</a>}
          <a href="#market" className="border border-white/20 px-5 py-2.5 text-[14px] text-white hover:border-white/40">See the market</a>
        </div>
        <dl className="mt-9 grid grid-cols-2 gap-px overflow-hidden border border-white/10 bg-white/10 sm:grid-cols-4">
          {[
            ["Sharing now", market ? String(sharingNow) : "…", "computers online"],
            ["Models live", market ? String(modelsLive) : "…", `of ${LOCAL_MODELS.length} in the catalogue`],
            ["Cheapest now", cheapest ? usd(cheapest.best_out) : "—", cheapest ? `${cheapest.name} · per 1M out` : "per 1M output tokens"],
            ["Your cut", "99.5%", "verxl keeps 0.5%"],
          ].map(([k, v, s]) => (
            <div key={k} className="bg-[#070a0f] p-4">
              <dt className="font-mono text-[9px] uppercase tracking-[0.16em] text-[#65737b]">{k}</dt>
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
            <div className="font-mono text-[11px] text-[#b8f6dd]">{n}</div>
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
              <div className="font-mono text-[9px] uppercase tracking-[0.16em] text-[#65737b]">This computer</div>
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
                <div key={k} className="bg-[#070a0f] px-4 py-3"><div className="font-mono text-[9px] uppercase tracking-[0.14em] text-[#65737b]">{k}</div><div className="mt-1 text-[18px] text-white">{v}</div></div>
              ))}
            </div>
          )}
          {!token && <p className="mt-4 text-[12.5px] text-[#d9c99a]">Sign in to share: your earnings go to your Verxl account.</p>}
        </section>
      )}

      {/* ---------------- market / gallery */}
      <section id="market" className="mt-8">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-[24px] text-white">{inApp ? "Models for this computer" : "The market"}</h2>
            <p className="mt-1 text-[13px] text-[#8b989e]">{inApp ? "Download, share and price. What fits your memory comes first." : "What people share right now, at what price. Call any of them as local/<model> with your Verxl key."}</p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {[...(hw ? [{ id: "fits", label: "Fits this computer" }] : []), ...FILTERS].map((f) => (
              <button key={f.id} type="button" onClick={() => setFilter(f.id)}
                className={`border px-2.5 py-1 font-mono text-[10.5px] ${filter === f.id ? "border-[#b8f6dd] bg-[#b8f6dd] text-[#070a0f]" : "border-white/15 text-[#a9b6b2] hover:border-white/35"}`}>{f.label}</button>
            ))}
          </div>
        </div>
        {err && <div className="mt-3 text-[12.5px] text-[#d99a9a]">{err}</div>}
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
                        {m.pick && <span className="bg-[#b8f6dd]/15 px-1.5 py-0.5 font-mono text-[9px] uppercase text-[#b8f6dd]">Pick</span>}
                        {m.uncensored ? <span className="bg-[#d9c99a]/15 px-1.5 py-0.5 font-mono text-[9px] uppercase text-[#d9c99a]">Uncensored</span>
                          : <span className="bg-white/5 px-1.5 py-0.5 font-mono text-[9px] uppercase text-[#8b989e]">Standard</span>}
                      </div>
                      <div className="mt-0.5 font-mono text-[10.5px] text-[#65737b]">{m.maker} · {gb(m.size)} download · needs {gb(m.mem)}</div>
                    </div>
                    <div className="text-right">
                      <div className="font-mono text-[13px] text-white">{usd(m.best_out ?? m.market_out)}</div>
                      <div className="font-mono text-[9px] text-[#65737b]">per 1M out</div>
                    </div>
                  </div>
                  <p className="mt-2 text-[12.5px] leading-5 text-[#8b989e]">{m.blurb}</p>
                  <div className="mt-3 flex items-end gap-3">
                    <div className="flex-1"><Spark pts={m.history} now={m.market_out} /></div>
                    <div className="shrink-0 font-mono text-[10px] text-[#8b989e]">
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
                          <span className="font-mono text-[10.5px] text-[#65737b]">{hw ? `${kctx(contextFor(m, hw))} context` : ""}</span>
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
                                <span className="font-mono text-[10px] text-[#65737b]">$ per 1M</span>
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
                      <div className="mb-2 font-mono text-[9px] uppercase tracking-[0.16em] text-[#65737b]">Price history · 30 days</div>
                      <PriceChart m={m} />
                    </div>
                    <div className="space-y-3">
                      <div>
                        <div className="font-mono text-[9px] uppercase tracking-[0.16em] text-[#65737b]">Market price</div>
                        <div className="mt-1 text-[13px] text-white">{usd(m.market_in)} in · {usd(m.market_out)} out <span className="text-[#65737b]">per 1M</span></div>
                      </div>
                      <div>
                        <div className="font-mono text-[9px] uppercase tracking-[0.16em] text-[#65737b]">Sharing now</div>
                        {m.sellers.length === 0 ? <div className="mt-1 text-[12px] text-[#8b989e]">Nobody yet. Be the first: the first sharer sets the pace.</div> : (
                          <ul className="mt-1 space-y-1">{m.sellers.slice(0, 8).map((s, i) => (
                            <li key={i} className="flex justify-between font-mono text-[11px]"><span className={s.available ? "text-white" : "text-[#65737b]"}>{s.name}{s.available ? "" : " · paused"}</span><span className="text-[#8b989e]">{usd(s.price_out)}</span></li>
                          ))}</ul>
                        )}
                      </div>
                      <div>
                        <div className="font-mono text-[9px] uppercase tracking-[0.16em] text-[#65737b]">Use it</div>
                        <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded-[2px] border border-white/10 bg-[#070a0f] p-2 font-mono text-[10.5px] text-[#c9d3d1]">{`curl https://verxl.com/v1/chat/completions \\\n -H "Authorization: Bearer $VERXL_API_KEY" \\\n -d '{"model":"local/${m.id}","messages":[{"role":"user","content":"hi"}]}'`}</pre>
                      </div>
                      <div className="font-mono text-[10px] text-[#65737b]">Ollama: {m.tag}</div>
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </section>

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
      <div className="flex justify-between font-mono text-[10px] text-[#8b989e]"><span>{label}</span><span>{total ? `${gb(done / 1e9)} / ${gb(total / 1e9)} · ${pct.toFixed(0)}%` : ""}</span></div>
      <div className="mt-1 h-1.5 overflow-hidden bg-white/10"><div className="h-full bg-[#b8f6dd] transition-[width] duration-300" style={{ width: `${total ? pct : 8}%` }} /></div>
    </div>
  );
};

const PriceInput: React.FC<{ label: string; value: number; onSave: (v: number) => void }> = ({ label, value, onSave }) => {
  const [v, setV] = useState(String(value || ""));
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } setV(String(value || "")); }, [value]);
  return (
    <label className="flex items-center gap-1 font-mono text-[11px] text-[#8b989e]">{label}
      <input value={v} onChange={(e) => setV(e.target.value)} onBlur={() => { const n = Number(v); if (Number.isFinite(n) && n >= 0) onSave(n); }}
        inputMode="decimal" className="w-16 border border-white/15 bg-[#070a0f] px-1.5 py-1 text-white outline-none focus:border-[#b8f6dd]/60" />
    </label>
  );
};
