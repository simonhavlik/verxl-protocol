// verxl.com/oracle — how shared models are kept honest, written for the person thinking about cheating.
// The checks run in the Verxl app on the sharer's machine and again at the relay (see whitepaper section 13).
import React, { useEffect, useRef, useState } from "react";
import { ShieldCheck, ShieldX, Fingerprint, Layers, SlidersHorizontal, Ban, Wallet, Radio, Check, X as XIcon } from "lucide-react";
import "./home/home.css";

const reduced = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const hex = (seed: number, n = 64) => { let s = seed; let o = ""; for (let i = 0; i < n; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; o += "0123456789abcdef"[s % 16]; } return o; };

type Check = { k: string; detail: string; ok: boolean; got?: string; want?: string };
type Case = { machine: string; os: string; model: string; checks: Check[]; verdict: string };
const CASES: Case[] = [
  { machine: "4070·lyon", os: "Windows 11", model: "qwen3.5:9b", verdict: "Listed on the market",
    checks: [
      { k: "Ollama build", detail: "Signed by Ollama, process on 11434 is the real binary", ok: true },
      { k: "Model files", detail: "Every weight layer matches the published qwen3.5:9b", ok: true, got: hex(7), want: hex(7) },
      { k: "Settings", detail: "Context 32k as set in the app, KV cache f16", ok: true },
    ] },
  { machine: "3090·brno", os: "Linux", model: "bonsai-2:latest", verdict: "Removed from the market",
    checks: [
      { k: "Ollama build", detail: "Official build, version 0.34.0", ok: true },
      { k: "Model files", detail: "Weights differ from the published bonsai-2. A smaller model renamed.", ok: false, got: hex(91), want: hex(23) },
      { k: "Settings", detail: "Not reached", ok: false },
    ] },
  { machine: "m2-ultra·oslo", os: "macOS", model: "lfm3:latest", verdict: "Removed from the market",
    checks: [
      { k: "Ollama build", detail: "Port 11434 answered by a proxy, not by Ollama", ok: false },
      { k: "Model files", detail: "Not reached", ok: false },
      { k: "Settings", detail: "Not reached", ok: false },
    ] },
];

/** One machine going through the checks, then the next. */
const Inspector: React.FC = () => {
  const [i, setI] = useState(0);
  const [t, setT] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (reduced()) { setT(1); return; }
    let raf = 0, t0 = performance.now(), vis = true;
    const f = (now: number) => { raf = 0; if (!vis) return; const v = (now - t0) / 7000; if (v >= 1.35) { setI((x) => (x + 1) % CASES.length); setT(0); return; } setT(Math.min(1, v)); raf = requestAnimationFrame(f); };
    const io = new IntersectionObserver(([e]) => { vis = e.isIntersecting; if (vis && !raf) raf = requestAnimationFrame(f); });
    if (ref.current) io.observe(ref.current);
    raf = requestAnimationFrame(f);
    return () => { cancelAnimationFrame(raf); io.disconnect(); };
  }, [i]);
  const c = CASES[i];
  const firstFail = c.checks.findIndex((x) => !x.ok);
  const stepAt = (k: number) => 0.12 + k * 0.24;
  const done = t > stepAt(firstFail >= 0 ? firstFail : 2) + 0.2;
  const pass = firstFail < 0;
  return (
    <div ref={ref} className="vh-win">
      <div className="bar"><i /><i /><i /><b>compliance · {c.machine}</b><span className="ml-auto font-mono text-[9.5px] text-[#65737b]">{c.os} · sharing {c.model}</span></div>
      <div className="p-5">
        <div className="space-y-3">
          {c.checks.map((x, k) => {
            const at = stepAt(k); const run = t > at; const res = t > at + 0.16;
            const skipped = firstFail >= 0 && k > firstFail;
            const I = k === 0 ? Fingerprint : k === 1 ? Layers : SlidersHorizontal;
            return (
              <div key={k} className={`rounded-lg border p-3.5 transition-colors duration-500 ${!run || skipped ? "border-white/[0.06] opacity-40" : res ? (x.ok ? "border-[#7ee2b8]/30" : "border-[#ff8a8a]/45 bg-[#ff8a8a]/[0.04]") : "border-white/25"}`}>
                <div className="flex items-center gap-3">
                  <I className="h-4 w-4 text-[#8b989e]" strokeWidth={1.6} />
                  <span className="text-[14px] text-white">{x.k}</span>
                  <span className={`ml-auto flex items-center gap-1 font-mono text-[11px] ${!run || skipped ? "text-[#4c585e]" : !res ? "text-[#8b989e]" : x.ok ? "text-[#7ee2b8]" : "text-[#ff8a8a]"}`}>
                    {skipped ? "skipped" : !run ? "waiting" : !res ? "checking…" : x.ok ? <><Check className="h-3.5 w-3.5" />pass</> : <><XIcon className="h-3.5 w-3.5" />fail</>}
                  </span>
                </div>
                {run && !skipped && <div className="mt-1.5 pl-7 text-[12.5px] text-[#8b989e]">{res ? x.detail : "…"}</div>}
                {k === 1 && run && !skipped && x.got && (
                  <div className="mt-2 space-y-0.5 pl-7 font-mono text-[10px]">
                    <div className="truncate text-[#65737b]">published <span className="text-[#c9d3d1]">sha256:{x.want!.slice(0, Math.round(48 * Math.min(1, (t - at) / 0.14)))}</span></div>
                    <div className="truncate text-[#65737b]">this machine <span className={res ? (x.ok ? "text-[#7ee2b8]" : "text-[#ff8a8a]") : "text-[#c9d3d1]"}>sha256:{x.got.slice(0, Math.round(48 * Math.min(1, (t - at) / 0.14)))}</span></div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className={`mt-4 flex items-center gap-3 rounded-lg px-4 py-3 transition-all duration-500 ${done ? "opacity-100" : "opacity-0"} ${pass ? "bg-[#7ee2b8]/[0.08] text-[#b9f3d9]" : "bg-[#ff8a8a]/[0.1] text-[#ffb4b4]"}`}>
          {pass ? <ShieldCheck className="h-5 w-5" /> : <ShieldX className="h-5 w-5" />}
          <div><div className="text-[14px] font-medium">{c.verdict}</div><div className="text-[12px] opacity-80">{pass ? "Checked again every few seconds while it shares." : "Payouts for this machine held. The owner sees exactly which check failed."}</div></div>
        </div>
        <div className="mt-3 flex justify-center gap-1.5">{CASES.map((_, k) => <span key={k} className={`h-1 w-6 rounded-full ${k === i ? "bg-[#b8f6dd]" : "bg-white/10"}`} />)}</div>
      </div>
    </div>
  );
};

export const Oracle: React.FC = () => (
  <div className="vh min-h-screen">
    <section className="mx-auto grid max-w-[1240px] items-center gap-12 px-5 pb-20 pt-16 sm:px-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:pt-20">
      <div>
        <div className="font-mono text-[11px] uppercase tracking-[0.22em] text-[#ff8a8a]/80">Oracle</div>
        <h1 className="mt-5 text-[clamp(2.8rem,6.4vw,5.6rem)] font-semibold leading-[0.9] tracking-[-0.055em] text-white">Every machine<br />is checked.<br /><span className="text-[#6f7d83]">All the time.</span></h1>
        <p className="mt-6 max-w-[520px] text-[17px] leading-7 text-[#a9b6b2]">People who share a model on Verxl get paid for serving exactly that model. Renaming a smaller one, quantising it harder, or putting a proxy in front of Ollama is caught before the first request, and again every few seconds after.</p>
      </div>
      <Inspector />
    </section>

    <section className="mx-auto max-w-[1240px] px-5 pb-20 sm:px-8">
      <h2 className="text-[clamp(1.9rem,3.6vw,3rem)] font-semibold tracking-[-0.045em] text-white">What is checked</h2>
      <div className="mt-6 grid gap-3 md:grid-cols-3">
        {[
          [Fingerprint, "The program", "Only the official Ollama build can share. On macOS and Windows its code signature is verified, and the process answering on the Ollama port must be that program. A proxy, a fork or a patched build fails."],
          [Layers, "The model", "Every weight layer on your disk is compared, hash by hash, with the model Ollama publishes under that name. One changed byte is a different model."],
          [SlidersHorizontal, "The settings", "Context length and cache precision must match what the Verxl app set. Cloud models, locally modified models and cheaper cache settings are refused."],
        ].map(([I, h, d]: any) => (
          <div key={h} className="rounded-[16px] border border-white/10 bg-[#070a0e] p-6">
            <I className="h-5 w-5 text-[#b8f6dd]" strokeWidth={1.5} />
            <div className="mt-4 text-[17px] text-white">{h}</div>
            <p className="mt-2 text-[13.5px] leading-6 text-[#8b989e]">{d}</p>
          </div>
        ))}
      </div>
    </section>

    <section className="mx-auto max-w-[1240px] px-5 pb-20 sm:px-8">
      <div className="rounded-[18px] border border-[#ff8a8a]/25 bg-[#ff8a8a]/[0.03] p-6 sm:p-9">
        <h2 className="text-[clamp(1.9rem,3.6vw,3rem)] font-semibold tracking-[-0.045em] text-white">If a check fails</h2>
        <div className="mt-7 grid gap-6 md:grid-cols-3">
          {[
            [Radio, "Off the market, at once", "The relay stops sending requests to that machine the moment its report changes. Nobody is served the wrong model."],
            [Wallet, "Payouts held", "Earnings from the failing machine are held while we look. Earnings from serving a model other than the one listed are not paid."],
            [Ban, "Out for good", "Deliberate cheating closes the account and bans the device from sharing. You keep anything you earned honestly before it."],
          ].map(([I, h, d]: any) => (
            <div key={h}><I className="h-5 w-5 text-[#ff8a8a]" strokeWidth={1.5} /><div className="mt-3 text-[16px] text-white">{h}</div><p className="mt-1.5 text-[13.5px] leading-6 text-[#a9b6b2]">{d}</p></div>
          ))}
        </div>
        <p className="mt-8 max-w-[760px] text-[13px] leading-6 text-[#8b989e]">An honest mistake, like an old download or a model you changed yourself, only takes the machine off the market. The app tells you which check failed and how to fix it.</p>
      </div>
    </section>

    <section className="mx-auto max-w-[1240px] px-5 pb-24 sm:px-8">
      <div className="grid gap-3 md:grid-cols-2">
        <div className="rounded-[16px] border border-white/10 bg-[#070a0e] p-6"><div className="text-[16px] text-white">Who is not checked</div><p className="mt-2 text-[13.5px] leading-6 text-[#8b989e]">Official model APIs and Verxl's own hardware. They answer for their own models, and probing them would only add cost to your requests.</p></div>
        <div className="rounded-[16px] border border-white/10 bg-[#070a0e] p-6"><div className="text-[16px] text-white">Next, on chain</div><p className="mt-2 text-[13.5px] leading-6 text-[#8b989e]">Providers will stake collateral that a failed audit can take. It is designed in the <a href="/whitepaper" className="text-[#b8f6dd] hover:underline">whitepaper</a> and not deployed yet.</p></div>
      </div>
    </section>
  </div>
);
