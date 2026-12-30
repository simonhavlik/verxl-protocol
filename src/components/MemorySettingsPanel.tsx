// Shared full Memory provider configuration panel used in Chat Settings, Code Settings, and Console Settings.
import React, { useState } from "react";
import { Check, AlertTriangle, RefreshCw } from "lucide-react";

export type MemoryProviderId = "honcho" | "mem0" | "supermemory" | "hindsight" | "custom";
export type MemoryBudget = "auto" | "compact" | "standard" | "full";

export interface MemorySettingsState {
  enabled: boolean;
  provider: MemoryProviderId;
  urls: string[];
  workspace: string;
  peer: string;
  aiPeer: string;
  apiKey: string;
  autoRecall?: boolean;
  autoCapture?: boolean;
  includeProfile?: boolean;
  contextBudget?: MemoryBudget;
  topK?: number;
  dialectic?: boolean;
  captureUrl?: string;
}

const PROVIDERS: {
  id: MemoryProviderId;
  name: string;
  sub: string;
  defaultUrl: string;
  wsLabel?: string;
  wsPlaceholder?: string;
  peerLabel?: string;
  peerPlaceholder?: string;
  aiLabel?: string;
  dialecticLabel?: string;
  dialecticHint?: string;
}[] = [
  {
    id: "honcho",
    name: "Honcho",
    sub: "Dialectical user modeling & cross-session memory",
    defaultUrl: "https://api.honcho.dev",
    wsLabel: "Workspace",
    wsPlaceholder: "hermes",
    peerLabel: "Your peer",
    peerPlaceholder: "user",
    aiLabel: "AI peer",
    dialecticLabel: "Dialectic reasoning",
    dialecticHint: "Query Honcho's dialectic peer chat on top of semantic conclusions.",
  },
  {
    id: "mem0",
    name: "Mem0",
    sub: "Managed fact extraction & semantic memory",
    defaultUrl: "https://api.mem0.ai",
    wsLabel: "App ID (optional)",
    wsPlaceholder: "verxl",
    peerLabel: "User ID",
    peerPlaceholder: "user",
  },
  {
    id: "supermemory",
    name: "Supermemory",
    sub: "High-speed document & context search",
    defaultUrl: "https://api.supermemory.ai",
    wsLabel: "Container tag",
    wsPlaceholder: "personal",
    peerLabel: "User tag",
    peerPlaceholder: "user",
  },
  {
    id: "hindsight",
    name: "Hindsight",
    sub: "Structured facts, entities & reflection graphs",
    defaultUrl: "http://localhost:8888",
    wsLabel: "Bank ID",
    wsPlaceholder: "default",
    dialecticLabel: "High recall budget",
    dialecticHint: "Use Hindsight's high recall budget for deeper graph traversal.",
  },
  {
    id: "custom",
    name: "Custom HTTP",
    sub: "Your own recall & capture webhooks",
    defaultUrl: "",
    wsLabel: "Workspace / namespace",
    wsPlaceholder: "default",
    peerLabel: "User / peer",
    peerPlaceholder: "user",
  },
];

const BUDGETS: { id: MemoryBudget; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "Scales by model size (<40K compact, 40-128K standard, 128K+ full)" },
  { id: "compact", label: "Compact", hint: "~900 chars, top 3 recalls (best for small/fast models)" },
  { id: "standard", label: "Standard", hint: "~2.2K chars, profile + top 5 recalls" },
  { id: "full", label: "Full", hint: "~4.5K chars, full peer card + representation + top 8 recalls" },
];

export const MemorySettingsPanel: React.FC<{
  value: MemorySettingsState;
  onChange: (next: MemorySettingsState) => void;
  token?: string | null;
}> = ({ value, onChange, token }) => {
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string; sample?: string } | null>(null);

  const meta = PROVIDERS.find((p) => p.id === value.provider) || PROVIDERS[0];
  const update = (patch: Partial<MemorySettingsState>) => onChange({ ...value, ...patch });

  const switchProvider = (id: MemoryProviderId) => {
    const nextMeta = PROVIDERS.find((p) => p.id === id)!;
    const prevMeta = PROVIDERS.find((p) => p.id === value.provider);
    const keepUrls =
      value.urls.length > 0 &&
      prevMeta &&
      !(value.urls.length === 1 && value.urls[0] === prevMeta.defaultUrl);
    update({
      provider: id,
      urls: keepUrls ? value.urls : nextMeta.defaultUrl ? [nextMeta.defaultUrl] : [],
    });
    setTestResult(null);
  };

  const runTest = async () => {
    if (!token) {
      setTestResult({ ok: false, msg: "Sign in first to test your memory connection." });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const r = await fetch("/api/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: "test", override: value }),
      });
      const j: any = await r.json().catch(() => ({}));
      if (j.ok) {
        setTestResult({
          ok: true,
          msg: `Connected via ${j.endpoint || value.provider} (${j.latencyMs ?? 0} ms · ${j.count ?? 0} items)`,
          sample: j.sample,
        });
      } else {
        setTestResult({ ok: false, msg: j.error || `Connection failed (HTTP ${r.status})` });
      }
    } catch (e: any) {
      setTestResult({ ok: false, msg: String(e?.message || e) });
    } finally {
      setTesting(false);
    }
  };

  const toggleBtn = (on: boolean, onClick: () => void, label: string, hint: string) => (
    <div className="flex items-center justify-between gap-4 border border-white/[0.07] bg-[#0b1117] px-3 py-2.5">
      <div className="min-w-0">
        <div className="text-[12px] text-white">{label}</div>
        <div className="mt-0.5 text-[11px] leading-snug text-[#7e8c92]">{hint}</div>
      </div>
      <button
        type="button"
        onClick={onClick}
        className={`shrink-0 border px-2.5 py-1 font-mono text-[10px] transition ${
          on
            ? "border-[#b8f6dd]/60 bg-[#b8f6dd]/10 text-[#b8f6dd]"
            : "border-white/[0.12] text-[#8b989e] hover:text-white"
        }`}
      >
        {on ? "On" : "Off"}
      </button>
    </div>
  );

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="text-[13px] font-medium text-white">Persistent memory</div>
          <p className="mt-1 max-w-lg text-[11.5px] leading-relaxed text-[#8b989e]">
            Shared across Verxl Chat (web &amp; phone) and Verxl Code (<span className="font-mono text-[#c9d4d8]">pi-rust</span> on all your machines). Recalls context before replies and captures turns automatically.
          </p>
        </div>
        <button
          type="button"
          onClick={() => update({ enabled: !value.enabled })}
          className={`shrink-0 border px-3 py-1.5 font-mono text-[10px] transition ${
            value.enabled
              ? "border-[#b8f6dd]/60 bg-[#b8f6dd]/10 text-[#b8f6dd]"
              : "border-white/[0.12] text-[#8b989e] hover:text-white"
          }`}
        >
          {value.enabled ? "Enabled" : "Disabled"}
        </button>
      </div>

      {/* Provider selector */}
      <div>
        <div className="mb-1.5 text-[11px] text-[#8b989e]">Memory provider</div>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          {PROVIDERS.map((p) => {
            const on = value.provider === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => switchProvider(p.id)}
                className={`border px-2.5 py-2 text-left transition ${
                  on
                    ? "border-[#b8f6dd]/60 bg-[#b8f6dd]/[0.07] text-white"
                    : "border-white/[0.08] bg-[#0b1117]/60 text-[#9aa7ad] hover:border-white/20 hover:text-white"
                }`}
              >
                <div className="text-[12px] font-medium">{p.name}</div>
                <div className="mt-0.5 line-clamp-1 text-[10.5px] text-[#65737b]">{p.sub}</div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Connection fields */}
      <div className="space-y-3 border-t border-white/[0.07] pt-4">
        <div>
          <label className="block text-[11px] text-[#8b989e]">
            {value.provider === "honcho"
              ? "Endpoint URLs (comma-separated fallback: LAN / Tailscale first, public HTTPS last)"
              : value.provider === "custom"
              ? "Recall endpoint URL (POST JSON or GET)"
              : `${meta.name} base URL`}
          </label>
          <input
            value={(value.urls || []).join(", ")}
            onChange={(e) =>
              update({
                urls: e.target.value
                  .split(",")
                  .map((u) => u.trim())
                  .filter(Boolean),
              })
            }
            placeholder={meta.defaultUrl || "https://memory.example.com/recall"}
            className="mt-1.5 w-full border border-white/[0.09] bg-[#0b1117] px-3 py-2 font-mono text-[11px] text-white placeholder-[#65737b] outline-none focus:border-[#b8f6dd]/50"
          />
        </div>

        {value.provider === "custom" && (
          <div>
            <label className="block text-[11px] text-[#8b989e]">Capture endpoint URL (optional POST after each turn)</label>
            <input
              value={value.captureUrl || ""}
              onChange={(e) => update({ captureUrl: e.target.value })}
              placeholder="https://memory.example.com/capture"
              className="mt-1.5 w-full border border-white/[0.09] bg-[#0b1117] px-3 py-2 font-mono text-[11px] text-white placeholder-[#65737b] outline-none focus:border-[#b8f6dd]/50"
            />
          </div>
        )}

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {meta.wsLabel && (
            <div>
              <label className="block text-[11px] text-[#8b989e]">{meta.wsLabel}</label>
              <input
                value={value.workspace}
                onChange={(e) => update({ workspace: e.target.value })}
                placeholder={meta.wsPlaceholder}
                className="mt-1 w-full border border-white/[0.09] bg-[#0b1117] px-3 py-2 font-mono text-[11px] text-white outline-none focus:border-[#b8f6dd]/50"
              />
            </div>
          )}
          {meta.peerLabel && (
            <div>
              <label className="block text-[11px] text-[#8b989e]">{meta.peerLabel}</label>
              <input
                value={value.peer}
                onChange={(e) => update({ peer: e.target.value })}
                placeholder={meta.peerPlaceholder}
                className="mt-1 w-full border border-white/[0.09] bg-[#0b1117] px-3 py-2 font-mono text-[11px] text-white outline-none focus:border-[#b8f6dd]/50"
              />
            </div>
          )}
          {meta.aiLabel && (
            <div>
              <label className="block text-[11px] text-[#8b989e]">{meta.aiLabel}</label>
              <input
                value={value.aiPeer}
                onChange={(e) => update({ aiPeer: e.target.value })}
                placeholder="opencode"
                className="mt-1 w-full border border-white/[0.09] bg-[#0b1117] px-3 py-2 font-mono text-[11px] text-white outline-none focus:border-[#b8f6dd]/50"
              />
            </div>
          )}
        </div>

        <div>
          <label className="block text-[11px] text-[#8b989e]">
            API key {value.provider === "honcho" ? "(encrypted at rest; used for cloud or public HTTPS fallback)" : "(encrypted at rest)"}
          </label>
          <input
            type="password"
            value={value.apiKey}
            onChange={(e) => update({ apiKey: e.target.value })}
            placeholder="Paste API key or leave blank for unauthenticated local server"
            className="mt-1 w-full border border-white/[0.09] bg-[#0b1117] px-3 py-2 font-mono text-[11px] text-white placeholder-[#65737b] outline-none focus:border-[#b8f6dd]/50"
          />
        </div>
      </div>

      {/* Behavior & context budget switches */}
      <div className="space-y-2.5 border-t border-white/[0.07] pt-4">
        <div className="text-[12px] font-medium text-white">Behavior &amp; context size</div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {toggleBtn(
            value.autoRecall !== false,
            () => update({ autoRecall: value.autoRecall === false }),
            "Turn recall",
            "Inject relevant memories before each reply."
          )}
          {toggleBtn(
            value.autoCapture !== false,
            () => update({ autoCapture: value.autoCapture === false }),
            "Auto capture",
            "Send your messages and replies back to memory."
          )}
          {toggleBtn(
            value.includeProfile !== false,
            () => update({ includeProfile: value.includeProfile === false }),
            "Session profile",
            "Load user card / representation on session start."
          )}
          {meta.dialecticLabel &&
            toggleBtn(
              Boolean(value.dialectic),
              () => update({ dialectic: !value.dialectic }),
              meta.dialecticLabel,
              meta.dialecticHint || ""
            )}
        </div>

        <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-[1fr_auto]">
          <div>
            <div className="mb-1.5 text-[11px] text-[#8b989e]">Context injection size</div>
            <div className="grid grid-cols-4 gap-1">
              {BUDGETS.map((b) => {
                const on = (value.contextBudget || "auto") === b.id;
                return (
                  <button
                    key={b.id}
                    type="button"
                    title={b.hint}
                    onClick={() => update({ contextBudget: b.id })}
                    className={`border py-1.5 font-mono text-[10px] transition ${
                      on
                        ? "border-[#b8f6dd]/60 bg-[#b8f6dd]/10 text-[#b8f6dd]"
                        : "border-white/[0.08] text-[#8b989e] hover:text-white"
                    }`}
                  >
                    {b.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-1 text-[10.5px] text-[#65737b]">
              {BUDGETS.find((b) => b.id === (value.contextBudget || "auto"))?.hint}
            </p>
          </div>
          <div>
            <div className="mb-1.5 text-[11px] text-[#8b989e]">Max recalls</div>
            <select
              value={value.topK || 5}
              onChange={(e) => update({ topK: Number(e.target.value) })}
              className="h-[31px] border border-white/[0.09] bg-[#0b1117] px-2.5 font-mono text-[11px] text-white outline-none focus:border-[#b8f6dd]/50"
            >
              {[2, 3, 5, 8, 12].map((n) => (
                <option key={n} value={n}>
                  Top {n}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Live test */}
      <div className="flex flex-wrap items-center gap-3 border-t border-white/[0.07] pt-4">
        <button
          type="button"
          onClick={() => void runTest()}
          disabled={testing}
          className="inline-flex items-center gap-1.5 border border-[#b8f6dd]/35 px-3 py-1.5 font-mono text-[10.5px] text-[#b8f6dd] transition hover:border-[#b8f6dd] disabled:opacity-40"
        >
          <RefreshCw className={`h-3 w-3 ${testing ? "animate-spin" : ""}`} />
          <span>{testing ? "Testing…" : "Test connection"}</span>
        </button>
        {testResult && (
          <div
            className={`flex min-w-0 flex-1 items-start gap-2 text-[11.5px] ${
              testResult.ok ? "text-[#b8f6dd]" : "text-[#d99a9a]"
            }`}
          >
            {testResult.ok ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
            <div className="min-w-0">
              <div>{testResult.msg}</div>
              {testResult.sample && <div className="mt-0.5 truncate text-[10.5px] text-[#8b989e]">{testResult.sample}</div>}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
