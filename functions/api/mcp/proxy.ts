// Cloudflare Pages Function: /api/mcp/proxy
// Authenticated, CORS-safe, SSRF-hardened Streamable-HTTP MCP client proxy.
// Supports:
//   - action: "test"  -> initialize + notifications/initialized + tools/list
//   - action: "call"  -> initialize + tools/call
// Handles both application/json and text/event-stream responses, plus Mcp-Session-Id propagation.

import { CORS_HEADERS } from "../lib/auth";
import { identify } from "../lib/routing";
import { readChatSettings } from "../lib/chat-settings";

interface Env {}

const MAX_BODY_BYTES = 512 * 1024;
const MAX_RESULT_CHARS = 32_000;
const TIMEOUT_MS = 15_000;
const PROTOCOL_VERSION = "2025-03-26";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS },
  });

function isBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (
    h === "localhost" ||
    h === "0.0.0.0" ||
    h === "::1" ||
    h === "::" ||
    h.endsWith(".local") ||
    h.endsWith(".localhost") ||
    h.endsWith(".internal") ||
    h.endsWith(".home.arpa") ||
    h === "metadata.google.internal" ||
    h === "metadata"
  ) {
    return true;
  }
  // IPv4 private, loopback, link-local, CGNAT, 0.0.0.0/8
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    const [a, b] = h.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  // IPv6 loopback, ULA (fc00::/7), link-local (fe80::/10)
  if (h.includes(":")) {
    if (h === "::1" || /^(fc|fd|fe[89ab]|::ffff:(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.))/.test(h)) {
      return true;
    }
  }
  return false;
}

function validateRemoteUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error("Invalid MCP server URL.");
  }
  if (u.protocol !== "https:") {
    throw new Error("Remote MCP URL must use HTTPS.");
  }
  if (u.username || u.password) {
    throw new Error("Credentials in URL are not allowed; use the Bearer token field.");
  }
  if (isBlockedHost(u.hostname)) {
    throw new Error("Private, loopback, or local network hosts are blocked.");
  }
  return u.toString();
}

async function readBoundedText(res: Response, maxBytes = MAX_BODY_BYTES): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let total = 0;
  let out = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        out += dec.decode(value.subarray(0, Math.max(0, value.byteLength - (total - maxBytes))), { stream: false });
        await reader.cancel().catch(() => {});
        break;
      }
      out += dec.decode(value, { stream: true });
    }
    out += dec.decode();
  } catch {
    // partial read ok
  }
  return out;
}

/** Parse either a direct JSON-RPC response or a Streamable-HTTP SSE response ("data: {...}"). */
function parseMcpResponse(raw: string, contentType: string, targetId?: number): any {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!contentType.includes("text/event-stream") && (trimmed.startsWith("{") || trimmed.startsWith("["))) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return targetId != null ? parsed.find((m) => m?.id === targetId) || parsed[parsed.length - 1] : parsed[0];
      }
      return parsed;
    } catch {
      // fall through to SSE scan
    }
  }
  let last: any = null;
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const parsed = JSON.parse(payload);
      last = parsed;
      if (targetId != null && parsed?.id === targetId) return parsed;
    } catch {
      continue;
    }
  }
  return last;
}

async function mcpRpc(
  url: string,
  payload: Record<string, any>,
  opts: { token?: string; sessionId?: string | null; timeoutMs?: number }
): Promise<{ status: number; sessionId: string | null; data: any; rawError?: string }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    "User-Agent": "Verxl-MCP-Client/1.0 (+https://verxl.com)",
  };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.sessionId) headers["Mcp-Session-Id"] = opts.sessionId;

  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS),
  });
  const nextSession = res.headers.get("Mcp-Session-Id") || res.headers.get("mcp-session-id") || opts.sessionId || null;
  const ct = (res.headers.get("Content-Type") || "").toLowerCase();
  if (res.status === 202 || res.status === 204) {
    return { status: res.status, sessionId: nextSession, data: null };
  }
  const text = await readBoundedText(res);
  if (!res.ok) {
    const parsedErr = parseMcpResponse(text, ct, payload.id);
    const msg = parsedErr?.error?.message || text.slice(0, 240) || `HTTP ${res.status}`;
    return { status: res.status, sessionId: nextSession, data: parsedErr, rawError: msg };
  }
  const data = parseMcpResponse(text, ct, payload.id);
  return { status: res.status, sessionId: nextSession, data };
}

export const onRequestOptions: PagesFunction<Env> = async () =>
  new Response(null, { status: 204, headers: CORS_HEADERS });

export const onRequestPost: PagesFunction<Env> = async ({ request }) => {
  const caller = await identify(request);
  if (!caller) {
    return json({ ok: false, error: "Sign in or provide a Verxl API key." }, 401);
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "Invalid JSON body." }, 400);
  }

  const action = String(body?.action || "test");
  let url: string;
  try {
    url = validateRemoteUrl(String(body?.url || ""));
  } catch (err: any) {
    return json({ ok: false, error: err?.message || "Invalid MCP URL." }, 400);
  }

  // Use explicit token when supplied (e.g., testing before saving), else fall back to saved encrypted token for this user & URL
  let token = typeof body?.token === "string" ? body.token.trim().slice(0, 512) : "";
  if (!token) {
    try {
      const saved = await readChatSettings(caller.userId);
      const match = saved?.mcpConnections?.find((c) => c.url === url);
      if (match?.token) token = match.token;
    } catch {
      // continue unauthenticated
    }
  }

  const t0 = Date.now();
  try {
    // Step 1: initialize handshake
    const init = await mcpRpc(
      url,
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "verxl", version: "1.0.0" },
        },
      },
      { token, timeoutMs: 10_000 }
    );
    if (init.rawError || init.data?.error) {
      return json(
        {
          ok: false,
          error: init.data?.error?.message || init.rawError || `MCP initialize failed (HTTP ${init.status})`,
          latencyMs: Date.now() - t0,
        },
        502
      );
    }

    const sessionId = init.sessionId;
    // Best-effort notifications/initialized (required by strict Streamable-HTTP servers)
    await mcpRpc(
      url,
      { jsonrpc: "2.0", method: "notifications/initialized", params: {} },
      { token, sessionId, timeoutMs: 4000 }
    ).catch(() => {});

    if (action === "test") {
      const list = await mcpRpc(
        url,
        { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} },
        { token, sessionId, timeoutMs: 10_000 }
      );
      if (list.rawError || list.data?.error) {
        return json(
          {
            ok: false,
            error: list.data?.error?.message || list.rawError || "tools/list failed",
            serverInfo: init.data?.result?.serverInfo || null,
            latencyMs: Date.now() - t0,
          },
          502
        );
      }
      const rawTools = Array.isArray(list.data?.result?.tools) ? list.data.result.tools : [];
      const tools = rawTools.slice(0, 60).map((t: any) => ({
        name: String(t?.name || "").slice(0, 80),
        description: typeof t?.description === "string" ? t.description.slice(0, 400) : "",
        inputSchema: t?.inputSchema && typeof t.inputSchema === "object" ? t.inputSchema : { type: "object", properties: {} },
      })).filter((t: any) => t.name);

      return json({
        ok: true,
        serverInfo: init.data?.result?.serverInfo || null,
        protocolVersion: init.data?.result?.protocolVersion || PROTOCOL_VERSION,
        tools,
        latencyMs: Date.now() - t0,
      });
    }

    if (action === "call") {
      const toolName = String(body?.name || "").trim();
      if (!toolName) return json({ ok: false, error: "Tool name is required." }, 400);
      const toolArgs = body?.arguments && typeof body.arguments === "object" ? body.arguments : {};

      const call = await mcpRpc(
        url,
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: toolName, arguments: toolArgs },
        },
        { token, sessionId, timeoutMs: TIMEOUT_MS }
      );
      if (call.rawError || call.data?.error) {
        return json(
          {
            ok: false,
            error: call.data?.error?.message || call.rawError || "tools/call failed",
            latencyMs: Date.now() - t0,
          },
          502
        );
      }
      const res = call.data?.result || {};
      const parts = Array.isArray(res.content) ? res.content : [];
      const text = parts
        .map((p: any) => {
          if (typeof p?.text === "string") return p.text;
          if (p?.type === "resource" && p?.resource?.text) return String(p.resource.text);
          return JSON.stringify(p);
        })
        .join("\n")
        .slice(0, MAX_RESULT_CHARS);

      return json({
        ok: !res.isError,
        isError: Boolean(res.isError),
        text: text || JSON.stringify(res).slice(0, MAX_RESULT_CHARS),
        latencyMs: Date.now() - t0,
      });
    }

    return json({ ok: false, error: `Unknown action: ${action}` }, 400);
  } catch (err: any) {
    return json(
      {
        ok: false,
        error: err?.name === "TimeoutError" ? "MCP server timed out (15s)." : String(err?.message || "MCP request failed."),
        latencyMs: Date.now() - t0,
      },
      502
    );
  }
};
