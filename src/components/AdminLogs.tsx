// Admin only: logs. The free demo with full question and answer, billed calls, route steps, shared-model calls.
import React, { useCallback, useEffect, useState } from "react";
import { Search, RefreshCw, ChevronDown, ChevronRight } from "lucide-react";
import { useAuth } from "../context/AuthContext";

const TYPES = [
  { id: "demo", label: "Demo model", hint: "Every free demo question and answer, in full." },
  { id: "keys", label: "Demo & grant keys", hint: "Every call made with a demo or grant key, all time." },
  { id: "usage", label: "Billed calls", hint: "Calls charged to a balance." },
  { id: "routing", label: "Route steps", hint: "Each step a route tried, with outcome." },
  { id: "shared", label: "Shared models", hint: "Calls served from people's computers." },
] as const;
const when = (t: string) => { const d = new Date(t); return `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`; };

export const AdminLogs: React.FC<{ initialType?: (typeof TYPES)[number]["id"]; lockType?: boolean }> = ({ initialType = "demo", lockType = false }) => {
  const { token } = useAuth();
  const [type, setType] = useState<(typeof TYPES)[number]["id"]>(initialType);
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<any[]>([]);
  const [stats, setStats] = useState<any>(null);
  const [keys, setKeys] = useState<any[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const load = useCallback(async (more = false) => {
    if (!token) return;
    setBusy(true); setErr("");
    const u = new URLSearchParams({ type, limit: "50" });
    if (q.trim()) u.set("q", q.trim());
    if (more && next) u.set("before", next);
    try {
      const r = await fetch(`/api/admin/logs?${u}`, { headers: { Authorization: `Bearer ${token}` } });
      const j: any = await r.json();
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      setRows((cur) => (more ? [...cur, ...(j.rows || [])] : j.rows || []));
      setNext(j.next || null); if (j.stats) setStats(j.stats); if (j.keys) setKeys(j.keys); if (j.error) setErr(j.error);
    } catch (e: any) { setErr(String(e.message || e)); }
    finally { setBusy(false); }
  }, [token, type, q, next]);
  useEffect(() => { setRows([]); setNext(null); setStats(null); void load(false); }, [type, token]); // eslint-disable-line

  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  return (
    <div className="rounded-[4px] border border-white/10 bg-[#0a0f14]">
      <div className="flex flex-wrap items-center gap-2 border-b border-white/[0.07] p-3">
        <div className={`flex gap-1 ${lockType ? "hidden" : ""}`}>
          {TYPES.map((t) => <button key={t.id} type="button" onClick={() => setType(t.id)} title={t.hint} className={`px-2.5 py-1 text-[12px] ${type === t.id ? "bg-[#b8f6dd] text-[#07110d]" : "text-[#a9b6b2] hover:text-white"}`}>{t.label}</button>)}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); void load(false); }} className="ml-auto flex items-center gap-2 border border-white/10 px-2 py-1">
          <Search className="h-3.5 w-3.5 text-[#65737b]" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={type === "demo" ? "Search text, IP, model" : "Search model, email, provider"} className="w-56 bg-transparent text-[12.5px] text-white outline-none placeholder:text-[#4c585e]" />
        </form>
        <button type="button" onClick={() => void load(false)} className="text-[#8b989e] hover:text-white" aria-label="Refresh"><RefreshCw className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} /></button>
      </div>
      {stats && type === "demo" && (
        <div className="flex gap-6 border-b border-white/[0.07] px-4 py-2 font-mono text-[11px] text-[#8b989e]">
          <span><span className="text-white">{stats.day}</span> today</span><span><span className="text-white">{stats.ips_day}</span> visitors today</span><span><span className="text-white">{stats.total}</span> all time</span>
        </div>
      )}
      {type === "keys" && keys.length > 0 && (
        <div className="overflow-x-auto border-b border-white/[0.07]">
          <table className="w-full font-mono text-[11px]">
            <thead><tr className="text-left text-[9px] uppercase tracking-[0.12em] text-[#4c585e]">{["Key", "Calls", "Tokens", "Spent / limit", "First call", "Last call", ""].map((h) => <th key={h} className="px-4 py-2 font-normal">{h}</th>)}</tr></thead>
            <tbody>{keys.map((k) => (
              <tr key={k.id} className="border-t border-white/[0.04] text-[#a9b6b2]">
                <td className="px-4 py-2"><button type="button" onClick={() => { setQ(k.id); setTimeout(() => void load(false), 0); }} className="text-left text-white hover:text-[#b8f6dd]">{k.name || k.id}</button><div className="text-[10px] text-[#65737b]">{k.key_prefix}</div></td>
                <td className="px-4 py-2 text-white">{k.calls}</td><td className="px-4 py-2">{Number(k.tokens).toLocaleString()}</td>
                <td className="px-4 py-2">${Number(k.spent || 0).toFixed(4)}{k.spend_limit ? ` / $${Number(k.spend_limit).toFixed(2)}` : ""}</td>
                <td className="px-4 py-2">{k.first_call ? when(k.first_call) : "—"}</td><td className="px-4 py-2">{k.last_call ? when(k.last_call) : "—"}</td>
                <td className="px-4 py-2">{k.is_active ? <span className="text-[#b8f6dd]">active</span> : <span className="text-[#65737b]">revoked</span>}</td>
              </tr>
            ))}</tbody>
          </table>
          <div className="px-4 pb-2 text-[10.5px] text-[#65737b]">Click a key to see only its calls. Question and answer text for key calls is in the demo history, tagged with the key, from 18 Dec 2026 on.</div>
        </div>
      )}
      {err && <div className="px-4 py-2 text-[12px] text-[#d99a9a]">{err}</div>}
      <div className="max-h-[640px] overflow-y-auto">
        {rows.map((r) => {
          const id = String(r.id); const isOpen = open.has(id);
          return (
            <div key={id} className="border-b border-white/[0.05]">
              {type === "demo" ? (
                <div className="grid grid-cols-[150px_minmax(0,1fr)] gap-4 px-4 py-3 max-md:grid-cols-1">
                  <div className="space-y-1 font-mono text-[10.5px] text-[#65737b]">
                    <div className="text-[#a9b6b2]">{when(r.created_at)}</div>
                    <button type="button" onClick={() => { setQ(r.ip); setTimeout(() => void load(false), 0); }} className="block text-left text-[#b8f6dd] hover:underline" title="Show only this visitor">{r.ip}</button>
                    <div>{[r.city, r.country].filter(Boolean).join(", ") || "—"}</div>
                    <div className="truncate">{(r.site || r.origin || "").replace(/^https?:\/\//, "")}</div>
                    <div className={r.outcome === "ok" ? "text-[#65737b]" : "text-[#e39a9a]"}>{r.outcome || "—"} · {r.model}</div>
                    {r.key_name && <div className="text-[#c9b8f6]">key: {r.key_name}</div>}
                  </div>
                  <button type="button" onClick={() => toggle(id)} className="min-w-0 space-y-2 text-left">
                    <div className="max-w-[85%] rounded-[10px] rounded-br-[3px] bg-[#b8f6dd]/10 px-3 py-2 text-[13px] leading-5 text-white"><div className={isOpen ? "whitespace-pre-wrap break-words" : "line-clamp-3 break-words"}>{r.prompt}</div></div>
                    <div className="max-w-[92%] rounded-[10px] rounded-bl-[3px] bg-white/[0.04] px-3 py-2 text-[12.5px] leading-5 text-[#c9d3d1]"><div className={isOpen ? "whitespace-pre-wrap break-words" : "line-clamp-4 break-words"}>{r.response || <span className="text-[#65737b]">(no answer saved)</span>}</div></div>
                    {isOpen && <div className="font-mono text-[10px] text-[#4c585e]">{r.user_agent}</div>}
                  </button>
                </div>
              ) : (
              <>
              <button type="button" onClick={() => toggle(id)} className="grid w-full grid-cols-[16px_150px_1fr_auto] items-center gap-3 px-3 py-2 text-left hover:bg-white/[0.03]">
                {isOpen ? <ChevronDown className="h-3.5 w-3.5 text-[#65737b]" /> : <ChevronRight className="h-3.5 w-3.5 text-[#65737b]" />}
                <span className="font-mono text-[10.5px] text-[#65737b]">{when(r.created_at)}</span>
                <span className="truncate text-[12.5px] text-[#dfe7e4]">
                  {type === "keys" ? `${r.name || r.key_prefix} · ${r.model}` : type === "usage" ? `${r.model} · ${r.email || r.wallet_address || "unknown"}` : type === "routing" ? `${r.profile || "—"} → ${r.provider_id || "?"} ${r.model ? `(${r.model})` : ""} · ${r.email || ""}` : `local/${r.model_id} · ${r.caller || "?"} → ${r.device || "?"}`}
                </span>
                <span className="font-mono text-[10.5px] text-[#8b989e]">
                  {type === "keys" ? `${(r.prompt_tokens || 0) + (r.completion_tokens || 0)} tok · $${Number(r.cost || 0).toFixed(5)}` : type === "usage" ? `$${Number(r.cost || 0).toFixed(5)}` : type === "routing" ? `${r.outcome}${r.status_code ? ` ${r.status_code}` : ""}${r.latency_ms ? ` · ${r.latency_ms} ms` : ""}` : `$${Number(r.cost || 0).toFixed(5)} · ${r.ms} ms`}
                </span>
              </button>
              {isOpen && (
                <div className="space-y-2 bg-[#070a0e] px-9 pb-3 pt-1">
                    <pre className="overflow-x-auto font-mono text-[11px] leading-5 text-[#c9d3d1]">{JSON.stringify(r, null, 2)}</pre>
                </div>
              )}
              </>
              )}
            </div>
          );
        })}
        {!rows.length && !busy && <div className="p-6 text-center text-[12.5px] text-[#65737b]">Nothing logged yet.</div>}
      </div>
      {next && <button type="button" onClick={() => void load(true)} disabled={busy} className="w-full border-t border-white/[0.07] py-2 text-[12px] text-[#a9b6b2] hover:text-white">Older</button>}
    </div>
  );
};
