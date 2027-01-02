// Unified Remote MCP server manager shared between Console → Settings and Chat → Settings.
// Supports 1-click verified presets, enable/disable toggles, optional encrypted Bearer tokens,
// and live Test & Tool Discovery via /api/mcp/proxy.
import React, { useState } from "react";
import { Check, ChevronDown, ChevronRight, KeyRound, Plus, RefreshCw, Server, Trash2, Wrench } from "lucide-react";

export interface McpToolItem {
  name: string;
  description?: string;
  inputSchema?: any;
}

export interface McpConnectionItem {
  name: string;
  url: string;
  enabled?: boolean;
  token?: string;
  hasToken?: boolean;
  clearToken?: boolean;
  tools?: McpToolItem[];
  lastTestedAt?: number;
}

export const MCP_PRESETS: { name: string; url: string; hint: string }[] = [
  { name: "Verxl MCP", url: "https://verxl.com/mcp", hint: "Models, Smartness Tiers, routes, usage, web search" },
  { name: "DeepWiki", url: "https://mcp.deepwiki.com/mcp", hint: "Live docs and Q&A for public GitHub repositories" },
  { name: "Context7", url: "https://mcp.context7.com/mcp", hint: "Up-to-date documentation for software libraries" },
];

type TestState = {
  loading?: boolean;
  ok?: boolean;
  latencyMs?: number;
  error?: string;
  serverName?: string;
};

export const McpSettingsPanel: React.FC<{
  value: McpConnectionItem[];
  token: string | null;
  onChange: (next: McpConnectionItem[]) => void;
}> = ({ value, token, onChange }) => {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [authToken, setAuthToken] = useState("");
  const [showAuth, setShowAuth] = useState(false);
  const [testMap, setTestMap] = useState<Record<string, TestState>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [editingTokenUrl, setEditingTokenUrl] = useState<string | null>(null);
  const [editTokenDraft, setEditTokenDraft] = useState("");

  const testServer = async (conn: McpConnectionItem, listOverride?: McpConnectionItem[]) => {
    if (!token) {
      setTestMap((m) => ({ ...m, [conn.url]: { ok: false, error: "Sign in to test remote MCP servers." } }));
      return;
    }
    setTestMap((m) => ({ ...m, [conn.url]: { loading: true } }));
    try {
      const res = await fetch("/api/mcp/proxy", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          action: "test",
          url: conn.url,
          ...(conn.token ? { token: conn.token } : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as any;
      if (!res.ok || !data.ok) {
        setTestMap((m) => ({
          ...m,
          [conn.url]: { ok: false, latencyMs: data.latencyMs, error: data.error || `HTTP ${res.status}` },
        }));
        return;
      }
      const tools: McpToolItem[] = Array.isArray(data.tools) ? data.tools : [];
      const base = listOverride ?? value;
      const updated = base.map((c) =>
        c.url === conn.url
          ? {
              ...c,
              name: c.name === c.url && data.serverInfo?.name ? String(data.serverInfo.name) : c.name,
              tools,
              lastTestedAt: Date.now(),
            }
          : c
      );
      onChange(updated);
      setTestMap((m) => ({
        ...m,
        [conn.url]: {
          ok: true,
          latencyMs: data.latencyMs,
          serverName: data.serverInfo?.name,
        },
      }));
      if (tools.length > 0) setExpanded((e) => ({ ...e, [conn.url]: true }));
    } catch (err: any) {
      setTestMap((m) => ({
        ...m,
        [conn.url]: { ok: false, error: err?.message || "Connection failed" },
      }));
    }
  };

  const addServer = (rawName: string, rawUrl: string, rawTok = "") => {
    const cleanUrl = rawUrl.trim();
    if (!/^https:\/\//.test(cleanUrl)) return;
    const cleanTok = rawTok.trim();
    const item: McpConnectionItem = {
      name: rawName.trim() || cleanUrl.replace(/^https:\/\//, "").split("/")[0],
      url: cleanUrl,
      enabled: true,
      ...(cleanTok ? { token: cleanTok, hasToken: true } : { hasToken: false }),
    };
    const next = [...value.filter((x) => x.url !== cleanUrl), item];
    onChange(next);
    if (token) void testServer(item, next);
  };

  const toggleEnabled = (targetUrl: string) => {
    onChange(value.map((c) => (c.url === targetUrl ? { ...c, enabled: c.enabled === false } : c)));
  };

  const removeServer = (targetUrl: string) => {
    onChange(value.filter((c) => c.url !== targetUrl));
  };

  const saveEditedToken = (targetUrl: string, newTok: string) => {
    const clean = newTok.trim();
    onChange(
      value.map((c) =>
        c.url === targetUrl
          ? clean
            ? { ...c, token: clean, hasToken: true, clearToken: false }
            : { ...c, token: "", hasToken: false, clearToken: true }
          : c
      )
    );
    setEditingTokenUrl(null);
    setEditTokenDraft("");
  };

  const existingUrls = new Set(value.map((c) => c.url));
  const enabledToolTotal = value
    .filter((c) => c.enabled !== false)
    .reduce((sum, c) => sum + (c.tools?.length || 0), 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <div className="text-[13.5px] font-medium text-white">Remote MCP servers</div>
          <p className="mt-0.5 text-[12px] text-[#8b989e]">
            Streamable HTTP servers wired into Verxl Chat and synced to Verxl Code. Tools run on demand during chat.
          </p>
        </div>
        {enabledToolTotal > 0 && (
          <span className="inline-flex items-center gap-1.5 border border-[#b8f6dd]/30 bg-[#b8f6dd]/10 px-2 py-0.5 font-mono text-[10.5px] text-[#b8f6dd]">
            <Wrench className="h-3 w-3" />
            {enabledToolTotal} tool{enabledToolTotal === 1 ? "" : "s"} active
          </span>
        )}
      </div>

      {/* 1-click verified presets */}
      <div>
        <div className="mb-1.5 text-[11px] text-[#65737b]">Quick add</div>
        <div className="grid gap-1.5 sm:grid-cols-3">
          {MCP_PRESETS.map((pre) => {
            const added = existingUrls.has(pre.url);
            return (
              <button
                key={pre.url}
                type="button"
                disabled={added}
                onClick={() => addServer(pre.name, pre.url)}
                className={`flex flex-col items-start rounded-[3px] border px-3 py-2 text-left transition ${
                  added
                    ? "border-[#b8f6dd]/25 bg-[#b8f6dd]/[0.04] opacity-75"
                    : "border-white/10 bg-[#0b1117] hover:border-[#b8f6dd]/45"
                }`}
              >
                <span className="flex w-full items-center justify-between gap-2 text-[12px] text-white">
                  <span className="font-medium">{pre.name}</span>
                  {added ? (
                    <Check className="h-3.5 w-3.5 text-[#b8f6dd]" />
                  ) : (
                    <Plus className="h-3.5 w-3.5 text-[#8b989e]" />
                  )}
                </span>
                <span className="mt-0.5 text-[11px] leading-snug text-[#7e8c92]">{pre.hint}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Connected servers list */}
      <div className="space-y-2">
        {value.length === 0 ? (
          <div className="border border-dashed border-white/[0.09] px-4 py-5 text-center">
            <Server className="mx-auto h-4 w-4 text-[#65737b]" />
            <p className="mt-1.5 text-[12px] text-[#8b989e]">No MCP servers connected yet. Pick a preset above or add any HTTPS endpoint.</p>
          </div>
        ) : (
          value.map((c) => {
            const on = c.enabled !== false;
            const st = testMap[c.url];
            const tools = c.tools || [];
            const isExp = Boolean(expanded[c.url]);
            return (
              <div
                key={c.url}
                className={`rounded-[3px] border bg-[#0b1117] transition ${
                  on ? "border-white/[0.1]" : "border-white/[0.05] opacity-60"
                }`}
              >
                <div className="flex flex-wrap items-center gap-2.5 px-3 py-2.5">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label={`Toggle ${c.name}`}
                    onClick={() => toggleEnabled(c.url)}
                    className={`relative h-4 w-7 shrink-0 rounded-full transition ${on ? "bg-[#b8f6dd]" : "bg-white/15"}`}
                  >
                    <span
                      className={`absolute top-[2px] h-3 w-3 rounded-full bg-[#070a0f] transition-all ${
                        on ? "left-[14px]" : "left-[2px]"
                      }`}
                    />
                  </button>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[12.5px] font-medium text-white">{c.name}</span>
                      {(c.hasToken || c.token) && (
                        <span className="inline-flex items-center gap-0.5 border border-white/10 px-1 py-0.5 font-mono text-[9.5px] text-[#9ab8d9]">
                          <KeyRound className="h-2.5 w-2.5" />
                          Bearer
                        </span>
                      )}
                      {tools.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setExpanded((e) => ({ ...e, [c.url]: !e[c.url] }))}
                          className="inline-flex items-center gap-0.5 bg-[#b8f6dd]/12 px-1.5 py-0.5 font-mono text-[10px] text-[#b8f6dd] hover:bg-[#b8f6dd]/20"
                        >
                          {isExp ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                          {tools.length} tool{tools.length === 1 ? "" : "s"}
                        </button>
                      )}
                      {st?.ok && (
                        <span className="font-mono text-[10px] text-[#b8f6dd]">
                          ● ok{st.latencyMs ? ` · ${st.latencyMs}ms` : ""}
                        </span>
                      )}
                    </div>
                    <div className="truncate font-mono text-[11px] text-[#65737b]">{c.url}</div>
                    {st?.error && <div className="mt-1 text-[11px] text-[#d99a9a]">{st.error}</div>}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      disabled={Boolean(st?.loading)}
                      onClick={() => void testServer(c)}
                      className="inline-flex items-center gap-1 border border-white/15 px-2 py-1 font-mono text-[10.5px] text-[#c9d4d1] hover:border-[#b8f6dd]/50 hover:text-white disabled:opacity-50"
                      title="Connect and discover available tools"
                    >
                      <RefreshCw className={`h-3 w-3 ${st?.loading ? "animate-spin" : ""}`} />
                      <span>{st?.loading ? "Testing…" : "Test"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingTokenUrl(editingTokenUrl === c.url ? null : c.url);
                        setEditTokenDraft("");
                      }}
                      className="p-1 text-[#65737b] hover:text-white"
                      title="Set or clear Bearer token"
                      aria-label="Bearer token"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeServer(c.url)}
                      className="p-1 text-[#65737b] hover:text-[#d99a9a]"
                      title="Remove server"
                      aria-label="Remove server"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {editingTokenUrl === c.url && (
                  <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] bg-[#070a0f] px-3 py-2">
                    <input
                      type="password"
                      value={editTokenDraft}
                      onChange={(e) => setEditTokenDraft(e.target.value)}
                      placeholder={c.hasToken ? "Enter new Bearer token (or leave blank to clear)" : "Bearer token (encrypted at rest)"}
                      className="min-w-[180px] flex-1 border border-white/15 bg-[#0b1117] px-2.5 py-1 font-mono text-[11px] text-white outline-none focus:border-[#b8f6dd]/50"
                    />
                    <button
                      type="button"
                      onClick={() => saveEditedToken(c.url, editTokenDraft)}
                      className="bg-[#b8f6dd] px-2.5 py-1 text-[11px] font-medium text-[#07110d]"
                    >
                      {editTokenDraft.trim() ? "Save token" : "Clear token"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingTokenUrl(null)}
                      className="px-2 py-1 text-[11px] text-[#8b989e] hover:text-white"
                    >
                      Cancel
                    </button>
                  </div>
                )}

                {isExp && tools.length > 0 && (
                  <div className="border-t border-white/[0.06] bg-[#070a0f]/80 px-3 py-2">
                    <div className="grid gap-1 sm:grid-cols-2">
                      {tools.map((t) => (
                        <div key={t.name} className="rounded-[2px] border border-white/[0.05] bg-[#0a0f14] px-2 py-1.5">
                          <div className="truncate font-mono text-[11px] text-[#b8f6dd]">{t.name}</div>
                          {t.description && (
                            <div className="mt-0.5 line-clamp-2 text-[10.5px] leading-snug text-[#7e8c92]">{t.description}</div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Add custom HTTPS MCP server */}
      <div className="space-y-2 border-t border-white/[0.07] pt-4">
        <div className="flex items-center justify-between">
          <span className="text-[12px] font-medium text-white">Add custom HTTPS MCP server</span>
          <button
            type="button"
            onClick={() => setShowAuth((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] text-[#8b989e] hover:text-white"
          >
            <KeyRound className="h-3 w-3" />
            <span>{showAuth ? "Hide auth token" : "Optional Bearer token"}</span>
          </button>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1.7fr_auto]">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Name (optional)"
            className="border border-white/[0.09] bg-[#0b1117] px-3 py-2 text-[12px] text-white outline-none focus:border-[#b8f6dd]/50"
          />
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://mcp.example.com/mcp"
            className="border border-white/[0.09] bg-[#0b1117] px-3 py-2 font-mono text-[12px] text-white outline-none focus:border-[#b8f6dd]/50"
          />
          <button
            type="button"
            disabled={!/^https:\/\//.test(url.trim())}
            onClick={() => {
              addServer(name, url, authToken);
              setName("");
              setUrl("");
              setAuthToken("");
              setShowAuth(false);
            }}
            className="bg-[#b8f6dd] px-3.5 py-2 text-[12px] font-medium text-[#07110d] hover:bg-white disabled:bg-white/10 disabled:text-[#65737b]"
          >
            Add &amp; test
          </button>
        </div>
        {showAuth && (
          <input
            type="password"
            value={authToken}
            onChange={(e) => setAuthToken(e.target.value)}
            placeholder="Bearer token (encrypted at rest)"
            className="w-full border border-white/[0.09] bg-[#0b1117] px-3 py-2 font-mono text-[12px] text-white outline-none focus:border-[#b8f6dd]/50"
          />
        )}
      </div>
    </div>
  );
};
