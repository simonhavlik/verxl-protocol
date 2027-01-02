// Cloudflare Pages Function: /mcp
// Remote MCP server (Streamable HTTP, JSON-RPC 2.0). Discovery, shared model market,
// smartness tiers, and web search work cleanly; account routes, usage, and inference
// require a Verxl API key.
import { hashSha256, verifySessionToken } from "./api/lib/auth";
import { withPgClient } from "./api/lib/db";
import { LOCAL_MODELS } from "./api/lib/localModels";
import { ensureMarket, marketNow, summarizeTiers } from "./api/lib/market";

interface Env {}

const PROTOCOL_VERSION = "2025-03-26";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, MCP-Protocol-Version",
  "MCP-Protocol-Version": PROTOCOL_VERSION,
};

const DOCS = "https://verxl.com/docs";
const OPENAPI = "https://verxl.com/openapi.json";
const LLMS = "https://verxl.com/llms.txt";
const CONSOLE = "https://verxl.com/console";
const SHARE = "https://verxl.com/share";
const MODELS = "https://verxl.com/v1/models";
const CHAT = "https://verxl.com/v1/chat/completions";

const INSTRUCTIONS = `Verxl is an OpenAI-compatible inference and routing API with community-shared models and Smartness Tiers.

To use paid inference:
1. Ask the user to open ${CONSOLE} and sign in (wallet or email).
2. Deposit USDC on Arbitrum (minimum $1) or add BYOK routes at https://verxl.com/routes, and create an API key.
3. Pass the key as Authorization: Bearer vrxl_live_... to ${CHAT}, or to verxl_chat / verxl_list_routes / verxl_account_usage.

Smartness tiers for community-shared models:
- local/tier/quick (Level 1 · Quick)
- local/tier/balanced (Level 2 · Balanced)
- local/tier/smart (Level 3 · Smart)
- local/tier/flagship (Level 4 · Max)

Public with no key: ${MODELS}, ${SHARE}, ${OPENAPI}, ${LLMS}, ${DOCS}, verxl_list_models, verxl_list_shared_models, and GET /api/health.
Never invent, guess, or reuse another user's key.`;

function json(body: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS, ...extra },
  });
}

function rpcResult(id: string | number | null, result: unknown) {
  return json({ jsonrpc: "2.0", id, result });
}

function rpcError(id: string | number | null, code: number, message: string) {
  return json({ jsonrpc: "2.0", id, error: { code, message } });
}

const TOOLS = [
  {
    name: "verxl_get_started",
    description:
      "Start here. Returns setup steps to get a funded Verxl API key, Smartness Tiers, public discovery URLs, and billing rules.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "verxl_list_models",
    description:
      "Public. Returns Verxl's OpenAI-compatible model list (including Smartness Tiers local/tier/*, shared models, context windows, and pricing). No API key required.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "verxl_list_shared_models",
    description:
      "Public. Returns curated community-shared models grouped by Smartness Level (Quick, Balanced, Smart, Max) with live online provider counts and market prices.",
    inputSchema: {
      type: "object",
      properties: {
        tier: {
          type: "string",
          enum: ["quick", "balanced", "smart", "flagship"],
          description: "Optional filter to a single smartness tier.",
        },
        online_only: {
          type: "boolean",
          description: "If true, return only models with at least one available sharer right now.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "verxl_list_routes",
    description:
      "Authenticated. Lists the user's configured Verxl Routes (model chains, steps, and timeouts — never returns provider secrets). Requires a Verxl API key or session token.",
    inputSchema: {
      type: "object",
      properties: {
        api_key: { type: "string", description: "User's Verxl API key (vrxl_live_...) or session token." },
      },
      required: ["api_key"],
      additionalProperties: false,
    },
  },
  {
    name: "verxl_account_usage",
    description:
      "Authenticated. Returns account balance, total spend, active API keys, recent inference calls, and 24h routing summary.",
    inputSchema: {
      type: "object",
      properties: {
        api_key: { type: "string", description: "User's Verxl API key (vrxl_live_...) or session token." },
      },
      required: ["api_key"],
      additionalProperties: false,
    },
  },
  {
    name: "verxl_web_search",
    description:
      "Searches the live web and returns concise titles, URLs, and snippets. Uses keyless Firecrawl by default, or optional Exa/Brave when search_api_key is provided.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query (max 400 characters)." },
        provider: { type: "string", enum: ["firecrawl", "exa", "brave"], default: "firecrawl" },
        search_api_key: { type: "string", description: "Optional API key when using exa or brave." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "verxl_get_api_key",
    description:
      "Returns the console URL and steps to create and fund a Verxl API key. The MCP server cannot create or fund a key by itself.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "verxl_payment_instructions",
    description:
      "Returns the current deposit configuration (treasury, Arbitrum chain, USDC token, minimum) and the console link.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "verxl_chat",
    description:
      "Authenticated inference through Verxl. Supports Verxl models, Smartness Tiers (local/tier/quick|balanced|smart|flagship), exact shared models (local/<id>), and your custom routes.",
    inputSchema: {
      type: "object",
      properties: {
        api_key: { type: "string", description: "The user's Verxl API key (vrxl_live_... or vrxl_grant_...). Never invent one." },
        model: { type: "string", description: "Exact model id from /v1/models, local/tier/<level>, local/<id>, or one of your route names." },
        messages: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              role: { type: "string", enum: ["system", "user", "assistant"] },
              content: { type: "string" },
            },
            required: ["role", "content"],
            additionalProperties: false,
          },
        },
        max_tokens: { type: "integer", minimum: 1, maximum: 32768, default: 512 },
        temperature: { type: "number", minimum: 0, maximum: 2, default: 0.7 },
        think: {
          oneOf: [{ type: "boolean" }, { type: "string", enum: ["off", "low", "medium", "high", "max"] }],
          description: "Caller-controlled thinking. false/off disables; true/medium enables.",
        },
        reasoning_effort: {
          type: "string",
          enum: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
          description: "Alias for think; think takes precedence.",
        },
      },
      required: ["api_key", "model", "messages"],
      additionalProperties: false,
    },
  },
];

const RESOURCES = [
  { uri: "verxl://models", name: "Verxl Model Registry", mimeType: "application/json", description: "Live OpenAI-compatible model catalog including Smartness Tiers." },
  { uri: "verxl://shared-models", name: "Curated Shared Models & Smartness Tiers", mimeType: "application/json", description: "Community-shared local models grouped by smartness level with live availability." },
  { uri: "verxl://docs", name: "Verxl API Guide (llms.txt)", mimeType: "text/plain", description: "Machine-readable Verxl Protocol API documentation." },
];

function textContent(value: unknown, isError = false) {
  return {
    content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

async function publicJson(url: string) {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  const body = await res.text();
  return { status: res.status, body };
}

async function resolveUserFromKey(rawKey: unknown): Promise<{ userId: string; keyId: string | null } | null> {
  if (typeof rawKey !== "string") return null;
  const key = rawKey.trim();
  if (!key) return null;
  if (key.startsWith("vrxl_")) {
    const hash = await hashSha256(key);
    return withPgClient(async (client) => {
      const res = await client.query("SELECT user_id, id, is_active FROM verxl.api_keys WHERE key_hash = $1", [hash]);
      const row = res.rows[0];
      if (!row || row.is_active === false || row.is_active === 0) return null;
      return { userId: String(row.user_id), keyId: String(row.id) };
    }, { setSearchPath: false });
  }
  if (key.startsWith("vtok_")) {
    const payload = await verifySessionToken(key).catch(() => null);
    if (!payload?.sub) return null;
    return { userId: String(payload.sub), keyId: null };
  }
  return null;
}

async function callTool(name: string, args: any, context: EventContext<Env, any, any>) {
  if (name === "verxl_get_started") {
    return textContent({
      product: "Verxl Protocol",
      api: CHAT,
      models: MODELS,
      share: SHARE,
      docs: DOCS,
      openapi: OPENAPI,
      llms: LLMS,
      console: CONSOLE,
      mcp: "https://verxl.com/mcp",
      smartness_tiers: [
        { id: "local/tier/quick", level: 1, label: "Quick", use_case: "Fast everyday chat, summaries, light tasks" },
        { id: "local/tier/balanced", level: 2, label: "Balanced", use_case: "Solid daily writing, vision, general work" },
        { id: "local/tier/smart", level: 3, label: "Smart", use_case: "Deep reasoning, complex coding, long context" },
        { id: "local/tier/flagship", level: 4, label: "Max", use_case: "Highest local intelligence, heavy coding & analysis" },
      ],
      no_free_compute: true,
      steps: [
        `Ask the user to open ${CONSOLE}.`,
        "Connect a wallet (or email), deposit USDC on Arbitrum (minimum $1) or add BYOK routes at https://verxl.com/routes, and create an API key.",
        "Use that key as Authorization: Bearer vrxl_live_... against POST /v1/chat/completions, or pass it to verxl_chat.",
      ],
      public_reads: ["GET /v1/models", "GET /api/market", "GET /openapi.json", "GET /llms.txt", "GET /api/health", "GET /docs"],
    });
  }

  if (name === "verxl_list_models") {
    const r = await publicJson(MODELS);
    return { content: [{ type: "text", text: r.body }], isError: r.status >= 400 };
  }

  if (name === "verxl_list_shared_models") {
    await ensureMarket().catch(() => {});
    const markets = await marketNow(context.env).catch(() => []);
    const tiers = summarizeTiers(markets);
    const filterTier = typeof args?.tier === "string" ? args.tier : null;
    const onlineOnly = Boolean(args?.online_only);

    const grouped = tiers
      .filter((t) => !filterTier || t.id === filterTier)
      .map((t) => {
        const models = LOCAL_MODELS.filter((m) => m.tier === t.id)
          .map((m) => {
            const mk = markets.find((x) => x.id === m.id);
            const best = mk?.sellers?.find((s) => s.available);
            return {
              id: `local/${m.id}`,
              name: m.name,
              maker: m.maker,
              smartness: m.smartness,
              tier: m.tier,
              context: m.maxCtx,
              mem_gb: m.mem,
              pick: Boolean(m.pick),
              uncensored: Boolean(m.uncensored),
              online: mk?.online || 0,
              available: mk?.available || 0,
              price_in: best ? best.price_in : mk ? mk.market_in : m.ref[0],
              price_out: best ? best.price_out : mk ? mk.market_out : m.ref[1],
              blurb: m.blurb,
            };
          })
          .filter((m) => !onlineOnly || m.available > 0);
        return {
          tier: t.id,
          level: t.level,
          label: t.label,
          auto_route_model: t.model_id,
          blurb: t.blurb,
          online: t.online,
          available: t.available,
          best_out_usd_per_1m: t.best_out,
          market_range_out_usd_per_1m: [t.min_market_out, t.max_market_out],
          models,
        };
      });

    return textContent({
      fee_note: "Sharers keep 95%; Verxl takes a 5% clearing fee.",
      share_page: SHARE,
      tiers: grouped,
      updated: new Date().toISOString(),
    });
  }

  if (name === "verxl_list_routes") {
    const caller = await resolveUserFromKey(args?.api_key);
    if (!caller) {
      return textContent({ error: "Invalid or missing Verxl API key.", get_key: CONSOLE }, true);
    }
    const routes = await withPgClient(async (client) => {
      const [rRes, pRes] = await Promise.all([
        client.query(
          "SELECT profile, api_key_id, steps, settings, position, updated_at FROM verxl.routing_profiles WHERE user_id = $1 ORDER BY position, profile",
          [caller.userId]
        ),
        client.query("SELECT id, name, preset, disabled FROM verxl.routing_providers WHERE user_id = $1", [caller.userId]),
      ]);
      const provById = new Map((pRes.rows || []).map((p: any) => [p.id, p]));
      return (rRes.rows || []).map((r: any) => ({
        name: r.profile,
        scope: r.api_key_id ? "key_override" : "account",
        settings: r.settings || {},
        steps: (r.steps || []).map((s: any) => {
          const p = provById.get(s.provider_id);
          return {
            provider: p?.name || s.provider_id,
            preset: p?.preset || "custom",
            model: s.model,
            skip_if_busy: Boolean(s.skip_if_busy),
          };
        }),
      }));
    }, { setSearchPath: false });
    return textContent({ routes, manage_url: "https://verxl.com/routes" });
  }

  if (name === "verxl_account_usage") {
    const caller = await resolveUserFromKey(args?.api_key);
    if (!caller) {
      return textContent({ error: "Invalid or missing Verxl API key.", get_key: CONSOLE }, true);
    }
    const data = await withPgClient(async (client) => {
      const [uRes, kRes, usgRes, recentRes, routeRes, earnRes] = await Promise.all([
        client.query("SELECT balance_usd, total_deposited_usd, total_spent_usd FROM verxl.users WHERE id = $1", [caller.userId]),
        client.query("SELECT COUNT(*) FILTER (WHERE is_active = 1)::int AS active_keys, COUNT(*)::int AS total_keys FROM verxl.api_keys WHERE user_id = $1", [caller.userId]),
        client.query(
          "SELECT COUNT(*)::int AS total_calls, COALESCE(SUM(prompt_tokens + completion_tokens),0)::bigint AS total_tokens, COALESCE(SUM(total_cost_usd),0)::float AS total_cost_usd FROM verxl.usage_records WHERE user_id = $1",
          [caller.userId]
        ),
        client.query(
          "SELECT model, prompt_tokens, completion_tokens, total_cost_usd, created_at FROM verxl.usage_records WHERE user_id = $1 ORDER BY created_at DESC LIMIT 10",
          [caller.userId]
        ),
        client
          .query(
            `SELECT COUNT(*) FILTER (WHERE outcome = 'ok')::int AS ok_24h,
                    COUNT(*) FILTER (WHERE outcome = 'exhausted')::int AS failed_24h
               FROM verxl.routing_events WHERE user_id = $1 AND created_at > now() - interval '24 hours'`,
            [caller.userId]
          )
          .catch(() => ({ rows: [{ ok_24h: 0, failed_24h: 0 }] })),
        client
          .query(
            `SELECT COUNT(*)::int AS served_calls, COALESCE(SUM(payout_usd),0)::float AS earned_usd
               FROM verxl.local_usage WHERE provider_id = $1 AND caller_id <> $1`,
            [caller.userId]
          )
          .catch(() => ({ rows: [{ served_calls: 0, earned_usd: 0 }] })),
      ]);
      const u = uRes.rows[0] || {};
      const k = kRes.rows[0] || {};
      const usg = usgRes.rows[0] || {};
      const rt = routeRes.rows[0] || {};
      const er = earnRes.rows[0] || {};
      return {
        balance_usd: Number(u.balance_usd || 0),
        total_deposited_usd: Number(u.total_deposited_usd || 0),
        total_spent_usd: Number(u.total_spent_usd || 0),
        active_api_keys: Number(k.active_keys || 0),
        usage: {
          total_calls: Number(usg.total_calls || 0),
          total_tokens: Number(usg.total_tokens || 0),
          total_cost_usd: Number(usg.total_cost_usd || 0),
          recent: (recentRes.rows || []).map((r: any) => ({
            model: r.model,
            prompt_tokens: Number(r.prompt_tokens || 0),
            completion_tokens: Number(r.completion_tokens || 0),
            cost_usd: Number(r.total_cost_usd || 0),
            at: r.created_at,
          })),
        },
        routing_24h: {
          served: Number(rt.ok_24h || 0),
          failed: Number(rt.failed_24h || 0),
        },
        sharing_earnings: {
          served_calls: Number(er.served_calls || 0),
          earned_usd: Number(er.earned_usd || 0),
        },
        console_url: CONSOLE,
      };
    }, { setSearchPath: false });
    return textContent(data);
  }

  if (name === "verxl_web_search") {
    const query = String(args?.query || "").trim().slice(0, 400);
    if (!query) return textContent({ error: "query is required." }, true);
    const provider = ["firecrawl", "exa", "brave"].includes(String(args?.provider || ""))
      ? String(args.provider)
      : "firecrawl";
    const key = typeof args?.search_api_key === "string" ? args.search_api_key.trim() : "";
    const res = await fetch(new URL("/api/search", context.request.url).toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider, query, key }),
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    const parsed = (() => { try { return JSON.parse(text); } catch { return { raw: text }; } })();
    return textContent(parsed, !res.ok);
  }

  if (name === "verxl_get_api_key") {
    return textContent({
      console: CONSOLE,
      steps: [
        "Open the console in a browser.",
        "Sign in with wallet or email, deposit USDC on Arbitrum (minimum $1) if using billed models.",
        "Create the API key and copy it once into your agent's secret store.",
      ],
      docs: DOCS,
      note: "The user must complete wallet approval. The MCP server cannot create or fund keys.",
    });
  }

  if (name === "verxl_payment_instructions") {
    const r = await publicJson("https://verxl.com/api/deposit/config");
    return textContent({
      deposit_config: (() => { try { return JSON.parse(r.body); } catch { return r.body; } })(),
      console: CONSOLE,
      note: "The user signs and sends the deposit from their own wallet. The MCP server never holds funds or private keys.",
    });
  }

  if (name === "verxl_chat") {
    const key = typeof args?.api_key === "string" ? args.api_key.trim() : "";
    if (!key || !(key.startsWith("vrxl_live_") || key.startsWith("vrxl_grant_") || key.startsWith("vtok_"))) {
      return textContent(
        {
          error: "A valid Verxl API key (vrxl_live_...) is required.",
          get_key: CONSOLE,
          docs: DOCS,
          note: "Do not invent a key. Ask the user to create and fund one at the console.",
        },
        true
      );
    }
    if (!Array.isArray(args.messages) || args.messages.length === 0) {
      return textContent({ error: "messages must be a non-empty array.", docs: DOCS }, true);
    }
    const res = await fetch(CHAT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, "X-Title": "Verxl MCP" },
      body: JSON.stringify({
        model: args.model,
        messages: args.messages,
        max_tokens: args.max_tokens ?? 512,
        temperature: args.temperature ?? 0.7,
        ...(args.think !== undefined ? { think: args.think } : {}),
        ...(typeof args.reasoning_effort === "string" ? { reasoning_effort: args.reasoning_effort } : {}),
        stream: false,
      }),
    });
    const body = await res.text();
    if (!res.ok) {
      return textContent(
        {
          status: res.status,
          upstream: (() => { try { return JSON.parse(body); } catch { return body; } })(),
          get_key: CONSOLE,
          docs: DOCS,
          note:
            res.status === 401
              ? "Missing or invalid key; ask the user for a valid key."
              : res.status === 402
              ? "The key has no funded balance; ask the user to top up at the console."
              : "Inference failed; return the upstream error to the user.",
        },
        true
      );
    }
    const parsed = (() => { try { return JSON.parse(body); } catch { return null; } })();
    const content = parsed?.choices?.[0]?.message?.content ?? body;
    return textContent({
      content,
      usage: parsed?.usage ?? null,
      model: parsed?.model ?? args.model,
      served_by: res.headers.get("X-Verxl-Served-By") || undefined,
      tier: res.headers.get("X-Verxl-Tier") || undefined,
    });
  }

  return textContent({ error: `Unknown tool: ${name}`, docs: DOCS }, true);
}

export const onRequestOptions: PagesFunction<Env> = async () =>
  new Response(null, { status: 204, headers: CORS_HEADERS });

export const onRequestGet: PagesFunction<Env> = async () =>
  json({
    name: "verxl",
    version: "1.1.0",
    description: "Verxl Protocol remote MCP server",
    transport: "streamable-http",
    protocolVersion: PROTOCOL_VERSION,
    endpoint: "https://verxl.com/mcp",
    docs: DOCS,
    tools: TOOLS.map((t) => ({ name: t.name, description: t.description })),
    resources: RESOURCES.map((r) => r.uri),
  });

export const onRequestPost: PagesFunction<Env> = async (context) => {
  let msg: any;
  try {
    msg = await context.request.json();
  } catch {
    return rpcError(null, -32700, "Parse error");
  }

  const id = msg?.id ?? null;
  const method = msg?.method;
  const params = msg?.params ?? {};

  if (typeof method !== "string") return rpcError(id, -32600, "Invalid Request");

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return new Response(null, { status: 202, headers: CORS_HEADERS });
  }

  if (method === "initialize") {
    return rpcResult(id, {
      protocolVersion: params?.protocolVersion || PROTOCOL_VERSION,
      capabilities: {
        tools: { listChanged: false },
        resources: { subscribe: false, listChanged: false },
        prompts: { listChanged: false },
      },
      serverInfo: { name: "verxl", version: "1.1.0" },
      instructions: INSTRUCTIONS,
    });
  }

  if (method === "ping") return rpcResult(id, {});
  if (method === "tools/list") return rpcResult(id, { tools: TOOLS });
  if (method === "prompts/list") return rpcResult(id, { prompts: [] });
  if (method === "resources/list") return rpcResult(id, { resources: RESOURCES });

  if (method === "resources/read") {
    const uri = String(params?.uri || "");
    if (uri === "verxl://models") {
      const r = await publicJson(MODELS);
      return rpcResult(id, { contents: [{ uri, mimeType: "application/json", text: r.body }] });
    }
    if (uri === "verxl://shared-models") {
      const r = await publicJson("https://verxl.com/api/market");
      return rpcResult(id, { contents: [{ uri, mimeType: "application/json", text: r.body }] });
    }
    if (uri === "verxl://docs") {
      const r = await publicJson(LLMS);
      return rpcResult(id, { contents: [{ uri, mimeType: "text/plain", text: r.body }] });
    }
    return rpcError(id, -32602, `Unknown resource URI: ${uri}`);
  }

  if (method === "tools/call") {
    const name = params?.name;
    if (typeof name !== "string") return rpcError(id, -32602, "Tool name required");
    try {
      return rpcResult(id, await callTool(name, params?.arguments ?? {}, context));
    } catch (err: any) {
      return rpcResult(id, textContent({ error: err?.message || "Tool failed", docs: DOCS }, true));
    }
  }

  return rpcError(id, -32601, `Method not found: ${method}`);
};
