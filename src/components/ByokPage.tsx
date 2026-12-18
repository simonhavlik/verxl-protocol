// /byok: Routes. Bring your own subscriptions and keys, put them in order, call them with one Verxl key.
import React, { useEffect, useState } from "react";
import { GitBranch, KeyRound, Laptop, Activity, ShieldCheck, Shuffle, Users, ArrowRight } from "lucide-react";

const CONNECT = [
  ["ChatGPT", "sign in with your plan"], ["OpenRouter", "API key"], ["DeepSeek", "API key"],
  ["Groq", "API key"], ["Mistral", "API key"], ["Gemini", "API key"], ["xAI Grok", "API key"], ["Moonshot Kimi", "API key"],
  ["Xiaomi MiMo plan", "plan key"], ["Qwen plan", "plan key"], ["Kilo", "API key"], ["Any OpenAI-compatible URL", "your server, your key"],
  ["Shared models", "people's computers, per token"], ["Verxl's own models", "per token"],
];

type S = { name: string; tag: string };
const ROUTE: S[] = [
  { name: "ChatGPT · your plan", tag: "signed in once, on your Mac" },
  { name: "DeepSeek V4 Flash", tag: "your DeepSeek key" },
  { name: "LFM3 1.7B · shared", tag: "cheapest person sharing it" },
];
// one scripted story per loop: the plan is busy, DeepSeek answers; next time the plan answers; then everything fails over to a shared model
const STORIES = [
  { states: ["skip", "ok", "wait"], note: ["busy · next", "answered · 0.8 s", "standby"], served: "deepseek:deepseek-v4-flash", via: "MacBook" },
  { states: ["ok", "wait", "wait"], note: ["answered · 1.1 s", "standby", "standby"], served: "chatgpt:gpt-6-luna", via: "MacBook" },
  { states: ["skip", "skip", "ok"], note: ["limit reached", "429 · next", "answered · 0.6 s"], served: "local/lfm3", via: "bulbasaur" },
];

const RouteDemo: React.FC = () => {
  const [k, setK] = useState(0);
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) { setStep(3); return; }
    let s = 0; const t = setInterval(() => { s++; if (s > 5) { s = 0; setK((x) => (x + 1) % STORIES.length); } setStep(s); }, 700);
    return () => clearInterval(t);
  }, []);
  const st = STORIES[k];
  const shown = (i: number) => {
    const last = st.states.indexOf("ok");
    return i <= Math.min(step - 1, last) ? st.states[i] : "idle";
  };
  return (
    <div className="relative overflow-hidden rounded-[10px] border border-white/10 bg-[#070a0f] shadow-[0_40px_100px_-30px_rgba(0,0,0,.9)]">
      <div className="flex items-center justify-between border-b border-white/[0.07] px-4 py-2.5 font-mono text-[10.5px] text-[#65737b]">
        <span>POST /v1/chat/completions</span><span className="text-[#b8f6dd]">"model": "fast"</span>
      </div>
      <div className="space-y-2 p-4">
        {ROUTE.map((r, i) => {
          const s = shown(i);
          return (
            <div key={r.name} className={`flex items-center gap-3 rounded-[6px] border px-3 py-2.5 transition-all duration-500 ${s === "ok" ? "border-[#b8f6dd]/50 bg-[#b8f6dd]/[0.06]" : s === "skip" ? "border-[#e39a9a]/25 bg-[#e39a9a]/[0.03]" : "border-white/[0.08]"}`}>
              <span className="font-mono text-[11px] text-[#4c585e]">{i + 1}</span>
              <span className={`h-2 w-2 rounded-full transition-colors ${s === "ok" ? "bg-[#b8f6dd] shadow-[0_0_12px_#b8f6dd]" : s === "skip" ? "bg-[#e39a9a]" : "bg-white/15"}`} />
              <span className="min-w-0 flex-1"><span className="block truncate text-[13.5px] text-white">{r.name}</span><span className="block truncate font-mono text-[10px] text-[#65737b]">{r.tag}</span></span>
              <span className={`font-mono text-[10.5px] transition-opacity ${s === "idle" ? "opacity-0" : "opacity-100"} ${s === "ok" ? "text-[#b8f6dd]" : "text-[#8b989e]"}`}>{st.note[i]}</span>
            </div>
          );
        })}
      </div>
      <div className="grid grid-cols-2 border-t border-white/[0.07] font-mono text-[10.5px]">
        <div className="border-r border-white/[0.07] px-4 py-2.5 text-[#8b989e]">served by <span className="text-white">{step >= 3 ? st.served : "…"}</span></div>
        <div className="px-4 py-2.5 text-[#8b989e]">left from <span className="text-white">{step >= 3 ? st.via : "…"}</span></div>
      </div>
    </div>
  );
};

const FEATURES = [
  { icon: Shuffle, t: "Answers keep coming", d: "If a model is down, rate-limited or busy, the next step answers before your app notices. Per step you choose: skip when busy, or wait in line." },
  { icon: Laptop, t: "Calls leave from your machines", d: "Sign-ins like ChatGPT work best from your own connection. Run the Verxl app or the headless node and your routes go out through your Mac, PC or server. Sticky to one, or in order." },
  { icon: Users, t: "Shared models as a step", d: "Put a model someone shares from home into any route. The cheapest person sharing it answers. Good as a last step that never runs out." },
  { icon: KeyRound, t: "Keys stay in one place", d: "Your apps hold one Verxl key you can revoke. Provider keys and sign-ins are encrypted here and never handed to your apps." },
  { icon: Activity, t: "You see what happens", d: "Per model and per app: calls, success rate, 429s, median and p90 time to first token, queue waits." },
  { icon: ShieldCheck, t: "Nothing on top for your own keys", d: "Routing your own keys and plans costs nothing. Only Verxl's own and shared models are billed per token." },
];

export const ByokPage: React.FC<{ onNavigate: (tab: string) => void }> = ({ onNavigate }) => (
  <div className="w-full">
    <section className="mx-auto grid max-w-7xl items-center gap-12 px-4 pb-16 pt-14 sm:px-6 lg:grid-cols-[1.05fr_1fr] lg:px-8">
      <div className="space-y-6">
        <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.18em] text-[#65737b]"><GitBranch className="h-3.5 w-3.5 text-[#c9b8f6]" />Verxl Routes · bring your own</div>
        <h1 className="text-[44px] font-medium leading-[0.93] tracking-[-0.05em] text-white sm:text-[64px]">
          Your subscriptions.<br /><span className="text-[#8fa39b]">One key. Never down.</span>
        </h1>
        <p className="max-w-[52ch] text-[16px] leading-relaxed text-[#8b989e]">
          Sign in with your ChatGPT plan, add the API keys you already pay for, and put them in order. Your apps call one name. Verxl picks the step that answers, sends it from your own computer, and shows you every hop.
        </p>
        <div className="flex flex-wrap gap-3">
          <button type="button" onClick={() => onNavigate("routes")} className="flex items-center gap-2 bg-[#b8f6dd] px-5 py-3 text-[14px] font-medium text-[#070a0f] hover:bg-white">Build your first route<ArrowRight className="h-4 w-4" /></button>
          <a href="#how" className="border border-white/15 px-5 py-3 text-[14px] text-white hover:border-white/40">How it works</a>
        </div>
        <p className="font-mono text-[11px] text-[#65737b]">OpenAI-compatible · works with any SDK, pi, Hermes, omp and your own code</p>
      </div>
      <RouteDemo />
    </section>

    <section id="how" className="border-t border-white/10">
      <div className="mx-auto max-w-7xl space-y-8 px-4 py-14 sm:px-6 lg:px-8">
        <h2 className="text-[30px] font-medium tracking-[-0.04em] text-white sm:text-[38px]">Three steps.</h2>
        <ol className="grid gap-4 md:grid-cols-3">
          {[
            ["Connect your models", "Sign in with ChatGPT, paste the keys you have, or add any OpenAI-compatible server. Everything is encrypted at rest."],
            ["Build a route", "Name it, drag models into order, and choose per step whether a busy model is skipped or waited for. Pick which of your computers carries it."],
            ["Point your apps at it", "Create one Verxl key, set base URL https://verxl.com/v1 and use the route's name as the model. It also appears in Chat and Code."],
          ].map(([t, d], i) => (
            <li key={t} className="space-y-2 rounded-[6px] border border-white/10 p-5 transition hover:border-white/25">
              <div className="font-mono text-[12px] text-[#b8f6dd]">0{i + 1}</div>
              <div className="text-[16px] text-white">{t}</div>
              <p className="text-[13.5px] leading-relaxed text-[#8b989e]">{d}</p>
            </li>
          ))}
        </ol>
        <pre className="overflow-x-auto rounded-[6px] border border-white/10 bg-[#070a0f] p-4 font-mono text-[12px] text-[#c9d3d1]">{`from openai import OpenAI
client = OpenAI(base_url="https://verxl.com/v1", api_key="YOUR_VERXL_KEY")
client.chat.completions.create(model="fast", messages=[{"role": "user", "content": "Hello"}])
# response header  X-Verxl-Served-By: deepseek:deepseek-v4-flash`}</pre>
      </div>
    </section>

    <section className="border-t border-white/10">
      <div className="mx-auto grid max-w-7xl gap-4 px-4 py-14 sm:px-6 md:grid-cols-2 lg:grid-cols-3 lg:px-8">
        {FEATURES.map((f) => (
          <div key={f.t} className="group rounded-[8px] border border-white/10 bg-[#0a0f14] p-5 transition hover:-translate-y-0.5 hover:border-white/25">
            <f.icon className="h-5 w-5 text-[#b8f6dd] transition group-hover:scale-110" strokeWidth={1.5} />
            <div className="mt-3 text-[15.5px] text-white">{f.t}</div>
            <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#8b989e]">{f.d}</p>
          </div>
        ))}
      </div>
    </section>

    <section className="border-t border-white/10">
      <div className="mx-auto max-w-7xl space-y-4 px-4 py-14 sm:px-6 lg:px-8">
        <h2 className="text-[30px] font-medium tracking-[-0.04em] text-white">What you can put in a route</h2>
        <ul className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-5">
          {CONNECT.map(([n, how]) => (
            <li key={n} className="rounded-[4px] border border-white/10 px-3 py-2.5 transition hover:border-[#b8f6dd]/30">
              <div className="text-[13px] text-white">{n}</div>
              <div className="font-mono text-[10px] text-[#65737b]">{how}</div>
            </li>
          ))}
        </ul>
        <p className="text-[12px] text-[#65737b]">Subscriptions are for your own use; each provider's terms apply.</p>
      </div>
    </section>

    <section className="border-t border-white/10">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-6 px-4 py-14 sm:px-6 lg:px-8">
        <div>
          <h2 className="text-[28px] font-medium tracking-[-0.04em] text-white">Set up your first route in two minutes.</h2>
          <p className="text-[14px] text-[#8b989e]">No card, no deposit for your own keys.</p>
        </div>
        <div className="flex gap-3">
          <button type="button" onClick={() => onNavigate("routes")} className="bg-[#b8f6dd] px-5 py-3 text-[14px] font-medium text-[#070a0f] hover:bg-white">Build a route</button>
          <a href="/products#downloads" className="border border-white/15 px-5 py-3 text-[14px] text-white hover:border-white/40">Get the app</a>
        </div>
      </div>
    </section>
  </div>
);
