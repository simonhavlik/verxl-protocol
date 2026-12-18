// ⌘K / Ctrl+K anywhere: one search box for every page, API section and setting.
// Open it from code with window.dispatchEvent(new Event("verxl:search")).
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../context/AuthContext";
import { Portal } from "./Portal";

type Entry = { title: string; group: "Go to" | "Settings" | "Account" | "Learn"; hint?: string; words?: string; run: () => void };

// in-app navigation without a reload: App follows popstate, the API page follows the hash
const go = (path: string, then?: () => void) => {
  const [p] = path.split("#");
  const spa = !["/whitepaper", "/privacy", "/terms"].includes(p);
  if (!spa) { window.location.href = path; return; }
  if (window.location.pathname + window.location.hash !== path) window.history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  if (then) setTimeout(then, 350);
};
const emit = (name: string) => () => window.dispatchEvent(new Event(name));

export const CommandPalette: React.FC = () => {
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "k") { e.preventDefault(); setOpen((o) => !o); }
    };
    const ev = () => setOpen(true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("verxl:search", ev);
    return () => { window.removeEventListener("keydown", key, true); window.removeEventListener("verxl:search", ev); };
  }, []);
  useEffect(() => { if (open) { setQ(""); setSel(0); setTimeout(() => input.current?.focus(), 10); } }, [open]);

  const entries: Entry[] = useMemo(() => [
    { title: "Chat", group: "Go to", hint: "Talk to any model", words: "conversation ask message", run: () => go("/chat") },
    { title: "Code", group: "Go to", hint: "Run a coding agent on your computer", words: "pi agent terminal devices machines", run: () => go("/chat", emit("verxl:open-code")) },
    { title: "Playground", group: "Go to", hint: "Try a model and copy the request", words: "test try prompt temperature", run: () => go("/playground") },
    { title: "API overview", group: "Go to", hint: "Balance, quickstart", words: "console developer dashboard", run: () => go("/console#overview") },
    { title: "API keys", group: "Go to", hint: "Create, rename, revoke", words: "key token secret create new", run: () => go("/console#keys") },
    { title: "Usage", group: "Go to", hint: "Recent calls and cost", words: "history logs tokens spend calls", run: () => go("/console#usage") },
    { title: "Billing", group: "Go to", hint: "Credit, add funds, refunds", words: "usdc deposit money pay payout funds", run: () => go("/console#billing") },
    { title: "Routes", group: "Go to", hint: "Your providers, keys and fallbacks", words: "chatgpt plan openrouter byok provider fallback chain", run: () => go("/routes") },
    { title: "Share your computer", group: "Go to", hint: "Earn 95% per token", words: "share gpu ollama earn host", run: () => go("/share") },
    { title: "Models", group: "Go to", hint: "Every model and its price", words: "registry catalogue catalog list price context", run: () => go("/registry") },
    { title: "Download the app", group: "Go to", hint: "macOS, Windows, Linux, Android", words: "desktop install mac windows linux android products", run: () => go("/products#downloads") },
    { title: "Governance", group: "Go to", hint: "DAO votes and proposals", words: "dao vote aragon vip proposal", run: () => go("/governance") },

    { title: "Create an API key", group: "Settings", words: "new key", run: () => go("/console#keys") },
    { title: "Add a provider or your ChatGPT plan", group: "Settings", words: "routes provider chatgpt sign in api key openrouter", run: () => go("/routes") },
    { title: "Chat settings", group: "Settings", hint: "Web search, temperature, tools, connectors", words: "web search mcp temperature system prompt pdf ocr chart", run: () => go("/chat", emit("verxl:chat-settings")) },
    { title: "Turn on two-factor sign-in", group: "Settings", words: "2fa totp authenticator security", run: () => go("/console#security") },
    { title: "Change password", group: "Settings", words: "password security", run: () => go("/console#security") },
    { title: "Add or change email", group: "Settings", words: "email otp recovery", run: () => go("/console#security") },
    { title: "Add funds", group: "Settings", words: "deposit usdc top up balance", run: () => go("/console#billing") },
    { title: "Request a provider payout", group: "Settings", words: "payout withdraw provider earnings", run: () => go("/console#billing") },
    { title: "Sharing endpoints", group: "Settings", hint: "Serve models from a server or URL", words: "provider node endpoint bridge", run: () => go("/console#provide") },

    ...(user
      ? [{ title: "Sign out", group: "Account" as const, words: "logout log out", run: () => logout() }]
      : [{ title: "Sign in", group: "Account" as const, words: "login log in wallet email", run: () => go("/console") }]),

    { title: "Docs and whitepaper", group: "Learn", words: "documentation how protocol fee", run: () => go("/whitepaper") },
    { title: "Privacy policy", group: "Learn", words: "gdpr data cookies", run: () => go("/privacy") },
    { title: "Terms", group: "Learn", words: "terms of service legal", run: () => go("/terms") },
  ], [user, logout]);

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!t.length) return entries;
    return entries
      .map((e) => { const hay = `${e.title} ${e.hint || ""} ${e.words || ""} ${e.group}`.toLowerCase(); const ok = t.every((w) => hay.includes(w)); return { e, ok, score: e.title.toLowerCase().startsWith(t[0]) ? 0 : e.title.toLowerCase().includes(t[0]) ? 1 : 2 }; })
      .filter((x) => x.ok).sort((a, b) => a.score - b.score).map((x) => x.e);
  }, [q, entries]);
  useEffect(() => setSel(0), [q]);
  useEffect(() => { listRef.current?.querySelector(`[data-i="${sel}"]`)?.scrollIntoView({ block: "nearest" }); }, [sel]);

  if (!open) return null;
  const run = (e?: Entry) => { if (!e) return; setOpen(false); e.run(); };
  let last = "";
  return (
    <Portal>
    <div className="fixed inset-0 z-[1000] flex items-start justify-center bg-black/60 px-4 pt-[14vh] backdrop-blur-[2px]" onMouseDown={() => setOpen(false)}>
      <div role="dialog" aria-label="Search" className="w-full max-w-[560px] overflow-hidden rounded-xl border border-white/[0.1] bg-[#0d1116] font-sans shadow-[0_40px_120px_-20px_rgba(0,0,0,0.9)]" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3 border-b border-white/[0.07] px-4">
          <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-white/40" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <input ref={input} autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search pages and settings…" aria-label="Search pages and settings"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, shown.length - 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
              else if (e.key === "Enter") { e.preventDefault(); run(shown[sel]); }
              else if (e.key === "Escape") setOpen(false);
            }}
            className="h-14 flex-1 bg-transparent text-[15px] text-white outline-none placeholder:text-white/35" />
          <kbd className="rounded border border-white/[0.12] px-1.5 py-0.5 text-[11px] text-white/40">esc</kbd>
        </div>
        <div ref={listRef} className="max-h-[52vh] overflow-y-auto p-2">
          {shown.length === 0 && <div className="px-3 py-8 text-center text-[13.5px] text-white/45">Nothing matches “{q}”.</div>}
          {shown.map((e, i) => {
            const head = e.group !== last ? (last = e.group) : null;
            return (
              <React.Fragment key={e.title}>
                {head && <div className="px-3 pb-1 pt-3 text-[11.5px] font-medium text-white/35 first:pt-1">{head}</div>}
                <button type="button" data-i={i} onMouseMove={() => setSel(i)} onClick={() => run(e)}
                  className={`flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left text-[14px] transition ${i === sel ? "bg-white/[0.07] text-white" : "text-white/75"}`}>
                  <span className="truncate">{e.title}</span>
                  {e.hint && <span className="shrink-0 truncate text-[12.5px] text-white/35">{e.hint}</span>}
                </button>
              </React.Fragment>
            );
          })}
        </div>
        <div className="flex items-center gap-4 border-t border-white/[0.07] px-4 py-2 text-[11.5px] text-white/35">
          <span><kbd className="font-sans">↑↓</kbd> move</span><span><kbd className="font-sans">↵</kbd> open</span><span className="ml-auto">⌘K anywhere</span>
        </div>
      </div>
    </div>
    </Portal>
  );
};
