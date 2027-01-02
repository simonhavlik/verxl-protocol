// verxl.com/products — the download page. One design language with the home page: every scene is the real app,
// rebuilt and doing real work. Pinned and scroll-driven on wide screens; on phones each scene plays itself when seen.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { MessageSquare, TerminalSquare, Cpu, GitBranch, Lock, Check, X as XIcon, ArrowRight, ArrowDown, Laptop, Monitor, Terminal, Smartphone, Globe, Search, Wifi, BatteryFull, Signal } from "lucide-react";
import { LOCAL_MODELS } from "../../../functions/api/lib/localModels";
import { useProgress, useInView, useReveal, seg, typed, rng, reduced, Spotlight, Market } from "../home/Home";
import "../home/home.css";
import "./products.css";

type Nav = (tab: string) => void;

// ------------------------------------------------------------------ downloads
const REL = "https://github.com/simonhavlik/verxl-protocol/releases/latest";
type OS = "macos" | "windows" | "linux" | "android";
const BUILDS: { os: OS; name: string; icon: any; detail: string; format: string; size: string; note: string; file: string }[] = [
  { os: "macos", name: "macOS", icon: Laptop, detail: "Apple Silicon · macOS 12 or later", format: "DMG", size: "3.1 MB", note: "Native Rust shell + system WebKit. First launch: System Settings → Privacy & Security → Open Anyway.", file: "Verxl-mac-arm64.dmg" },
  { os: "windows", name: "Windows", icon: Monitor, detail: "Windows 10 and 11 · x64", format: "EXE", size: "2.4 MB", note: "Native Rust shell + system WebView2. SmartScreen may ask once.", file: "Verxl-win-x64.exe" },
  { os: "linux", name: "Linux", icon: Terminal, detail: "x86_64 · desktop AppImage or 2.8 MB headless node", format: "AppImage", size: "79 MB", note: "chmod +x, then run it. For servers without a GUI, use the 2.8 MB headless node below (~5 MB idle RAM).", file: "Verxl-linux-x86_64.AppImage" },
  { os: "android", name: "Android", icon: Smartphone, detail: "Android 7 or later", format: "APK", size: "3.6 MB", note: "Chat, and the remote for Code on your computers and servers.", file: "Verxl-android.apk" },
];
function detectOS(): OS | null {
  if (typeof navigator === "undefined") return null;
  const ua = navigator.userAgent.toLowerCase(); const pf = (((navigator as any).userAgentData?.platform) || navigator.platform || "").toLowerCase();
  if (/android/.test(ua)) return "android";
  if (/iphone|ipad|ipod/.test(ua)) return null;
  if (/mac/.test(pf) || /mac os/.test(ua)) return "macos";
  if (/win/.test(pf) || /windows/.test(ua)) return "windows";
  if (/linux|x11/.test(pf + ua)) return "linux";
  return null;
}
const dl = (b: (typeof BUILDS)[number]) => `${REL}/download/${b.file}`;

// ------------------------------------------------------------------ drive: scroll on wide screens, a clock on phones
function useWide() {
  const q = "(min-width: 1024px)";
  const [w, setW] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => { const m = window.matchMedia(q); const f = () => setW(m.matches); m.addEventListener("change", f); return () => m.removeEventListener("change", f); }, []);
  return w;
}
/** 0→1 over `seconds` while the element is on screen, then holds and starts again. */
function useClock<T extends HTMLElement>(seconds: number, enabled = true, hold = 2.6) {
  const ref = useRef<T>(null);
  const [p, setP] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    if (reduced()) { setP(1); return; }
    const el = ref.current; if (!el) return;
    let raf = 0, vis = false, t0 = performance.now();
    const f = (t: number) => { raf = 0; if (!vis) return; const k = ((t - t0) / 1000) % (seconds + hold); const v = Math.min(1, k / seconds); setP((o) => (Math.abs(o - v) > 0.002 || v === 0 ? v : o)); raf = requestAnimationFrame(f); };
    const io = new IntersectionObserver(([e]) => { vis = e.isIntersecting; if (vis && !raf) { t0 = performance.now(); raf = requestAnimationFrame(f); } });
    io.observe(el);
    return () => { io.disconnect(); cancelAnimationFrame(raf); };
  }, [seconds, enabled, hold]);
  return [ref, p] as const;
}
function useDrive(seconds: number) {
  const wide = useWide();
  const [sref, sp] = useProgress<HTMLElement>();
  const [cref, cp] = useClock<HTMLDivElement>(seconds, !wide);
  return { sref, cref, p: wide ? sp : cp };
}

const ease = (x: number) => 1 - Math.pow(1 - x, 3);

// ------------------------------------------------------------------ shared bits
const Pill: React.FC<{ c: string; children: React.ReactNode }> = ({ c, children }) => (
  <span className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px] transition-colors duration-700" style={{ color: c, borderColor: `${c}55`, background: `${c}12` }}>
    <span className="h-1.5 w-1.5 rounded-full" style={{ background: c }} />{children}
  </span>
);
const Chrome: React.FC<{ title: string; right?: React.ReactNode; children: React.ReactNode; className?: string; style?: React.CSSProperties }> = ({ title, right, children, className = "", style }) => (
  <div className={`vh-win vp-win ${className}`} style={style}>
    <div className="bar"><i /><i /><i /><b>{title}</b>{right && <span className="ml-auto">{right}</span>}</div>
    {children}
  </div>
);

// ------------------------------------------------------------------ CHAT panel
const PICK_ROWS: { g: string; n: string; s: string; price: string; c: string; hot?: boolean }[] = [
  { g: "Official", n: "GPT-5.2 · your ChatGPT plan", s: "through your sign-in", price: "your plan", c: "#c9b8f6" },
  { g: "Verxl GPU", n: "Bonsai 2.5 27B", s: "bulbasaur · Prague", price: "$0.12", c: "#b8f6dd", hot: true },
  { g: "Shared", n: "Qwen 3.5 4B Uncensored", s: "41 people sharing", price: "$0.094", c: "#e8d38a" },
  { g: "Shared", n: "LFM3 1.7B", s: "88 people sharing", price: "$0.052", c: "#e8d38a" },
  { g: "Route", n: "my-route", s: "ChatGPT → DeepSeek → LFM3", price: "per step", c: "#9ab8d9" },
];
const CHAT_Q = "Plan me three days in Kyoto in March. I hate crowds.";
const CHAT_A: { t: string; b?: boolean }[] = [
  { t: "Early March is your friend. Plum blossom, no cherry crowds yet.", b: true },
  { t: "\nDay 1 · North. Kurama to Kibune hike at 8:00, lunch by the river, back for Shisen-dō at dusk." },
  { t: "\nDay 2 · Arashiyama before 7:30. Bamboo grove first, then Ōkōchi Sansō, which most people skip." },
  { t: "\nDay 3 · Fushimi Inari from the top down, starting at 6:30. Afternoon in Demachiyanagi, coffee at the delta." },
];
const SPARK = (seed: number) => { const r = rng(seed); let v = 0.5; return Array.from({ length: 18 }, () => (v = Math.max(0.1, Math.min(0.9, v + (r() - 0.5) * 0.3)))); };

export const ChatPanel: React.FC<{ p: number; tall?: boolean }> = ({ p, tall }) => {
  const open = seg(p, 0.03, 0.08) * (1 - seg(p, 0.25, 0.29));
  const hover = p < 0.12 ? 0 : p < 0.16 ? 1 : p < 0.2 ? 2 : 1;
  const chosen = p >= 0.25;
  const q = seg(p, 0.3, 0.42), a = seg(p, 0.45, 0.84), lock = seg(p, 0.87, 0.95);
  const full = CHAT_A.map((x) => x.t).join("\n"); const shown = Math.round(full.length * a);
  let left = shown;
  return (
    <div className={`grid ${tall ? "h-[min(600px,70vh)]" : "h-full"} grid-cols-[188px_1fr] max-sm:grid-cols-1`}>
      <aside className="border-r border-white/[0.06] bg-[#080b10] p-3 max-sm:hidden">
        <div className="mb-3 flex items-center gap-2 rounded-md border border-white/10 px-2.5 py-1.5 text-[12px] text-white">+ New chat <span className="ml-auto font-mono text-[9.5px] text-[#65737b]">⌘N</span></div>
        <div className="px-2.5 pb-1 font-mono text-[9px] uppercase tracking-[0.16em] text-[#4c585e]">Today</div>
        {["Kyoto in March", "Prague lease deposit", "Ternary weights explained"].map((t, k) => <div key={t} className={`truncate rounded-md px-2.5 py-1.5 text-[12px] ${k === 0 ? "bg-white/[0.06] text-white" : "text-[#7d8a90]"}`}>{t}</div>)}
        <div className="px-2.5 pb-1 pt-3 font-mono text-[9px] uppercase tracking-[0.16em] text-[#4c585e]">Last week</div>
        {["Gift ideas under €40", "Rewrite my CV summary", "Why is my sourdough flat"].map((t) => <div key={t} className="truncate rounded-md px-2.5 py-1.5 text-[12px] text-[#7d8a90]">{t}</div>)}
        <div className="mt-5 flex items-center gap-1.5 px-2.5 font-mono text-[10px] text-[#b8f6dd]/80"><Lock className="h-3 w-3" /> Encrypted on this device</div>
      </aside>
      <div className="relative flex min-w-0 flex-col">
        <div className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-2.5">
          <span className={`flex items-center gap-2 rounded-lg border px-2.5 py-1 text-[12.5px] text-white transition-colors ${open > 0.5 ? "border-[#b8f6dd]/50 bg-white/[0.04]" : "border-white/10"}`}>
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: chosen ? "#b8f6dd" : "#c9b8f6" }} />{chosen ? "Bonsai 2.5 27B" : "GPT-5.2 · your plan"}<span className="text-[#65737b]">▾</span>
          </span>
          <span className="font-mono text-[10px] text-[#65737b]">{chosen ? "Verxl GPU · Prague · think medium" : ""}</span>
          <span className="ml-auto font-mono text-[10px] text-[#65737b]">{a > 0 && a < 1 ? `${Math.round(41 + a * 12)} tok/s` : ""}</span>
        </div>
        <div className="flex-1 space-y-4 overflow-hidden p-5">
          {q > 0 && <div className="vh-pop ml-auto max-w-[80%] rounded-2xl rounded-br-md bg-[#16202a] px-4 py-2.5 text-[13.5px] leading-6 text-white">{typed(CHAT_Q, q)}</div>}
          {a > 0 && (
            <div className="max-w-[94%] whitespace-pre-wrap text-[13.5px] leading-6 text-[#dfe7e4]">
              {CHAT_A.map((x, k) => { const take = Math.max(0, Math.min(x.t.length + 1, left)); left -= x.t.length + 1; const txt = x.t.slice(0, take); return take > 0 ? <span key={k} className={x.b ? "font-semibold text-white" : ""}>{txt.replace(/^\n/, "\n")}{k < CHAT_A.length - 1 && take > x.t.length ? "\n" : ""}</span> : null; })}
              {a < 1 && <span className="vh-caret" />}
              {a >= 1 && <div className="vh-pop mt-3 flex flex-wrap gap-3 font-mono text-[10px] text-[#65737b]"><span>318 tokens</span><span>$0.00004</span><span>6.1 s</span><span>bulbasaur · Verxl GPU</span><span className="text-[#b8f6dd]">● saved encrypted</span></div>}
            </div>
          )}
        </div>
        <div className="m-3 flex items-center gap-2 rounded-xl border border-white/10 bg-[#0b1016] px-3 py-2.5 text-[12.5px] text-[#65737b]">Ask anything<span className="ml-auto font-mono text-[10px]">Think · medium</span><span className="rounded-md bg-[#b8f6dd] p-1 text-[#07110d]"><ArrowRight className="h-3 w-3" /></span></div>

        {/* model picker */}
        <div className="pointer-events-none absolute left-4 top-11 z-10 w-[min(440px,calc(100%-2rem))] origin-top-left rounded-xl border border-white/10 bg-[#0a0e13]/98 shadow-2xl backdrop-blur" style={{ opacity: open, transform: `translateY(${(1 - open) * -8}px) scale(${0.97 + open * 0.03})` }}>
          <div className="flex items-center gap-2 border-b border-white/[0.07] px-3 py-2 text-[12px] text-[#8b989e]"><Search className="h-3.5 w-3.5" />Search 140 models<span className="ml-auto font-mono text-[9.5px] text-[#4c585e]">per 1M out</span></div>
          <div className="flex gap-1 border-b border-white/[0.07] px-2 py-1.5 font-mono text-[10px]">{["All", "Official", "Verxl GPU", "Shared", "My routes"].map((t, k) => <span key={t} className={`px-2 py-0.5 ${k === 0 ? "bg-white/10 text-white" : "text-[#65737b]"}`}>{t}</span>)}</div>
          <div className="p-1.5">
            {PICK_ROWS.map((r, k) => (
              <div key={r.n} className={`grid grid-cols-[1fr_64px_56px] items-center gap-2 rounded-md px-2 py-1.5 transition-colors ${k === hover ? "bg-white/[0.07]" : ""}`}>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 truncate text-[12px] text-white"><span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: r.c }} />{r.n}{r.hot && <span className="font-mono text-[9px] text-[#b8f6dd]">demo</span>}</div>
                  <div className="truncate pl-3 font-mono text-[9.5px] text-[#65737b]">{r.g} · {r.s}</div>
                </div>
                <svg viewBox="0 0 64 18" className="h-[18px] w-16"><path d={SPARK(k * 7 + 3).map((v, i) => `${i ? "L" : "M"}${(i / 17) * 64},${18 - v * 18}`).join(" ")} fill="none" stroke={r.c} strokeWidth="1.2" opacity=".75" /></svg>
                <span className="text-right font-mono text-[10.5px] text-[#c9d3d1]">{r.price}</span>
              </div>
            ))}
          </div>
        </div>

        {/* what the server stores */}
        <div className="pointer-events-none absolute inset-x-4 bottom-16 rounded-lg border border-[#b8f6dd]/30 bg-[#05080b]/95 p-3 backdrop-blur" style={{ opacity: lock, transform: `translateY(${(1 - lock) * 16}px)` }}>
          <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.14em] text-[#b8f6dd]"><Lock className="h-3 w-3" /> What our server stores</div>
          <div className="mt-2 break-all font-mono text-[10.5px] leading-5 text-[#6f7d83]">{"AES-256-GCM 7c1f0e9a 3b84d2f6 51ee9a20 c7d6f1b8 3a90e4c2 7fb1d5a6 e20c98f3 4d6a1b7e 08c3f9d2 b1e47a65 93fd02c8 6e1a5b9d f40c27e8".slice(0, Math.round(130 * lock) + 20)}</div>
          <div className="mt-1 font-mono text-[10px] text-[#8b989e]">The key is made on your device and never leaves it.</div>
        </div>
      </div>
    </div>
  );
};

// ------------------------------------------------------------------ CODE panel (desktop, pi working)
const MACHINE = { name: "studio-mac", hue: "#b8f6dd", path: "~/work/billing", branch: "fix/invoice-rounding" };
const PI_STEPS: { at: number; k: "read" | "bash" | "fail" | "edit" | "ok" | "say" | "git"; t: string; m?: string }[] = [
  { at: 0.16, k: "read", t: "read", m: "tests/invoice.test.ts" },
  { at: 0.2, k: "read", t: "read", m: "src/invoice.ts" },
  { at: 0.25, k: "bash", t: "bash", m: "npm test -- invoice" },
  { at: 0.31, k: "fail", t: "✗ rounds 12.345 to 12.34, expected 12.35" },
  { at: 0.37, k: "say", t: "toFixed rounds the binary value of 12.345, which is 12.34499…, so it rounds down. Scaling to cents first avoids it." },
  { at: 0.46, k: "edit", t: "edit", m: "src/invoice.ts" },
  { at: 0.62, k: "bash", t: "bash", m: "npm test" },
  { at: 0.7, k: "ok", t: "✓ 214 passed · 3.8 s" },
  { at: 0.78, k: "git", t: "bash", m: "git commit -am \"Round invoice totals in cents\"" },
];
const PI_DIFF: [string, string][] = [
  [" ", "export function total(lines: Line[]) {"],
  [" ", "  const sum = lines.reduce((a, l) => a + l.qty * l.price, 0);"],
  ["-", "  return Number(sum.toFixed(2));"],
  ["+", "  return Math.round((sum + Number.EPSILON) * 100) / 100;"],
  [" ", "}"],
];
export const CodePanel: React.FC<{ p: number; tall?: boolean }> = ({ p, tall }) => {
  const ctx = 1.1 + seg(p, 0.12, 0.85) * 17.4;
  const cost = seg(p, 0.12, 0.85) * 0.0031;
  const steps = PI_STEPS.filter((s) => p >= s.at);
  const icon = (k: string) => (k === "read" ? "◇" : k === "edit" ? "✎" : k === "say" ? "∴" : "▶");
  return (
    <div className={`flex ${tall ? "h-[min(600px,70vh)]" : "h-full"} min-w-0`} style={{ background: `radial-gradient(700px 380px at 85% -10%, ${MACHINE.hue}14, transparent 60%)` }}>
      <aside className="w-[176px] shrink-0 border-r border-white/[0.06] bg-[#080b10]/80 p-3 max-md:hidden">
        <div className="px-1.5 font-mono text-[9px] uppercase tracking-[0.16em] text-[#4c585e]">Machines</div>
        {[["studio-mac", "#b8f6dd", "online"], ["bulbasaur", "#9ab8d9", "online"], ["laptop", "#e8d38a", "asleep"]].map(([n, c, s], k) => (
          <div key={n} className={`mt-1 flex items-center gap-2 rounded-md px-1.5 py-1 text-[11.5px] ${k === 0 ? "bg-white/[0.06] text-white" : "text-[#8b989e]"}`}><span className="h-1.5 w-1.5 rounded-full" style={{ background: s === "online" ? c : "#3d474d" }} />{n}<span className="ml-auto font-mono text-[9px] text-[#4c585e]">{s}</span></div>
        ))}
        <div className="mt-4 px-1.5 font-mono text-[9px] uppercase tracking-[0.16em] text-[#4c585e]">Sessions</div>
        {["Invoice rounding", "CSV export for /reports", "Upgrade to Vite 7"].map((t, k) => (
          <div key={t} className={`mt-1 rounded-md px-1.5 py-1 ${k === 0 ? "bg-white/[0.06]" : ""}`}><div className="truncate text-[11.5px] text-white/90">{t}</div><div className="font-mono text-[9px]" style={{ color: k === 1 ? "#9ab8d9" : "#b8f6dd" }}>{k === 1 ? "bulbasaur" : "studio-mac"}</div></div>
        ))}
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-2.5 text-[12px]">
          <span className="truncate text-white">Invoice rounding</span>
          <span className="ml-auto"><Pill c={MACHINE.hue}>{MACHINE.name}</Pill></span>
          <span className="flex items-center gap-1 font-mono text-[10px] text-[#65737b] max-sm:hidden"><GitBranch className="h-3 w-3" />{MACHINE.branch}</span>
        </div>
        <div className="flex flex-1 flex-col justify-end gap-2 overflow-hidden p-4 font-mono text-[11.5px] [&>*]:shrink-0">
          {p > 0.08 && (
            <div className="vh-pop ml-auto max-w-[82%] rounded-xl bg-[#16202a] px-3.5 py-2 font-sans text-[12.5px] text-white">
              The invoice test fails since the last merge, fix it and commit
              <div className="mt-1 flex items-center gap-1 font-mono text-[9.5px] text-[#8b989e]"><Smartphone className="h-2.5 w-2.5" />sent from Pixel 9 · on the train</div>
            </div>
          )}
          {steps.map((s, k) => (
            <div key={k} className="vh-pop">
              {s.k === "say" ? (
                <div className="font-sans text-[12.5px] leading-6 text-[#c9d3d1]">{s.t}</div>
              ) : s.k === "fail" || s.k === "ok" ? (
                <div className={`rounded-md border border-white/[0.06] bg-[#06090d] px-3 py-1.5 ${s.k === "ok" ? "text-[#7ee2b8]" : "text-[#ff8a8a]"}`}>{s.t}</div>
              ) : (
                <div className="flex items-center gap-2 text-[#c9d3d1]"><span style={{ color: MACHINE.hue }}>{icon(s.k)}</span><span className="text-[#8b989e]">{s.t}</span><span className="truncate">{s.m}</span>{s.k === "edit" && <span><span className="text-[#7ee2b8]">+1</span> <span className="text-[#ff8a8a]">−1</span></span>}</div>
              )}
              {s.k === "edit" && (
                <div className="mt-1.5 overflow-hidden rounded-md border border-white/[0.07] bg-[#06090d] text-[11px] leading-[19px]">
                  {PI_DIFF.slice(0, Math.max(1, Math.round(PI_DIFF.length * seg(p, 0.46, 0.58)))).map(([d, line], n) => (
                    <div key={n} className={d === "+" ? "bg-[#7ee2b8]/[0.08] text-[#b9f3d9]" : d === "-" ? "bg-[#ff8a8a]/[0.08] text-[#ffb4b4]" : "text-[#7d8a90]"}>
                      <span className="inline-block w-8 select-none pr-2 text-right text-[#3d474d]">{12 + n}</span><span className="inline-block w-4 select-none">{d === " " ? "" : d}</span>{line}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
          {p > 0.86 && <div className="vh-pop font-sans text-[12.5px] text-white">Fixed and committed as a3f91c2. Totals now round in cents; all 214 tests pass.</div>}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-white/[0.06] bg-[#070a0e] px-4 py-2 font-mono text-[10px] text-[#65737b]">
          <span className="text-[#b8f6dd]">π pi</span>
          <span>context <b className="font-normal text-[#c9d3d1]">{ctx.toFixed(1)}k</b> / 128k</span>
          <span className="flex h-1 w-20 overflow-hidden bg-white/10"><i className="h-full bg-[#b8f6dd]/40" style={{ width: `${(1.1 / 128) * 100}%` }} /><i className="h-full bg-[#b8f6dd]" style={{ width: `${((ctx - 1.1) / 128) * 100}%` }} /></span>
          <span>${cost.toFixed(4)}</span>
          <span className="max-sm:hidden">devstral-small-2</span>
          <span className="ml-auto">requests leave from <b className="font-normal" style={{ color: MACHINE.hue }}>{MACHINE.name}</b></span>
        </div>
      </div>
    </div>
  );
};

// ------------------------------------------------------------------ PHONE (Android remote for Code)
const Phone: React.FC<{ p: number }> = ({ p }) => {
  const ask = "The invoice test fails since the last merge, fix it and commit";
  const typing = seg(p, 0.0, 0.07);
  const mirror = PI_STEPS.filter((s) => p >= s.at && s.k !== "say");
  return (
    <div className="vp-phone">
      <div className="vp-phone-screen">
        <div className="flex items-center justify-between px-5 pt-2 font-mono text-[9.5px] text-white/80"><span>9:41</span><span className="flex items-center gap-1"><Signal className="h-2.5 w-2.5" /><Wifi className="h-2.5 w-2.5" /><BatteryFull className="h-3 w-3" /></span></div>
        <div className="flex items-center gap-2 border-b border-white/[0.07] px-3.5 pb-2 pt-3">
          <TerminalSquare className="h-3.5 w-3.5 text-[#b8f6dd]" /><span className="text-[12.5px] text-white">Code</span>
          <span className="ml-auto"><Pill c={MACHINE.hue}>{MACHINE.name}</Pill></span>
        </div>
        <div className="flex gap-1 overflow-hidden px-3 py-2">{[["studio-mac", "#b8f6dd"], ["bulbasaur", "#9ab8d9"], ["laptop", "#4c585e"]].map(([n, c], k) => <span key={n} className={`whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[9px] ${k === 0 ? "text-white" : "text-[#65737b]"}`} style={{ borderColor: k === 0 ? `${c}88` : "rgba(255,255,255,.08)" }}>{n}</span>)}</div>
        <div className="flex min-w-0 flex-1 flex-col justify-end gap-1.5 overflow-hidden px-3 pb-2 [&>*]:shrink-0">
          {p > 0.08 && <div className="vh-pop ml-auto max-w-[88%] rounded-2xl rounded-br-md bg-[#1d3a30] px-3 py-2 text-[11.5px] leading-[17px] text-white">{ask}</div>}
          {mirror.map((s, k) => (
            <div key={k} className="vh-pop flex min-w-0 items-center gap-1.5 font-mono text-[9.5px] text-[#8b989e]">
              <span className={s.k === "fail" ? "text-[#ff8a8a]" : s.k === "ok" ? "text-[#7ee2b8]" : "text-[#b8f6dd]"}>{s.k === "fail" ? "✗" : s.k === "ok" ? "✓" : s.k === "edit" ? "✎" : s.k === "read" ? "◇" : "▶"}</span>
              <span className="min-w-0 truncate">{s.k === "fail" || s.k === "ok" ? s.t.slice(2) : `${s.t} ${s.m}`}</span>
            </div>
          ))}
          {p > 0.86 && <div className="vh-pop max-w-[92%] rounded-2xl rounded-bl-md bg-white/[0.07] px-3 py-2 text-[11.5px] leading-[17px] text-[#dfe7e4]">Fixed and committed. All 214 tests pass.</div>}
        </div>
        <div className="mx-3 mb-4 flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-2 text-[11px]">
          <span className={`min-w-0 truncate ${typing > 0 && typing < 1 ? "text-white" : "text-[#65737b]"}`}>{typing > 0 && typing < 1 ? typed(ask, typing) : "Message studio-mac"}{typing > 0 && typing < 1 && <span className="vh-caret" />}</span>
          <span className="ml-auto rounded-full bg-[#b8f6dd] p-1 text-[#07110d]"><ArrowRight className="h-2.5 w-2.5" /></span>
        </div>
      </div>
    </div>
  );
};

// ------------------------------------------------------------------ SHARE panel
const SHARE_PICKS = ["lfm3-1.7b", "qwen3.5-4b-uncensored", "bonsai-2.5-27b", "qwen3.5-9b"].map((id) => LOCAL_MODELS.find((m) => m.id === id)!).filter(Boolean);
const CITIES = ["Lyon", "Brno", "Oslo", "Porto", "Graz", "Riga", "Turin", "Gdańsk", "Leeds", "Ghent", "Kraków", "Bilbao"];
export const SharePanel: React.FC<{ p: number; tall?: boolean }> = ({ p, tall }) => {
  const scan = seg(p, 0.02, 0.1), choose = p > 0.13, down = seg(p, 0.14, 0.34), on = p > 0.38;
  const flow = seg(p, 0.4, 1);
  const pick = SHARE_PICKS[1];
  const market = 0.1, mine = market * 0.95;
  const calls = Math.round(ease(flow) * 1840);
  const tokens = calls * 1270;
  const earned = (tokens / 1e6) * mine * 0.95;
  const r = useMemo(() => rng(41), []);
  const feed = useMemo(() => Array.from({ length: 40 }, (_, k) => ({ c: CITIES[k % CITIES.length], t: 300 + Math.round(r() * 2400) })), [r]);
  const shown = Math.min(feed.length, Math.floor(flow * 40));
  const pts = useMemo(() => { const rr = rng(9); let m = 0.104; return Array.from({ length: 48 }, () => (m = Math.max(0.082, Math.min(0.118, m + (rr() - 0.5) * 0.006)))); }, []);
  const W = 300, H = 92, lo = 0.078, hi = 0.122, y = (v: number) => H - ((v - lo) / (hi - lo)) * H;
  const cut = Math.max(2, Math.round(pts.length * (0.55 + flow * 0.45)));
  return (
    <div className={`grid ${tall ? "min-h-[min(600px,70vh)]" : "h-full"} grid-cols-[1.05fr_1fr] max-md:grid-cols-1`}>
      <div className="border-r border-white/[0.06] p-4 max-md:border-r-0 max-md:border-b">
        <div className="font-mono text-[9px] uppercase tracking-[0.16em] text-[#65737b]">This computer</div>
        <div className="mt-1 flex items-baseline gap-2"><span className="text-[15px] text-white">{scan < 1 ? "Looking at your hardware…" : "NVIDIA RTX 4070 · 12 GB"}</span></div>
        <div className="mt-1 h-0.5 bg-white/10"><div className="h-full bg-[#b8f6dd]" style={{ width: `${scan * 100}%` }} /></div>
        {scan >= 1 && <div className="vh-pop mt-1 text-[11.5px] text-[#b8f6dd]">About 11 GB free for models. These fit.</div>}
        <div className="mt-3 space-y-1.5">
          {SHARE_PICKS.map((m, k) => { const sel = choose && m.id === pick.id; return (
            <div key={m.id} className={`rounded-lg border px-3 py-2 transition-colors duration-500 ${sel ? "border-[#b8f6dd]/50 bg-[#b8f6dd]/[0.05]" : "border-white/[0.07]"}`} style={{ opacity: scan >= 1 ? 1 : 0.35 }}>
              <div className="flex items-center gap-2">
                <span className="truncate text-[12.5px] text-white">{m.name}</span>
                {m.uncensored && <span className="font-mono text-[9px] text-[#e8d38a]">uncensored</span>}
                {m.pick && <span className="font-mono text-[9px] text-[#b8f6dd]">pick</span>}
                <span className="ml-auto font-mono text-[10px] text-[#8b989e]">{m.size} GB</span>
              </div>
              <div className="mt-0.5 flex font-mono text-[9.5px] text-[#65737b]"><span>{m.maker}</span><span className="ml-auto">market ${(m.ref[1] * (k === 1 ? 1 : 0.9)).toFixed(3)}</span></div>
              {sel && (
                <div className="mt-1.5">
                  <div className="flex justify-between font-mono text-[9.5px] text-[#8b989e]"><span>{down >= 1 ? "Ready · 64k context here" : "Downloading through Ollama"}</span><span>{down >= 1 ? "✓" : `${(m.size * down).toFixed(2)} / ${m.size} GB`}</span></div>
                  <div className="mt-1 h-1 bg-white/10"><div className="h-full bg-[#b8f6dd]" style={{ width: `${down * 100}%` }} /></div>
                </div>
              )}
            </div>
          ); })}
        </div>
      </div>
      <div className="flex min-w-0 flex-col p-4">
        <div className="flex items-center justify-between">
          <div><div className="text-[13.5px] text-white">Share this computer</div><div className="text-[11px] text-[#8b989e]">{on ? "Live · only while you're away" : "Off"}</div></div>
          <span className={`relative h-5 w-9 rounded-full transition-colors duration-300 ${on ? "bg-[#b8f6dd]" : "bg-white/15"}`}><span className={`absolute top-[3px] h-[14px] w-[14px] rounded-full bg-[#070a0f] transition-all duration-300 ${on ? "left-[19px]" : "left-[3px]"}`} /></span>
        </div>
        <div className="mt-3 grid grid-cols-3 gap-px overflow-hidden rounded-md bg-white/10">
          {[["Earned tonight", `$${earned.toFixed(4)}`], ["Calls", calls.toLocaleString("en")], ["Tokens", `${(tokens / 1e6).toFixed(2)}M`]].map(([k, v]) => <div key={k} className="bg-[#090d12] p-2.5"><div className="font-mono text-[8.5px] uppercase tracking-[0.12em] text-[#65737b]">{k}</div><div className="mt-0.5 font-mono text-[15px] text-white">{v}</div></div>)}
        </div>
        <div className="mt-3 rounded-md border border-white/[0.07] bg-[#06090d] p-2.5">
          <div className="flex items-center justify-between font-mono text-[9.5px] text-[#65737b]"><span>{pick.name} · per 1M out</span><span><span className="text-[#e8d38a]">━</span> market <span className="ml-2 text-[#b8f6dd]">━</span> you</span></div>
          <svg viewBox={`0 0 ${W} ${H}`} className="mt-1 h-[92px] w-full">
            <path d={pts.slice(0, cut).map((v, i) => `${i ? "L" : "M"}${(i / (pts.length - 1)) * W},${y(v)}`).join(" ")} fill="none" stroke="#e8d38a" strokeWidth="1.3" opacity=".85" />
            <path d={pts.slice(0, cut).map((v, i) => `${i ? "L" : "M"}${(i / (pts.length - 1)) * W},${y(v * 0.95)}`).join(" ")} fill="none" stroke="#b8f6dd" strokeWidth="1.6" />
            <circle cx={((cut - 1) / (pts.length - 1)) * W} cy={y(pts[cut - 1] * 0.95)} r="3" fill="#b8f6dd" className="vp-ping" />
          </svg>
          <div className="mt-1 flex justify-between font-mono text-[10px]"><span className="text-[#c9d3d1]">you ${(pts[cut - 1] * 0.95).toFixed(4)}</span><span className="text-[#65737b]">5% under the market · you keep 95%</span></div>
        </div>
        <div className="mt-3 min-h-0 flex-1 overflow-hidden">
          <div className="font-mono text-[9px] uppercase tracking-[0.14em] text-[#65737b]">Requests</div>
          <div className="mt-1 space-y-0.5">
            {feed.slice(Math.max(0, shown - 5), shown).reverse().map((f, k) => (
              <div key={shown - k} className={`flex font-mono text-[10px] ${k === 0 ? "vh-pop text-[#c9d3d1]" : "text-[#65737b]"}`}><span>{f.c}</span><span className="ml-3">{f.t.toLocaleString("en")} tok</span><span className="ml-auto text-[#7ee2b8]">+${((f.t / 1e6) * mine * 0.95).toFixed(5)}</span></div>
            ))}
            {!on && <div className="font-mono text-[10px] text-[#3d474d]">Nothing yet. Flip the switch.</div>}
          </div>
        </div>
      </div>
    </div>
  );
};

// ------------------------------------------------------------------ ROUTE panel
export const RoutePanel: React.FC<{ p: number; tall?: boolean }> = ({ p, tall }) => {
  const s1 = seg(p, 0.18, 0.34), s2 = seg(p, 0.36, 0.5), s3 = seg(p, 0.52, 0.66), out = seg(p, 0.66, 0.92);
  const steps = [
    { n: "ChatGPT · your Plus plan", via: "signed in on studio-mac", c: "#c9b8f6", f: s1, res: "429 · rate limited", ok: false, ms: 210 },
    { n: "DeepSeek V4 Flash", via: "your API key", c: "#9ab8d9", f: s2, res: "503 · overloaded", ok: false, ms: 340 },
    { n: "LFM3 1.7B · shared", via: "cheapest of 88 people sharing", c: "#e8d38a", f: s3, res: "200 · first token 380 ms", ok: true, ms: 380 },
  ];
  const ans = "Done. Three steps tried, the third answered, and your app saw one clean response.";
  return (
    <div className={`grid ${tall ? "min-h-[min(560px,66vh)]" : "h-full"} grid-cols-[200px_1fr] max-md:grid-cols-1`}>
      <aside className="border-r border-white/[0.06] bg-[#080b10] p-3 max-md:hidden">
        <div className="px-1.5 font-mono text-[9px] uppercase tracking-[0.16em] text-[#4c585e]">Your routes</div>
        {[["my-route", "3 steps"], ["coding", "4 steps"], ["cheap", "2 steps"]].map(([n, s], k) => <div key={n} className={`mt-1 flex rounded-md px-1.5 py-1 text-[11.5px] ${k === 0 ? "bg-white/[0.06] text-white" : "text-[#8b989e]"}`}>{n}<span className="ml-auto font-mono text-[9px] text-[#4c585e]">{s}</span></div>)}
        <div className="mt-4 px-1.5 font-mono text-[9px] uppercase tracking-[0.16em] text-[#4c585e]">Connected</div>
        {["ChatGPT plan", "DeepSeek key", "OpenRouter key", "studio-mac", "bulbasaur"].map((t) => <div key={t} className="mt-0.5 flex items-center gap-1.5 px-1.5 text-[11px] text-[#8b989e]"><Check className="h-3 w-3 text-[#7ee2b8]" />{t}</div>)}
      </aside>
      <div className="min-w-0 p-4">
        <div className="flex items-center gap-2"><span className="text-[14px] text-white">my-route</span><span className="font-mono text-[10px] text-[#65737b]">call it as model "my-route" with one Verxl key</span></div>
        <div className="mt-3 space-y-2">
          {steps.map((s, k) => (
            <div key={k} className={`rounded-lg border px-3 py-2.5 transition-colors duration-500 ${s.f >= 1 ? (s.ok ? "border-[#7ee2b8]/40 bg-[#7ee2b8]/[0.04]" : "border-[#ff8a8a]/25") : s.f > 0 ? "border-white/25" : "border-white/[0.07]"}`}>
              <div className="flex items-center gap-2">
                <span className="w-4 font-mono text-[10px] text-[#65737b]">{k + 1}</span>
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: s.c }} />
                <span className="truncate text-[12.5px] text-white">{s.n}</span>
                <span className="truncate font-mono text-[10px] text-[#65737b] max-sm:hidden">{s.via}</span>
                <span className={`ml-auto flex items-center gap-1 whitespace-nowrap font-mono text-[10px] ${s.f < 1 ? "text-[#65737b]" : s.ok ? "vh-up" : "vh-down"}`}>{s.f >= 1 && (s.ok ? <Check className="h-3 w-3" /> : <XIcon className="h-3 w-3" />)}{s.f >= 1 ? s.res : s.f > 0 ? "trying…" : "waiting"}</span>
              </div>
              <div className="ml-6 mt-1.5 h-1 bg-white/5"><div className="vh-bar h-1" style={{ width: `${(s.ms / 420) * 100}%`, transform: `scaleX(${s.f})`, background: s.ok ? "#7ee2b8" : "#ff8a8a" }} /></div>
            </div>
          ))}
        </div>
        <div className="mt-3 min-h-[58px] rounded-md border border-white/[0.07] bg-[#06090d] p-3 text-[12.5px] leading-6 text-[#dfe7e4]">{out > 0 ? <span className={out < 1 ? "vh-caret" : ""}>{typed(ans, out)}</span> : <span className="text-[#3d474d]">waiting for the first token…</span>}</div>
        {out >= 1 && <div className="vh-pop mt-2 break-all font-mono text-[9.5px] text-[#65737b]">X-Verxl-Served-By: local/lfm3-1.7b · X-Verxl-Tried: chatgpt(429), deepseek(503)</div>}
      </div>
    </div>
  );
};

// ------------------------------------------------------------------ hero: the whole app, playing itself
const MODES = [
  { id: "chat", label: "Chat", icon: MessageSquare, secs: 10, title: "Verxl — Chat" },
  { id: "code", label: "Code", icon: TerminalSquare, secs: 11, title: "Verxl — Code · studio-mac" },
  { id: "share", label: "Share", icon: Cpu, secs: 10, title: "Verxl — Share" },
  { id: "route", label: "Routes", icon: GitBranch, secs: 8, title: "Verxl — Routes" },
] as const;

const LiveApp: React.FC = () => {
  const [mode, setMode] = useState(0);
  const [t, setT] = useState(0);
  const [ref, on] = useInView<HTMLDivElement>();
  const pinned = useRef(false);
  useEffect(() => {
    if (reduced()) { setT(1); return; }
    if (!on) return;
    let raf = 0, t0 = performance.now() - t * MODES[mode].secs * 1000;
    const f = (now: number) => {
      const secs = MODES[mode].secs; const v = (now - t0) / 1000 / secs;
      if (v >= 1.22 && !pinned.current) { setMode((m) => (m + 1) % MODES.length); setT(0); return; }
      setT(Math.min(1, v)); raf = requestAnimationFrame(f);
    };
    raf = requestAnimationFrame(f);
    return () => cancelAnimationFrame(raf);
  }, [mode, on]);
  const M = MODES[mode];
  return (
    <div ref={ref} className="vp-live vh-fade" style={{ animationDelay: ".45s" }}>
      <div className="vh-win vp-win">
        <div className="bar"><i /><i /><i /><b>{M.title}</b><span className="ml-auto flex items-center gap-1.5 font-mono text-[9.5px] text-[#65737b]"><span className="h-1.5 w-1.5 rounded-full bg-[#7ee2b8]" />signed in · 3 devices</span></div>
        <div className="flex h-[min(580px,64vh)] max-sm:h-[520px]">
          <nav className="flex w-[58px] shrink-0 flex-col items-center gap-1 border-r border-white/[0.06] bg-[#06090d] py-3 max-sm:w-[46px]">
            {MODES.map((m, k) => (
              <button key={m.id} type="button" onClick={() => { pinned.current = true; setMode(k); setT(0); setTimeout(() => (pinned.current = false), 12000); }}
                className={`relative flex w-[46px] flex-col items-center gap-1 rounded-lg py-2 transition-colors max-sm:w-[38px] ${k === mode ? "bg-white/[0.07] text-white" : "text-[#65737b] hover:text-white"}`} aria-label={m.label}>
                <m.icon className="h-4 w-4" strokeWidth={1.6} />
                <span className="text-[9px] max-sm:hidden">{m.label}</span>
                {k === mode && <span className="absolute bottom-0 left-2 right-2 h-[2px] overflow-hidden rounded bg-white/10"><span className="block h-full bg-[#b8f6dd]" style={{ width: `${t * 100}%` }} /></span>}
              </button>
            ))}
          </nav>
          <div key={M.id} className="vp-mode min-w-0 flex-1">
            {M.id === "chat" ? <ChatPanel p={t} /> : M.id === "code" ? <CodePanel p={t} /> : M.id === "share" ? <SharePanel p={t} /> : <RoutePanel p={t} />}
          </div>
        </div>
      </div>
    </div>
  );
};

// ------------------------------------------------------------------ scene shell
const PScene: React.FC<{ id: string; kicker: string; title: React.ReactNode; copy: React.ReactNode; ctas?: React.ReactNode; flip?: boolean; wideArt?: boolean; secs: number; side?: React.ReactNode; children: (p: number) => React.ReactNode }> = ({ id, kicker, title, copy, ctas, flip, wideArt, secs, side, children }) => {
  const { sref, cref, p } = useDrive(secs);
  const intro = seg(p, 0, 0.1);
  return (
    <section ref={sref} id={id} className="vh-scene vp-scene">
      <div className="pin">
        <div className={`mx-auto grid w-full max-w-[1400px] grid-cols-1 items-center gap-10 px-5 sm:px-8 lg:gap-14 [&>*]:min-w-0 ${flip ? "lg:grid-cols-[minmax(0,8fr)_minmax(0,5fr)] lg:[&>*:first-child]:order-2" : wideArt ? "lg:grid-cols-[minmax(0,4fr)_minmax(0,9fr)]" : "lg:grid-cols-[minmax(0,5fr)_minmax(0,8fr)]"}`}>
          <div style={{ opacity: 0.3 + intro * 0.7, transform: `translateY(${(1 - intro) * 24}px)` }}>
            <div className="vh-kicker">{kicker}</div>
            <h2 className={`vh-h2 mt-4 text-white ${wideArt ? "vp-h2-tight" : ""}`}>{title}</h2>
            <div className="vh-copy mt-6 max-w-[470px]">{copy}</div>
            {side}
            {ctas && <div className="mt-8 flex flex-wrap gap-3">{ctas}</div>}
          </div>
          <div ref={cref} style={{ transform: `perspective(1600px) rotateX(${(1 - seg(p, 0, 0.14)) * 10}deg) scale(${0.94 + seg(p, 0, 0.14) * 0.06})` }}>
            {children(p)}
          </div>
        </div>
      </div>
    </section>
  );
};

// ------------------------------------------------------------------ pi: why it is the efficient agent
const PiBand: React.FC = () => {
  const [ref, on] = useInView<HTMLDivElement>();
  const [k, setK] = useState(0);
  useEffect(() => { if (!on) return; let raf = 0; const t0 = performance.now(); const f = (t: number) => { const v = Math.min(1, (t - t0) / 1600); setK(ease(v)); if (v < 1) raf = requestAnimationFrame(f); }; raf = requestAnimationFrame(f); return () => cancelAnimationFrame(raf); }, [on]);
  const tools = [["read", "opens a file, or part of it"], ["write", "creates a file"], ["edit", "changes exact lines"], ["bash", "runs tests, git, anything your shell can"]];
  return (
    <section ref={ref} className="mx-auto max-w-[1400px] px-5 py-24 sm:px-8">
      <div className="grid gap-12 lg:grid-cols-[minmax(0,5fr)_minmax(0,8fr)] lg:gap-14">
        <div className="vh-rv">
          <div className="vh-kicker">Powered by pi</div>
          <h2 className="vh-h2 mt-4 text-white">pi needs 1,000 tokens.<br /><em>Your code gets the rest.</em></h2>
          <p className="vh-copy mt-6 max-w-[470px]">Every request a coding agent sends repeats its instructions and tool definitions, and you pay for them each time. pi's take under 1,000 tokens in total. A single browser MCP server takes 13,700 to 18,000, and pi supports no MCP at all. Fewer tokens per request means lower bills, faster answers, and room in the window for your files, so even small models can do real work.</p>
          <a href="https://github.com/badlogic/pi-mono" target="_blank" rel="noopener" className="mt-6 inline-flex items-center gap-2 font-mono text-[11px] text-[#8b989e] hover:text-white">pi on GitHub ↗</a>
        </div>
        <div className="vh-rv space-y-3" style={{ transitionDelay: ".08s" }}>
          <div className="vh-win p-5">
            <div className="flex items-baseline justify-between font-mono text-[10px] uppercase tracking-[0.14em] text-[#65737b]"><span>Tokens sent with every request, before your code</span><span className="text-[#b8f6dd]">per request</span></div>
            <div className="mt-4 space-y-3">
              {([["pi", 1000, "#b8f6dd", "under 1,000"], ["Playwright MCP, 21 tools", 13700, "#8b989e", "13,700"], ["Chrome DevTools MCP, 26 tools", 18000, "#8b989e", "18,000"]] as const).map(([n, v, c, l]) => (
                <div key={n}>
                  <div className="flex justify-between font-mono text-[10.5px]"><span className={n === "pi" ? "text-white" : "text-[#8b989e]"}>{n}</span><span style={{ color: c }}>{l}</span></div>
                  <div className="mt-1 h-2.5 overflow-hidden rounded-sm bg-white/[0.04]"><div className="h-full rounded-sm" style={{ width: `${(v / 18000) * 100 * k}%`, minWidth: k ? 4 : 0, background: c, opacity: n === "pi" ? 1 : 0.45 }} /></div>
                </div>
              ))}
            </div>
            <div className="mt-3 font-mono text-[9.5px] text-[#4c585e]">Figures from pi's author, Mario Zechner (mariozechner.at, Nov 2025)</div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="vh-win p-5">
              <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#65737b]">Four tools</div>
              <div className="mt-3 space-y-2">{tools.map(([n, d], i) => <div key={n} className="flex items-baseline gap-3" style={{ opacity: k > i * 0.2 ? 1 : 0.2, transition: "opacity .5s" }}><span className="w-12 font-mono text-[12px] text-[#b8f6dd]">{n}</span><span className="text-[12.5px] text-[#a9b6b2]">{d}</span></div>)}</div>
            </div>
            <div className="vh-win p-5">
              <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#65737b]">One machine sends every request</div>
              <p className="mt-3 text-[12.5px] leading-6 text-[#a9b6b2]">pi runs on your computer, and so do its model calls. Your ChatGPT plan, your keys, your home connection. Your phone only sends the message.</p>
              <div className="mt-3 flex items-center gap-2 font-mono text-[10px]"><Smartphone className="h-3.5 w-3.5 text-[#8b989e]" /><span className="vp-dash" /><Laptop className="h-3.5 w-3.5 text-[#b8f6dd]" /><span className="vp-dash" /><Globe className="h-3.5 w-3.5 text-[#8b989e]" /><span className="ml-1 text-[#65737b]">studio-mac → model</span></div>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            {[["Any model", "Switch mid-session to anything on Verxl, your route, or a model someone shares."], ["Any machine", "Start on the laptop, continue on the desktop. Each machine has its own colour."], ["Nothing on our disks", "Sessions sync encrypted. The folder never leaves your computer."]].map(([h, d]) => (
              <div key={h} className="vh-win p-4"><div className="text-[13px] text-white">{h}</div><div className="mt-1 text-[12px] leading-5 text-[#8b989e]">{d}</div></div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
};

// ------------------------------------------------------------------ downloads
const Downloads: React.FC<{ os: OS | null }> = ({ os }) => (
  <section id="downloads" className="mx-auto max-w-[1400px] scroll-mt-20 px-5 py-24 sm:px-8">
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="vh-rv"><div className="vh-kicker">Download</div><h2 className="vh-h2 mt-4 text-white">Download Verxl.</h2></div>
      <div className="vh-rv flex flex-wrap gap-4 font-mono text-[11px] text-[#8b989e]"><span className="text-white">Latest release</span><a href={REL} target="_blank" rel="noopener" className="hover:text-white">Release notes ↗</a><a href={`${REL}/download/SHA256SUMS`} target="_blank" rel="noopener" className="hover:text-white">SHA-256 checksums ↗</a><a href="https://github.com/simonhavlik/verxl-protocol" target="_blank" rel="noopener" className="hover:text-white">Source ↗</a></div>
    </div>
    <div className="mt-8 grid gap-px overflow-hidden rounded-[14px] border border-white/10 bg-white/10 sm:grid-cols-3">
      {[
        ["2.4–3.1 MB", "macOS & Windows installers", "Native Rust + your OS WebView. No bundled Chromium."],
        ["~5 MB RAM", "Headless server node at idle", "Runs on a 512 MB VPS without waking the disk or CPU."],
        ["0 MB idle", "Coding agent when unused", "pi-rust starts only when you send a task and unloads after 15 min."],
      ].map(([big, label, desc]) => (
        <div key={label} className="bg-[#080b10] px-5 py-4">
          <div className="font-mono text-[22px] font-semibold tracking-[-0.03em] text-[#b8f6dd]">{big}</div>
          <div className="mt-1 text-[13px] text-white">{label}</div>
          <div className="mt-1 text-[12px] leading-5 text-[#7e8c92]">{desc}</div>
        </div>
      ))}
    </div>
    <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {BUILDS.map((b, k) => { const mine = b.os === os; return (
        <a key={b.os} href={dl(b)} className={`vh-rv vp-dl group ${mine ? "mine" : ""}`} style={{ transitionDelay: `${k * 60}ms` }}>
          <div className="flex items-center justify-between">
            <b.icon className="h-7 w-7 text-white/85 transition-transform duration-500 group-hover:-translate-y-0.5" strokeWidth={1.3} />
            {mine && <span className="rounded-full bg-[#b8f6dd] px-2 py-0.5 font-mono text-[9.5px] text-[#07110d]">This computer</span>}
          </div>
          <div className="mt-8 text-[26px] font-semibold tracking-[-0.03em] text-white">{b.name}</div>
          <div className="mt-1 text-[13px] text-[#8b989e]">{b.detail}</div>
          <div className="mt-6 flex items-center justify-between border-t border-white/[0.08] pt-4">
            <span className="font-mono text-[11px] text-[#65737b]">{b.format} · {b.size}</span>
            <span className="flex items-center gap-1.5 text-[13px] text-white">Download <ArrowDown className="h-3.5 w-3.5 transition-transform group-hover:translate-y-0.5" /></span>
          </div>
          <div className="mt-3 text-[11.5px] leading-5 text-[#65737b]">{b.note}</div>
        </a>
      ); })}
    </div>
    <InstallCommands os={os || ""} />
    <div className="vh-rv mt-3 flex flex-wrap items-center gap-4 rounded-[14px] border border-white/10 bg-[#080b10] px-6 py-5">
      <Globe className="h-5 w-5 text-[#8b989e]" strokeWidth={1.4} />
      <div className="min-w-0 flex-1"><div className="text-[14px] text-white">iPhone, iPad, anything else</div><div className="text-[12.5px] text-[#8b989e]">The same workspace in the browser. In Safari tap Share, then Add to Home Screen.</div></div>
      <a href="/chat?app=1" className="vh-ghost rounded-full">Open the web app</a>
    </div>
    <p className="mt-5 max-w-[900px] text-[12px] leading-6 text-[#65737b]">Desktop builds are not code-signed yet, which is why macOS and Windows ask once. After installing, the app updates itself. Every file has a SHA-256 checksum on the release page. Code runs only in the desktop apps, on your own computer. Android and the web drive it remotely.</p>
  </section>
);

// ------------------------------------------------------------------ API
const ApiBand: React.FC = () => (
  <section className="mx-auto max-w-[1400px] px-5 pb-24 sm:px-8">
    <div className="grid gap-10 rounded-[18px] border border-white/10 bg-[#080b10] p-7 sm:p-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <div className="vh-rv">
        <div className="vh-kicker">For your own tools</div>
        <h3 className="mt-4 text-[clamp(1.9rem,3.4vw,3rem)] font-semibold leading-[0.95] tracking-[-0.045em] text-white">Keep your editor.<br /><span className="text-[#6f7d83]">Use the same models.</span></h3>
        <p className="mt-5 max-w-[440px] text-[15px] leading-7 text-[#a9b6b2]">Everything in the app is also one OpenAI-compatible endpoint. Point any SDK, editor or agent at it with one key. 0.5% on top of what the model costs, nothing else.</p>
        <div className="mt-7 flex flex-wrap gap-3"><a href="/api" className="vh-cta">Get a key<ArrowRight className="h-4 w-4" /></a><a href="/docs" className="vh-ghost">Read the docs</a></div>
      </div>
      <div className="vh-rv vh-win" style={{ transitionDelay: ".08s" }}>
        <div className="bar"><i /><i /><i /><b>your shell</b></div>
        <pre className="overflow-x-auto p-5 font-mono text-[12px] leading-[21px] text-[#c9d3d1]">
<span className="text-[#65737b]">$</span> export OPENAI_BASE_URL=<span className="text-[#b8f6dd]">"https://verxl.com/v1"</span>{"\n"}
<span className="text-[#65737b]">$</span> export OPENAI_API_KEY=<span className="text-[#b8f6dd]">"vrxl_…"</span>{"\n"}
<span className="text-[#65737b]">$</span> your-agent --model <span className="text-[#e8d38a]">my-route</span>{"\n\n"}
<span className="text-[#65737b]"># or any model: bonsai-2.5-27b, local/lfm3-1.7b, gpt-5.2 …</span>
        </pre>
      </div>
    </div>
  </section>
);

// ------------------------------------------------------------------ page
export const Products: React.FC<{ onNavigate: Nav }> = ({ onNavigate }) => {
  useReveal();
  const [os] = useState(detectOS);
  const mine = BUILDS.find((b) => b.os === os);
  const Main = ({ big }: { big?: boolean }) => mine
    ? <a href={dl(mine)} className={`vh-cta ${big ? "vp-cta-big" : ""}`}><mine.icon className="h-4 w-4" strokeWidth={1.8} />Download for {mine.name}<ArrowDown className="h-4 w-4" /></a>
    : <a href="#downloads" className={`vh-cta ${big ? "vp-cta-big" : ""}`}>Choose your platform<ArrowDown className="h-4 w-4" /></a>;
  return (
    <div className="vh vp">
      <Spotlight />
      {/* hero */}
      <section className="relative overflow-hidden">
        <div className="vp-glow" aria-hidden />
        <div className="mx-auto max-w-[1400px] px-5 pb-16 pt-14 sm:px-8 lg:pt-20">
          <div className="vh-fade font-mono text-[11px] uppercase tracking-[0.24em] text-[#b8f6dd]/80">Verxl for macOS · Windows · Linux · Android</div>
          <h1 className="vh-h1 vp-h1 mt-5 text-white">
            <span className="l"><span>Chat, code, share.</span></span>
            <span className="l"><span className="text-[#6f7d83]">One app, every model.</span></span>
          </h1>
          <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
            <p className="vh-fade max-w-[640px] text-[17px] leading-7 text-[#a9b6b2] sm:text-[19px] sm:leading-8" style={{ animationDelay: ".3s" }}>
              Chat with any model, privately. An agent powered by pi that codes on your own computer while you steer it from your phone. A switch that rents out your graphics card at market price while you sleep.
            </p>
            <div className="vh-fade flex flex-wrap items-center gap-3" style={{ animationDelay: ".4s" }}>
              <Main />
              <a href="#downloads" className="vh-ghost">All platforms</a>
            </div>
          </div>
          <div className="mt-12"><LiveApp /></div>
          <div className="vh-fade mt-4 flex flex-wrap justify-center gap-x-6 gap-y-1 font-mono text-[10.5px] text-[#4c585e]" style={{ animationDelay: ".7s" }}>
            <span>The app above plays itself. Click the rail to switch.</span><span>Simulation of the real interface</span>
          </div>
        </div>
      </section>

      {/* four promises */}
      <section className="mx-auto max-w-[1400px] px-5 pb-10 sm:px-8">
        <div className="grid gap-px overflow-hidden rounded-[16px] border border-white/10 bg-white/10 sm:grid-cols-2 lg:grid-cols-4">
          {[[MessageSquare, "Chat", "Every model, end-to-end encrypted on your device.", "#chat"], [TerminalSquare, "Code", "pi on your computer. Your phone is the remote.", "#code"], [Cpu, "Share", "Your idle GPU earns 95% of every token it serves.", "#share"], [GitBranch, "Routes", "Your ChatGPT plan and keys behind one key that falls back.", "#routes"]].map(([I, h, d, href]: any, k) => (
            <a key={h} href={href} className="vh-rv group bg-[#05070b] p-6 transition-colors hover:bg-[#080c11]" style={{ transitionDelay: `${k * 50}ms` }}>
              <I className="h-5 w-5 text-[#b8f6dd]" strokeWidth={1.5} />
              <div className="mt-4 flex items-center gap-2 text-[17px] text-white">{h}<ArrowRight className="h-3.5 w-3.5 -translate-x-1 opacity-0 transition group-hover:translate-x-0 group-hover:opacity-100" /></div>
              <div className="mt-1 text-[13px] leading-5 text-[#8b989e]">{d}</div>
            </a>
          ))}
        </div>
      </section>

      <PScene id="code" wideArt secs={13} kicker="Code · powered by pi" title={<>Code from your phone.<br /><em>It runs on your computer.</em></>}
        copy={<>Verxl Code runs pi in a folder on your own computer. Your phone sends the message; your desktop reads, edits, runs the tests and commits. You watch every step live, from anywhere.</>}
        ctas={<><Main /><button type="button" onClick={() => document.getElementById("pi")?.scrollIntoView({ behavior: "smooth" })} className="vh-ghost">Why pi</button></>}>
        {(p) => (
          <div className="vp-duo">
            <Phone p={p} />
            <div className="vp-beam" aria-hidden><span style={{ opacity: p > 0.07 && p < 0.16 ? 1 : 0, transform: `translateX(${seg(p, 0.07, 0.15) * 100}%)` }} /></div>
            <Chrome title="Verxl Code — ~/work/billing" className="min-w-0 flex-1" style={{ boxShadow: `0 60px 120px -40px rgba(0,0,0,.9), 0 0 0 1px ${MACHINE.hue}40` }}>
              <div className="h-[min(560px,64vh)] max-sm:h-[500px]"><CodePanel p={p} /></div>
            </Chrome>
          </div>
        )}
      </PScene>

      <div id="pi" className="scroll-mt-16"><PiBand /></div>

      <PScene id="share" flip secs={12} kicker="Share" title={<>Share your GPU.<br /><em>Earn 95% of every token.</em></>}
        copy={<>Verxl looks at your hardware and shows the models that fit. Download one, flip the switch, go to bed. People across Verxl call it while you're away, and you're paid per token at the market price. You keep 95%.</>}
        side={<div className="mt-7 grid max-w-[470px] grid-cols-3 gap-px overflow-hidden rounded-lg border border-white/10 bg-white/10 font-mono">{[["95%", "of every token to you"], ["Market", "price, set by sharers"], ["Away", "only, if you want"]].map(([a, b]) => <div key={a} className="bg-[#05070b] p-3"><div className="text-[18px] text-white">{a}</div><div className="mt-1 text-[10px] leading-4 text-[#65737b]">{b}</div></div>)}</div>}
        ctas={<><Main /><a href="/share#market" className="vh-ghost">See the market</a></>}>
        {(p) => <Chrome title="Verxl — Share" right={<span className="font-mono text-[9.5px] text-[#65737b]">Ollama 0.34 · running</span>}><SharePanel p={p} tall /></Chrome>}
      </PScene>

      <MarketBand />

      <PScene id="chat" secs={11} kicker="Chat" title={<>Every model in one chat.<br /><em>Encrypted on your device.</em></>}
        copy={<>Open the picker and every model is there, with live prices: official ones, Verxl's own GPU, models people share, your own routes. Each message is encrypted on your device before it leaves, and our server keeps only ciphertext.</>}
        ctas={<><Main /><button type="button" onClick={() => onNavigate("chat")} className="vh-ghost">Try it in the browser</button></>}>
        {(p) => <Chrome title="Verxl — Chat"><ChatPanel p={p} tall /></Chrome>}
      </PScene>

      <PScene id="routes" flip secs={9} kicker="Routes" title={<>Use the plans you pay for.<br /><em>The next one answers if one fails.</em></>}
        copy={<>Sign in with your ChatGPT plan, add the keys you already pay for, put them in order. When one is rate-limited or down, the next answers and your app never notices. The calls leave from your own computer.</>}
        ctas={<><Main /><a href="/byok" className="vh-ghost">How routes work</a></>}>
        {(p) => <Chrome title="Verxl — Routes"><RoutePanel p={p} tall /></Chrome>}
      </PScene>

      <Downloads os={os} />
      <ApiBand />

      <section className="relative overflow-hidden border-t border-white/[0.06] py-28 text-center">
        <div className="vp-glow bottom" aria-hidden />
        <h2 className="vh-rv vh-h2 text-white">Install once.<br /><em>Sign in everywhere.</em></h2>
        <p className="vh-rv mx-auto mt-5 max-w-[520px] text-[17px] leading-7 text-[#a9b6b2]">One download. Chat, Code and Share, signed in on every device you own.</p>
        <div className="vh-rv mt-9 flex flex-wrap justify-center gap-3"><Main big /><a href="#downloads" className="vh-ghost">All platforms</a></div>
      </section>
    </div>
  );
};

/** The market under Share: the live terminal from the home page. */
const MarketBand: React.FC = () => {
  const [ref, live] = useInView<HTMLDivElement>();
  return (
    <section ref={ref} className="mx-auto max-w-[1400px] px-5 py-16 sm:px-8">
      <div className="vh-rv mb-6 flex flex-wrap items-end justify-between gap-4">
        <div><div className="vh-kicker">The market</div><h3 className="mt-3 text-[clamp(1.8rem,3.2vw,2.8rem)] font-semibold leading-[0.95] tracking-[-0.045em] text-white">Prices move. <span className="text-[#6f7d83]">You see them move.</span></h3></div>
        <p className="max-w-[420px] text-[14px] leading-6 text-[#8b989e]">Every shared model has a price history, like a stock. Price under the market and you get the traffic first.</p>
      </div>
      <div className="vh-rv"><Market live={live} /></div>
    </section>
  );
};


// One-line install for people who'd rather use a terminal: downloads the latest release, checks its SHA-256, installs.
const INSTALL = [
  { os: "macos", label: "macOS", cmd: "curl -fsSL https://verxl.com/install.sh | bash" },
  { os: "linux", label: "Linux", cmd: "curl -fsSL https://verxl.com/install.sh | bash" },
  { os: "server", label: "Linux server", cmd: "curl -fsSL https://verxl.com/install-server.sh | bash" },
  { os: "windows", label: "Windows", cmd: "irm https://verxl.com/install.ps1 | iex" },
];
function InstallCommands({ os }: { os: string }) {
  const [tab, setTab] = React.useState(INSTALL.some((x) => x.os === os) ? os : "macos");
  const [copied, setCopied] = React.useState(false);
  const cur = INSTALL.find((x) => x.os === tab) || INSTALL[0];
  return (
    <div className="vh-rv mt-3 rounded-[14px] border border-white/10 bg-[#080b10] px-6 py-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><div className="text-[14px] text-white">Install from the terminal</div><div className="text-[12.5px] text-[#8b989e]">{tab === "server" ? "Headless server node (systemd service, no GUI) — carries your routes, self-hosted models and remote Code." : "Downloads the latest version, checks its SHA-256 and installs it."}</div></div>
        <div className="flex gap-1">
          {INSTALL.map((x) => <button key={x.os} type="button" onClick={() => setTab(x.os)} className={`rounded-full px-3 py-1 text-[12px] ${tab === x.os ? "bg-white/10 text-white" : "text-[#8b989e] hover:text-white"}`}>{x.label}</button>)}
        </div>
      </div>
      <div className="mt-4 flex items-center gap-3 rounded-lg border border-white/[0.08] bg-black/40 px-4 py-3">
        <code className="min-w-0 flex-1 select-all overflow-x-auto whitespace-nowrap font-mono text-[13px] text-white">{cur.cmd}</code>
        <button type="button" onClick={() => { void navigator.clipboard.writeText(cur.cmd); setCopied(true); setTimeout(() => setCopied(false), 1500); }} className="shrink-0 text-[12.5px] text-[#b8f6dd] hover:text-white">{copied ? "Copied" : "Copy"}</button>
      </div>
      {tab === "windows" && <div className="mt-2 text-[12px] text-[#65737b]">Run it in PowerShell.</div>}
      {tab === "server" && <div className="mt-2 text-[12px] text-[#65737b]">Needs Node 22+. Installs the <code className="text-white/80">verxl-server</code> command (<code className="text-white/80">status · start · stop · logs · local on|off · code on|off · update</code>).</div>}
    </div>
  );
}
