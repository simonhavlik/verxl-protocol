// verxl.com — the home page. Four kinds of people come here: to chat, to code, to share a model, to build on the
// API. The first screen speaks to all four; each scene after it rebuilds the real product doing real work.
// The previous home lives at /oldhome.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { MessageSquare, TerminalSquare, Cpu, Braces, ArrowRight, Lock, Check, X as XIcon, GitBranch, Play } from "lucide-react";
import { LiquidGlassButton } from "../ui/liquid-glass-button";
import { LOCAL_MODELS } from "../../../functions/api/lib/localModels";
import "./home.css";

type Nav = (tab: string) => void;
const go = (onNavigate: Nav, door: Door) => (door.href ? (window.location.href = door.href) : onNavigate(door.tab));
type Door = { id: string; label: string; verb: string; description: string; icon: any; tab: string; href?: string };
const DOORS: Door[] = [
  { id: "chat", label: "Chat", verb: "Talk to it.", description: "Every model in one private conversation. Encrypted on your device first.", icon: MessageSquare, tab: "chat" },
  { id: "code", label: "Code", verb: "Code with it.", description: "An agent that works in your folder, on your machine. Drive it from your phone.", icon: TerminalSquare, tab: "products", href: "/products" },
  { id: "share", label: "Share a model", verb: "Share yours.", description: "Run a model on your own computer and anyone on Verxl can use it. One switch.", icon: Cpu, tab: "share" },
  { id: "route", label: "Route it", verb: "Route it.", description: "Bring your ChatGPT plan and your own API keys. One key, automatic fallback.", icon: GitBranch, tab: "byok", href: "/byok" },
  { id: "api", label: "Get the API", verb: "Build on it.", description: "One OpenAI-compatible key for every model. 0.5% on top, nothing else.", icon: Braces, tab: "console" },
];

const D = (id: string) => DOORS.find((d) => d.id === id)!;

// ------------------------------------------------------------------ hooks
export const reduced = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** 0→1 while a tall section scrolls past its pinned viewport. */
export function useProgress<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [p, setP] = useState(0);
  useEffect(() => {
    let raf = 0;
    const read = () => {
      raf = 0;
      const el = ref.current; if (!el) return;
      const r = el.getBoundingClientRect();
      const span = r.height - window.innerHeight;
      const v = span > 40 ? Math.min(1, Math.max(0, -r.top / span)) : (r.top < window.innerHeight * 0.5 ? 1 : 0.0);
      setP((old) => (Math.abs(old - v) > 0.003 ? v : old));
    };
    const on = () => { if (!raf) raf = requestAnimationFrame(read); };
    read();
    window.addEventListener("scroll", on, { passive: true });
    window.addEventListener("resize", on);
    return () => { window.removeEventListener("scroll", on); window.removeEventListener("resize", on); cancelAnimationFrame(raf); };
  }, []);
  return [ref, reduced() ? 1 : p] as const;
}

export function useInView<T extends HTMLElement>(margin = "0px") {
  const ref = useRef<T>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const el = ref.current; if (!el || !("IntersectionObserver" in window)) { setOn(true); return; }
    const io = new IntersectionObserver(([e]) => setOn(e.isIntersecting), { rootMargin: margin });
    io.observe(el); return () => io.disconnect();
  }, [margin]);
  return [ref, on] as const;
}

/** Adds .on to .vh-rv children once they are seen. */
export function useReveal() {
  useEffect(() => {
    const els = Array.from(document.querySelectorAll(".vh-rv"));
    if (!("IntersectionObserver" in window)) { els.forEach((e) => e.classList.add("on")); return; }
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("on"); io.unobserve(e.target); } }), { threshold: 0.15 });
    els.forEach((e) => io.observe(e)); return () => io.disconnect();
  }, []);
}

export const seg = (p: number, a: number, b: number) => Math.min(1, Math.max(0, (p - a) / (b - a)));
export const typed = (s: string, f: number) => s.slice(0, Math.round(s.length * f));
export function rng(seed: number) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ------------------------------------------------------------------ hero field
/** A field of tokens on a perspective plane, rippling where the cursor is and carrying pulses toward the doors. */
const Field: React.FC = () => {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current!; const cx = cv.getContext("2d")!;
    let w = 0, h = 0, dpr = 1, raf = 0, t = 0, visible = true;
    const mouse = { x: -9999, y: -9999, tx: -9999, ty: -9999 };
    const COLS = 64, ROWS = 34;
    const glyphs = "01{}<>/=+*#$%&@λΣ∆≈".split("");
    const pick = rng(7); const g = Array.from({ length: COLS * ROWS }, () => glyphs[Math.floor(pick() * glyphs.length)]);
    const pulses: { c: number; r: number; life: number }[] = [];
    const size = () => { dpr = Math.min(1.5, window.devicePixelRatio || 1); w = cv.clientWidth; h = cv.clientHeight; cv.width = w * dpr; cv.height = h * dpr; cx.setTransform(dpr, 0, 0, dpr, 0, 0); };
    size();
    const project = (c: number, r: number, z: number) => {
      const u = c / (COLS - 1) - 0.5, v = r / (ROWS - 1);
      const depth = 0.25 + v * 1.1; const sx = w / 2 + u * w * 1.7 * depth; const sy = h * 0.34 + Math.pow(v, 1.35) * h * 0.78 - z * 40 * depth;
      return [sx, sy, depth] as const;
    };
    const frame = () => {
      raf = 0; if (!visible) return;
      t += 1 / 60; mouse.x += (mouse.tx - mouse.x) * 0.08; mouse.y += (mouse.ty - mouse.y) * 0.08;
      cx.clearRect(0, 0, w, h);
      if (Math.random() < 0.16) pulses.push({ c: Math.floor(Math.random() * COLS), r: ROWS - 1, life: 1 });
      cx.font = "10px 'JetBrains Mono', monospace"; cx.textAlign = "center";
      for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
        const base = Math.sin(c * 0.22 + t * 0.9) * 0.35 + Math.cos(r * 0.31 - t * 0.7) * 0.35;
        const [px, py] = project(c, r, 0);
        const d = Math.hypot(px - mouse.x, py - mouse.y); const near = Math.max(0, 1 - d / 220);
        const z = base + near * 1.6 * Math.sin(d / 18 - t * 6);
        const [sx, sy, depth] = project(c, r, z);
        let a = 0.07 + depth * 0.26 + Math.max(0, z) * 0.12 + near * 0.7;
        let col = "184,246,221";
        for (const pl of pulses) if (pl.c === c && Math.abs(pl.r - r) < 1.2) { a = Math.max(a, pl.life * 0.95); col = "255,255,255"; }
        if (sy < 0 || sy > h + 10) continue;
        cx.fillStyle = `rgba(${col},${Math.min(1, a)})`;
        if (near > 0.18 || a > 0.5) cx.fillText(g[r * COLS + c], sx, sy); else { const q = 0.7 + depth * 1.3; cx.fillRect(sx - q / 2, sy - q / 2, q, q); }
      }
      for (const pl of pulses) { pl.r -= 0.45; pl.life -= 0.012; }
      while (pulses.length && (pulses[0].r < 0 || pulses[0].life <= 0)) pulses.shift();
      raf = requestAnimationFrame(frame);
    };
    const move = (e: PointerEvent) => { const r = cv.getBoundingClientRect(); mouse.tx = e.clientX - r.left; mouse.ty = e.clientY - r.top; };
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible && !raf) raf = requestAnimationFrame(frame); });
    io.observe(cv);
    window.addEventListener("pointermove", move, { passive: true }); window.addEventListener("resize", size);
    if (reduced()) { visible = true; frame(); cancelAnimationFrame(raf); visible = false; } else raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); io.disconnect(); window.removeEventListener("pointermove", move); window.removeEventListener("resize", size); };
  }, []);
  return <canvas ref={ref} aria-hidden />;
};

export const Spotlight: React.FC = () => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (window.matchMedia("(hover: none)").matches || reduced()) return;
    let x = innerWidth / 2, y = innerHeight * 0.4, tx = x, ty = y, raf = 0;
    const tick = () => { x += (tx - x) * 0.08; y += (ty - y) * 0.08; if (ref.current) ref.current.style.transform = `translate3d(${x - 360}px,${y - 360}px,0)`; raf = Math.abs(tx - x) + Math.abs(ty - y) > 0.5 ? requestAnimationFrame(tick) : 0; };
    const on = (e: PointerEvent) => { tx = e.clientX; ty = e.clientY; if (!raf) raf = requestAnimationFrame(tick); };
    window.addEventListener("pointermove", on, { passive: true }); tick();
    return () => { window.removeEventListener("pointermove", on); cancelAnimationFrame(raf); };
  }, []);
  return <div ref={ref} className="vh-spot" aria-hidden />;
};

// ------------------------------------------------------------------ hero
const Hero: React.FC<{ onNavigate: Nav }> = ({ onNavigate }) => {
  const [i, setI] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => { if (reduced()) return; const t = setInterval(() => setI((x) => (x + 1) % DOORS.length), 2600); return () => clearInterval(t); }, []);
  const active = hover ?? i;
  return (
    <section className="vh-hero">
      <Field />
      <div className="mx-auto w-full max-w-[1400px] px-5 pb-24 pt-16 sm:px-8 lg:pt-10">
        <div className="vh-fade font-mono text-[11px] uppercase tracking-[0.24em] text-[#b8f6dd]/80" style={{ animationDelay: ".05s" }}>Verxl</div>
        <h1 className="vh-h1 mt-5 text-white">
          <span className="l"><span>Every model.</span></span>
          <span className="l"><span>
            <span className="vh-cycle" aria-live="polite">
              {DOORS.map((d, k) => <span key={d.id} className={k === active ? "in" : k === (active + DOORS.length - 1) % DOORS.length ? "out" : "wait"} aria-hidden={k !== active}>{d.verb}</span>)}
            </span>
          </span></span>
        </h1>
        <p className="vh-fade mt-8 max-w-[620px] text-[17px] leading-7 text-[#a9b6b2] sm:text-[19px] sm:leading-8" style={{ animationDelay: ".35s" }}>
          Private chat. A coding agent on your own computer. Models people share from home. Your own subscriptions, routed. One key for all of it.
        </p>
        <div className="vh-doors lg-rail mt-10 vh-fade" style={{ animationDelay: ".5s" }} onPointerLeave={() => setHover(null)}>
          {DOORS.map((d, k) => (
            <div key={d.id} onPointerEnter={() => setHover(k)} onFocus={() => setHover(k)} className="contents">
              <LiquidGlassButton index={k} label={d.label} description={d.description} icon={d.icon} onClick={() => go(onNavigate, d)} className={k === active ? "vh-on" : ""} />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};

// ------------------------------------------------------------------ scene shell
const Scene: React.FC<{ id: string; kicker: string; title: React.ReactNode; copy: string; ctas: React.ReactNode; flip?: boolean; children: (p: number) => React.ReactNode }> = ({ id, kicker, title, copy, ctas, flip, children }) => {
  const [ref, p] = useProgress<HTMLElement>();
  return (
    <section ref={ref} id={id} className="vh-scene">
      <div className="pin">
        <div className={`mx-auto grid w-full max-w-[1400px] grid-cols-1 items-center gap-10 [&>*]:min-w-0 px-5 sm:px-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,8fr)] lg:gap-14 ${flip ? "lg:[&>*:first-child]:order-2 lg:grid-cols-[minmax(0,8fr)_minmax(0,5fr)]" : ""}`}>
          <div style={{ opacity: 0.25 + seg(p, 0, 0.12) * 0.75, transform: `translateY(${(1 - seg(p, 0, 0.12)) * 30}px)` }}>
            <div className="vh-kicker">{kicker}</div>
            <h2 className="vh-h2 mt-4 text-white">{title}</h2>
            <p className="vh-copy mt-6 max-w-[460px]">{copy}</p>
            <div className="mt-8 flex flex-wrap gap-3">{ctas}</div>
          </div>
          <div style={{ transform: `perspective(1600px) rotateX(${(1 - seg(p, 0, 0.18)) * 14}deg) scale(${0.92 + seg(p, 0, 0.18) * 0.08})`, opacity: 0.3 + seg(p, 0, 0.12) * 0.7 }}>
            {children(p)}
          </div>
        </div>
      </div>
    </section>
  );
};

export const Win: React.FC<{ title: string; children: React.ReactNode; className?: string; style?: React.CSSProperties }> = ({ title, children, className = "", style }) => (
  <div className={`vh-win ${className}`} style={style}><div className="bar"><i /><i /><i /><b>{title}</b></div>{children}</div>
);

// ------------------------------------------------------------------ chat
const CHAT_Q = "My landlord in Prague wants four months' rent as a deposit. Is that legal?";
const CHAT_A = [
  "No. Czech law caps a residential deposit at three months' rent (Civil Code §2254).",
  "Anything above that is invalid. You can pay three and refuse the rest, or pay and ask for the excess back with interest when the lease ends.",
  "A polite way to say it: \"Under §2254 the deposit can be at most three months' rent, so I'll pay three.\"",
];
const CIPHER = "AES-256-GCM 9f2c1e7a b84d03f6 51ee9a20 c7d6f1b8 3a90e4c2 7fb1d5a6 e20c98f3 4d6a1b7e 08c3f9d2 b1e47a65 93fd02c8 6e1a5b9d f40c27e8 1d9b6a3f c58e2014";

export const ChatApp: React.FC<{ p: number }> = ({ p }) => {
  const q = seg(p, 0.12, 0.28), a = seg(p, 0.3, 0.82), lock = seg(p, 0.82, 0.95);
  const full = CHAT_A.join("\n\n"); const shown = typed(full, a);
  const models = ["Qwen 3.5 4B Uncensored", "Bonsai 2.5 27B", "GPT-5.2 · your ChatGPT plan", "my-route"];
  const m = p < 0.3 ? 0 : 3;
  return (
    <Win title="verxl.com/chat">
      <div className="grid h-[min(560px,64vh)] grid-cols-[180px_1fr] max-sm:grid-cols-1">
        <aside className="border-r border-white/[0.06] bg-[#080b10] p-3 max-sm:hidden">
          <div className="mb-3 rounded-md border border-white/10 px-2.5 py-1.5 text-[12px] text-white">+ New chat</div>
          {["Prague lease deposit", "Ternary weights explained", "Gift ideas under €40", "Rewrite my CV summary", "Why is my sourdough flat"].map((t, k) => (
            <div key={t} className={`truncate rounded-md px-2.5 py-1.5 text-[12px] ${k === 0 ? "bg-white/[0.06] text-white" : "text-[#7d8a90]"}`}>{t}</div>
          ))}
          <div className="mt-6 flex items-center gap-1.5 px-2.5 font-mono text-[10px] text-[#b8f6dd]/80"><Lock className="h-3 w-3" /> Encrypted on this device</div>
        </aside>
        <div className="relative flex min-w-0 flex-col">
          <div className="flex items-center justify-between border-b border-white/[0.06] px-4 py-2.5">
            <div className="flex items-center gap-2 text-[12.5px] text-white">
              <span className="h-1.5 w-1.5 rounded-full bg-[#b8f6dd]" />{models[m]}
              <span className="font-mono text-[10px] text-[#65737b]">{m === 3 ? "→ Qwen 3.5 4B · bulbasaur" : "router picks"}</span>
            </div>
            <span className="font-mono text-[10px] text-[#65737b]">{a > 0 ? `${Math.round(38 + a * 51)} tok/s` : ""}</span>
          </div>
          <div className="flex-1 space-y-4 overflow-hidden p-5">
            {q > 0 && <div className="ml-auto max-w-[78%] rounded-2xl rounded-br-md bg-[#16202a] px-4 py-2.5 text-[13.5px] leading-6 text-white">{typed(CHAT_Q, q)}</div>}
            {a > 0 && (
              <div className="max-w-[92%] whitespace-pre-wrap text-[13.5px] leading-6 text-[#dfe7e4]">
                <span className={a < 1 ? "vh-caret" : ""}>{shown}</span>
                {a >= 1 && <div className="vh-pop mt-3 flex gap-3 font-mono text-[10px] text-[#65737b]"><span>412 tokens</span><span>$0.00004</span><span>1.9 s</span><span>bulbasaur · GTX 1070 Ti</span></div>}
              </div>
            )}
          </div>
          <div className="m-3 flex items-center gap-2 rounded-xl border border-white/10 bg-[#0b1016] px-3 py-2.5 text-[12.5px] text-[#65737b]">Ask anything<span className="ml-auto rounded-md bg-[#b8f6dd] p-1 text-[#07110d]"><ArrowRight className="h-3 w-3" /></span></div>
          {/* what the server sees */}
          <div className="pointer-events-none absolute inset-x-4 bottom-16 rounded-lg border border-[#b8f6dd]/30 bg-[#05080b]/95 p-3 backdrop-blur" style={{ opacity: lock, transform: `translateY(${(1 - lock) * 16}px)` }}>
            <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.14em] text-[#b8f6dd]"><Lock className="h-3 w-3" /> What our server stores</div>
            <div className="mt-2 break-all font-mono text-[10.5px] leading-5 text-[#6f7d83]">{CIPHER}</div>
            <div className="mt-1 font-mono text-[10px] text-[#8b989e]">The key never leaves your device.</div>
          </div>
        </div>
      </div>
    </Win>
  );
};

// ------------------------------------------------------------------ code
const tint = (h: number) => ({ accent: `hsl(${h} 70% 72%)`, soft: `hsla(${h} 70% 60% / .10)`, line: `hsla(${h} 70% 70% / .35)` });
const DIFF: [string, string][] = [
  [" ", "export async function routeProfile(env, uid, req) {"],
  [" ", "  const steps = await stepsFor(uid, req.model);"],
  ["-", "  return callStep(env, steps[0], req);"],
  ["+", "  for (const step of steps) {"],
  ["+", "    const r = await callStep(env, step, req);"],
  ["+", "    if (r.status !== 429 && r.status < 500) return r;"],
  ["+", "    await markCooldown(uid, step, r.status === 429 ? 60 : 300);"],
  ["+", "  }"],
  ["+", "  return noRoute(steps);"],
  [" ", "}"],
];
export const CodeApp: React.FC<{ p: number }> = ({ p }) => {
  const moved = p > 0.7;
  const t = tint(moved ? 28 : 158);
  const steps = [
    { at: 0.14, icon: "read", text: "Read 6 files · searched “callStep”" },
    { at: 0.24, icon: "think", text: "Only the first step is ever tried. A 429 from ChatGPT ends the request instead of falling through." },
    { at: 0.34, icon: "edit", text: "Edited functions/api/lib/routing.ts", meta: "+6 −1" },
    { at: 0.52, icon: "run", text: "Ran npm test", meta: "128 passed · 4.1 s" },
  ];
  const testF = seg(p, 0.52, 0.66);
  return (
    <Win title={`Verxl Code — verxl-protocol`} style={{ boxShadow: `0 60px 120px -40px rgba(0,0,0,.9), 0 0 0 1px ${t.line}` }}>
      <div className="grid h-[min(580px,66vh)] grid-cols-[190px_1fr] max-sm:grid-cols-1" style={{ background: `radial-gradient(800px 400px at 80% -10%, ${t.soft}, transparent 60%)`, transition: "background .8s" }}>
        <aside className="border-r border-white/[0.06] bg-[#080b10]/80 p-3 max-sm:hidden">
          <div className="px-2 font-mono text-[9px] uppercase tracking-[0.16em] text-[#65737b]">All machines</div>
          {[["Retry the next route step on 429", moved ? 28 : 158, moved ? "bulbasaur" : "eevee"], ["Price history chart for /share", 158, "eevee"], ["Fix flaky relay reconnect", 28, "bulbasaur"], ["Android back button closes app", 265, "pixel"]].map(([tt, hh, mm], k) => (
            <div key={k} className={`mt-1 rounded-md px-2.5 py-1.5 ${k === 0 ? "bg-white/[0.06]" : ""}`}>
              <div className="truncate text-[12px] text-white">{tt as string}</div>
              <div className="flex items-center gap-1 font-mono text-[9.5px]" style={{ color: tint(hh as number).accent }}><span className="h-1.5 w-1.5 rounded-full" style={{ background: tint(hh as number).accent }} />{mm as string}</div>
            </div>
          ))}
        </aside>
        <div className="flex min-w-0 flex-col">
          <div className="flex items-center gap-3 border-b border-white/[0.06] px-4 py-2.5 text-[12.5px]">
            <span className="text-white">Retry the next route step on 429</span>
            <span className="ml-auto flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px] transition-colors duration-700" style={{ color: t.accent, borderColor: t.line }}>
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: t.accent }} />on {moved ? "bulbasaur · Linux" : "eevee · MacBook M1"}
            </span>
            <span className="flex items-center gap-1 font-mono text-[10px] text-[#65737b]"><GitBranch className="h-3 w-3" />fix/route-429</span>
          </div>
          <div className="flex flex-1 flex-col justify-end space-y-3 overflow-hidden p-4 text-[12.5px] [&>*]:shrink-0">
            <div className="ml-auto max-w-[80%] rounded-xl bg-[#16202a] px-3.5 py-2 text-white">{typed("When ChatGPT rate-limits me, the whole request fails. It should fall through to the next step of my route.", seg(p, 0.04, 0.13))}</div>
            {steps.filter((s) => p >= s.at).map((s, k) => (
              <div key={k} className="vh-pop">
                <div className="flex items-center gap-2 text-[#c9d3d1]">
                  <span className="font-mono text-[10px]" style={{ color: t.accent }}>{s.icon === "run" ? "▶" : s.icon === "edit" ? "✎" : s.icon === "read" ? "◇" : "∴"}</span>
                  <span className={s.icon === "think" ? "text-[#a9b6b2]" : ""}>{s.text}</span>
                  {s.meta && <span className={`font-mono text-[10.5px] ${s.icon === "edit" ? "" : "text-[#7ee2b8]"}`}>{s.icon === "edit" ? <><span className="text-[#7ee2b8]">+6</span> <span className="text-[#ff8a8a]">−1</span></> : s.meta}</span>}
                </div>
                {s.icon === "edit" && (
                  <div className="mt-2 overflow-hidden rounded-md border border-white/[0.07] bg-[#06090d] font-mono text-[11px] leading-[19px]">
                    {DIFF.slice(0, Math.max(1, Math.round(DIFF.length * seg(p, 0.34, 0.5)))).map(([k2, line], n) => (
                      <div key={n} className={k2 === "+" ? "bg-[#7ee2b8]/[0.07] text-[#b9f3d9]" : k2 === "-" ? "bg-[#ff8a8a]/[0.07] text-[#ffb4b4]" : "text-[#7d8a90]"}>
                        <span className="inline-block w-8 select-none pr-2 text-right text-[#3d474d]">{41 + n}</span><span className="inline-block w-4 select-none">{k2 === " " ? "" : k2}</span>{line}
                      </div>
                    ))}
                  </div>
                )}
                {s.icon === "run" && (
                  <div className="mt-2 rounded-md border border-white/[0.07] bg-[#06090d] p-2.5 font-mono text-[10.5px] leading-[18px] text-[#8b989e]">
                    {["routing › falls through on 429", "routing › cools a step down for 60 s", "routing › 5xx tries the next device", "routing › returns tried[] when all fail", "market › cheapest available sharer first"].slice(0, Math.ceil(testF * 5)).map((l) => <div key={l}><span className="text-[#7ee2b8]">✓</span> {l}</div>)}
                    {testF >= 1 && <div className="mt-1 text-[#7ee2b8]">Tests 128 passed (128)</div>}
                  </div>
                )}
              </div>
            ))}
            {moved && (
              <div className="vh-pop rounded-md border px-3 py-2 text-[12px]" style={{ borderColor: t.line, color: t.accent, background: t.soft }}>
                eevee went to sleep. Picked up on bulbasaur with the same folder and history. Pushed fix/route-429.
              </div>
            )}
          </div>
        </div>
      </div>
    </Win>
  );
};

// ------------------------------------------------------------------ share: market terminal
type Candle = { o: number; h: number; l: number; c: number; v: number };
function candles(seed: number, base: number, n = 96): Candle[] {
  const r = rng(seed); const out: Candle[] = []; let px = base;
  for (let i = 0; i < n; i++) {
    const drift = (base - px) * 0.04; const vol = base * 0.018;
    const o = px; const c = Math.max(base * 0.55, o + drift + (r() - 0.5) * vol * 2);
    const h = Math.max(o, c) + r() * vol * 0.9; const l = Math.min(o, c) - r() * vol * 0.9;
    out.push({ o, h, l, c, v: 20 + r() * 80 + Math.abs(c - o) / base * 2400 }); px = c;
  }
  return out;
}
const fmt = (x: number) => `$${x.toFixed(x < 0.1 ? 4 : 3)}`;

export const Market: React.FC<{ live: boolean }> = ({ live }) => {
  const picks = useMemo(() => ["qwen3.5-4b-uncensored", "bonsai-2.5-27b", "lfm3-1.7b", "gpt-oss-20b", "qwen3-coder-30b", "gemma4-12b"].map((id) => LOCAL_MODELS.find((m) => m.id === id)!).filter(Boolean), []);
  const [sel, setSel] = useState(0);
  const [tf, setTf] = useState<"1H" | "1D" | "1W">("1D");
  const m = picks[sel];
  const [data, setData] = useState<Candle[]>(() => candles(11, m.ref[1]));
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => { setData(candles(sel * 31 + (tf === "1H" ? 3 : tf === "1D" ? 11 : 97), m.ref[1])); }, [sel, tf]);
  useEffect(() => {
    if (!live || reduced()) return;
    const t = setInterval(() => setData((d) => {
      const last = d[d.length - 1]; const r = Math.random(); const base = m.ref[1];
      const c = Math.max(base * 0.55, last.c + (base - last.c) * 0.05 + (r - 0.5) * base * 0.02);
      const next = [...d]; next[next.length - 1] = { ...last, c, h: Math.max(last.h, c), l: Math.min(last.l, c), v: last.v + Math.random() * 6 };
      if (Math.random() < 0.18) { next.shift(); next.push({ o: c, h: c, l: c, c, v: 4 }); }
      return next;
    }), 900);
    return () => clearInterval(t);
  }, [live, sel]);

  const W = 720, H = 300, VOL = 54, PR = 64;
  const hi = Math.max(...data.map((d) => d.h)), lo = Math.min(...data.map((d) => d.l)), span = hi - lo || 1;
  const y = (v: number) => 12 + (1 - (v - lo) / span) * (H - VOL - 28);
  const cw = (W - PR) / data.length; const maxV = Math.max(...data.map((d) => d.v));
  const ma = data.map((_, i) => { const s = data.slice(Math.max(0, i - 19), i + 1); return s.reduce((a, b) => a + b.c, 0) / s.length; });
  const last = data[data.length - 1]; const first = data[0];
  const ch = ((last.c - first.o) / first.o) * 100;
  const hv = hover != null ? data[hover] : last;
  // order book around the last price
  const r = rng(Math.round(last.c * 1e6) % 9973);
  const asks = Array.from({ length: 9 }, (_, k) => ({ p: last.c * (1 + 0.004 * (k + 1)), s: Math.round(2 + r() * 40), d: ["m4-max·berlin", "4090·lyon", "m2-ultra·oslo", "3090·brno", "7900xtx·porto", "m3-pro·riga", "a6000·gdansk", "m4-pro·graz", "4080·turin"][k] })).reverse();
  const bids = Array.from({ length: 9 }, (_, k) => ({ p: last.c * (1 - 0.004 * (k + 1)), s: Math.round(2 + r() * 40) }));
  const maxS = Math.max(...asks.map((a) => a.s), ...bids.map((b) => b.s));
  return (
    <div className="vh-win min-w-0">
      <div className="bar"><i /><i /><i /><b>verxl.com/share — market</b><span className="ml-auto font-mono text-[9.5px] uppercase tracking-[0.14em] text-[#65737b]">Simulation · illustrative prices</span></div>
      {/* ticker tape */}
      <div className="overflow-hidden border-b border-white/[0.06] bg-[#070a0e] py-1.5">
        <div className="vh-tape">
          {[0, 1].map((rep) => (
            <div key={rep} className="flex">
              {LOCAL_MODELS.map((lm, k) => { const rr = rng(k * 13 + 5); const chg = (rr() - 0.45) * 9; return (
                <span key={lm.id + rep} className="mx-4 whitespace-nowrap font-mono text-[10.5px]"><span className="text-[#c9d3d1]">{lm.id}</span> <span className="text-white">{fmt(lm.ref[1] * (1 + chg / 100))}</span> <span className={chg >= 0 ? "vh-up" : "vh-down"}>{chg >= 0 ? "▲" : "▼"}{Math.abs(chg).toFixed(2)}%</span></span>
              ); })}
            </div>
          ))}
        </div>
      </div>
      <div className="grid lg:grid-cols-[1fr_210px]">
        <div className="min-w-0 border-r border-white/[0.06] p-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex flex-wrap gap-1">
              {picks.map((pm, k) => <button key={pm.id} type="button" onClick={() => setSel(k)} className={`px-2 py-0.5 font-mono text-[10.5px] ${k === sel ? "bg-[#b8f6dd] text-[#07110d]" : "text-[#8b989e] hover:text-white"}`}>{pm.id}</button>)}
            </div>
            <div className="ml-auto flex gap-1">{(["1H", "1D", "1W"] as const).map((x) => <button key={x} type="button" onClick={() => setTf(x)} className={`px-1.5 font-mono text-[10px] ${tf === x ? "text-white underline underline-offset-4" : "text-[#65737b]"}`}>{x}</button>)}</div>
          </div>
          <div className="mt-2 flex flex-wrap items-baseline gap-x-4 font-mono text-[11px]">
            <span className="text-[18px] text-white">{fmt(last.c)}</span>
            <span className={ch >= 0 ? "vh-up" : "vh-down"}>{ch >= 0 ? "+" : ""}{ch.toFixed(2)}%</span>
            <span className="text-[#65737b]">O <span className="text-[#c9d3d1]">{fmt(hv.o)}</span> H <span className="text-[#c9d3d1]">{fmt(hv.h)}</span> L <span className="text-[#c9d3d1]">{fmt(hv.l)}</span> C <span className="text-[#c9d3d1]">{fmt(hv.c)}</span> Vol <span className="text-[#c9d3d1]">{(hv.v / 10).toFixed(1)}M tok</span></span>
            <span className="text-[#65737b]">per 1M output tokens</span>
          </div>
          <svg viewBox={`0 0 ${W} ${H}`} className="mt-1 w-full select-none" onMouseLeave={() => setHover(null)}
            onMouseMove={(e) => { const b = (e.currentTarget as SVGSVGElement).getBoundingClientRect(); const x = ((e.clientX - b.left) / b.width) * W; setHover(Math.max(0, Math.min(data.length - 1, Math.floor(x / cw)))); }}>
            {[0, 0.25, 0.5, 0.75, 1].map((f) => { const v = lo + span * f; return <g key={f}><line x1={0} x2={W - PR} y1={y(v)} y2={y(v)} stroke="rgba(255,255,255,0.05)" /><text x={W - PR + 6} y={y(v) + 3} fontSize="9" fill="#65737b" fontFamily="monospace">{fmt(v)}</text></g>; })}
            {data.map((d, i) => { const x = i * cw + cw / 2; const up = d.c >= d.o; const col = up ? "#7ee2b8" : "#ff8a8a"; return (
              <g key={i}>
                <rect x={x - cw * 0.35} width={cw * 0.7} y={H - (d.v / maxV) * VOL} height={(d.v / maxV) * VOL} fill={up ? "rgba(126,226,184,0.22)" : "rgba(255,138,138,0.22)"} />
                <line x1={x} x2={x} y1={y(d.h)} y2={y(d.l)} stroke={col} strokeWidth="1" />
                <rect x={x - cw * 0.32} width={cw * 0.64} y={y(Math.max(d.o, d.c))} height={Math.max(1, Math.abs(y(d.o) - y(d.c)))} fill={up ? col : col} opacity={up ? 0.9 : 0.85} />
              </g>
            ); })}
            <path d={ma.map((v, i) => `${i ? "L" : "M"}${i * cw + cw / 2},${y(v)}`).join(" ")} fill="none" stroke="#e8d38a" strokeWidth="1.2" opacity="0.8" />
            <line x1={0} x2={W - PR} y1={y(last.c)} y2={y(last.c)} stroke="#b8f6dd" strokeDasharray="2 3" opacity="0.6" />
            <rect x={W - PR + 2} y={y(last.c) - 8} width={PR - 4} height={16} fill="#b8f6dd" /><text x={W - PR + 6} y={y(last.c) + 3.5} fontSize="9.5" fill="#07110d" fontFamily="monospace">{fmt(last.c)}</text>
            {hover != null && <><line x1={hover * cw + cw / 2} x2={hover * cw + cw / 2} y1={0} y2={H} stroke="rgba(255,255,255,0.3)" strokeDasharray="2 3" /></>}
          </svg>
          <div className="mt-1 flex gap-4 font-mono text-[9.5px] text-[#65737b]"><span><span className="text-[#e8d38a]">━</span> MA 20</span><span>{data.length} candles · {tf === "1H" ? "1 min" : tf === "1D" ? "15 min" : "2 h"}</span><span>{m.name} · {m.maker}</span></div>
        </div>
        {/* order book */}
        <div className="p-2 max-lg:border-t max-lg:border-white/[0.06]">
          <div className="grid grid-cols-3 px-2 pb-1 font-mono text-[9px] uppercase tracking-[0.12em] text-[#65737b]"><span>Price</span><span className="text-right">M tok/h</span><span className="text-right">Sharer</span></div>
          {asks.map((a, k) => <div key={"a" + k} className="vh-book-row"><i style={{ width: `${(a.s / maxS) * 100}%`, background: "rgba(255,138,138,0.09)" }} /><span className="vh-down relative">{a.p.toFixed(4)}</span><span className="relative text-right text-[#c9d3d1]">{a.s}</span><span className="relative truncate text-right text-[#65737b]">{a.d.split("·")[0]}</span></div>)}
          <div key={last.c.toFixed(5)} className="vh-flash my-1 flex items-baseline justify-between border-y border-white/[0.06] px-2 py-1 font-mono"><span className="text-[14px] text-white">{last.c.toFixed(4)}</span><span className="text-[9.5px] text-[#65737b]">spread {(last.c * 0.008).toFixed(4)}</span></div>
          {bids.map((b, k) => <div key={"b" + k} className="vh-book-row"><i style={{ width: `${(b.s / maxS) * 100}%`, background: "rgba(126,226,184,0.09)" }} /><span className="vh-up relative">{b.p.toFixed(4)}</span><span className="relative text-right text-[#c9d3d1]">{b.s}</span><span className="relative text-right text-[#65737b]">bid</span></div>)}
        </div>
      </div>
    </div>
  );
};

const ShareApp: React.FC<{ p: number }> = ({ p }) => {
  const dl = seg(p, 0.1, 0.42); const on = p > 0.44; const earn = seg(p, 0.46, 1);
  const [ref, live] = useInView<HTMLDivElement>();
  return (
    <div ref={ref} className="min-w-0 space-y-3">
      <div className="grid gap-3 sm:grid-cols-[1.1fr_1fr]">
        <div className="vh-win p-4">
          <div className="font-mono text-[9px] uppercase tracking-[0.16em] text-[#65737b]">This computer</div>
          <div className="mt-1 text-[15px] text-white">NVIDIA RTX 4070 · 12 GB</div>
          <div className="text-[11.5px] text-[#b8f6dd]">Good for sharing: about 11 GB free for models.</div>
          <div className="mt-3 space-y-2">
            {[["Bonsai 2.5 27B", 8.3, 1], ["Qwen 3.5 4B Uncensored", 2.71, 0.6]].map(([n, size, k]) => { const f = Math.min(1, dl * 1.25 * (k as number)); return (
              <div key={n as string}>
                <div className="flex justify-between font-mono text-[10px] text-[#8b989e]"><span className="text-[#c9d3d1]">{n as string}</span><span>{f >= 1 ? "ready · 32k context" : `${((size as number) * f).toFixed(1)} / ${size} GB`}</span></div>
                <div className="mt-1 h-1 bg-white/10"><div className="h-full bg-[#b8f6dd]" style={{ width: `${f * 100}%` }} /></div>
              </div>
            ); })}
          </div>
        </div>
        <div className="vh-win p-4">
          <div className="flex items-center justify-between">
            <div><div className="text-[13.5px] text-white">Share this computer</div><div className="text-[11px] text-[#8b989e]">{on ? "Live · only while you're away" : "Off"}</div></div>
            <span className={`relative h-5 w-9 rounded-full transition ${on ? "bg-[#b8f6dd]" : "bg-white/15"}`}><span className={`absolute top-[3px] h-[14px] w-[14px] rounded-full bg-[#070a0f] transition-all ${on ? "left-[19px]" : "left-[3px]"}`} /></span>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-px bg-white/10">
            <div className="bg-[#090d12] p-2.5"><div className="font-mono text-[9px] uppercase tracking-[0.12em] text-[#65737b]">Earned tonight</div><div className="mt-0.5 font-mono text-[17px] text-white">${(earn * 3.8417).toFixed(4)}</div></div>
            <div className="bg-[#090d12] p-2.5"><div className="font-mono text-[9px] uppercase tracking-[0.12em] text-[#65737b]">Tokens served</div><div className="mt-0.5 font-mono text-[17px] text-white">{Math.round(earn * 12_840_000).toLocaleString("en")}</div></div>
          </div>
          <div className="mt-2 font-mono text-[9.5px] text-[#65737b]">priced just under the market</div>
        </div>
      </div>
      <Market live={live} />
    </div>
  );
};

// ------------------------------------------------------------------ api
const SNIPS: Record<string, string> = {
  curl: `curl https://verxl.com/v1/chat/completions \\
  -H "Authorization: Bearer $VERXL_KEY" \\
  -d '{
    "model": "my-route",
    "messages": [{"role":"user","content":"Summarise this PR"}],
    "stream": true
  }'`,
  python: `from openai import OpenAI

client = OpenAI(base_url="https://verxl.com/v1", api_key=VERXL_KEY)
stream = client.chat.completions.create(
    model="my-route",
    messages=[{"role": "user", "content": "Summarise this PR"}],
    stream=True,
)`,
  node: `import OpenAI from "openai";

const client = new OpenAI({ baseURL: "https://verxl.com/v1", apiKey: VERXL_KEY });
const stream = await client.chat.completions.create({
  model: "my-route",
  messages: [{ role: "user", content: "Summarise this PR" }],
  stream: true,
});`,
};
export const ApiApp: React.FC<{ p: number }> = ({ p }) => {
  const [lang, setLang] = useState<keyof typeof SNIPS>("curl");
  const s1 = seg(p, 0.15, 0.35), s2 = seg(p, 0.35, 0.5), s3 = seg(p, 0.5, 0.85);
  const rows = [
    { n: 1, name: "ChatGPT · your Plus plan", via: "eevee", ms: 212, status: s1 >= 1 ? "429 rate limited" : "…", ok: false, f: s1 },
    { n: 2, name: "local/qwen3.5-9b", via: "shared · 4070·lyon", ms: 380, status: s2 >= 1 ? "200 · first token" : "…", ok: true, f: s2 },
  ];
  const out = "This PR makes each route try its next step when a provider rate-limits (429) or fails (5xx), cools the failing step down for 60 s, and reports every step it tried.";
  // uptime squares, OpenRouter style, but for your own route
  const sq = useMemo(() => { const r = rng(3); return Array.from({ length: 3 }, () => Array.from({ length: 40 }, () => r())); }, []);
  return (
    <div className="space-y-3">
      <div className="vh-win">
        <div className="bar"><i /><i /><i /><b>request</b>
          <div className="ml-auto flex gap-1">{(Object.keys(SNIPS) as (keyof typeof SNIPS)[]).map((k) => <button key={k} type="button" onClick={() => setLang(k)} className={`px-2 py-0.5 font-mono text-[10px] ${lang === k ? "bg-white/10 text-white" : "text-[#65737b] hover:text-white"}`}>{k}</button>)}</div>
        </div>
        <pre className="overflow-x-auto p-4 font-mono text-[11.5px] leading-[19px] text-[#c9d3d1]">{SNIPS[lang]}</pre>
      </div>
      <div className="vh-win p-4">
        <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.14em] text-[#65737b]"><span>Route “my-route” · this request</span><span>{s3 > 0 ? `${380 + Math.round(s3 * 1490)} ms` : ""}</span></div>
        <div className="mt-3 space-y-2.5">
          {rows.map((r) => (
            <div key={r.n} className="grid grid-cols-[18px_1fr_auto] items-center gap-3">
              <span className="font-mono text-[10px] text-[#65737b]">{r.n}</span>
              <div>
                <div className="flex items-center gap-2 text-[12.5px] text-white">{r.name}<span className="font-mono text-[10px] text-[#65737b]">via {r.via}</span></div>
                <div className="mt-1 h-2 bg-white/5"><div className="vh-bar h-2" style={{ width: `${(r.ms / 600) * 100}%`, transform: `scaleX(${r.f})`, background: r.ok ? "#7ee2b8" : "#ff8a8a" }} /></div>
              </div>
              <span className={`flex items-center gap-1 font-mono text-[10.5px] ${r.f < 1 ? "text-[#65737b]" : r.ok ? "vh-up" : "vh-down"}`}>{r.f >= 1 && (r.ok ? <Check className="h-3 w-3" /> : <XIcon className="h-3 w-3" />)}{r.status}</span>
            </div>
          ))}
        </div>
        <div className="mt-3 min-h-[60px] rounded-md border border-white/[0.07] bg-[#06090d] p-3 text-[12.5px] leading-6 text-[#dfe7e4]">{s3 > 0 ? <span className={s3 < 1 ? "vh-caret" : ""}>{typed(out, s3)}</span> : <span className="text-[#3d474d]">waiting for the first token…</span>}</div>
        {s3 >= 1 && <div className="vh-pop mt-2 font-mono text-[10px] text-[#65737b]">X-Verxl-Served-By: local/qwen3.5-9b · 4070·lyon   X-Verxl-Tried: chatgpt(429)</div>}
      </div>
      <div className="vh-win p-4">
        <div className="font-mono text-[10px] uppercase tracking-[0.14em] text-[#65737b]">Last 40 minutes · each square one minute</div>
        {["ChatGPT · your plan", "local/qwen3.5-9b", "my-route (what your app saw)"].map((n, k) => (
          <div key={n} className="mt-2">
            <div className="text-[11.5px] text-[#c9d3d1]">{n}</div>
            <div className="mt-1 grid grid-cols-[repeat(40,minmax(0,1fr))] gap-[2px]">
              {sq[k].map((v, j) => { const bad = k === 0 ? v < 0.22 : k === 1 ? v < 0.05 : false; return <span key={j} className="h-3 rounded-[1px]" style={{ background: bad ? "#ff8a8a" : k === 2 ? "#b8f6dd" : "#3f8f6e", opacity: k === 2 ? 0.9 : 0.75 }} />; })}
            </div>
          </div>
        ))}
        <div className="mt-2 font-mono text-[10px] text-[#65737b]">Your app saw 40 of 40 minutes answered. Simulation.</div>
      </div>
    </div>
  );
};

// ------------------------------------------------------------------ numbers, tiles, close
const Numbers: React.FC = () => {
  const [ref, on] = useInView<HTMLDivElement>();
  const [n, setN] = useState(0);
  useEffect(() => { if (!on) return; let raf = 0; const t0 = performance.now(); const f = (t: number) => { const k = Math.min(1, (t - t0) / 1400); setN(1 - Math.pow(1 - k, 3)); if (k < 1) raf = requestAnimationFrame(f); }; raf = requestAnimationFrame(f); return () => cancelAnimationFrame(raf); }, [on]);
  const items = [
    ["1", "key for your ChatGPT plan, your API keys, your computers and shared models"],
    [`${(0.5 * n).toFixed(1)}%`, "on top of what the model costs. That is the whole fee."],
    [String(Math.round(LOCAL_MODELS.length * n)), "open models you can run on your own computer and share with everyone"],
    ["0", "readable bytes of your chats on our servers"],
  ];
  return (
    <section ref={ref} className="mx-auto max-w-[1400px] px-5 py-28 sm:px-8">
      <div className="grid gap-px overflow-hidden border border-white/10 bg-white/10 sm:grid-cols-2 lg:grid-cols-4">
        {items.map(([v, l]) => (
          <div key={l} className="bg-[#05070b] p-7"><div className="text-[clamp(2.6rem,5vw,4.4rem)] font-semibold leading-none tracking-[-0.05em] text-white">{v}</div><div className="mt-3 max-w-[220px] text-[14px] leading-6 text-[#8b989e]">{l}</div></div>
        ))}
      </div>
    </section>
  );
};

const Tiles: React.FC<{ onNavigate: Nav }> = ({ onNavigate }) => {
  const tiles = [
    { d: DOORS[0], h: "Chat", s: "Every model. Nothing readable on our side.", g: "radial-gradient(600px 300px at 30% 0%, rgba(184,246,221,.16), transparent 70%)" },
    { d: DOORS[1], h: "Code", s: "Your folder. Your machine. Any screen.", g: "radial-gradient(600px 300px at 70% 0%, rgba(154,184,217,.18), transparent 70%)" },
    { d: D("share"), h: "Share", s: "Your computer, serving the world while you are away.", g: "radial-gradient(600px 300px at 30% 0%, rgba(232,211,138,.16), transparent 70%)" },
    { d: D("api"), h: "API", s: "One key. It falls back so you don't.", g: "radial-gradient(600px 300px at 70% 0%, rgba(255,138,138,.12), transparent 70%)" },
    { d: D("route"), h: "Route", s: "Your ChatGPT plan and your keys, behind one key that never goes down.", g: "radial-gradient(900px 300px at 50% 0%, rgba(201,184,246,.14), transparent 70%)", wide: true },
  ];
  return (
    <section className="mx-auto grid max-w-[1400px] gap-3 px-5 pb-28 sm:px-8 md:grid-cols-2">
      {tiles.map(({ d, h, s, g, wide }: any, k) => (
        <div key={h} className={`${wide ? "md:col-span-2" : ""} vh-rv group relative overflow-hidden rounded-[18px] border border-white/10 bg-[#080b10] px-8 pb-10 pt-12 text-center transition-colors hover:border-white/25`} style={{ backgroundImage: g, transitionDelay: `${k * 60}ms` }}>
          <d.icon className="mx-auto h-7 w-7 text-white/80 transition-transform duration-500 group-hover:-translate-y-1 group-hover:scale-110" strokeWidth={1.3} />
          <h3 className="mt-5 text-[clamp(2.2rem,4vw,3.4rem)] font-semibold tracking-[-0.045em] text-white">{h}</h3>
          <p className="mt-2 text-[17px] text-[#a9b6b2]">{s}</p>
          <div className="mt-7 flex justify-center gap-3">
            <button type="button" onClick={() => go(onNavigate, d)} className="vh-cta rounded-full">{d.id === "share" ? "Start sharing" : d.id === "api" ? "Get a key" : d.id === "code" ? "Download" : d.id === "route" ? "Build a route" : "Open Chat"}</button>
            {d.id === "route" ? <a href="/byok#how" className="vh-ghost rounded-full">How it works</a> : <button type="button" onClick={() => document.getElementById(d.id)?.scrollIntoView({ behavior: "smooth" })} className="vh-ghost rounded-full">See it work</button>}
          </div>
        </div>
      ))}
    </section>
  );
};

// ------------------------------------------------------------------ page
export const Home: React.FC<{ onNavigate: Nav }> = ({ onNavigate }) => {
  useReveal();
  const cta = (d: Door, label: string) => <button type="button" onClick={() => go(onNavigate, d)} className="vh-cta">{label}<ArrowRight className="h-4 w-4" /></button>;
  return (
    <div className="vh">
      <Spotlight />
      <Hero onNavigate={onNavigate} />

      <Scene id="chat" kicker="01 · Chat" title={<>Ask anything.<br /><em>Tell no one.</em></>}
        copy="Every message is encrypted on your device before it leaves. Pick a model or let your route pick, from your own ChatGPT plan to an uncensored model on someone's graphics card. The server keeps only ciphertext."
        ctas={<>{cta(DOORS[0], "Open Chat")}<a href="/products#downloads" className="vh-ghost">Get the app</a></>}>
        {(p) => <ChatApp p={p} />}
      </Scene>

      <Scene id="code" flip kicker="02 · Code" title={<>It reads, edits, tests.<br /><em>On your machine.</em></>}
        copy="Code is an agent that works in a folder on your own computer, never on ours. Start it on your laptop, finish it on your desktop, steer it from your phone. Every machine gets its own colour, so you always know where the work happened."
        ctas={<>{cta(DOORS[1], "Download Verxl")}<button type="button" onClick={() => onNavigate("chat")} className="vh-ghost">Try it in the browser</button></>}>
        {(p) => <CodeApp p={p} />}
      </Scene>

      <Scene id="share" kicker="03 · Share" title={<>Your graphics card<br /><em>has a night job.</em></>}
        copy="Download a model, flip one switch, go to bed. Verxl serves it to people who need it, only while you're away, and pays you per token. Price it 5% under the market and win the traffic, or set your own."
        ctas={<>{cta(D("share"), "Start sharing")}<a href="/share#market" className="vh-ghost">See the market</a></>}>
        {(p) => <ShareApp p={p} />}
      </Scene>

      <Scene id="api" flip kicker="04 · API" title={<>One key.<br /><em>Never a dead end.</em></>}
        copy="Point any OpenAI SDK at Verxl. Arrange your ChatGPT plan, your API keys, your own computers and shared models into a route. When one is rate-limited or down, the next answers, and your app never notices."
        ctas={<>{cta(D("api"), "Get a key")}<a href="/docs" className="vh-ghost">Read the docs</a></>}>
        {(p) => <ApiApp p={p} />}
      </Scene>

      <Numbers />
      <div className="mx-auto max-w-[1400px] px-5 pb-10 text-center sm:px-8">
        <h2 className="vh-rv vh-h2 text-white">Pick a door.</h2>
      </div>
      <Tiles onNavigate={onNavigate} />
      <div className="pb-20 text-center"><a href="/oldhome" className="font-mono text-[11px] text-[#3d474d] hover:text-[#8b989e]">The protocol, in depth <Play className="inline h-2.5 w-2.5" /></a></div>
    </div>
  );
};
