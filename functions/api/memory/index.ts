// Cloudflare Pages Function: /api/memory
// Full multi-provider Hermes-compatible memory bridge for Web & Mobile Chat:
// Supports Honcho (v3), Mem0, Supermemory, Hindsight, and Custom HTTP.
// Reads the user's encrypted MemorySettings from Postgres so API keys stay server-side.
import { CORS_HEADERS, hashSha256, verifySessionToken } from "../lib/auth";
import { db } from "../lib/db";
import { cleanMemory, readChatSettings, type MemoryBudget, type MemorySettings } from "../lib/chat-settings";

interface Env {}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store", ...CORS_HEADERS },
  });

async function authenticate(request: Request): Promise<{ id: string } | null> {
  const authHeader = request.headers.get("Authorization") || "";
  if (!authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  const payload = await verifySessionToken(token);
  if (payload?.sub) {
    const u = await db.prepare("SELECT id FROM users WHERE id = ?").bind(payload.sub).first();
    if (u) return { id: String((u as any).id) };
  }
  if (token.startsWith("vrxl_live_") || token.startsWith("vrxl_grant_")) {
    const keyHash = await hashSha256(token);
    const key = await db
      .prepare("SELECT user_id FROM api_keys WHERE key_hash = ? AND is_active = 1")
      .bind(keyHash)
      .first();
    if (key) return { id: String((key as any).user_id) };
  }
  return null;
}

function isPrivateHost(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    const h = u.hostname.toLowerCase();
    return (
      h === "localhost" ||
      h === "127.0.0.1" ||
      h === "::1" ||
      h.endsWith(".home.arpa") ||
      h.endsWith(".local") ||
      h.endsWith(".internal") ||
      /^10\./.test(h) ||
      /^192\.168\./.test(h) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
      /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)
    );
  } catch {
    return true;
  }
}

function isBareIp(rawUrl: string): boolean {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase();
    return /^[0-9.]+$/.test(h) || h.includes(":");
  } catch {
    return false;
  }
}

function publicUrlsOf(urls: string[], fallback: string): string[] {
  const list = (urls || []).map((u) => u.trim().replace(/\/+$/, "")).filter((u) => u && !isPrivateHost(u) && !isBareIp(u));
  if (list.length > 0) return list;
  // If the user explicitly configured bare IP or private URLs (e.g. self-hosted LAN/Tailscale or bare-IP HTTPS),
  // do NOT silently substitute a cloud fallback — let the client call it directly instead of hitting CF error 1003.
  if ((urls || []).some((u) => u.trim())) return [];
  return fallback && !isPrivateHost(fallback) && !isBareIp(fallback) ? [fallback] : [];
}

function budgetLimits(budget: MemoryBudget | undefined, contextTokens: number, requestedTopK: number) {
  let eff: "compact" | "standard" | "full" = "standard";
  if (budget === "compact" || budget === "standard" || budget === "full") {
    eff = budget;
  } else {
    // auto: adapt to model context window so small models aren't crowded out by memory
    if (contextTokens > 0 && contextTokens < 40_000) eff = "compact";
    else if (contextTokens >= 128_000) eff = "full";
    else eff = "standard";
  }
  if (eff === "compact") {
    return { maxChars: 900, reprChars: 450, cardMax: 6, topK: Math.min(requestedTopK, 3), hindsightBudget: "low" as const };
  }
  if (eff === "full") {
    return { maxChars: 4500, reprChars: 2400, cardMax: 18, topK: Math.max(requestedTopK, 6), hindsightBudget: "high" as const };
  }
  return { maxChars: 2200, reprChars: 1100, cardMax: 12, topK: Math.min(requestedTopK, 6), hindsightBudget: "mid" as const };
}

async function fetchJson(url: string, init: RequestInit, timeoutMs = 6000): Promise<{ ok: boolean; status: number; data: any; text: string }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text().catch(() => "");
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data, text };
}

// ------------------------------------------------------------------ HONCHO v3
async function honchoReq(cfg: MemorySettings, apiPath: string, method: string, body?: unknown, timeoutMs = 6000) {
  const urls = publicUrlsOf(cfg.urls, "https://api.honcho.dev");
  const headers: Record<string, string> = { "Content-Type": "application/json", "User-Agent": "Verxl-Memory/1.0" };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  let lastErr = "No reachable public Honcho URL";
  for (const base of urls) {
    try {
      const r = await fetchJson(
        `${base}${apiPath}`,
        { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) },
        timeoutMs
      );
      if (r.ok) return { ok: true as const, data: r.data, endpoint: base, status: r.status };
      lastErr = `HTTP ${r.status}: ${r.text.slice(0, 160)}`;
      if (r.status === 404 || (r.status >= 400 && r.status < 500 && r.status !== 401)) {
        return { ok: false as const, status: r.status, error: lastErr, endpoint: base };
      }
    } catch (e: any) {
      lastErr = String(e?.message || e);
    }
  }
  return { ok: false as const, status: 0, error: lastErr, endpoint: urls[0] || "" };
}

async function recallHoncho(cfg: MemorySettings, query: string, isFirstTurn: boolean, limits: ReturnType<typeof budgetLimits>) {
  const ws = encodeURIComponent(cfg.workspace || "default");
  const peer = cfg.peer || "user";
  const aiPeer = cfg.aiPeer || "assistant";
  const parts: string[] = [];
  let endpoint = "";
  let count = 0;

  const tasks: Promise<void>[] = [];

  if (cfg.includeProfile !== false && isFirstTurn) {
    tasks.push(
      (async () => {
        const r = await honchoReq(cfg, `/v3/workspaces/${ws}/peers/${encodeURIComponent(peer)}/context?target=${encodeURIComponent(peer)}`, "GET", undefined, 5000);
        if (!r.ok) return;
        endpoint = r.endpoint;
        const card = Array.isArray(r.data?.peer_card) ? r.data.peer_card.filter((x: any) => typeof x === "string" && x.trim()) : [];
        const repr = typeof r.data?.representation === "string" ? r.data.representation.trim() : "";
        const lines: string[] = [];
        if (card.length) {
          lines.push("Profile:");
          for (const item of card.slice(0, limits.cardMax)) {
            lines.push(`- ${item.trim()}`);
            count++;
          }
        }
        if (repr) {
          lines.push("", "Recent representation:", repr.slice(0, limits.reprChars));
        }
        if (lines.length) parts.unshift(lines.join("\n"));
      })()
    );
  }

  if (cfg.autoRecall !== false && query.trim().length >= 6) {
    tasks.push(
      (async () => {
        const r = await honchoReq(
          cfg,
          `/v3/workspaces/${ws}/conclusions/query`,
          "POST",
          {
            query: query.slice(0, 350),
            top_k: limits.topK,
            filters: { observer: aiPeer, observed: peer },
          },
          5000
        );
        if (r.ok) {
          endpoint = endpoint || r.endpoint;
          const items = Array.isArray(r.data) ? r.data : Array.isArray(r.data?.items) ? r.data.items : [];
          const lines = items
            .map((it: any) => String(it?.content || "").trim())
            .filter(Boolean)
            .slice(0, limits.topK);
          if (lines.length) {
            count += lines.length;
            parts.push("Relevant memory:\n" + lines.map((l: string) => `- ${l}`).join("\n"));
          }
        }
        if (cfg.dialectic) {
          const d = await honchoReq(
            cfg,
            `/v3/workspaces/${ws}/peers/${encodeURIComponent(peer)}/chat`,
            "POST",
            { query: query.slice(0, 350), reasoning_level: "low" },
            6000
          );
          const ans = typeof d.data?.content === "string" ? d.data.content.trim() : "";
          if (d.ok && ans) {
            count++;
            parts.push("Dialectic insight:\n" + ans.slice(0, 700));
          }
        }
      })()
    );
  }

  await Promise.all(tasks);
  const text = parts.join("\n\n").slice(0, limits.maxChars).trim();
  return { text: text ? `[Honcho Memory · ${cfg.workspace}/${peer}]\n${text}` : "", count, endpoint };
}

async function captureHoncho(cfg: MemorySettings, sessionId: string, messages: { role: string; content: string }[], model?: string) {
  const ws = encodeURIComponent(cfg.workspace || "default");
  const peer = cfg.peer || "user";
  const aiPeer = cfg.aiPeer || "assistant";
  const sid = encodeURIComponent(sessionId || `verxl-${Date.now()}`);
  const payload: any[] = [];
  for (const m of messages) {
    const raw = String(m.content || "").trim();
    if (!raw) continue;
    const peer_id = m.role === "user" ? peer : aiPeer;
    for (let i = 0; i < raw.length; i += 16000) {
      payload.push({
        content: raw.slice(i, i + 16000),
        peer_id,
        metadata: { host: "verxl-chat", role: m.role, ...(model ? { model } : {}) },
      });
    }
  }
  if (!payload.length) return { ok: true, count: 0 };

  let r = await honchoReq(cfg, `/v3/workspaces/${ws}/sessions/${sid}/messages`, "POST", { messages: payload }, 8000);
  if (!r.ok && r.status === 404) {
    await honchoReq(
      cfg,
      `/v3/workspaces/${ws}/sessions`,
      "POST",
      {
        id: sessionId,
        metadata: { host: "verxl-chat", ...(model ? { model } : {}) },
        peers: {
          [peer]: { observe_me: true, observe_others: false },
          [aiPeer]: { observe_me: true, observe_others: true },
        },
      },
      6000
    );
    r = await honchoReq(cfg, `/v3/workspaces/${ws}/sessions/${sid}/messages`, "POST", { messages: payload }, 8000);
  }
  return { ok: r.ok, count: r.ok ? payload.length : 0, error: r.ok ? undefined : r.error };
}

// ------------------------------------------------------------------ MEM0
async function recallMem0(cfg: MemorySettings, query: string, isFirstTurn: boolean, limits: ReturnType<typeof budgetLimits>) {
  const base = publicUrlsOf(cfg.urls, "https://api.mem0.ai")[0];
  if (!base) return { text: "", count: 0, endpoint: "" };
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cfg.apiKey) headers.Authorization = cfg.apiKey.startsWith("Token ") || cfg.apiKey.startsWith("Bearer ") ? cfg.apiKey : `Token ${cfg.apiKey}`;
  const userId = cfg.peer || "user";
  const lines: string[] = [];

  if (cfg.autoRecall !== false && query.trim().length >= 4) {
    const r = await fetchJson(
      `${base}/v1/memories/search/`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ query: query.slice(0, 400), user_id: userId, limit: limits.topK, ...(cfg.workspace ? { app_id: cfg.workspace } : {}) }),
      },
      5500
    );
    if (r.ok) {
      const items = Array.isArray(r.data) ? r.data : Array.isArray(r.data?.results) ? r.data.results : [];
      for (const it of items.slice(0, limits.topK)) {
        const t = String(it?.memory || it?.text || it?.content || "").trim();
        if (t) lines.push(`- ${t}`);
      }
    }
  } else if (cfg.includeProfile !== false && isFirstTurn) {
    const r = await fetchJson(`${base}/v1/memories/?user_id=${encodeURIComponent(userId)}&limit=${limits.topK}`, { method: "GET", headers }, 5500);
    if (r.ok) {
      const items = Array.isArray(r.data) ? r.data : Array.isArray(r.data?.results) ? r.data.results : [];
      for (const it of items.slice(0, limits.topK)) {
        const t = String(it?.memory || it?.text || "").trim();
        if (t) lines.push(`- ${t}`);
      }
    }
  }
  const text = lines.join("\n").slice(0, limits.maxChars).trim();
  return { text: text ? `[Mem0 Memory · ${userId}]\n${text}` : "", count: lines.length, endpoint: base };
}

async function captureMem0(cfg: MemorySettings, sessionId: string, messages: { role: string; content: string }[]) {
  const base = publicUrlsOf(cfg.urls, "https://api.mem0.ai")[0];
  if (!base) return { ok: false, count: 0, error: "No Mem0 URL" };
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cfg.apiKey) headers.Authorization = cfg.apiKey.startsWith("Token ") || cfg.apiKey.startsWith("Bearer ") ? cfg.apiKey : `Token ${cfg.apiKey}`;
  const clean = messages.filter((m) => m.content?.trim()).map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.content.slice(0, 12000) }));
  if (!clean.length) return { ok: true, count: 0 };
  const r = await fetchJson(
    `${base}/v1/memories/`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({ messages: clean, user_id: cfg.peer || "user", metadata: { source: "verxl-chat", session_id: sessionId }, ...(cfg.workspace ? { app_id: cfg.workspace } : {}) }),
    },
    8000
  );
  return { ok: r.ok, count: r.ok ? clean.length : 0, error: r.ok ? undefined : `HTTP ${r.status}` };
}

// ------------------------------------------------------------------ SUPERMEMORY
async function recallSupermemory(cfg: MemorySettings, query: string, limits: ReturnType<typeof budgetLimits>) {
  const base = publicUrlsOf(cfg.urls, "https://api.supermemory.ai")[0];
  if (!base || !query.trim()) return { text: "", count: 0, endpoint: base || "" };
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  const tag = cfg.workspace || cfg.peer || "default";
  const r = await fetchJson(
    `${base}/v3/search`,
    { method: "POST", headers, body: JSON.stringify({ q: query.slice(0, 400), containerTags: [tag], limit: limits.topK }) },
    5500
  );
  if (!r.ok) return { text: "", count: 0, endpoint: base };
  const items = Array.isArray(r.data?.results) ? r.data.results : [];
  const lines: string[] = [];
  for (const it of items.slice(0, limits.topK)) {
    const chunks = Array.isArray(it?.chunks) ? it.chunks.map((c: any) => c?.content).filter(Boolean).join(" ") : "";
    const t = String(chunks || it?.content || it?.summary || it?.title || "").trim();
    if (t) lines.push(`- ${t.slice(0, 500)}`);
  }
  const text = lines.join("\n").slice(0, limits.maxChars).trim();
  return { text: text ? `[Supermemory · ${tag}]\n${text}` : "", count: lines.length, endpoint: base };
}

async function captureSupermemory(cfg: MemorySettings, sessionId: string, messages: { role: string; content: string }[]) {
  const base = publicUrlsOf(cfg.urls, "https://api.supermemory.ai")[0];
  if (!base) return { ok: false, count: 0, error: "No Supermemory URL" };
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  const tag = cfg.workspace || cfg.peer || "default";
  const body = messages.filter((m) => m.content?.trim()).map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content.trim()}`).join("\n\n").slice(0, 16000);
  if (!body) return { ok: true, count: 0 };
  const r = await fetchJson(
    `${base}/v3/documents`,
    { method: "POST", headers, body: JSON.stringify({ content: body, containerTag: tag, metadata: { source: "verxl-chat", sessionId } }) },
    8000
  );
  return { ok: r.ok, count: r.ok ? 1 : 0, error: r.ok ? undefined : `HTTP ${r.status}` };
}

// ------------------------------------------------------------------ HINDSIGHT
async function recallHindsight(cfg: MemorySettings, query: string, limits: ReturnType<typeof budgetLimits>) {
  const base = publicUrlsOf(cfg.urls, "")[0];
  if (!base || !query.trim()) return { text: "", count: 0, endpoint: base || "" };
  const bank = encodeURIComponent(cfg.workspace || cfg.peer || "default");
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  const r = await fetchJson(
    `${base}/v1/default/banks/${bank}/memories/recall`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        query: query.slice(0, 400),
        budget: cfg.dialectic ? "high" : limits.hindsightBudget,
        max_tokens: Math.round(limits.maxChars / 4),
      }),
    },
    6000
  );
  if (!r.ok) return { text: "", count: 0, endpoint: base };
  const items = Array.isArray(r.data?.results) ? r.data.results : Array.isArray(r.data?.memories) ? r.data.memories : [];
  const lines = items
    .map((it: any) => String(it?.text || it?.content || "").trim())
    .filter(Boolean)
    .slice(0, limits.topK)
    .map((s: string) => `- ${s}`);
  const text = lines.join("\n").slice(0, limits.maxChars).trim();
  return { text: text ? `[Hindsight Memory · ${cfg.workspace || "default"}]\n${text}` : "", count: lines.length, endpoint: base };
}

async function captureHindsight(cfg: MemorySettings, sessionId: string, messages: { role: string; content: string }[]) {
  const base = publicUrlsOf(cfg.urls, "")[0];
  if (!base) return { ok: false, count: 0, error: "No Hindsight URL" };
  const bank = encodeURIComponent(cfg.workspace || cfg.peer || "default");
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  const items = messages
    .filter((m) => m.content?.trim())
    .map((m) => ({ content: m.content.slice(0, 12000), context: `verxl-chat:${sessionId}`, metadata: { role: m.role } }));
  if (!items.length) return { ok: true, count: 0 };
  const r = await fetchJson(
    `${base}/v1/default/banks/${bank}/memories`,
    { method: "POST", headers, body: JSON.stringify({ items }) },
    8000
  );
  return { ok: r.ok, count: r.ok ? items.length : 0, error: r.ok ? undefined : `HTTP ${r.status}` };
}

// ------------------------------------------------------------------ CUSTOM HTTP
async function recallCustom(cfg: MemorySettings, query: string, sessionId: string, limits: ReturnType<typeof budgetLimits>) {
  const base = publicUrlsOf(cfg.urls, "")[0];
  if (!base) return { text: "", count: 0, endpoint: "" };
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  let r = await fetchJson(
    base,
    { method: "POST", headers, body: JSON.stringify({ query, session_id: sessionId, peer: cfg.peer, workspace: cfg.workspace, top_k: limits.topK, max_chars: limits.maxChars }) },
    5000
  );
  if (!r.ok && (r.status === 405 || r.status === 404)) {
    r = await fetchJson(base, { method: "GET", headers }, 5000);
  }
  if (!r.ok) return { text: "", count: 0, endpoint: base };
  const raw = typeof r.data?.memory === "string"
    ? r.data.memory
    : typeof r.data?.context === "string"
    ? r.data.context
    : Array.isArray(r.data?.items)
    ? r.data.items.map((x: any) => `- ${typeof x === "string" ? x : x?.content || x?.text || ""}`).join("\n")
    : r.text;
  const text = String(raw || "").trim().slice(0, limits.maxChars);
  return { text: text ? `[Memory]\n${text}` : "", count: text ? 1 : 0, endpoint: base };
}

async function captureCustom(cfg: MemorySettings, sessionId: string, messages: { role: string; content: string }[]) {
  const target = (cfg.captureUrl || "").trim();
  if (!target || isPrivateHost(target)) return { ok: true, count: 0 };
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  const r = await fetchJson(
    target,
    { method: "POST", headers, body: JSON.stringify({ session_id: sessionId, peer: cfg.peer, workspace: cfg.workspace, messages }) },
    6000
  );
  return { ok: r.ok, count: r.ok ? messages.length : 0, error: r.ok ? undefined : `HTTP ${r.status}` };
}

export const onRequestOptions: PagesFunction<Env> = async () => new Response(null, { status: 204, headers: CORS_HEADERS });

export const onRequestPost: PagesFunction<Env> = async ({ request }) => {
  const user = await authenticate(request);
  if (!user) return json({ error: "Authentication required" }, 401);
  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  const saved = await readChatSettings(user.id).catch(() => null);
  const cfg: MemorySettings = body.override && typeof body.override === "object"
    ? cleanMemory({ ...body.override, apiKey: body.override.apiKey || saved?.memory?.apiKey || "" }, saved?.memory)
    : cleanMemory(saved?.memory || {});

  const action = String(body.action || "recall");
  const t0 = Date.now();

  // If user configured explicit URLs that are all private or bare IP (which Cloudflare Workers blocks with 1003),
  // tell the browser/app client to perform the call directly (CORS / native network).
  const explicitUrls = (cfg.urls || []).map((u) => u.trim()).filter(Boolean);
  if (explicitUrls.length > 0 && publicUrlsOf(explicitUrls, "").length === 0) {
    return json({ ok: false, clientFallback: true, provider: cfg.provider, error: "Direct client call required for local/IP endpoint." });
  }

  if (action === "test") {
    const testCfg: MemorySettings = { ...cfg, enabled: true, includeProfile: true, autoRecall: true };
    const limits = budgetLimits(testCfg.contextBudget, 128_000, testCfg.topK || 5);
    let res: { text: string; count: number; endpoint: string };
    try {
      if (testCfg.provider === "honcho") {
        const probe = await honchoReq(
          testCfg,
          `/v3/workspaces/${encodeURIComponent(testCfg.workspace || "default")}/peers/${encodeURIComponent(testCfg.peer || "user")}/context?target=${encodeURIComponent(testCfg.peer || "user")}`,
          "GET",
          undefined,
          6000
        );
        if (!probe.ok) {
          return json({ ok: false, provider: testCfg.provider, endpoint: probe.endpoint, latencyMs: Date.now() - t0, error: probe.error });
        }
        const card = Array.isArray(probe.data?.peer_card) ? probe.data.peer_card : [];
        const repr = typeof probe.data?.representation === "string" ? probe.data.representation : "";
        return json({
          ok: true,
          provider: "honcho",
          endpoint: probe.endpoint,
          latencyMs: Date.now() - t0,
          count: card.length,
          sample: (card[0] || repr || "Connected to Honcho workspace.").slice(0, 180),
        });
      }
      if (testCfg.provider === "mem0") res = await recallMem0(testCfg, "user preferences", true, limits);
      else if (testCfg.provider === "supermemory") res = await recallSupermemory(testCfg, "user preferences", limits);
      else if (testCfg.provider === "hindsight") res = await recallHindsight(testCfg, "user preferences", limits);
      else res = await recallCustom(testCfg, "ping", "test", limits);
      return json({
        ok: Boolean(res.endpoint),
        provider: testCfg.provider,
        endpoint: res.endpoint,
        latencyMs: Date.now() - t0,
        count: res.count,
        sample: res.text.slice(0, 180) || "Connected (0 matching memories yet).",
      });
    } catch (e: any) {
      return json({ ok: false, provider: testCfg.provider, latencyMs: Date.now() - t0, error: String(e?.message || e) });
    }
  }

  if (!cfg.enabled) return json({ ok: true, skipped: true, text: "", count: 0 });

  if (action === "recall") {
    const query = String(body.query || "");
    const sessionId = String(body.sessionId || "verxl");
    const isFirstTurn = Boolean(body.isFirstTurn);
    const contextTokens = Number(body.contextTokens) || 128_000;
    const limits = budgetLimits(cfg.contextBudget, contextTokens, cfg.topK || 5);
    try {
      let res: { text: string; count: number; endpoint: string };
      if (cfg.provider === "honcho") res = await recallHoncho(cfg, query, isFirstTurn, limits);
      else if (cfg.provider === "mem0") res = await recallMem0(cfg, query, isFirstTurn, limits);
      else if (cfg.provider === "supermemory") res = await recallSupermemory(cfg, query, limits);
      else if (cfg.provider === "hindsight") res = await recallHindsight(cfg, query, limits);
      else res = await recallCustom(cfg, query, sessionId, limits);
      return json({ ok: true, provider: cfg.provider, ...res, latencyMs: Date.now() - t0 });
    } catch (e: any) {
      return json({ ok: false, text: "", count: 0, error: String(e?.message || e) });
    }
  }

  if (action === "capture") {
    if (cfg.autoCapture === false) return json({ ok: true, skipped: true, count: 0 });
    const sessionId = String(body.sessionId || `verxl-${Date.now()}`);
    const model = body.model ? String(body.model) : undefined;
    const messages = Array.isArray(body.messages)
      ? body.messages
          .filter((m: any) => m && typeof m.content === "string" && m.content.trim())
          .map((m: any) => ({ role: m.role === "assistant" ? "assistant" : "user", content: String(m.content) }))
      : [];
    if (!messages.length) return json({ ok: true, count: 0 });
    try {
      let res: { ok: boolean; count: number; error?: string };
      if (cfg.provider === "honcho") res = await captureHoncho(cfg, sessionId, messages, model);
      else if (cfg.provider === "mem0") res = await captureMem0(cfg, sessionId, messages);
      else if (cfg.provider === "supermemory") res = await captureSupermemory(cfg, sessionId, messages);
      else if (cfg.provider === "hindsight") res = await captureHindsight(cfg, sessionId, messages);
      else res = await captureCustom(cfg, sessionId, messages);
      return json({ ...res, provider: cfg.provider, latencyMs: Date.now() - t0 });
    } catch (e: any) {
      return json({ ok: false, count: 0, error: String(e?.message || e) });
    }
  }

  return json({ error: "Unknown action" }, 400);
};
