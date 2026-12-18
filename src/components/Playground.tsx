// verxl.com/playground — try any model on Verxl, see the exact request as code, then take that code home.
// Signed out: the free demo model only (rate-limited per IP). Signed in: everything in the catalogue.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { marked } from "marked";
import { ArrowUp, Square, Copy, Check, ChevronDown, ChevronRight, Lock, KeyRound, SlidersHorizontal, MessageSquare, Code2, RotateCcw } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { ModelBrowser, useCatalog, type CatalogModel } from "./ModelBrowser";

marked.setOptions({ gfm: true, breaks: true });
const md = (s: string) => { try { return marked.parse(s.replace(/\*\*([^\s*][^*]*?)\*\*([a-zA-Z0-9])/g, "**$1** $2")) as string; } catch { return s; } };

const EXAMPLES = [
  { t: "Explain", p: "Explain how a mortgage offset account works, with a worked example in euros." },
  { t: "Write code", p: "Write a TypeScript function that retries a fetch with exponential backoff and jitter. Keep it short." },
  { t: "Plan", p: "Plan a three-day trip to Kyoto in March for someone who hates crowds." },
  { t: "Compare", p: "Compare SQLite and Postgres for a small SaaS with 2,000 users. Give a recommendation." },
];
type Think = "none" | "low" | "medium" | "high";
type Run = { prompt: string; model: string; reasoning: string; text: string; state: "running" | "done" | "error" | "notice"; ttft?: number; thinkMs?: number; ms?: number; tokens?: number; promptTokens?: number; startedAt: number };

export const Playground: React.FC<{ onNavigate?: (tab: string) => void }> = () => {
  const { user, token, customApiKey } = useAuth();
  const signedIn = Boolean(user && token);
  const { models } = useCatalog(token);
  const [demo, setDemo] = useState("bonsai-2.5-27b");
  const [model, setModel] = useState("bonsai-2.5-27b");
  const [picker, setPicker] = useState(false);
  const [system, setSystem] = useState("Answer directly and concisely.");
  const [prompt, setPrompt] = useState("");
  const [temp, setTemp] = useState(0.7);
  const [maxTok, setMaxTok] = useState(2048);
  const [think, setThink] = useState<Think>("medium");
  const [view, setView] = useState<"response" | "code">("response");
  const [lang, setLang] = useState<"curl" | "python" | "node">("python");
  const [run, setRun] = useState<Run | null>(null);
  const [showThink, setShowThink] = useState(false);
  const [copied, setCopied] = useState("");
  const [panel, setPanel] = useState(true);
  const abort = useRef<AbortController | null>(null);
  const out = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { fetch("/api/demo").then((r) => r.json()).then((j: any) => { if (j?.model) { setDemo(j.model); setModel((m) => (m === "bonsai-2.5-27b" ? j.model : m)); } }).catch(() => {}); }, []);
  useEffect(() => { if (window.innerWidth < 1024) setPanel(false); }, []);
  useEffect(() => { const el = out.current; if (el && run?.state === "running") el.scrollTop = el.scrollHeight; }, [run?.text, run?.reasoning]);

  const info: CatalogModel | undefined = useMemo(() => models?.find((m) => m.id === model), [models, model]);
  const locked = !signedIn && model !== demo;
  const name = info?.name || model;
  const cost = run && info && run.state === "done" && info.price_in != null && info.price_out != null ? ((run.promptTokens || 0) * info.price_in + (run.tokens || 0) * info.price_out) / 1e6 : null;

  const send = async (text?: string) => {
    const p = (text ?? prompt).trim();
    if (!p || run?.state === "running" || locked) return;
    setView("response"); setShowThink(false); setPrompt("");
    const started = performance.now();
    const r: Run = { prompt: p, model, reasoning: "", text: "", state: "running", startedAt: Date.now() };
    setRun(r);
    const ctrl = new AbortController(); abort.current = ctrl;
    const auth = token ? `Bearer ${token}` : customApiKey ? `Bearer ${customApiKey}` : "Bearer vrxl_testnet_demo_key";
    let reasoning = "", answer = "", n = 0, ttft = 0, thinkMs = 0, usage: any = null;
    const patch = (x: Partial<Run>) => setRun((o) => (o ? { ...o, ...x } : o));
    try {
      const res = await fetch("/v1/chat/completions", {
        method: "POST", signal: ctrl.signal, headers: { "Content-Type": "application/json", Authorization: auth },
        body: JSON.stringify({ model, stream: true, stream_options: { include_usage: true }, temperature: temp, max_tokens: maxTok, reasoning_effort: think,
          messages: [...(system.trim() ? [{ role: "system", content: system.trim() }] : []), { role: "user", content: p }] }),
      });
      if (!res.ok || !res.body) {
        const j: any = await res.json().catch(() => ({}));
        const msg = j?.error?.message || `The request failed (${res.status}).`;
        patch({ state: res.status === 429 || res.status === 402 ? "notice" : "error", text: res.status === 429 ? "You've used the free demo's 40 requests for the next few minutes. Sign in for no limit and every model." : res.status === 402 ? "This model needs a balance. Add from $1 on the API page." : msg });
        return;
      }
      const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = "";
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n"); buf = lines.pop() || "";
        for (const raw of lines) {
          const line = raw.trim(); if (!line.startsWith("data:") || line === "data: [DONE]") continue;
          let j: any; try { j = JSON.parse(line.slice(5)); } catch { continue; }
          if (j.usage) usage = j.usage;
          const d = j.choices?.[0]?.delta || {};
          const rr = d.reasoning || d.reasoning_content || ""; const cc = d.content || "";
          if ((rr || cc) && !ttft) ttft = Math.round(performance.now() - started);
          if (rr) { reasoning += rr; n++; }
          if (cc) { if (!answer && reasoning) thinkMs = Math.round(performance.now() - started); answer += cc; n++; }
          if (rr || cc) patch({ reasoning, text: answer, ttft, thinkMs });
        }
      }
      patch({ state: answer.trim() ? "done" : "error", text: answer.trim() ? answer : "The model closed the stream without an answer. Try again or raise max tokens.", ms: Math.round(performance.now() - started), tokens: usage?.completion_tokens ?? n, promptTokens: usage?.prompt_tokens, reasoning });
    } catch (e: any) {
      if (e?.name === "AbortError") patch({ state: "done", ms: Math.round(performance.now() - started), tokens: n });
      else patch({ state: "error", text: `Network error: ${e?.message || e}` });
    }
  };
  const stop = () => abort.current?.abort();
  const copy = (k: string, s: string) => { navigator.clipboard?.writeText(s); setCopied(k); setTimeout(() => setCopied(""), 1400); };

  const shownPrompt = run?.prompt || prompt || "Hello!";
  const msgs = `${system.trim() ? `{"role": "system", "content": ${JSON.stringify(system.trim())}}, ` : ""}{"role": "user", "content": ${JSON.stringify(shownPrompt)}}`;
  const key = signedIn ? "vrxl_live_…" : "vrxl_testnet_demo_key";
  const code = {
    curl: `curl https://verxl.com/v1/chat/completions \\\n  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n  -d '{\n    "model": "${model}",\n    "messages": [${msgs}],\n    "temperature": ${temp},\n    "max_tokens": ${maxTok},\n    "reasoning_effort": "${think}",\n    "stream": true\n  }'`,
    python: `from openai import OpenAI\n\nclient = OpenAI(base_url="https://verxl.com/v1", api_key="${key}")\n\nstream = client.chat.completions.create(\n    model="${model}",\n    messages=[${msgs.replace(/\{"role"/g, "\n        {\"role\"")}\n    ],\n    temperature=${temp},\n    max_tokens=${maxTok},\n    reasoning_effort="${think}",\n    stream=True,\n)\nfor chunk in stream:\n    print(chunk.choices[0].delta.content or "", end="")`,
    node: `import OpenAI from "openai";\n\nconst client = new OpenAI({ baseURL: "https://verxl.com/v1", apiKey: "${key}" });\n\nconst stream = await client.chat.completions.create({\n  model: "${model}",\n  messages: [${msgs.replace(/\{"role"/g, "\n    {\"role\"")}\n  ],\n  temperature: ${temp},\n  max_tokens: ${maxTok},\n  reasoning_effort: "${think}",\n  stream: true,\n});\nfor await (const chunk of stream) process.stdout.write(chunk.choices[0]?.delta?.content ?? "");`,
  };

  const label = "font-mono text-[10px] uppercase tracking-[0.14em] text-[#65737b]";
  return (
    <div className="flex h-full min-h-[calc(100dvh-64px)] flex-col bg-[#05070b] text-[#eef3f1] lg:min-h-0">
      {/* top bar */}
      <div className="flex h-[52px] shrink-0 items-center gap-3 border-b border-white/[0.07] px-4">
        <span className="hidden text-[13px] text-white sm:inline">Playground</span>
        <button type="button" onClick={() => setPicker(true)} className="flex min-w-[120px] max-w-[260px] shrink items-center gap-2 rounded-lg border border-white/12 px-3 py-1.5 text-[13px] text-white transition hover:border-white/30">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: locked ? "#65737b" : "#b8f6dd" }} /><span className="truncate">{name}</span>{locked && <Lock className="h-3 w-3 text-[#65737b]" />}<ChevronDown className="h-3.5 w-3.5 text-[#65737b]" />
        </button>
        {info && <span className="hidden font-mono text-[10.5px] text-[#65737b] md:inline">{info.price_in != null ? (Number(info.price_in) === 0 && Number(info.price_out) === 0 ? "free" : `$${info.price_in} in · $${info.price_out} out per 1M`) : ""}{info.context ? ` · ${Math.round(info.context / 1024)}k context` : ""}</span>}
        <div className="ml-auto flex items-center gap-1 rounded-lg bg-white/[0.04] p-0.5">
          {([["response", "Response", MessageSquare], ["code", "Code", Code2]] as const).map(([id, l, I]) => (
            <button key={id} type="button" onClick={() => setView(id)} aria-label={l} className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 sm:px-3 text-[12.5px] transition ${view === id ? "bg-white/10 text-white" : "text-[#8b989e] hover:text-white"}`}><I className="h-3.5 w-3.5" /><span className="max-sm:hidden">{l}</span></button>
          ))}
        </div>
        <button type="button" onClick={() => setPanel(!panel)} className={`rounded-lg p-2 transition ${panel ? "bg-white/[0.07] text-white" : "text-[#8b989e] hover:text-white"}`} aria-label="Settings"><SlidersHorizontal className="h-4 w-4" /></button>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* main */}
        <div className="flex min-w-0 flex-1 flex-col">
          {!signedIn && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-white/[0.06] bg-[#b8f6dd]/[0.04] px-5 py-2 text-[12.5px] text-[#a9b6b2]">
              <span>Free without an account: <span className="text-white">{models?.find((m) => m.id === demo)?.name || demo}</span>, 40 requests every 10 minutes.</span>
              <a href="/api" className="text-[#b8f6dd] hover:underline">Sign in for every model →</a>
              <span className="basis-full text-[11px] text-[#65737b]">Free demo messages and answers are stored for up to 12 months to stop abuse. <a href="/privacy" className="underline hover:text-white">Privacy</a></span>
            </div>
          )}

          {view === "response" ? (
            <div ref={out} className="min-h-0 flex-1 overflow-y-auto">
              <div className="mx-auto max-w-[820px] px-5 py-8">
                {!run ? (
                  <div className="pt-[8vh] text-center">
                    <div className="text-[clamp(2rem,4vw,3rem)] font-semibold tracking-[-0.045em] text-white">Try {name}.</div>
                    <p className="mx-auto mt-3 max-w-[460px] text-[14.5px] leading-6 text-[#8b989e]">Ask anything, tune the settings, and open Code to get the exact request for your own app.</p>
                    <div className="mx-auto mt-8 grid max-w-[640px] gap-2 sm:grid-cols-2">
                      {EXAMPLES.map((e) => (
                        <button key={e.t} type="button" onClick={() => void send(e.p)} disabled={locked} className="rounded-xl border border-white/10 bg-[#080b10] p-4 text-left transition hover:border-white/25 disabled:opacity-40">
                          <div className="text-[13px] text-white">{e.t}</div><div className="mt-1 line-clamp-2 text-[12.5px] leading-5 text-[#8b989e]">{e.p}</div>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-5">
                    <div className="ml-auto max-w-[80%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-[#16202a] px-4 py-2.5 text-[14px] leading-6 text-white">{run.prompt}</div>
                    {run.reasoning && (
                      <div>
                        <button type="button" onClick={() => setShowThink(!showThink)} className="flex items-center gap-1.5 text-[12.5px] text-[#8b989e] hover:text-white">
                          {showThink ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                          {run.state === "running" && !run.text ? <span className="vp-shimmer">Thinking…</span> : `Thought for ${Math.max(1, Math.round((run.thinkMs || 0) / 1000))} s`}
                        </button>
                        {showThink && <div className="mt-2 whitespace-pre-wrap border-l-2 border-white/10 pl-4 text-[12.5px] leading-6 text-[#7d8a90]">{run.reasoning}</div>}
                      </div>
                    )}
                    {run.state === "notice" || run.state === "error" ? (
                      <div className={`rounded-xl border px-4 py-3 text-[13.5px] leading-6 ${run.state === "error" ? "border-[#ff8a8a]/30 text-[#ffb4b4]" : "border-[#e8d38a]/30 text-[#e8dcae]"}`}>
                        {run.text}
                        {run.state === "notice" && <div className="mt-2"><a href="/api" className="text-[#b8f6dd] hover:underline">Open the API page →</a></div>}
                      </div>
                    ) : (
                      <div className="vp-md text-[14.5px] leading-7 text-[#dfe7e4]">
                        {run.text ? <div dangerouslySetInnerHTML={{ __html: md(run.text) }} /> : !run.reasoning && <span className="text-[#65737b]">Waiting for the first token…</span>}
                        {run.state === "running" && run.text && <span className="vh-caret" />}
                      </div>
                    )}
                    {run.state === "done" && (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-white/[0.06] pt-3 font-mono text-[10.5px] text-[#65737b]">
                        {run.ttft != null && <span>first token {(run.ttft / 1000).toFixed(2)} s</span>}
                        {run.ms != null && <span>{(run.ms / 1000).toFixed(1)} s total</span>}
                        {run.tokens != null && run.ms ? <span>{Math.round((run.tokens / run.ms) * 1000)} tok/s</span> : null}
                        {run.tokens != null && <span>{run.tokens} tokens</span>}
                        {cost != null && <span>${cost.toFixed(5)}</span>}
                        <span className="ml-auto flex gap-3">
                          <button type="button" onClick={() => copy("ans", run.text)} className="flex items-center gap-1 hover:text-white">{copied === "ans" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}Copy</button>
                          <button type="button" onClick={() => void send(run.prompt)} className="flex items-center gap-1 hover:text-white"><RotateCcw className="h-3 w-3" />Again</button>
                          <button type="button" onClick={() => setView("code")} className="flex items-center gap-1 text-[#b8f6dd] hover:underline"><Code2 className="h-3 w-3" />As code</button>
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="mx-auto max-w-[860px] px-5 py-8">
                <div className="text-[20px] font-semibold tracking-[-0.02em] text-white">This request, as code</div>
                <p className="mt-1 text-[13.5px] text-[#8b989e]">It follows the model and settings you picked. Works with any OpenAI SDK.</p>
                <div className="mt-5 overflow-hidden rounded-xl border border-white/10 bg-[#080b10]">
                  <div className="flex items-center gap-1 border-b border-white/[0.07] px-2 py-1.5">
                    {(["python", "node", "curl"] as const).map((l) => <button key={l} type="button" onClick={() => setLang(l)} className={`rounded px-2.5 py-1 font-mono text-[11.5px] ${lang === l ? "bg-white/10 text-white" : "text-[#65737b] hover:text-white"}`}>{l}</button>)}
                    <button type="button" onClick={() => copy("code", code[lang])} className="ml-auto flex items-center gap-1 px-2 font-mono text-[11px] text-[#8b989e] hover:text-white">{copied === "code" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}copy</button>
                  </div>
                  <pre className="overflow-x-auto p-5 font-mono text-[12.5px] leading-[21px] text-[#c9d3d1]">{code[lang]}</pre>
                </div>
                {!signedIn && <a href="/api" className="mt-4 inline-flex items-center gap-2 rounded-lg bg-[#b8f6dd] px-4 py-2.5 text-[13.5px] font-medium text-[#07110d]"><KeyRound className="h-4 w-4" />Get your own key</a>}
              </div>
            </div>
          )}

          {/* composer */}
          <div className="shrink-0 border-t border-white/[0.06] p-3">
            <div className="mx-auto max-w-[820px]">
              {locked ? (
                <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-white/10 bg-[#080b10] px-4 py-3 text-[13.5px] text-[#a9b6b2]">
                  <Lock className="h-4 w-4 text-[#65737b]" />{name} needs an account.
                  <a href="/api" className="text-[#b8f6dd] hover:underline">Sign in</a>
                  <button type="button" onClick={() => setModel(demo)} className="ml-auto text-[#8b989e] hover:text-white">Use the free model</button>
                </div>
              ) : (
                <div className="flex items-end gap-2 rounded-2xl border border-white/12 bg-[#080b10] p-2 pl-4 focus-within:border-white/25">
                  <textarea ref={box} rows={1} value={prompt} onChange={(e) => { setPrompt(e.target.value); e.target.style.height = "auto"; e.target.style.height = `${Math.min(220, e.target.scrollHeight)}px`; }}
                    onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }}
                    placeholder={`Message ${name}`} className="max-h-[220px] min-h-[24px] flex-1 resize-none bg-transparent py-1.5 text-[14.5px] leading-6 text-white placeholder-[#4c585e] outline-none" />
                  {run?.state === "running"
                    ? <button type="button" onClick={stop} className="rounded-xl bg-white/10 p-2.5 text-white hover:bg-white/20" aria-label="Stop"><Square className="h-4 w-4" /></button>
                    : <button type="button" onClick={() => void send()} disabled={!prompt.trim()} className="rounded-xl bg-[#b8f6dd] p-2.5 text-[#07110d] transition disabled:bg-white/10 disabled:text-[#4c585e]" aria-label="Send"><ArrowUp className="h-4 w-4" /></button>}
                </div>
              )}
              <div className="mt-1.5 text-center font-mono text-[10px] text-[#4c585e]">Enter to send · Shift+Enter for a new line</div>
            </div>
          </div>
        </div>

        {/* settings */}
        {panel && (
          <aside className="w-[300px] shrink-0 overflow-y-auto border-l border-white/[0.07] bg-[#070a0e] p-5 max-lg:fixed max-lg:bottom-0 max-lg:right-0 max-lg:top-[52px] max-lg:z-40 max-lg:shadow-2xl">
            <div className={label}>Model</div>
            <button type="button" onClick={() => setPicker(true)} className="mt-2 w-full rounded-lg border border-white/10 p-3 text-left transition hover:border-white/25">
              <div className="flex items-center gap-2 text-[13.5px] text-white">{name}{locked && <Lock className="h-3 w-3 text-[#65737b]" />}</div>
              <div className="mt-0.5 font-mono text-[10.5px] text-[#65737b]">{info ? `${info.maker} · ${info.kind}` : model}</div>
              <div className="mt-2 text-[12px] text-[#b8f6dd]">Change model</div>
            </button>
            <div className={`${label} mt-6`}>System prompt</div>
            <textarea value={system} onChange={(e) => setSystem(e.target.value)} rows={4} className="mt-2 w-full resize-y rounded-lg border border-white/10 bg-[#05070b] p-3 text-[13px] leading-5 text-white outline-none focus:border-white/25" />
            <div className="mt-6 flex justify-between"><span className={label}>Temperature</span><span className="font-mono text-[12px] text-white">{temp.toFixed(1)}</span></div>
            <input type="range" min={0} max={2} step={0.1} value={temp} onChange={(e) => setTemp(Number(e.target.value))} className="mt-2 w-full accent-[#b8f6dd]" />
            <div className="flex justify-between font-mono text-[9.5px] text-[#4c585e]"><span>precise</span><span>creative</span></div>
            <div className="mt-6 flex justify-between"><span className={label}>Max tokens</span><span className="font-mono text-[12px] text-white">{maxTok}</span></div>
            <input type="range" min={128} max={8192} step={128} value={maxTok} onChange={(e) => setMaxTok(Number(e.target.value))} className="mt-2 w-full accent-[#b8f6dd]" />
            <div className={`${label} mt-6`}>Thinking</div>
            <div className="mt-2 grid grid-cols-4 gap-1 rounded-lg bg-white/[0.04] p-1">
              {(["none", "low", "medium", "high"] as Think[]).map((t) => <button key={t} type="button" onClick={() => setThink(t)} className={`rounded-md py-1.5 text-[12px] capitalize transition ${think === t ? "bg-white/10 text-white" : "text-[#8b989e] hover:text-white"}`}>{t === "none" ? "Off" : t}</button>)}
            </div>
            <p className="mt-2 text-[11.5px] leading-5 text-[#65737b]">More thinking is slower and usually better on hard questions. Models that can't think ignore it.</p>
            <button type="button" onClick={() => { setSystem("Answer directly and concisely."); setTemp(0.7); setMaxTok(2048); setThink("medium"); }} className="mt-6 text-[12px] text-[#8b989e] hover:text-white">Reset settings</button>
            <button type="button" onClick={() => setPanel(false)} className="mt-6 block w-full rounded-lg border border-white/10 py-2 text-[12.5px] text-[#8b989e] lg:hidden">Done</button>
          </aside>
        )}
      </div>

      {picker && (
        <ModelBrowser mode="modal" token={token} value={model} pickLabel="Use this model" onClose={() => setPicker(false)} onPick={(m) => { setModel(m.id); setPicker(false); }} />
      )}
    </div>
  );
};
