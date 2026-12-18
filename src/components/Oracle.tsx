// /oracle: the quality oracle. Every 10 minutes each model Verxl serves gets the same canary question with a known
// answer; this page shows what came back. Nothing here is simulated.
import React, { useEffect, useState } from "react";
import { Activity, CheckCircle2, XCircle, Clock, Radar } from "lucide-react";

type Hour = { n: number; ok: number; busy: number };
type Row = { id: string; name: string; provider: string; kind: string; paused?: boolean; checks_24h: number; uptime_24h: number | null; correct_24h: number | null; p50_ms: number | null; p90_ms: number | null; hours: Hour[];
  last: { at: string; ok: boolean; correct: boolean; status: number; ms: number; note: string } | null };
type Data = { updated: string | null; next_round_in_s: number; models: Row[]; shared: { id: string; sellers: number; available: number; price_out: number }[] };

const pct = (v: number | null) => (v == null ? "—" : `${(v * 100).toFixed(v === 1 ? 0 : 1)}%`);
const secs = (ms: number | null) => (ms == null ? "—" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
const ago = (t: string | null) => { if (!t) return "never"; const s = Math.round((Date.now() - new Date(t).getTime()) / 1000); return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`; };
const KIND: Record<string, string> = { verxl: "text-[#b8f6dd] bg-[#b8f6dd]/10", official: "text-[#9ab8d9] bg-[#9ab8d9]/10", provider: "text-[#c9b8f6] bg-[#c9b8f6]/10" };

const Bars: React.FC<{ hours: Hour[] }> = ({ hours }) => (
  <div className="flex h-6 items-end gap-[2px]" aria-label="Last 24 hours, one bar per hour">
    {hours.map((h, i) => {
      const c = !h.n ? "bg-white/[0.06]" : h.ok === h.n ? "bg-[#b8f6dd]" : h.ok > 0 || h.busy ? "bg-[#d9c99a]" : "bg-[#e39a9a]";
      return <span key={i} title={`${24 - i} h ago · ${h.ok}/${h.n} answered${h.busy ? ` · ${h.busy} busy` : ""}`} className={`w-[5px] rounded-[1px] ${c}`} style={{ height: h.n ? "100%" : "35%" }} />;
    })}
  </div>
);

export const Oracle: React.FC = () => {
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    let dead = false;
    const load = () => fetch("/api/oracle").then((r) => r.json()).then((j: any) => { if (!dead) { setData(j); setErr(""); } }).catch((e) => !dead && setErr(String(e)));
    void load(); const t = setInterval(load, 30000);
    return () => { dead = true; clearInterval(t); };
  }, []);

  const models = data?.models || [];
  const live = models.filter((m) => !m.paused);
  const checked = live.filter((m) => m.checks_24h);
  const up = checked.filter((m) => m.last?.ok).length;
  const allChecks = models.reduce((n, m) => n + m.checks_24h, 0);
  const overall = allChecks ? models.reduce((n, m) => n + (m.uptime_24h || 0) * m.checks_24h, 0) / allChecks : null;

  return (
    <div className="mx-auto w-full max-w-7xl space-y-10 px-4 pb-20 pt-12 sm:px-6 lg:px-8">
      <section className="grid items-end gap-8 lg:grid-cols-[1.2fr_1fr]">
        <div>
          <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.18em] text-[#65737b]"><Radar className="h-3.5 w-3.5 text-[#b8f6dd]" />Quality oracle</div>
          <h1 className="mt-3 text-[44px] font-medium leading-[0.95] tracking-[-0.045em] text-white sm:text-[60px]">Every model,<br /><span className="text-[#8fa39b]">checked every ten minutes.</span></h1>
          <p className="mt-5 max-w-[56ch] text-[15.5px] leading-relaxed text-[#8b989e]">
            The oracle sends each model running on Verxl hardware or a community provider the same question with a known answer. It records whether the model answered, whether the answer was right, and how long it took. A model that is up but busy counts as busy, not down. You see the raw results below.
          </p>
        </div>
        <div className="grid grid-cols-3 gap-px overflow-hidden rounded-[6px] border border-white/10 bg-white/10">
          {[["Answering now", data ? `${up}/${checked.length || live.length}` : "…"], ["Uptime · 24 h", pct(overall)], ["Checks · 24 h", data ? String(allChecks) : "…"]].map(([k, v]) => (
            <div key={k} className="bg-[#0a0f14] p-4"><div className="font-mono text-[9px] uppercase tracking-[0.14em] text-[#65737b]">{k}</div><div className="mt-1.5 font-mono text-[26px] leading-none text-white">{v}</div></div>
          ))}
          <div className="col-span-3 flex items-center justify-between bg-[#0a0f14] px-4 py-2 font-mono text-[10.5px] text-[#65737b]">
            <span>Last round {ago(data?.updated || null)}</span><span>{data ? (data.next_round_in_s ? `next in ${Math.ceil(data.next_round_in_s / 60)} min` : "running now") : ""}</span>
          </div>
        </div>
      </section>

      {err && !data && <div className="text-[13px] text-[#e39a9a]">Couldn't reach the oracle ({err}).</div>}

      <section className="overflow-hidden rounded-[6px] border border-white/10 bg-[#0a0f14]">
        <div className="grid grid-cols-[minmax(0,1.6fr)_120px_86px_86px_86px_150px] gap-3 border-b border-white/[0.07] px-4 py-2 font-mono text-[9px] uppercase tracking-[0.13em] text-[#4c585e] max-lg:grid-cols-[minmax(0,1fr)_80px_130px]">
          <span>Model</span><span className="max-lg:hidden">Last check</span><span className="text-right max-lg:hidden">Uptime</span><span className="text-right max-lg:hidden">Correct</span><span className="text-right">Median</span><span className="text-right">24 hours</span>
        </div>
        {!data && <div className="p-6 text-center text-[13px] text-[#65737b]">Loading the latest round…</div>}
        {models.map((m) => (
          <div key={m.id} className="border-b border-white/[0.05] last:border-0">
            <button type="button" onClick={() => setOpen(open === m.id ? null : m.id)} className="grid w-full grid-cols-[minmax(0,1.6fr)_120px_86px_86px_86px_150px] items-center gap-3 px-4 py-3 text-left transition hover:bg-white/[0.02] max-lg:grid-cols-[minmax(0,1fr)_80px_130px]">
              <span className="min-w-0">
                <span className="flex items-center gap-2">
                  {m.paused ? <Clock className="h-4 w-4 shrink-0 text-[#4c585e]" /> : !m.last ? <Clock className="h-4 w-4 shrink-0 text-[#65737b]" /> : m.last.ok ? <CheckCircle2 className="h-4 w-4 shrink-0 text-[#b8f6dd]" /> : m.last.note === "busy" ? <Activity className="h-4 w-4 shrink-0 text-[#d9c99a]" /> : <XCircle className="h-4 w-4 shrink-0 text-[#e39a9a]" />}
                  <span className="truncate text-[14px] text-white">{m.name}</span>
                  <span className={`shrink-0 px-1.5 font-mono text-[9px] ${KIND[m.kind] || "bg-white/10 text-white"}`}>{m.kind}</span>
                </span>
                <span className="mt-0.5 block truncate pl-6 font-mono text-[10.5px] text-[#65737b]">{m.provider}</span>
              </span>
              <span className="font-mono text-[11px] text-[#8b989e] max-lg:hidden">{m.paused ? "Temporarily disabled" : m.last ? `${ago(m.last.at)} · ${m.last.ok ? secs(m.last.ms) : m.last.note === "busy" ? "busy" : "failed"}` : "waiting"}</span>
              <span className="text-right font-mono text-[12.5px] text-white max-lg:hidden">{pct(m.uptime_24h)}</span>
              <span className="text-right font-mono text-[12.5px] text-white max-lg:hidden">{pct(m.correct_24h)}</span>
              <span className="text-right font-mono text-[12.5px] text-white">{secs(m.p50_ms)}</span>
              <span className="flex justify-end"><Bars hours={m.hours} /></span>
            </button>
            {open === m.id && m.last && (
              <div className="grid gap-4 border-t border-white/[0.05] bg-[#070a0e] px-4 py-3 font-mono text-[11.5px] text-[#a9b6b2] sm:grid-cols-4">
                <div><div className="text-[9px] uppercase tracking-[0.13em] text-[#4c585e]">Asked</div>Reply with exactly one word: lighthouse</div>
                <div><div className="text-[9px] uppercase tracking-[0.13em] text-[#4c585e]">Last answer</div><span className="text-white">{m.last.note || "(empty)"}</span></div>
                <div><div className="text-[9px] uppercase tracking-[0.13em] text-[#4c585e]">HTTP · time</div>{m.last.status || "no response"} · {secs(m.last.ms)}</div>
                <div><div className="text-[9px] uppercase tracking-[0.13em] text-[#4c585e]">p90 · checks</div>{secs(m.p90_ms)} · {m.checks_24h} in 24 h</div>
              </div>
            )}
          </div>
        ))}
      </section>

      <section className="grid gap-6 lg:grid-cols-3">
        {[["Same question, every model", "One fixed prompt with a known one-word answer. A model that answers with something else is marked incorrect, even if it was fast. Thinking models get room to think first."],
          ["Busy is not down", "Verxl's own GPU queues requests. When it is full the oracle gets told so at once and records busy, in amber, instead of a failure."],
          ["Shared models", "Models people share from home come and go with their owners. For them the oracle shows who is sharing right now; the request path itself is the one checked above."]].map(([t, d]) => (
          <div key={t} className="border-l-2 border-[#5f8a7a] pl-4"><div className="text-[15px] text-white">{t}</div><p className="mt-1 text-[13.5px] leading-relaxed text-[#8b989e]">{d}</p></div>
        ))}
      </section>

      {data && data.shared.length > 0 && (
        <section>
          <div className="mb-3 text-[18px] text-white">Shared right now</div>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            {data.shared.map((s) => (
              <a key={s.id} href="/share" className="rounded-[4px] border border-white/10 bg-[#0a0f14] px-3 py-2.5 transition hover:border-[#e8d38a]/40">
                <div className="truncate text-[13px] text-white">{s.id}</div>
                <div className="mt-0.5 font-mono text-[10.5px] text-[#8b989e]"><span className="text-[#e8d38a]">●</span> {s.available} live of {s.sellers} · ${Number(s.price_out).toFixed(3)} out</div>
              </a>
            ))}
          </div>
        </section>
      )}

      <p className="text-[12px] text-[#4c585e]">Planned: results signed and posted on-chain, with providers who fail repeatedly losing their stake. Today the checks run on Verxl's servers and the numbers above are exactly what they returned.</p>
    </div>
  );
};
