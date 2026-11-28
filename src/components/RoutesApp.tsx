// /routes: the routing service. Signed out: what it does + sign in. Signed in: a 3-step checklist, then the editor.
import React, { useState } from "react";
import { useAuth } from "../context/AuthContext";
import { SignInCard } from "./SignInCard";
import { Routing } from "./Routing";

const STEPS = [
  { n: "1", title: "Connect your models", text: "Sign in with ChatGPT, paste keys you already have (OpenRouter, DeepSeek, Kilo, Groq, xAI…) or add any OpenAI-compatible URL. Keys stay encrypted here." },
  { n: "2", title: "Build a route", text: "Give it a name and drag models into the order you want. If one is down, rate-limited or busy, the next one answers." },
  { n: "3", title: "Use one key everywhere", text: "Your apps and agents hold a single Verxl key and ask for the route by name. Change models here, never in the apps." },
];

export const RoutesApp: React.FC = () => {
  const { token, user, keys, logout, refreshSession } = useAuth();
  const [summary, setSummary] = useState<{ providers: number; routes: string[] }>({ providers: 0, routes: [] });
  const [newKey, setNewKey] = useState<string | null>(null);
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyErr, setKeyErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  if (!token) {
    return (
      <div className="mx-auto w-full max-w-6xl px-4 sm:px-6 py-12 sm:py-16 grid gap-10 lg:grid-cols-[1fr_400px] items-start">
        <div className="space-y-6">
          <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-[#65737B] flex items-center gap-2"><span className="h-1.5 w-1.5 bg-[#B8F6DD]" />Routes</div>
          <h1 className="text-[40px] sm:text-[52px] leading-[0.95] tracking-[-0.045em] font-medium text-white">
            One key for every<br /><span className="text-[#8FA39B]">model you use.</span>
          </h1>
          <p className="text-[15px] text-[#8B989E] max-w-[52ch]">
            Sign in once, bring your subscriptions and API keys, and arrange them into routes. Every app and agent you run
            then needs only one Verxl key. Free when you bring your own keys.
          </p>
          <ol className="grid gap-3 sm:grid-cols-3">
            {STEPS.map((s) => (
              <li key={s.n} className="border border-white/10 p-4 space-y-1.5">
                <div className="font-mono text-[11px] text-[#B8F6DD]">{s.n}</div>
                <div className="text-[14px] text-white">{s.title}</div>
                <p className="text-[12.5px] text-[#8B989E]">{s.text}</p>
              </li>
            ))}
          </ol>
        </div>
        <SignInCard />
      </div>
    );
  }

  const hasKey = keys.length > 0 || Boolean(newKey);
  const done = [summary.providers > 0, summary.routes.length > 0, hasKey];
  const routeName = summary.routes[0] || "your-route";

  const createKey = async () => {
    setKeyBusy(true); setKeyErr(null);
    try {
      const r = await fetch("/api/keys/create", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ name: "Routes" }) });
      const d: any = await r.json().catch(() => ({}));
      if (!r.ok || !d.api_key) throw new Error(d.error || "Couldn't create a key.");
      setNewKey(d.api_key);
      refreshSession?.();
    } catch (e: any) { setKeyErr(e.message); } finally { setKeyBusy(false); }
  };
  const snippet = `curl https://verxl.com/v1/chat/completions \\
  -H "Authorization: Bearer ${newKey || "YOUR_VERXL_KEY"}" \\
  -H "X-Title: my-app" \\
  -d '{"model": "${routeName}", "messages": [{"role": "user", "content": "Hello"}]}'`;

  return (
    <div className="mx-auto w-full max-w-7xl px-4 sm:px-6 py-6 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[26px] tracking-[-0.03em] font-medium text-white">Routes</h1>
          <p className="text-[13px] text-[#8B989E]">Signed in as {user?.email || user?.wallet_address || "you"}.</p>
        </div>
        <button type="button" onClick={logout} className="text-[12px] text-[#8B989E] hover:text-white border border-white/10 px-3 py-1.5">Sign out</button>
      </div>

      {!done.every(Boolean) || newKey ? (
        <ol className="grid gap-2 md:grid-cols-3">
          {STEPS.map((s, i) => (
            <li key={s.n} className={`border p-3 space-y-1 ${done[i] ? "border-[#7FAE9D]/40" : "border-white/10"}`}>
              <div className="flex items-center gap-2">
                <span className={`inline-flex h-5 w-5 items-center justify-center font-mono text-[11px] ${done[i] ? "bg-[#B8F6DD] text-[#070A0F]" : "border border-white/20 text-[#8B989E]"}`}>{done[i] ? "✓" : s.n}</span>
                <span className="text-[13.5px] text-white">{s.title}</span>
              </div>
              <p className="text-[12px] text-[#8B989E]">
                {i === 0 && (done[0] ? `${summary.providers} connected. Add more any time with + under Providers.` : "Use + next to Providers below.")}
                {i === 1 && (done[1] ? `${summary.routes.length} route${summary.routes.length === 1 ? "" : "s"}: ${summary.routes.slice(0, 3).join(", ")}` : "Press + Route, name it, drag a provider onto it.")}
                {i === 2 && (hasKey && !newKey ? `You have ${keys.length} key${keys.length === 1 ? "" : "s"}. Lost it? Create another.` : "Create a key and put it in your app.")}
              </p>
              {i === 2 && (
                <button type="button" onClick={createKey} disabled={keyBusy} className="mt-1 bg-[#B8F6DD] text-[#070A0F] px-3 py-1.5 text-[12px] font-medium hover:bg-white disabled:opacity-50">
                  {keyBusy ? "Creating…" : "Create API key"}
                </button>
              )}
              {i === 2 && keyErr && <p className="text-[11.5px] text-[#D99A9A]">{keyErr}</p>}
            </li>
          ))}
        </ol>
      ) : null}

      {newKey && (
        <div className="border border-[#B8F6DD]/40 p-3 space-y-2">
          <div className="text-[13px] text-white">Your new key. Copy it now; it won't be shown again.</div>
          <div className="flex gap-2 items-center">
            <code className="flex-1 min-w-0 break-all bg-[#070A0F] border border-white/10 px-2 py-1.5 font-mono text-[12px] text-[#B8F6DD] select-all">{newKey}</code>
            <button type="button" className="border border-white/15 px-3 py-1.5 text-[12px] text-white hover:border-white/40"
              onClick={() => { navigator.clipboard?.writeText(newKey).then(() => setCopied(true)).catch(() => {}); }}>{copied ? "Copied" : "Copy"}</button>
          </div>
          <pre className="bg-[#070A0F] border border-white/10 p-3 font-mono text-[11.5px] text-[#C9D3D1] overflow-x-auto">{snippet}</pre>
        </div>
      )}

      <Routing token={token} keys={keys} onSummary={setSummary} />
    </div>
  );
};
