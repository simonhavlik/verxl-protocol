// Client-side memory helper: calls /api/memory on Cloudflare edge first, and automatically falls back
// to direct browser/WebView HTTPS calls when the user's memory endpoint is a bare IP or local/LAN server
// (which Cloudflare Workers blocks with error 1003).
import type { MemorySettingsState } from "../components/MemorySettingsPanel";

function directUrlsFor(cfg: MemorySettingsState): string[] {
  const raw = (cfg.urls || []).map((u) => u.trim().replace(/\/+$/, "")).filter(Boolean);
  // From an https:// page, prefer https:// URLs first (to avoid mixed-content blocks in browsers),
  // then localhost/http fallbacks.
  const https = raw.filter((u) => u.startsWith("https://"));
  const rest = raw.filter((u) => !u.startsWith("https://"));
  return [...https, ...rest];
}

function budgetLimits(budget: MemorySettingsState["contextBudget"], contextTokens: number, requestedTopK: number) {
  let eff: "compact" | "standard" | "full" = "standard";
  if (budget === "compact" || budget === "standard" || budget === "full") eff = budget;
  else if (contextTokens > 0 && contextTokens < 40_000) eff = "compact";
  else if (contextTokens >= 128_000) eff = "full";
  if (eff === "compact") return { maxChars: 900, reprChars: 450, cardMax: 6, topK: Math.min(requestedTopK, 3) };
  if (eff === "full") return { maxChars: 4500, reprChars: 2400, cardMax: 18, topK: Math.max(requestedTopK, 6) };
  return { maxChars: 2200, reprChars: 1100, cardMax: 12, topK: Math.min(requestedTopK, 6) };
}

async function directHoncho(cfg: MemorySettingsState, apiPath: string, method: string, body?: unknown, timeoutMs = 6000) {
  const urls = directUrlsFor(cfg);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  let lastErr = "No reachable Honcho URL";
  for (const base of urls) {
    try {
      const r = await fetch(`${base}${apiPath}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await r.text().catch(() => "");
      let data: any = null;
      try { data = text ? JSON.parse(text) : null; } catch {}
      if (r.ok) return { ok: true as const, data, endpoint: base, status: r.status };
      lastErr = `HTTP ${r.status}: ${text.slice(0, 140)}`;
      if (r.status === 404) return { ok: false as const, status: 404, error: lastErr, endpoint: base };
    } catch (e: any) {
      lastErr = String(e?.message || e);
    }
  }
  return { ok: false as const, status: 0, error: lastErr, endpoint: urls[0] || "" };
}

export async function testMemoryConnection(token: string, cfg: MemorySettingsState): Promise<{ ok: boolean; msg: string; sample?: string }> {
  const t0 = Date.now();
  try {
    const r = await fetch("/api/memory", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: "test", override: cfg }),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!j.clientFallback) {
      if (j.ok) {
        return { ok: true, msg: `Connected via ${j.endpoint || cfg.provider} (${j.latencyMs ?? 0} ms · ${j.count ?? 0} items)`, sample: j.sample };
      }
      return { ok: false, msg: j.error || `Connection failed (HTTP ${r.status})` };
    }
  } catch {}

  // Direct client fallback (bare IP HTTPS / self-hosted LAN)
  if (cfg.provider === "honcho") {
    const ws = encodeURIComponent(cfg.workspace || "default");
    const peer = encodeURIComponent(cfg.peer || "user");
    const probe = await directHoncho(cfg, `/v3/workspaces/${ws}/peers/${peer}/context?target=${peer}`, "GET", undefined, 6000);
    if (probe.ok) {
      const card = Array.isArray(probe.data?.peer_card) ? probe.data.peer_card : [];
      const repr = typeof probe.data?.representation === "string" ? probe.data.representation : "";
      return {
        ok: true,
        msg: `Connected directly to ${probe.endpoint} (${Date.now() - t0} ms · ${card.length} card items)`,
        sample: String(card[0] || repr || "Connected.").slice(0, 180),
      };
    }
    return { ok: false, msg: probe.error };
  }
  const base = directUrlsFor(cfg)[0];
  if (!base) return { ok: false, msg: "No endpoint URL configured." };
  try {
    const headers: Record<string, string> = {};
    if (cfg.apiKey) headers.Authorization = cfg.provider === "mem0" ? `Token ${cfg.apiKey}` : `Bearer ${cfg.apiKey}`;
    const r = await fetch(base, { headers, signal: AbortSignal.timeout(5000) });
    return { ok: r.ok || r.status < 500, msg: `Direct check ${base} returned HTTP ${r.status} (${Date.now() - t0} ms)` };
  } catch (e: any) {
    return { ok: false, msg: String(e?.message || e) };
  }
}

export async function recallMemoryForChat(
  token: string,
  cfg: MemorySettingsState,
  opts: { sessionId: string; query: string; isFirstTurn: boolean; contextTokens: number; signal?: AbortSignal }
): Promise<string> {
  if (!cfg.enabled || (cfg.autoRecall === false && cfg.includeProfile === false)) return "";
  try {
    const r = await fetch("/api/memory", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        action: "recall",
        sessionId: opts.sessionId,
        query: opts.query,
        isFirstTurn: opts.isFirstTurn,
        contextTokens: opts.contextTokens,
      }),
      signal: opts.signal,
    });
    const j: any = await r.json().catch(() => ({}));
    if (!j.clientFallback) return j?.text ? String(j.text) : "";
  } catch {
    return "";
  }

  // Direct client fallback for bare IP / self-hosted Honcho
  if (cfg.provider === "honcho") {
    const ws = encodeURIComponent(cfg.workspace || "default");
    const peer = cfg.peer || "user";
    const aiPeer = cfg.aiPeer || "assistant";
    const lim = budgetLimits(cfg.contextBudget, opts.contextTokens, cfg.topK || 5);
    const parts: string[] = [];
    const jobs: Promise<void>[] = [];
    if (cfg.includeProfile !== false && opts.isFirstTurn) {
      jobs.push(
        (async () => {
          const r = await directHoncho(cfg, `/v3/workspaces/${ws}/peers/${encodeURIComponent(peer)}/context?target=${encodeURIComponent(peer)}`, "GET", undefined, 4500);
          if (!r.ok) return;
          const card = Array.isArray(r.data?.peer_card) ? r.data.peer_card.filter((x: any) => typeof x === "string" && x.trim()) : [];
          const repr = typeof r.data?.representation === "string" ? r.data.representation.trim() : "";
          const lines: string[] = [];
          if (card.length) lines.push("Profile:\n" + card.slice(0, lim.cardMax).map((x: string) => `- ${x.trim()}`).join("\n"));
          if (repr) lines.push("Recent representation:\n" + repr.slice(0, lim.reprChars));
          if (lines.length) parts.unshift(lines.join("\n\n"));
        })()
      );
    }
    if (cfg.autoRecall !== false && opts.query.trim().length >= 6) {
      jobs.push(
        (async () => {
          const r = await directHoncho(cfg, `/v3/workspaces/${ws}/conclusions/query`, "POST", {
            query: opts.query.slice(0, 350),
            top_k: lim.topK,
            filters: { observer: aiPeer, observed: peer },
          }, 4500);
          if (!r.ok) return;
          const items = Array.isArray(r.data) ? r.data : Array.isArray(r.data?.items) ? r.data.items : [];
          const lines = items.map((it: any) => String(it?.content || "").trim()).filter(Boolean).slice(0, lim.topK);
          if (lines.length) parts.push("Relevant memory:\n" + lines.map((l: string) => `- ${l}`).join("\n"));
        })()
      );
    }
    await Promise.all(jobs);
    const body = parts.join("\n\n").slice(0, lim.maxChars).trim();
    return body ? `[Honcho Memory · ${cfg.workspace}/${peer}]\n${body}` : "";
  }
  return "";
}

export async function captureMemoryForChat(
  token: string,
  cfg: MemorySettingsState,
  opts: { sessionId: string; model: string; messages: { role: string; content: string }[] }
): Promise<void> {
  if (!cfg.enabled || cfg.autoCapture === false || !opts.messages.length) return;
  try {
    const r = await fetch("/api/memory", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: "capture", ...opts }),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!j.clientFallback) return;
  } catch {
    return;
  }

  if (cfg.provider === "honcho") {
    const ws = encodeURIComponent(cfg.workspace || "default");
    const peer = cfg.peer || "user";
    const aiPeer = cfg.aiPeer || "assistant";
    const sid = encodeURIComponent(opts.sessionId);
    const payload = opts.messages
      .filter((m) => m.content.trim())
      .map((m) => ({
        content: m.content.slice(0, 16000),
        peer_id: m.role === "user" ? peer : aiPeer,
        metadata: { host: "verxl-chat", role: m.role, model: opts.model },
      }));
    if (!payload.length) return;
    const r = await directHoncho(cfg, `/v3/workspaces/${ws}/sessions/${sid}/messages`, "POST", { messages: payload }, 6000);
    if (!r.ok && r.status === 404) {
      await directHoncho(cfg, `/v3/workspaces/${ws}/sessions`, "POST", {
        id: opts.sessionId,
        metadata: { host: "verxl-chat", model: opts.model },
        peers: { [peer]: { observe_me: true, observe_others: false }, [aiPeer]: { observe_me: true, observe_others: true } },
      }, 5000);
      await directHoncho(cfg, `/v3/workspaces/${ws}/sessions/${sid}/messages`, "POST", { messages: payload }, 6000);
    }
  }
}
