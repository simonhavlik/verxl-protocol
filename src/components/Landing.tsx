// verxl.com home: the routing service, said plainly. The protocol/clearing story lives at /protocol.
import React from "react";

const CONNECT = [
  ["ChatGPT", "sign in with your plan"], ["OpenRouter", "API key"], ["DeepSeek", "API key"], ["Kilo", "free models, key optional"],
  ["Groq", "API key"], ["Mistral", "API key"], ["Gemini", "API key"], ["xAI Grok", "API key"], ["Moonshot Kimi", "API key"],
  ["Xiaomi MiMo plan", "plan key"], ["Qwen plan", "plan key"], ["Any OpenAI-compatible URL", "your server, your key"],
];

const WHY = [
  ["Answers keep coming", "If a model is down, rate-limited or busy, the next step in the route answers before your app notices."],
  ["Keys stay in one place", "Your apps hold one Verxl key you can revoke. Provider keys and sign-ins are encrypted here and never handed to your apps."],
  ["You see what happens", "Per model and per app: calls, success rate, 429s, median and p90 time to first token, queue waits."],
  ["Free with your own keys", "Routing your own keys and plans costs nothing. Verxl's own models are billed per token."],
];

const Step: React.FC<{ name: string; tag: string; state: "ok" | "skip" | "wait"; note: string }> = ({ name, tag, state, note }) => (
  <div className="flex items-center gap-2.5 border border-white/10 bg-[#0A0F14] px-3 py-2">
    <span className={`h-1.5 w-1.5 ${state === "ok" ? "bg-[#B8F6DD]" : state === "skip" ? "bg-[#D99A9A]" : "bg-[#65737B]"}`} />
    <div className="min-w-0 flex-1">
      <div className="text-[13px] text-white truncate">{name}</div>
      <div className="font-mono text-[10px] text-[#65737B] truncate">{tag}</div>
    </div>
    <span className={`font-mono text-[10px] ${state === "ok" ? "text-[#B8F6DD]" : "text-[#8B989E]"}`}>{note}</span>
  </div>
);

export const Landing: React.FC<{ onNavigate: (tab: string) => void }> = ({ onNavigate }) => (
  <div className="w-full">
    <section className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 pt-14 pb-16 grid gap-12 lg:grid-cols-[1.1fr_1fr] items-center">
      <div className="space-y-6">
        <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#65737B] flex items-center gap-2"><span className="h-1.5 w-1.5 bg-[#B8F6DD]" />Verxl Routes</div>
        <h1 className="text-[44px] sm:text-[64px] leading-[0.93] tracking-[-0.05em] font-medium text-white">
          One key for every<br /><span className="text-[#8FA39B]">model you use.</span>
        </h1>
        <p className="text-[16px] leading-relaxed text-[#8B989E] max-w-[50ch]">
          Sign in once, bring your ChatGPT plan and the API keys you already pay for, and put them in the order you want.
          Your apps and agents call one route name; Verxl picks the model that's up.
        </p>
        <div className="flex flex-wrap gap-3">
          <button type="button" onClick={() => onNavigate("routes")} className="bg-[#B8F6DD] text-[#070A0F] px-5 py-3 text-[14px] font-medium hover:bg-white">
            Get started free
          </button>
          <a href="#how" className="border border-white/15 px-5 py-3 text-[14px] text-white hover:border-white/40">How it works</a>
        </div>
        <p className="font-mono text-[11px] text-[#65737B]">OpenAI-compatible · works with any SDK, omp, pi, Hermes and your own code</p>
      </div>

      <div className="border border-white/10 bg-[#070A0F] p-4 space-y-3" aria-label="Example route">
        <div className="flex items-center justify-between font-mono text-[10px] uppercase tracking-[0.14em] text-[#65737B]">
          <span>Your app asks for</span><span className="text-[#B8F6DD] normal-case tracking-normal text-[12px]">model: "fast"</span>
        </div>
        <div className="space-y-1.5">
          <Step name="ChatGPT · gpt-6-luna" tag="your ChatGPT plan" state="skip" note="busy → next" />
          <Step name="Reflection Beam" tag="Kilo · free" state="ok" note="answered · 0.9 s" />
          <Step name="DeepSeek V4 Flash" tag="your DeepSeek key" state="wait" note="standby" />
        </div>
        <div className="border-t border-white/10 pt-2 font-mono text-[10.5px] text-[#8B989E]">
          X-Verxl-Served-By: Kilo:reflection/beam-free
        </div>
      </div>
    </section>

    <section id="how" className="border-t border-white/10">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-14 space-y-8">
        <h2 className="text-[30px] sm:text-[38px] tracking-[-0.04em] font-medium text-white">Three steps.</h2>
        <ol className="grid gap-4 md:grid-cols-3">
          {[
            ["Connect your models", "Sign in with ChatGPT, paste the keys you have, or add any OpenAI-compatible server. Everything is encrypted at rest."],
            ["Build a route", "Name it, drag models into order, and choose per step whether a busy model is skipped or waited for."],
            ["Point your apps at it", "Create one Verxl key, set base URL https://verxl.com/v1 and use the route's name as the model."],
          ].map(([t, d], i) => (
            <li key={t} className="border border-white/10 p-5 space-y-2">
              <div className="font-mono text-[12px] text-[#B8F6DD]">{i + 1}</div>
              <div className="text-[16px] text-white">{t}</div>
              <p className="text-[13.5px] text-[#8B989E]">{d}</p>
            </li>
          ))}
        </ol>
        <pre className="border border-white/10 bg-[#070A0F] p-4 font-mono text-[12px] text-[#C9D3D1] overflow-x-auto">{`from openai import OpenAI
client = OpenAI(base_url="https://verxl.com/v1", api_key="YOUR_VERXL_KEY")
client.chat.completions.create(model="fast", messages=[{"role": "user", "content": "Hello"}])`}</pre>
      </div>
    </section>

    <section className="border-t border-white/10">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-14 grid gap-10 lg:grid-cols-2">
        <div className="space-y-4">
          <h2 className="text-[30px] tracking-[-0.04em] font-medium text-white">What you can connect</h2>
          <ul className="grid grid-cols-2 gap-1.5">
            {CONNECT.map(([n, how]) => (
              <li key={n} className="border border-white/10 px-3 py-2">
                <div className="text-[13px] text-white">{n}</div>
                <div className="font-mono text-[10px] text-[#65737B]">{how}</div>
              </li>
            ))}
          </ul>
          <p className="text-[12px] text-[#65737B]">Plus Verxl's own models, including Bonsai on our GPU, billed per token. Subscriptions are for your own use; each provider's terms apply.</p>
        </div>
        <div className="space-y-4">
          <h2 className="text-[30px] tracking-[-0.04em] font-medium text-white">Why route through Verxl</h2>
          <dl className="space-y-4">
            {WHY.map(([t, d]) => (
              <div key={t} className="border-l-2 border-[#5F8A7A] pl-4">
                <dt className="text-[15px] text-white">{t}</dt>
                <dd className="text-[13.5px] text-[#8B989E]">{d}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </section>

    <section className="border-t border-white/10">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-14 flex flex-wrap items-center justify-between gap-6">
        <div>
          <h2 className="text-[28px] tracking-[-0.04em] font-medium text-white">Set up your first route in two minutes.</h2>
          <p className="text-[14px] text-[#8B989E]">Free with your own keys. No card, no deposit.</p>
        </div>
        <button type="button" onClick={() => onNavigate("routes")} className="bg-[#B8F6DD] text-[#070A0F] px-5 py-3 text-[14px] font-medium hover:bg-white">Get started free</button>
      </div>
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 pb-10 text-[12px] text-[#65737B]">
        Verxl also runs an open provider network with on-chain settlement. <button type="button" className="underline hover:text-white" onClick={() => onNavigate("protocol")}>Read about the protocol</button>.
      </div>
    </section>
  </div>
);
