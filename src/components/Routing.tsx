// Console → Routing: providers (verxl models, BYOK keys, custom endpoints), the three routing profiles
// (verxl-fast / verxl-slow / verxl-agentic), and statistics per model, provider and app.
// VERXL DESIGN: mint on warm black, hairlines, 0–3px corners, mono labels.
import React, { useCallback, useEffect, useMemo, useState } from "react";
import type { ApiKeyItem } from "../context/AuthContext";

type Preset = { name: string; base_url: string; key_optional?: boolean; note?: string };
type Provider = {
  id: string; name: string; preset: string; base_url: string; has_key: boolean; key_last4: string | null;
  per_min: number | null; per_hour: number | null; per_day: number | null; disabled: boolean;
  last_test: null | { at: string; models_status?: number; model_count?: number | null; free_count?: number | null;
    tested_model?: string | null; chat_status?: number; chat_ms?: number; chat_error?: string; models_error?: string };
};
type Step = { provider_id: string; model: string; skip_if_busy?: boolean };
type ProfileName = "fast" | "slow" | "agentic";
type Profiles = { account: Record<ProfileName, Step[]>; keys: Record<string, Partial<Record<ProfileName, Step[]>>> };
type Queue = { busy: boolean; waiting: number; active_for_s: number | null };

const PROFILES: { id: ProfileName; title: string; hint: string; defaultSkip: boolean }[] = [
  { id: "fast", title: "verxl-fast", hint: "Answers a person waits on: chat, recall, refresh buttons.", defaultSkip: true },
  { id: "agentic", title: "verxl-agentic", hint: "Agents that call tools in a loop.", defaultSkip: true },
  { id: "slow", title: "verxl-slow", hint: "Background and batch work nobody waits on.", defaultSkip: false },
];

const C = {
  panel: "bg-[#0A0F14] border border-white/10 rounded-[2px]",
  label: "font-mono text-[9.5px] uppercase tracking-[0.16em] text-[#65737B]",
  input: "bg-[#070A0F] border border-white/10 rounded-[2px] px-2 py-1.5 text-[12px] text-[#F3F6F5] font-mono focus:outline-none focus:border-[#B8F6DD]/60 min-w-0",
  btn: "px-2.5 py-1.5 text-[11px] font-mono uppercase tracking-[0.08em] border border-white/15 rounded-[2px] text-[#F3F6F5] hover:border-[#B8F6DD]/60 disabled:opacity-40",
  btnPrimary: "px-2.5 py-1.5 text-[11px] font-mono uppercase tracking-[0.08em] rounded-[2px] bg-[#5F8A7A] text-[#070A0F] hover:bg-[#7FAE9D] disabled:opacity-40",
  th: "text-left font-mono text-[9.5px] uppercase tracking-[0.12em] text-[#65737B] font-normal py-1.5 pr-3 border-b border-white/10 whitespace-nowrap",
  td: "py-1.5 pr-3 border-b border-white/[0.05] text-[12px] text-[#C9D3D1] align-top",
  num: "py-1.5 pr-3 border-b border-white/[0.05] text-[12px] text-[#F3F6F5] font-mono text-right tabular-nums whitespace-nowrap align-top",
};

const ms = (v: any) => (v == null ? "—" : `${(Number(v) / 1000).toFixed(Number(v) < 10000 ? 2 : 1)} s`);
const pct = (ok: number, n: number) => (n ? `${((100 * ok) / n).toFixed(ok === n || ok === 0 ? 0 : 1)}%` : "—");
const ago = (iso: string | null | undefined) => {
  if (!iso) return "—";
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 90) return `${Math.round(s)} s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 172800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};

export const Routing: React.FC<{ token: string | null; keys: ApiKeyItem[] }> = ({ token, keys }) => {
  const [tab, setTab] = useState<"profiles" | "providers" | "stats">("profiles");
  const [providers, setProviders] = useState<Provider[]>([]);
  const [presets, setPresets] = useState<Record<string, Preset>>({});
  const [profiles, setProfiles] = useState<Profiles>({ account: { fast: [], slow: [], agentic: [] }, keys: {} });
  const [verxlModels, setVerxlModels] = useState<string[]>([]);
  const [providerModels, setProviderModels] = useState<Record<string, { id: string; free: boolean }[]>>({});
  const [queue, setQueue] = useState<Queue | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const api = useCallback(async (path: string, init: RequestInit = {}) => {
    const res = await fetch(path, { ...init, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(init.headers || {}) } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error((data as any).error?.message || (data as any).error || `HTTP ${res.status}`);
    return data as any;
  }, [token]);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const [p, pr] = await Promise.all([api("/api/routing/providers"), api("/api/routing/profiles")]);
      setProviders(p.providers || []);
      setPresets(p.presets || {});
      setProfiles({ account: { fast: [], slow: [], agentic: [], ...(pr.account || {}) }, keys: pr.keys || {} });
    } catch (e: any) {
      setMsg({ kind: "err", text: `Couldn't load routing: ${e.message}` });
    }
  }, [api, token]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    fetch("/v1/models").then((r) => r.json()).then((j: any) => {
      setVerxlModels((j.data || []).filter((m: any) => !m.is_routing_profile).map((m: any) => String(m.id)));
    }).catch(() => {});
  }, []);
  useEffect(() => {
    let stop = false;
    const tick = () => fetch("https://node1.verxl.com/queue", { cache: "no-store" })
      .then((r) => r.json()).then((j: any) => { if (!stop) setQueue(j.bonsai || null); }).catch(() => { if (!stop) setQueue(null); });
    tick();
    const t = setInterval(tick, 10000);
    return () => { stop = true; clearInterval(t); };
  }, []);

  if (!token) {
    return (
      <div className={`${C.panel} p-4 text-[12px] text-[#8B989E]`}>Sign in above to set up routing profiles.</div>
    );
  }

  return (
    <div className={`${C.panel} p-4 sm:p-5 space-y-4`} id="routing">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 border-b border-white/10 pb-3">
        <div className="space-y-1 min-w-0">
          <div className={`${C.label} flex items-center gap-2`}><span className="w-1.5 h-1.5 bg-[#B8F6DD] inline-block" />Routing</div>
          <h3 className="text-[15px] text-[#F3F6F5] font-medium tracking-[-0.01em]">verxl-fast · verxl-agentic · verxl-slow</h3>
          <p className="text-[12px] text-[#8B989E] max-w-[62ch]">
            Point every app at one of these three model names and choose here which providers and models answer, in order.
            If one fails, is rate limited or busy, the next one takes over. Your own keys cost nothing on verxl.
          </p>
        </div>
        <BonsaiPill queue={queue} />
      </div>

      <div className="flex gap-0 border border-white/10 rounded-[2px] w-fit">
        {(["profiles", "providers", "stats"] as const).map((t) => (
          <button key={t} type="button" onClick={() => setTab(t)}
            className={`px-3 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.12em] ${tab === t ? "bg-[#5F8A7A] text-[#070A0F]" : "text-[#8FA39B] hover:text-[#F3F6F5]"}`}>
            {t}
          </button>
        ))}
      </div>

      {msg && (
        <div className={`text-[12px] px-3 py-2 border rounded-[2px] ${msg.kind === "ok" ? "border-[#7FAE9D]/40 text-[#B8F6DD]" : "border-[#D99A9A]/40 text-[#D99A9A]"}`}>
          {msg.text}
        </div>
      )}

      {tab === "profiles" && (
        <ProfilesTab api={api} providers={providers} profiles={profiles} setProfiles={setProfiles} keys={keys}
          verxlModels={verxlModels} providerModels={providerModels} setMsg={setMsg} />
      )}
      {tab === "providers" && (
        <ProvidersTab api={api} providers={providers} presets={presets} reload={load} setMsg={setMsg}
          setProviderModels={setProviderModels} />
      )}
      {tab === "stats" && <StatsTab api={api} queue={queue} />}

      <UsageSnippet />
    </div>
  );
};

const BonsaiPill: React.FC<{ queue: Queue | null }> = ({ queue }) => {
  const state = !queue ? "unknown" : queue.busy ? "busy" : "idle";
  return (
    <div className="border border-white/10 rounded-[2px] px-3 py-2 min-w-[210px]" title="Bonsai 2.5 27B runs on one GPU slot; requests queue behind each other.">
      <div className={C.label}>Bonsai GPU queue</div>
      <div className="flex items-baseline gap-2 mt-0.5">
        <span className={`w-1.5 h-1.5 inline-block ${state === "busy" ? "bg-[#D99A9A]" : state === "idle" ? "bg-[#B8F6DD]" : "bg-[#65737B]"}`} />
        <span className="text-[12.5px] text-[#F3F6F5]">
          {state === "unknown" ? "unreachable" : state === "idle" ? "free" : `busy ${Math.round(queue!.active_for_s || 0)} s`}
        </span>
        {queue && <span className="font-mono text-[11px] text-[#8B989E]">{queue.waiting} waiting</span>}
      </div>
    </div>
  );
};

// ---------------------------------------------------------------- profiles
const ProfilesTab: React.FC<{
  api: (p: string, i?: RequestInit) => Promise<any>; providers: Provider[]; profiles: Profiles;
  setProfiles: React.Dispatch<React.SetStateAction<Profiles>>; keys: ApiKeyItem[]; verxlModels: string[];
  providerModels: Record<string, { id: string; free: boolean }[]>; setMsg: (m: { kind: "ok" | "err"; text: string } | null) => void;
}> = ({ api, providers, profiles, setProfiles, keys, verxlModels, providerModels, setMsg }) => {
  const [scope, setScope] = useState<string>("");   // "" = account, else api key id
  const [draft, setDraft] = useState<Record<ProfileName, Step[]>>({ fast: [], slow: [], agentic: [] });
  const [saving, setSaving] = useState<ProfileName | null>(null);

  useEffect(() => {
    const src = scope ? profiles.keys[scope] || {} : profiles.account;
    setDraft({ fast: [...(src.fast || [])], slow: [...(src.slow || [])], agentic: [...(src.agentic || [])] });
  }, [scope, profiles]);

  if (!providers.length) {
    return <p className="text-[12px] text-[#8B989E]">Add a provider first (Providers tab): verxl's own models, a key you already have, or any OpenAI-compatible endpoint.</p>;
  }

  const modelsFor = (pid: string) => {
    const p = providers.find((x) => x.id === pid);
    if (!p) return [];
    if (p.preset === "verxl") return verxlModels.map((id) => ({ id, free: false }));
    return providerModels[pid] || [];
  };

  const update = (prof: ProfileName, fn: (steps: Step[]) => Step[]) => setDraft((d) => ({ ...d, [prof]: fn([...d[prof]]) }));

  const save = async (prof: ProfileName) => {
    setSaving(prof);
    try {
      const r = await api("/api/routing/profiles", { method: "PUT", body: JSON.stringify({ profile: prof, api_key_id: scope, steps: draft[prof] }) });
      setProfiles((p) => scope
        ? { ...p, keys: { ...p.keys, [scope]: { ...(p.keys[scope] || {}), [prof]: r.steps } } }
        : { ...p, account: { ...p.account, [prof]: r.steps } });
      setMsg({ kind: "ok", text: `Saved verxl-${prof}${scope ? " for this key" : ""}.` });
    } catch (e: any) {
      setMsg({ kind: "err", text: `Couldn't save: ${e.message}` });
    } finally { setSaving(null); }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className={C.label}>Applies to</span>
        <select className={C.input} value={scope} onChange={(e) => setScope(e.target.value)} id="routing-scope">
          <option value="">All my API keys (account)</option>
          {keys.map((k) => <option key={k.id} value={k.id}>Only key "{k.name}" ({k.key_prefix})</option>)}
        </select>
        {scope && <span className="text-[11px] text-[#8B989E]">An empty profile here falls back to the account's.</span>}
      </div>
      <div className="grid gap-3 lg:grid-cols-3">
        {PROFILES.map((pf) => (
          <div key={pf.id} className="border border-white/10 rounded-[2px] p-3 space-y-2 min-w-0">
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-mono text-[12.5px] text-[#B8F6DD]">{pf.title}</span>
              <span className="font-mono text-[10px] text-[#65737B]">{draft[pf.id].length} step{draft[pf.id].length === 1 ? "" : "s"}</span>
            </div>
            <p className="text-[11.5px] text-[#8B989E]">{pf.hint}</p>
            <ol className="space-y-2">
              {draft[pf.id].map((s, i) => {
                const listId = `models-${pf.id}-${i}`;
                return (
                  <li key={i} className="border border-white/[0.07] rounded-[2px] p-2 space-y-1.5">
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono text-[10px] text-[#65737B] w-4">{i + 1}</span>
                      <select className={`${C.input} flex-1`} value={s.provider_id}
                        onChange={(e) => update(pf.id, (st) => { st[i] = { ...st[i], provider_id: e.target.value }; return st; })}>
                        {providers.map((p) => <option key={p.id} value={p.id}>{p.name}{p.disabled ? " (off)" : ""}</option>)}
                      </select>
                      <button type="button" className={C.btn} aria-label="Move up" disabled={i === 0}
                        onClick={() => update(pf.id, (st) => { [st[i - 1], st[i]] = [st[i], st[i - 1]]; return st; })}>↑</button>
                      <button type="button" className={C.btn} aria-label="Move down" disabled={i === draft[pf.id].length - 1}
                        onClick={() => update(pf.id, (st) => { [st[i + 1], st[i]] = [st[i], st[i + 1]]; return st; })}>↓</button>
                      <button type="button" className={C.btn} aria-label="Remove step"
                        onClick={() => update(pf.id, (st) => st.filter((_, j) => j !== i))}>×</button>
                    </div>
                    <input className={`${C.input} w-full`} list={listId} placeholder="model id, e.g. reflection/beam-free" value={s.model}
                      onChange={(e) => update(pf.id, (st) => { st[i] = { ...st[i], model: e.target.value }; return st; })} />
                    <datalist id={listId}>
                      {modelsFor(s.provider_id).map((m) => <option key={m.id} value={m.id}>{m.free ? "free" : ""}</option>)}
                    </datalist>
                    <label className="flex items-center gap-1.5 text-[11px] text-[#8B989E] cursor-pointer">
                      <input type="checkbox" checked={Boolean(s.skip_if_busy)}
                        onChange={(e) => update(pf.id, (st) => { st[i] = { ...st[i], skip_if_busy: e.target.checked }; return st; })} />
                      If busy, use the next step instead of waiting
                    </label>
                  </li>
                );
              })}
            </ol>
            <div className="flex gap-2">
              <button type="button" className={C.btn}
                onClick={() => update(pf.id, (st) => [...st, { provider_id: providers[0].id, model: "", skip_if_busy: pf.defaultSkip }])}>
                + Step
              </button>
              <button type="button" className={C.btnPrimary} disabled={saving === pf.id} onClick={() => save(pf.id)}>
                {saving === pf.id ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        ))}
      </div>
      <p className="text-[11px] text-[#65737B]">
        Order matters: verxl tries step 1 first. A step that failed most of its recent tries or answers very slowly is moved
        to the end until it recovers. Model suggestions come from each provider's last check (Providers → Check).
      </p>
    </div>
  );
};

// ---------------------------------------------------------------- providers
const ProvidersTab: React.FC<{
  api: (p: string, i?: RequestInit) => Promise<any>; providers: Provider[]; presets: Record<string, Preset>; reload: () => Promise<void>;
  setMsg: (m: { kind: "ok" | "err"; text: string } | null) => void;
  setProviderModels: React.Dispatch<React.SetStateAction<Record<string, { id: string; free: boolean }[]>>>;
}> = ({ api, providers, presets, reload, setMsg, setProviderModels }) => {
  const [preset, setPreset] = useState("kilo");
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [caps, setCaps] = useState({ per_min: "", per_hour: "", per_day: "" });
  const [busy, setBusy] = useState<string | null>(null);
  const [testModel, setTestModel] = useState<Record<string, string>>({});
  const hasVerxl = providers.some((p) => p.preset === "verxl");
  const pre = presets[preset];

  useEffect(() => { setBaseUrl(pre?.base_url || ""); setName(""); }, [preset, pre]);

  const add = async () => {
    setBusy("add");
    try {
      await api("/api/routing/providers", { method: "POST", body: JSON.stringify({ preset, name: name || undefined, base_url: baseUrl, api_key: apiKey, ...caps }) });
      setApiKey(""); setCaps({ per_min: "", per_hour: "", per_day: "" });
      setMsg({ kind: "ok", text: "Provider added. Its key is stored encrypted and is never shown again." });
      await reload();
    } catch (e: any) { setMsg({ kind: "err", text: e.message }); } finally { setBusy(null); }
  };

  const check = async (p: Provider) => {
    setBusy(p.id);
    try {
      const r = await api("/api/routing/test", { method: "POST", body: JSON.stringify({ id: p.id, model: testModel[p.id] || undefined }) });
      if (r.result?.models) setProviderModels((m) => ({ ...m, [p.id]: r.result.models }));
      await reload();
    } catch (e: any) { setMsg({ kind: "err", text: e.message }); } finally { setBusy(null); }
  };

  const patch = async (p: Provider, body: Record<string, unknown>) => {
    try { await api("/api/routing/providers", { method: "PATCH", body: JSON.stringify({ id: p.id, ...body }) }); await reload(); }
    catch (e: any) { setMsg({ kind: "err", text: e.message }); }
  };

  const remove = async (p: Provider) => {
    setBusy(p.id);
    try { await api(`/api/routing/providers?id=${encodeURIComponent(p.id)}`, { method: "DELETE" }); await reload(); setMsg({ kind: "ok", text: `Removed ${p.name} and its profile steps.` }); }
    catch (e: any) { setMsg({ kind: "err", text: e.message }); } finally { setBusy(null); }
  };

  return (
    <div className="space-y-4">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead><tr>
            <th className={C.th}>Provider</th><th className={C.th}>Endpoint</th><th className={C.th}>Key</th>
            <th className={C.th}>Caps min / h / day</th><th className={C.th}>Last check</th><th className={C.th}></th>
          </tr></thead>
          <tbody>
            {providers.map((p) => {
              const t = p.last_test;
              const status = !t ? "not checked" : t.models_error || (t.models_status && t.models_status !== 200) ? `models HTTP ${t.models_status || "error"}`
                : `${t.model_count ?? "?"} models${t.free_count ? `, ${t.free_count} free` : ""}${t.chat_status ? ` · test ${t.chat_status === 200 ? "OK" : "HTTP " + t.chat_status} ${t.chat_ms ? ms(t.chat_ms) : ""}` : ""}`;
              return (
                <tr key={p.id} className={p.disabled ? "opacity-50" : ""}>
                  <td className={C.td}><span className="text-[#F3F6F5]">{p.name}</span><div className="font-mono text-[10px] text-[#65737B]">{p.preset}</div></td>
                  <td className={`${C.td} font-mono text-[11px] break-all`}>{p.preset === "verxl" ? "verxl.com (billed)" : p.base_url}</td>
                  <td className={`${C.td} font-mono text-[11px]`}>{p.has_key ? `••••${p.key_last4}` : p.preset === "verxl" ? "your account" : "none"}</td>
                  <td className={`${C.td} font-mono text-[11px]`}>
                    <CapEditor p={p} onSave={(c) => patch(p, c)} />
                  </td>
                  <td className={`${C.td} text-[11px]`}>{status}{t?.at && <div className="text-[#65737B]">{ago(t.at)}</div>}</td>
                  <td className={`${C.td} whitespace-nowrap`}>
                    <div className="flex gap-1.5 items-center">
                      {p.preset !== "verxl" && (
                        <input className={`${C.input} w-36`} placeholder="model to test (optional)" value={testModel[p.id] || ""}
                          onChange={(e) => setTestModel((m) => ({ ...m, [p.id]: e.target.value }))} />
                      )}
                      {p.preset !== "verxl" && <button type="button" className={C.btn} disabled={busy === p.id} onClick={() => check(p)}>{busy === p.id ? "…" : "Check"}</button>}
                      <button type="button" className={C.btn} onClick={() => patch(p, { disabled: !p.disabled })}>{p.disabled ? "Enable" : "Disable"}</button>
                      <button type="button" className={C.btn} disabled={busy === p.id} onClick={() => remove(p)}>Remove</button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {!providers.length && <tr><td className={C.td} colSpan={6}>No providers yet.</td></tr>}
          </tbody>
        </table>
      </div>

      <div className="border border-white/10 rounded-[2px] p-3 space-y-2">
        <div className={C.label}>Add a provider</div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <select className={C.input} value={preset} onChange={(e) => setPreset(e.target.value)} id="routing-preset">
            {Object.entries(presets).filter(([k]) => k !== "verxl" || !hasVerxl).map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}
          </select>
          <input className={C.input} placeholder={`Name (default: ${pre?.name || ""})`} value={name} onChange={(e) => setName(e.target.value)} />
          {preset !== "verxl" && (
            <input className={C.input} placeholder="https://…/v1" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} disabled={preset !== "custom" && Boolean(pre?.base_url)} />
          )}
          {preset !== "verxl" && (
            <input className={C.input} type="password" autoComplete="off" placeholder={pre?.key_optional ? "API key (optional)" : "API key"} value={apiKey} onChange={(e) => setApiKey(e.target.value)} />
          )}
        </div>
        {preset !== "verxl" && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-[#8B989E]">Your own caps, so a free account isn't overused:</span>
            {(["per_min", "per_hour", "per_day"] as const).map((c) => (
              <input key={c} className={`${C.input} w-24`} inputMode="numeric" placeholder={c.replace("per_", "per ")} value={caps[c]}
                onChange={(e) => setCaps((x) => ({ ...x, [c]: e.target.value.replace(/\D/g, "") }))} />
            ))}
          </div>
        )}
        <div className="flex items-center gap-3">
          <button type="button" className={C.btnPrimary} disabled={busy === "add"} onClick={add}>{busy === "add" ? "Adding…" : "Add provider"}</button>
          {pre?.note && <span className="text-[11px] text-[#65737B]">{pre.note}</span>}
        </div>
      </div>
    </div>
  );
};

const CapEditor: React.FC<{ p: Provider; onSave: (c: Record<string, number | null>) => void }> = ({ p, onSave }) => {
  const [v, setV] = useState({ per_min: p.per_min ?? "", per_hour: p.per_hour ?? "", per_day: p.per_day ?? "" } as Record<string, string | number>);
  const changed = String(v.per_min) !== String(p.per_min ?? "") || String(v.per_hour) !== String(p.per_hour ?? "") || String(v.per_day) !== String(p.per_day ?? "");
  if (p.preset === "verxl") return <span className="text-[#65737B]">—</span>;
  return (
    <div className="flex gap-1 items-center">
      {(["per_min", "per_hour", "per_day"] as const).map((c) => (
        <input key={c} className={`${C.input} w-14 px-1`} inputMode="numeric" placeholder="∞" value={v[c]} aria-label={c}
          onChange={(e) => setV((x) => ({ ...x, [c]: e.target.value.replace(/\D/g, "") }))} />
      ))}
      {changed && <button type="button" className={C.btn} onClick={() => onSave({ per_min: Number(v.per_min) || null, per_hour: Number(v.per_hour) || null, per_day: Number(v.per_day) || null })}>Save</button>}
    </div>
  );
};

// ---------------------------------------------------------------- stats
const StatsTab: React.FC<{ api: (p: string, i?: RequestInit) => Promise<any>; queue: Queue | null }> = ({ api, queue }) => {
  const [hours, setHours] = useState(24);
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(() => {
    api(`/api/routing/stats?hours=${hours}`).then((d) => { setData(d); setErr(null); }).catch((e) => setErr(e.message));
  }, [api, hours]);
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, [load]);

  const timeline = useMemo(() => {
    const byHour = new Map<string, { ok: number; failed: number }>();
    for (const r of data?.timeline || []) {
      const k = String(r.hour);
      const cur = byHour.get(k) || { ok: 0, failed: 0 };
      cur.ok += Number(r.ok); cur.failed += Number(r.failed);
      byHour.set(k, cur);
    }
    return [...byHour.entries()].map(([h, v]) => ({ h, ...v }));
  }, [data]);
  const peak = Math.max(1, ...timeline.map((t) => t.ok + t.failed));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className={C.label}>Window</span>
        {[1, 24, 168, 720].map((h) => (
          <button key={h} type="button" onClick={() => setHours(h)}
            className={`${C.btn} ${hours === h ? "bg-[#5F8A7A] text-[#070A0F] border-[#5F8A7A]" : ""}`}>{h === 1 ? "1 h" : h === 24 ? "24 h" : h === 168 ? "7 d" : "30 d"}</button>
        ))}
        <button type="button" className={C.btn} onClick={load}>Refresh</button>
        {queue && <span className="text-[11px] text-[#8B989E]">Bonsai: {queue.busy ? `busy, ${queue.waiting} waiting` : "free"}</span>}
      </div>
      {err && <div className="text-[12px] text-[#D99A9A]">Couldn't load stats: {err}</div>}
      {data && (
        <>
          {timeline.length > 0 && (
            <div>
              <div className={C.label}>Requests per hour</div>
              <div className="flex items-end gap-[2px] h-20 mt-1 border-b border-white/10" role="img" aria-label="Requests per hour">
                {timeline.map((t) => (
                  <div key={t.h} className="flex-1 flex flex-col justify-end min-w-[3px]" title={`${new Date(t.h).toLocaleString()} · ${t.ok} ok, ${t.failed} failed`}>
                    {t.failed > 0 && <div className="bg-[#D99A9A]" style={{ height: `${(70 * t.failed) / peak}px` }} />}
                    <div className="bg-[#7FAE9D]" style={{ height: `${(70 * t.ok) / peak}px` }} />
                  </div>
                ))}
              </div>
            </div>
          )}

          <Table title="Models" empty="No routed requests in this window."
            head={["Model", "Provider", "Last hour", "Attempts", "Success", "429", "Refused", "Errors", "Timeouts", "Busy", "Held back", "Avg TTFT", "Median", "p90", "Last OK", "Last failure"]}
            rows={(data.models || []).map((m: any) => [
              <span className="font-mono text-[#F3F6F5]">{m.model}</span>, m.provider, n(m.hits_1h), n(m.attempts), pct(Number(m.ok), Number(m.attempts)),
              n(m.rate_limited), n(m.refused), n(m.errors), n(m.timeouts), n(m.busy), n(m.skipped), ms(m.ttft_avg_ms), ms(m.ttft_median_ms), ms(m.ttft_p90_ms),
              ago(m.last_ok), ago(m.last_fail),
            ])} numeric={[2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]} />

          <Table title="Providers and caps" empty="No provider traffic in this window."
            head={["Provider", "Attempts", "Success", "429", "Refused", "Held back", "Your caps min / h / day", "Used min / h / day"]}
            rows={(data.providers || []).map((p: any) => [
              p.provider, n(p.attempts), pct(Number(p.ok), Number(p.attempts)), n(p.rate_limited), n(p.refused), n(p.skipped),
              `${p.per_min ?? "∞"} / ${p.per_hour ?? "∞"} / ${p.per_day ?? "∞"}`, `${n(p.used_min)} / ${n(p.used_hour)} / ${n(p.used_day)}`,
            ])} numeric={[1, 2, 3, 4, 5]} />

          <Table title="Apps" empty="No requests in this window."
            head={["App", "Served", "Failed", "Median latency", "Profiles", "Last request"]}
            rows={(data.apps || []).map((a: any) => [
              <span className="font-mono text-[#F3F6F5]">{a.app}</span>, n(a.served), n(a.failed), ms(a.median_ms),
              (a.profiles || []).filter(Boolean).map((x: string) => `verxl-${x}`).join(", "), ago(a.last),
            ])} numeric={[1, 2, 3]} />

          <Table title="Recent failures" empty="No failures in this window."
            head={["When", "Model", "Outcome", "Detail", "App"]}
            rows={(data.recent_failures || []).map((f: any) => [
              ago(f.created_at), <span className="font-mono">{f.provider}:{f.model ?? "—"}</span>, f.outcome + (f.status_code ? ` (${f.status_code})` : ""),
              <span className="text-[#8B989E] break-all">{f.detail || ""}</span>, f.app,
            ])} />
          <p className="text-[11px] text-[#65737B]">
            TTFT is time to the first byte for streamed calls and to the whole answer otherwise. "Held back" counts steps skipped by
            your caps or a rate-limit cooldown; "Busy" counts steps that moved on because the model was occupied.
            Apps are named by the X-Title header (or HTTP-Referer), otherwise by the API key's name.
          </p>
        </>
      )}
    </div>
  );
};

const n = (v: any) => (v == null ? "—" : Number(v).toLocaleString());

const Table: React.FC<{ title: string; head: string[]; rows: React.ReactNode[][]; empty: string; numeric?: number[] }> = ({ title, head, rows, empty, numeric = [] }) => (
  <div className="space-y-1">
    <div className={C.label}>{title}</div>
    <div className="overflow-x-auto">
      <table className="w-full border-collapse">
        <thead><tr>{head.map((h, i) => <th key={h} className={`${C.th} ${numeric.includes(i) ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.length ? rows.map((r, i) => (
            <tr key={i}>{r.map((c, j) => <td key={j} className={numeric.includes(j) ? C.num : C.td}>{c}</td>)}</tr>
          )) : <tr><td className={C.td} colSpan={head.length}>{empty}</td></tr>}
        </tbody>
      </table>
    </div>
  </div>
);

const UsageSnippet: React.FC = () => (
  <div className="border-t border-white/10 pt-3 space-y-1.5">
    <div className={C.label}>Use it</div>
    <pre className="bg-[#070A0F] border border-white/10 rounded-[2px] p-3 text-[11.5px] text-[#C9D3D1] font-mono overflow-x-auto">{`curl https://verxl.com/v1/chat/completions \\
  -H "Authorization: Bearer $VERXL_API_KEY" \\
  -H "X-Title: my-app" \\
  -d '{"model": "verxl-fast", "messages": [{"role": "user", "content": "Hi"}]}'`}</pre>
    <p className="text-[11px] text-[#65737B]">Swap verxl-fast for verxl-agentic or verxl-slow. The answer's X-Verxl-Served-By header says which model replied.</p>
  </div>
);
