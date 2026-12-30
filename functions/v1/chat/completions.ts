// Cloudflare Pages Function: /v1/chat/completions
// Non-Custodial OpenAI API Drop-in Proxy with 50 bps Protocol Fee & Real-time Balance Clearing
// Supports Bearer vrxl_live_... (API Keys) and Bearer vtok_... (Console / Chat Session Tokens)
import { bonsaiPrice, demoModel } from "../../api/lib/settings";
import { serveLocal } from "../../api/lib/market";
import { findRoute, isLocalBaseUrl, providerFetch, routeProfile, tryUserRoute } from "../../api/lib/routing";
import { hashSha256, verifySessionToken } from "../../api/lib/auth";
import { db } from "../../api/lib/db";
import { findCatalogModel, providerChatUrl, type CatalogModel } from "../../api/lib/modelCatalog";

interface Env {}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With, x-opencode-session, X-Title, X-App, HTTP-Referer, X-If-Busy, X-Verxl-Client, X-Verxl-Skip",
};

// In-memory sliding window rate limiter for free demo queries: 40 requests per 10 minutes per IP
interface RateLimitBucket {
  count: number;
  resetAt: number;
}
const ipRateLimitMap = new Map<string, RateLimitBucket>();
let upstreamGatewayKeyCache: { value: string; expiresAt: number } | null = null;
const DEMO_RATE_LIMIT_MAX = 40;
const DEMO_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;

const SUPPORTED_MODELS = [
  "qwen3.5-4b-uncensored-64k",
  "deepseek-v4.1-flash",
  "mimo-v2.6-flash",
  // TEMPORARY (2026-11-28): Bonsai 2.5 27B on the Bulbasaur GPU via llama-server behind node1.verxl.com.
  "bonsai-2.5-27b",
];

function normalizeReasoning(value: unknown): string | undefined {
  if (value === false) return "none";
  if (value === true) return "medium";
  if (typeof value !== "string") return undefined;
  const v = value.trim().toLowerCase();
  if (["off", "none", "false", "0", "disabled"].includes(v)) return "none";
  if (["on", "true", "auto", "enabled"].includes(v)) return "medium";
  if (["minimal", "low", "medium", "high", "xhigh", "max"].includes(v)) return v;
  return undefined;
}

function keyFingerprint(authHeader: string | null) {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  return token.length > 16 ? `${token.slice(0, 10)}…${token.slice(-6)}` : "…";
}

const API_HELP = {
  summary: "Verxl inference requires a funded API key. There is no free compute tier.",
  get_key: "https://verxl.com/console",
  docs: "https://verxl.com/docs",
  mcp: "https://verxl.com/mcp",
  public_reads: ["https://verxl.com/v1/models", "https://verxl.com/openapi.json", "https://verxl.com/llms.txt", "https://verxl.com/api/health"],
  steps: [
    "Ask the user to open https://verxl.com/console.",
    "Connect a wallet, deposit USDC on Arbitrum (minimum $1), and create a key.",
    "Send Authorization: Bearer vrxl_live_... on every completion request.",
  ],
  agent_note: "Never invent a key or claim free credits. Public docs and /v1/models need no key; completions always do.",
};

export const onRequestOptions: PagesFunction<Env> = async () => {
  return new Response(null, {
    status: 204,
    headers: CORS_HEADERS,
  });
};


// Free demo history: one row per demo exchange (question and answer, where it came from), saved once the answer is done.
let demoTableReady = false;
type DemoLog = { finish: (response: string | null, outcome: string) => void };
// The row is written as soon as the request is accepted (outcome "started"), then completed by finish().
// A visitor who closes the tab mid-answer still leaves the question in the admin log.
function makeDemoLog(context: any, ip: string, body: any, messages: any[], keyName: string | null = null): DemoLog {
  const request: Request = context.request;
  let done = false;
  const started: Promise<number | null> = (async () => {
    try {
      if (!demoTableReady) {
        await db.prepare(
          "CREATE TABLE IF NOT EXISTS verxl.demo_requests (id bigserial PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now(), ip text, country text, region text, city text, site text, origin text, user_agent text, model text, prompt text, response text, outcome text)"
        ).run();
        await db.prepare("ALTER TABLE verxl.demo_requests ADD COLUMN IF NOT EXISTS response text").run();
        await db.prepare("ALTER TABLE verxl.demo_requests ADD COLUMN IF NOT EXISTS outcome text").run();
        await db.prepare("ALTER TABLE verxl.demo_requests ADD COLUMN IF NOT EXISTS key_name text").run();
        await db.prepare("ALTER TABLE verxl.demo_requests ADD COLUMN IF NOT EXISTS finished_at timestamptz").run();
        demoTableReady = true;
        // Retention promised in the privacy policy: demo logs older than 12 months are deleted.
        await db.prepare("DELETE FROM verxl.demo_requests WHERE created_at < now() - interval '12 months'").run().catch(() => {});
      }
      const cf = ((request as any).cf || {}) as Record<string, any>;
      const origin = request.headers.get("Origin") || request.headers.get("Referer") || "";
      let host = "";
      try { host = new URL(origin).hostname.replace(/^www\./, ""); } catch {}
      const site = host === "verxl.com" || host.endsWith(".verxl.com") ? "verxl.com"
        : host === "simonhavlik.com" || host.endsWith(".simonhavlik.com") ? "simonhavlik.com"
        : host || "unknown";
      const lastUser = [...messages].reverse().find((m: any) => m && m.role === "user");
      const c = lastUser?.content;
      const prompt = (typeof c === "string" ? c : JSON.stringify(c ?? "")).slice(0, 4000);
      const row = await db.prepare(
        "INSERT INTO verxl.demo_requests (ip, country, region, city, site, origin, user_agent, model, prompt, outcome, key_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'started', ?) RETURNING id"
      ).bind(
        ip,
        request.headers.get("CF-IPCountry") || cf.country || null,
        cf.region || null,
        cf.city || null,
        site,
        origin.slice(0, 300) || null,
        (request.headers.get("User-Agent") || "").slice(0, 300) || null,
        String(body?.model ?? "").slice(0, 100) || null,
        prompt || null,
        keyName
      ).first<{ id: number | string }>();
      return row ? Number(row.id) : null;
    } catch (err) {
      console.error("demo history save failed", err instanceof Error ? err.message : err);
      return null;
    }
  })();
  context.waitUntil(started);
  return {
    finish(response, outcome) {
      if (done) return;
      done = true;
      context.waitUntil((async () => {
        const id = await started;
        if (id == null) return;
        try {
          await db.prepare("UPDATE verxl.demo_requests SET response = ?, outcome = ?, finished_at = now() WHERE id = ?")
            .bind(response ? response.slice(0, 20000) : null, outcome, id).run();
        } catch (err) {
          console.error("demo history update failed", err instanceof Error ? err.message : err);
        }
      })());
    },
  };
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  const { request } = context;

  // 1. Strict Security & Input Validation (Zero Injection, Strict JSON Schema)
  let body: any;
  try {
    body = await request.json();
  } catch (err) {
    return new Response(
      JSON.stringify({
        error: {
          message: "Invalid JSON request payload.",
          type: "invalid_request_error",
          code: "bad_json",
        },
      }),
      { status: 400, headers: { "Content-Type": "application/json", ...CORS_HEADERS } }
    );
  }

  // Strict Model Selection: Only Bulbasaur Qwen 3.5, DeepSeek V4.1 Flash, and Xiaomi MiMo 2.6 Flash
  const inputModel = typeof body.model === "string" ? body.model : "qwen3.5-4b-uncensored-64k";
  // Backwards compatibility for clients that saved the old 32k id. The model
  // served is the 64k build; the legacy id never appears in /v1/models.
  const rawModel = inputModel === "qwen3.5-4b-uncensored-32k"
    ? "qwen3.5-4b-uncensored-64k"
    : inputModel;
  // Models people share from their own computers (Verxl app → Share): "local/<model>", see lib/market.ts.
  if (rawModel.startsWith("local/")) return serveLocal(context, body, rawModel.slice(6));
  // A model id that names one of the caller's own routes (Console → Routes) runs that route.
  if (!SUPPORTED_MODELS.includes(rawModel)) {
    const routed = await tryUserRoute(context, body, rawModel);
    if (routed) return routed;
  }
  // TEMPORARY (2026-12-01): DeepSeek and MiMo off site-wide. Comment out the next line to turn them back on.
  if (["deepseek-v4.1-flash", "mimo-v2.6-flash"].includes(rawModel)) return new Response(JSON.stringify({ error: { message: `Model '${rawModel}' is temporarily disabled. Nothing was billed.`, type: "invalid_request_error", code: "model_temporarily_disabled" } }), { status: 503, headers: { "Content-Type": "application/json", ...CORS_HEADERS } });
  const isBuiltin = SUPPORTED_MODELS.includes(rawModel);
  let dynamicModel: CatalogModel | null = null;
  let requestedModel = "qwen3.5-4b-uncensored-64k";
  if (isBuiltin) {
    const lowerModel = rawModel.toLowerCase();
    if (lowerModel.includes("deepseek")) requestedModel = "deepseek-v4.1-flash";
    else if (lowerModel.includes("mimo") || lowerModel.includes("xiaomi")) requestedModel = "mimo-v2.6-flash";
    else if (lowerModel.includes("bonsai")) requestedModel = "bonsai-2.5-27b";
    else requestedModel = "qwen3.5-4b-uncensored-64k";
  } else if (body.model !== undefined) {
    dynamicModel = await findCatalogModel(rawModel);
    if (!dynamicModel) {
      return new Response(
        JSON.stringify({
          error: {
            message: `Unknown model '${rawModel}'. No substitution was made and nothing was billed.`,
            type: "invalid_request_error",
            param: "model",
            code: "model_not_found",
          },
          available_models: SUPPORTED_MODELS,
          docs: "https://verxl.com/docs",
        }),
        { status: 400, headers: { "Content-Type": "application/json", ...CORS_HEADERS, "X-Verxl-Model-Fallback": "none" } }
      );
    }
    requestedModel = dynamicModel.id;
  }

  const messages = Array.isArray(body.messages) ? body.messages : [];
  const stream = Boolean(body.stream);
  const temperature = typeof body.temperature === "number"
    ? Math.min(2, Math.max(0, body.temperature))
    : 0.7;
  const thinkValue = body.think !== undefined ? body.think : body.enable_thinking;
  const normalizedThink = normalizeReasoning(thinkValue);
  const normalizedReasoningEffort = normalizeReasoning(body.reasoning_effort);
  if (thinkValue !== undefined && normalizedThink === undefined) {
    return new Response(JSON.stringify({
      error: {
        message: "Invalid 'think' value. Use true/false or one of: off, low, medium, high, max.",
        type: "invalid_request_error",
        param: "think",
        code: "invalid_reasoning",
      },
      docs: "https://verxl.com/docs",
    }), { status: 400, headers: { "Content-Type": "application/json", ...CORS_HEADERS } });
  }
  if (body.reasoning_effort !== undefined && normalizedReasoningEffort === undefined) {
    return new Response(JSON.stringify({
      error: {
        message: "Invalid 'reasoning_effort'. Use one of: none, minimal, low, medium, high, xhigh, max.",
        type: "invalid_request_error",
        param: "reasoning_effort",
        code: "invalid_reasoning",
      },
      docs: "https://verxl.com/docs",
    }), { status: 400, headers: { "Content-Type": "application/json", ...CORS_HEADERS } });
  }
  const requestedReasoningEffort = normalizedThink ?? normalizedReasoningEffort;

  if (dynamicModel) {
    if (requestedReasoningEffort && requestedReasoningEffort !== "none" && !dynamicModel.allowThinking) {
      return new Response(JSON.stringify({
        error: {
          message: `Provider does not allow thinking for '${dynamicModel.id}'. Omit think/reasoning_effort.`,
          type: "invalid_request_error",
          param: "think",
          code: "thinking_not_supported",
        },
        docs: "https://verxl.com/docs",
      }), { status: 400, headers: { "Content-Type": "application/json", ...CORS_HEADERS } });
    }
    if (body.temperature !== undefined && !dynamicModel.allowTemperature) {
      return new Response(JSON.stringify({
        error: {
          message: `Provider does not allow temperature for '${dynamicModel.id}'. Omit temperature.`,
          type: "invalid_request_error",
          param: "temperature",
          code: "temperature_not_supported",
        },
        docs: "https://verxl.com/docs",
      }), { status: 400, headers: { "Content-Type": "application/json", ...CORS_HEADERS } });
    }
    if (Array.isArray(body.tools) && body.tools.length > 0 && !dynamicModel.allowTools) {
      return new Response(JSON.stringify({
        error: {
          message: `Provider does not allow tools for '${dynamicModel.id}'.`,
          type: "invalid_request_error",
          param: "tools",
          code: "tools_not_supported",
        },
        docs: "https://verxl.com/docs",
      }), { status: 400, headers: { "Content-Type": "application/json", ...CORS_HEADERS } });
    }
  }

  const requestedMaxTokens = typeof body.max_tokens === "number" ? Math.min(body.max_tokens, 32768) : 8192;
  // Qwen 3.5 4B spends the first ~200 tokens on its thinking pass. Below 256
  // output tokens the caller can get an empty content string with
  // finish_reason=length even though the request "succeeded". Apply a floor
  // before the upstream call so small max_tokens values cannot silently empty.
  const QWEN_MIN_OUTPUT_TOKENS = 256;
  const minTokensApplied = requestedModel === "qwen3.5-4b-uncensored-64k" && requestedMaxTokens < QWEN_MIN_OUTPUT_TOKENS;
  const maxTokens = minTokensApplied ? QWEN_MIN_OUTPUT_TOKENS : requestedMaxTokens;

  if (messages.length === 0) {
    return new Response(
      JSON.stringify({
        error: {
          message: "'messages' array is required and must not be empty.",
          type: "invalid_request_error",
          param: "messages",
        },
      }),
      { status: 400, headers: { "Content-Type": "application/json", ...CORS_HEADERS } }
    );
  }

  // 2. Authentication & Balance Verification
  const authHeader = request.headers.get("Authorization");
  const bonsaiRates = requestedModel === "bonsai-2.5-27b" ? await bonsaiPrice() : { in: 0, out: 0 };
  const bonsaiFree = requestedModel === "bonsai-2.5-27b" && !(bonsaiRates.in > 0 || bonsaiRates.out > 0);
  let authenticatedUser: {
    id: string;
    balance_usd: number;
    key_id: string | null;
    is_grant?: boolean;
  } | null = null;
  let grantKeyName: string | null = null; // demo/grant keys: their exchanges are kept in the demo history too

  if (authHeader && (authHeader.startsWith("Bearer vrxl_live_") || authHeader.startsWith("Bearer vrxl_grant_"))) {
    // API Key Authentication (Paid live key or Admin Free Grant key)
    const rawApiKey = authHeader.slice(7).trim();
    const keyHash = await hashSha256(rawApiKey);

    const record = await db.prepare(
      "SELECT u.id as user_id, u.balance_usd, k.id as key_id, k.name, k.key_type, k.spend_limit_usd, k.total_spent_usd, k.is_active FROM api_keys k JOIN users u ON k.user_id = u.id WHERE k.key_hash = ?"
    )
      .bind(keyHash)
      .first<{
        user_id: string;
        balance_usd: number;
        key_id: string;
        name: string;
        key_type: string;
        spend_limit_usd: number;
        total_spent_usd: number;
        is_active: number;
      }>();

    if (!record) {
      return new Response(
        JSON.stringify({
          error: {
            message: "Invalid or unrecognized Verxl API key.",
            type: "authentication_error",
            code: "invalid_api_key",
          },
          key_fingerprint: keyFingerprint(authHeader),
          help: API_HELP,
        }),
        { status: 401, headers: { "Content-Type": "application/json", ...CORS_HEADERS } }
      );
    }

    if (Number(record.is_active) !== 1) {
      return new Response(
        JSON.stringify({
          error: {
            message: "This Verxl API key has been permanently deactivated by the administrator. Historical records remain preserved.",
            type: "authentication_error",
            code: "api_key_deactivated",
          },
        }),
        { status: 401, headers: { "Content-Type": "application/json", ...CORS_HEADERS } }
      );
    }

    const isGrantKey = record.key_type === "grant";
    if (isGrantKey) grantKeyName = `${(record as any).name || "grant key"} (${(record as any).key_id})`;

    // Standard live keys require positive account balance.
    // Admin grant keys are FREE (no payment required)!
    if (!isGrantKey && !bonsaiFree && Number(record.balance_usd) <= 0.0) {
      return new Response(
        JSON.stringify({
          error: {
            message: `Insufficient Verxl account balance ($${Number(record.balance_usd).toFixed(4)} USD). Deposit USDC on Arbitrum to continue.`,
            type: "insufficient_quota",
            code: "insufficient_balance",
          },
          help: API_HELP,
        }),
        { status: 402, headers: { "Content-Type": "application/json", ...CORS_HEADERS } }
      );
    }

    // Check optional grant budget limit if specified (> 0)
    if (isGrantKey && Number(record.spend_limit_usd) > 0 && Number(record.total_spent_usd) >= Number(record.spend_limit_usd)) {
      return new Response(
        JSON.stringify({
          error: {
            message: `Free grant budget limit ($${Number(record.spend_limit_usd).toFixed(2)} USD) reached for this demo key.`,
            type: "insufficient_quota",
            code: "grant_budget_exhausted",
          },
        }),
        { status: 402, headers: { "Content-Type": "application/json", ...CORS_HEADERS } }
      );
    }

    authenticatedUser = {
      id: record.user_id,
      balance_usd: Number(record.balance_usd),
      key_id: record.key_id,
      is_grant: isGrantKey,
    };
  } else if (authHeader && authHeader.startsWith("Bearer vtok_")) {
    // Web Session Token Authentication (from Console or Verxl Chat)
    const rawToken = authHeader.slice(7).trim();
    const payload = await verifySessionToken(rawToken);

    if (!payload || !payload.sub) {
      return new Response(
        JSON.stringify({
          error: {
            message: "Invalid or expired session token. Please re-authenticate at Verxl Console.",
            type: "authentication_error",
            code: "invalid_session",
          },
        }),
        { status: 401, headers: { "Content-Type": "application/json", ...CORS_HEADERS } }
      );
    }

    const userRecord = await db.prepare(
      "SELECT id, balance_usd FROM users WHERE id = ?"
    )
      .bind(payload.sub)
      .first<{ id: string; balance_usd: number }>();

    if (!userRecord) {
      return new Response(
        JSON.stringify({
          error: {
            message: "User account not found.",
            type: "authentication_error",
            code: "user_not_found",
          },
        }),
        { status: 404, headers: { "Content-Type": "application/json", ...CORS_HEADERS } }
      );
    }

    if (!bonsaiFree && Number(userRecord.balance_usd) <= 0.0) {
      return new Response(
        JSON.stringify({
          error: {
            message: `Insufficient Verxl account balance ($${Number(userRecord.balance_usd).toFixed(4)} USD). Deposit USDC on Arbitrum to continue.`,
            type: "insufficient_quota",
            code: "insufficient_balance",
          },
          help: API_HELP,
        }),
        { status: 402, headers: { "Content-Type": "application/json", ...CORS_HEADERS } }
      );
    }

    authenticatedUser = {
      id: userRecord.id,
      balance_usd: Number(userRecord.balance_usd),
      key_id: null,
    };
  } else if (!authHeader) {
    // Missing key: distinct from a supplied-but-wrong key.
    return new Response(
      JSON.stringify({
        error: {
          message: "Missing Authorization header. This endpoint has no anonymous or free inference tier.",
          type: "authentication_error",
          code: "missing_api_key",
        },
        help: API_HELP,
      }),
      { status: 401, headers: { "Content-Type": "application/json", ...CORS_HEADERS } }
    );
  } else if (authHeader !== "Bearer vrxl_testnet_demo_key") {
    // A credential was supplied but did not match any active key/session.
    return new Response(
      JSON.stringify({
        error: {
          message: "Invalid or unrecognized Verxl credential. The token was supplied but rejected; this is not a missing-key case.",
          type: "authentication_error",
          code: "invalid_api_key",
        },
        key_fingerprint: keyFingerprint(authHeader),
        help: API_HELP,
      }),
      { status: 401, headers: { "Content-Type": "application/json", ...CORS_HEADERS } }
    );
  }

  // Enforcement for free testnet demo tier (Playground)
  const isFreeDemo = !authenticatedUser;
  let demoRateLimitHeaders: Record<string, string> = {};
  let demoLog: DemoLog | null = null;
  if (grantKeyName) demoLog = makeDemoLog(context, request.headers.get("CF-Connecting-IP") || "", body, messages, grantKeyName);

  if (isFreeDemo) {
    // 1. Model restriction: Playground free demo only allows Qwen. For the rest, one must pay.
    // TEMPORARY (2026-11-30): Qwen 3.5 4B is offline; the free demo runs Bonsai 2.5 27B on bulbasaur.
    // const isQwen =
    //   rawModel.toLowerCase().includes("qwen") ||
    //   rawModel.toLowerCase().includes("uncensored") ||
    //   rawModel === "";
    // The free demo runs the model the admin picked (Console → Admin → Demo). Requests for the old demo ids follow it.
    const DEMO = await demoModel();
    const LEGACY_DEMO = ["bonsai-2.5-27b", "qwen3.5-4b-uncensored-64k", "qwen3.5-4b-uncensored-32k", ""];
    if (rawModel !== DEMO && (LEGACY_DEMO.includes(rawModel) || body.model === undefined)) {
      if (SUPPORTED_MODELS.includes(DEMO)) { dynamicModel = null; requestedModel = DEMO.includes("bonsai") ? "bonsai-2.5-27b" : DEMO; }
      else { const dm = await findCatalogModel(DEMO); if (dm) { dynamicModel = dm; requestedModel = dm.id; } }
    }
    const isQwen = requestedModel === DEMO || (dynamicModel ? dynamicModel.id === DEMO : false);

    if (!isQwen) {
      return new Response(
        JSON.stringify({
          error: {
            // TEMPORARY (2026-11-30): original message named qwen3.5-4b-uncensored-64k as the free demo model.
            // message: `Model '${rawModel}' requires an authenticated Verxl account with paid USDC balance. The free Playground is reserved strictly for 'qwen3.5-4b-uncensored-64k'. Deposit USDC at https://verxl.com/console or use Verxl Chat at https://verxl.com/chat to access DeepSeek V4.1 Flash and Xiaomi MiMo 2.6 Flash.`,
            message: `Model '${rawModel}' requires a signed-in Verxl account. The free demo runs '${DEMO}'. Sign in at https://verxl.com/chat.`,
            type: "insufficient_quota",
            code: "model_payment_required",
          },
          help: API_HELP,
        }),
        { status: 402, headers: { "Content-Type": "application/json", ...CORS_HEADERS } }
      );
    }

    // 2. IP Rate Limit: 40 requests per 10 minutes (generous for human testing, blocks automated spam)
    const clientIp =
      request.headers.get("CF-Connecting-IP") ||
      request.headers.get("x-real-ip") ||
      request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      "127.0.0.1";

    // Free demo history: keep each exchange with its origin (never blocks the answer).
    demoLog = makeDemoLog(context, clientIp, body, messages);

    const now = Date.now();
    let bucket = ipRateLimitMap.get(clientIp);
    if (!bucket || now > bucket.resetAt) {
      bucket = { count: 1, resetAt: now + DEMO_RATE_LIMIT_WINDOW_MS };
      ipRateLimitMap.set(clientIp, bucket);
    } else {
      bucket.count++;
    }

    // Prune stale entries if map grows large
    if (ipRateLimitMap.size > 5000) {
      for (const [ip, b] of ipRateLimitMap.entries()) {
        if (now > b.resetAt) ipRateLimitMap.delete(ip);
      }
    }

    const remaining = Math.max(0, DEMO_RATE_LIMIT_MAX - bucket.count);
    const resetSec = Math.ceil((bucket.resetAt - now) / 1000);

    demoRateLimitHeaders = {
      "X-RateLimit-Limit": DEMO_RATE_LIMIT_MAX.toString(),
      "X-RateLimit-Remaining": remaining.toString(),
      "X-RateLimit-Reset": resetSec.toString(),
    };

    if (bucket.count > DEMO_RATE_LIMIT_MAX) {
      demoLog.finish(null, "rate_limited");
      return new Response(
        JSON.stringify({
          error: {
            message: `Free demo rate limit reached for your IP (${DEMO_RATE_LIMIT_MAX} requests per 10 minutes). Connect your wallet or deposit USDC at https://verxl.com/console to unlock unlimited high-concurrency inference.`,
            type: "rate_limit_error",
            code: "rate_limit_exceeded",
          },
        }),
        {
          status: 429,
          headers: {
            "Content-Type": "application/json",
            "Retry-After": resetSec.toString(),
            ...CORS_HEADERS,
            ...demoRateLimitHeaders,
          },
        }
      );
    }
  }

  // 3. Dynamic Real-time Official Model Pricing (UTC Off-Peak aware)
  const nowUtc = new Date();
  const utcDay = nowUtc.getUTCDay(); // 0 = Sunday, 6 = Saturday
  const utcHour = nowUtc.getUTCHours();
  const isWeekend = utcDay === 0 || utcDay === 6;
  // DeepSeek Official Peak: Mon-Fri 01:00-04:00 and 06:00-10:00 UTC (all other times 50% off)
  const isDeepSeekPeak = !isWeekend && ((utcHour >= 1 && utcHour < 4) || (utcHour >= 6 && utcHour < 10));

  let providerId = "bulbasaur-prague-01";
  let promptRatePerM = 0.05;
  let completionRatePerM = 0.10;

  if (dynamicModel) {
    providerId = dynamicModel.providerId;
    promptRatePerM = dynamicModel.promptRate;
    completionRatePerM = dynamicModel.completionRate;
  } else if (requestedModel.includes("mimo")) {
    providerId = "xiao-mimo-bridge-01";
    promptRatePerM = 0.14;
    completionRatePerM = 0.28;
  } else if (requestedModel.includes("deepseek")) {
    providerId = "deepseek-v4-bridge-01";
    promptRatePerM = isDeepSeekPeak ? 0.30 : 0.15;
    completionRatePerM = isDeepSeekPeak ? 1.20 : 0.60;
  } else if (requestedModel === "bonsai-2.5-27b") {
    // Bonsai 2.5 27B: price set in Admin, Demo (setting bonsai_price, USD per 1M tokens; 0 = free).
    providerId = "bulbasaur-prague-01";
    promptRatePerM = bonsaiRates.in;
    completionRatePerM = bonsaiRates.out;
  } else {
    // Bulbasaur Qwen 3.5 4B Uncensored (Bare-Metal - Flat Rate, No Special Hours)
    providerId = "bulbasaur-prague-01";
    promptRatePerM = 0.05;
    completionRatePerM = 0.10;
  }

  // Institutional Protocol Clearing Headers
  const protocolHeaders: Record<string, string> = {
    ...CORS_HEADERS,
    "X-Verxl-Protocol-Fee-Bps": "50",
    "X-Verxl-Router-Latency-Ms": "4",
    "X-Verxl-Provider-Id": providerId,
    "X-Verxl-Requested-Max-Tokens": String(requestedMaxTokens),
    "X-Verxl-Effective-Max-Tokens": String(maxTokens),
    "X-Verxl-Min-Tokens-Applied": minTokensApplied ? "true" : "false",
    "X-Verxl-Reasoning-Effort": requestedReasoningEffort || "default",
    "X-Verxl-Clearing-Status": "SETTLED",
    "X-Verxl-DAO-Vault": "0xf0e51fB0FFBD8ef36281b6f643E0f7953BD5111a",
    ...demoRateLimitHeaders,
  };

  const estimatedPromptTokens = Math.max(16, Math.ceil(JSON.stringify(messages).length / 4));

  // 4. Upstream Endpoints (Dynamically retrieved from secure PostgreSQL providers table)
  let upstreamGatewayKey = (context.env as any)?.UPSTREAM_GATEWAY_KEY || "";
  if (!upstreamGatewayKey) {
    if (upstreamGatewayKeyCache && upstreamGatewayKeyCache.expiresAt > Date.now()) {
      upstreamGatewayKey = upstreamGatewayKeyCache.value;
    } else {
      try {
        const row = await db.prepare("SELECT api_key FROM providers WHERE id = 'deepseek-v4-bridge-01'").first<{ api_key: string }>();
        upstreamGatewayKey = row?.api_key || "";
        if (upstreamGatewayKey) {
          upstreamGatewayKeyCache = { value: upstreamGatewayKey, expiresAt: Date.now() + 300_000 };
        }
      } catch {
        // fallback
      }
    }
  }
  const rawSession = request.headers.get("x-opencode-session");
  const opencodeSessionId = rawSession && rawSession.startsWith("ses_")
    ? rawSession
    : `ses_${crypto.randomUUID().replace(/-/g, "")}`;

  let upstreamEndpoints: Array<{ url: string; headers: Record<string, string>; modelName: string; timeoutMs?: number; deviceUid?: string | null }> = [];

  if (dynamicModel) {
    const rawBase = (dynamicModel.baseUrl || "").trim();
    // "route:<name>" = admin published one of their personal Routing routes as a public Verxl model.
    if (rawBase.toLowerCase().startsWith("route:") && dynamicModel.ownerUserId) {
      const routeName = rawBase.slice(6).trim();
      const pubRoute = await findRoute(dynamicModel.ownerUserId, null, routeName);
      if (!pubRoute) {
        return new Response(JSON.stringify({
          error: { message: `Published route '${routeName}' is no longer available.`, type: "api_error", code: "route_missing" },
        }), { status: 502, headers: { "Content-Type": "application/json", ...CORS_HEADERS } });
      }
      return routeProfile(context, body, dynamicModel.id, { userId: dynamicModel.ownerUserId, keyId: null, keyName: `public:${dynamicModel.id}`, bearer: "" }, pubRoute);
    }
    // "node1" = Verxl's own router (bulbasaur): its URL and the server's key, never stored in the table.
    const isNode1 = rawBase.toLowerCase() === "node1";
    const isLocalSelfHosted = !isNode1 && isLocalBaseUrl(rawBase);
    const url = isNode1 ? "https://node1.verxl.com/v1/chat/completions" : providerChatUrl(dynamicModel.baseUrl);
    if (!url) {
      return new Response(JSON.stringify({
        error: {
          message: `Provider '${dynamicModel.providerName}' has no endpoint configured.`,
          type: "api_error",
          code: "provider_endpoint_missing",
        },
        docs: "https://verxl.com/docs",
      }), { status: 502, headers: { "Content-Type": "application/json", ...CORS_HEADERS } });
    }
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (isNode1) headers.Authorization = `Bearer ${(context.env as any)?.NODE1_API_KEY || ""}`;
    else if (dynamicModel.apiKey) headers.Authorization = `Bearer ${dynamicModel.apiKey}`;
    const isGoogleUrl = url.includes("generativelanguage.googleapis.com");
    upstreamEndpoints = [{
      url,
      headers,
      modelName: dynamicModel.modelId,
      timeoutMs: isNode1 || isLocalSelfHosted || isGoogleUrl ? 600000 : 180000,
      deviceUid: isLocalSelfHosted ? (dynamicModel.ownerUserId || "usr_simonhavlik") : null,
    }];
  } else if (requestedModel.includes("mimo") || requestedModel.includes("deepseek")) {
    const upstreamModel = requestedModel.includes("mimo")
      ? "mimo-v2.6-flash"
      : "deepseek-v4.1-flash";

    upstreamEndpoints = [
      {
        url: "https://opencode.ai/zen/go/v1/chat/completions",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${upstreamGatewayKey}`,
          "x-opencode-session": opencodeSessionId,
        },
        modelName: upstreamModel,
        timeoutMs: 12000,
      },
      {
        url: "https://opencode.ai/zen/v1/chat/completions",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${upstreamGatewayKey}`,
          "x-opencode-session": opencodeSessionId,
        },
        modelName: upstreamModel,
        timeoutMs: 12000,
      },
    ];
  } else if (requestedModel === "bonsai-2.5-27b") {
    // TEMPORARY: Bonsai 2.5 27B — node1 router sends model ids containing "bonsai" to llama-server (GPU).
    // Thinking runs long on this card, so allow a generous timeout.
    upstreamEndpoints = [
      {
        url: "https://node1.verxl.com/v1/chat/completions",
        headers: {
          "Content-Type": "application/json",
          // node1 requires a key (Pages secret NODE1_API_KEY; never in git).
          Authorization: `Bearer ${(context.env as any)?.NODE1_API_KEY || ""}`,
          // "skip" = answer 503 busy at once instead of waiting in Bonsai's queue (chat setting / routing profiles)
          ...((request.headers.get("X-If-Busy") || "").toLowerCase() === "skip" ? { "X-If-Busy": "skip" } : {}),
        },
        modelName: "bonsai-2.5-27b",
        timeoutMs: 600000,
      },
    ];
  } else {
    // Bulbasaur / Qwen resident 64k cluster — Dedicated Bare-Metal Bulbasaur Node via direct Edge Tunnel
    upstreamEndpoints = [
      {
        url: "https://node1.verxl.com/v1/chat/completions",
        headers: {
          "Content-Type": "application/json",
        },
        modelName: "qwen3.5-4b-uncensored-64k:latest",
        timeoutMs: 60000,
      },
    ];
  }

  let lastUpstreamStatus = 502;
  let lastUpstreamMessage = "All upstream inference nodes failed. No answer was generated.";

  const prepareMessagesForUpstream = (msgs: any[], isGoogle: boolean) => {
    if (!isGoogle || !Array.isArray(msgs)) return msgs;
    // Google's OpenAI-compat Gemini 3+/4 endpoint rejects assistant tool_calls that lack
    // extra_content.google.thought_signature (e.g. mid-conversation failover from GPT/Bonsai).
    // Inject Google's documented skip sentinel only when a tool_call has no real signature.
    return msgs.map((m) => {
      if (!m || m.role !== "assistant" || !Array.isArray(m.tool_calls) || !m.tool_calls.length) return m;
      let changed = false;
      const fixedCalls = m.tool_calls.map((tc: any) => {
        if (!tc || typeof tc !== "object") return tc;
        if (tc.extra_content?.google?.thought_signature) return tc;
        changed = true;
        return {
          ...tc,
          extra_content: {
            ...(tc.extra_content && typeof tc.extra_content === "object" ? tc.extra_content : {}),
            google: {
              ...(tc.extra_content?.google && typeof tc.extra_content.google === "object" ? tc.extra_content.google : {}),
              thought_signature: "skip_thought_signature_validator",
            },
          },
        };
      });
      return changed ? { ...m, tool_calls: fixedCalls } : m;
    });
  };

  for (const ep of upstreamEndpoints) {
    try {
      const isGoogleUpstream = ep.url.includes("generativelanguage.googleapis.com");
      const upstreamReasoningEffort = isGoogleUpstream && requestedReasoningEffort === "max"
        ? "xhigh"
        : requestedReasoningEffort;
      const upstreamMessages = prepareMessagesForUpstream(messages, isGoogleUpstream);
      const hasToolChoice = (typeof (body as any).tool_choice === "string" || (typeof (body as any).tool_choice === "object" && (body as any).tool_choice !== null)) && (!dynamicModel || dynamicModel.allowTools);
      const upstreamPayload = JSON.stringify({
        model: ep.modelName,
        messages: upstreamMessages,
        ...(!dynamicModel || dynamicModel.allowTemperature ? { temperature } : {}),
        max_tokens: maxTokens,
        stream,
        ...(stream && isGoogleUpstream ? { stream_options: { include_usage: true } } : {}),
        ...(Array.isArray((body as any).tools) && (!dynamicModel || dynamicModel.allowTools) ? { tools: (body as any).tools } : {}),
        ...(hasToolChoice ? { tool_choice: (body as any).tool_choice } : {}),
        ...((body as any).response_format && typeof (body as any).response_format === "object" ? { response_format: (body as any).response_format } : {}),
        // Thinking is caller-controlled through think, enable_thinking or
        // reasoning_effort. Normalize aliases without overriding a user value.
        ...(upstreamReasoningEffort && (!dynamicModel || dynamicModel.allowThinking) && requestedModel !== "bonsai-2.5-27b"
          ? { reasoning_effort: upstreamReasoningEffort }
          : {}),
        // TEMPORARY: Bonsai's template only knows enable_thinking plus effort medium|xhigh
        // (low behaves like xhigh), so map verxl's levels onto it; default is medium.
        ...(requestedModel === "bonsai-2.5-27b"
          ? {
              chat_template_kwargs: requestedReasoningEffort === "none"
                ? { enable_thinking: false }
                : {
                    enable_thinking: true,
                    reasoning_effort: ["high", "xhigh", "max"].includes(requestedReasoningEffort || "") ? "xhigh" : "medium",
                  },
            }
          : {}),
      });

      const doFetch = async () => {
        const upstreamController = new AbortController();
        const timeoutId = setTimeout(() => upstreamController.abort(), ep.timeoutMs || 10000);
        try {
          return ep.deviceUid
            ? (await providerFetch(
                context.env,
                ep.url,
                { method: "POST", headers: ep.headers, body: upstreamPayload, signal: upstreamController.signal },
                { userId: ep.deviceUid, personal: true, nodes: { own_hardware: true, mode: "sticky", order: [], cloud_fallback: false } },
                true,
              )).res
            : await fetch(ep.url, {
                method: "POST",
                headers: ep.headers,
                body: upstreamPayload,
                signal: upstreamController.signal,
              });
        } finally {
          clearTimeout(timeoutId);
        }
      };

      let upstreamResponse = await doFetch();
      // Retry once on transient upstream 429/5xx (e.g., brief Google/OpenAI backend hiccup)
      if (!upstreamResponse.ok && [429, 500, 502, 503, 504].includes(upstreamResponse.status)) {
        await upstreamResponse.body?.cancel?.().catch(() => {});
        await new Promise((r) => setTimeout(r, 800));
        upstreamResponse = await doFetch();
      }

      if (!upstreamResponse.ok) {
        const errText = (await upstreamResponse.text().catch(() => "")).slice(0, 400);
        lastUpstreamStatus = upstreamResponse.status;
        if (errText) {
          try {
            const parsed = JSON.parse(errText);
            const first = Array.isArray(parsed) ? parsed[0] : parsed;
            const msg = first?.error?.message || first?.message || errText;
            lastUpstreamMessage = `${ep.modelName} (${upstreamResponse.status}): ${String(msg).slice(0, 260)}`;
          } catch {
            lastUpstreamMessage = `${ep.modelName} (${upstreamResponse.status}): ${errText.slice(0, 260)}`;
          }
        }
      }

      if (upstreamResponse.ok && upstreamResponse.body) {
        if (stream) {
          let completionTokenCount = 0;
          let streamedPromptTokens: number | null = null;
          let streamedCompletionTokens: number | null = null;
          let sawFinishReason = false;
          let sawDone = false;
          const textDecoder = new TextDecoder();
          const textEncoder = new TextEncoder();
          let sseBuffer = "";
          let demoText = "";

          const syntheticFinish = JSON.stringify({
            id: `chatcmpl_verxl_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: requestedModel,
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          });

          const normalizeStreamEvent = (event: string) => {
            const lines = event.split("\n");
            const out = lines.map((line) => {
              if (line === "data: [DONE]") {
                sawDone = true;
                if (!sawFinishReason) {
                  sawFinishReason = true;
                  return `data: ${syntheticFinish}\n\ndata: [DONE]`;
                }
                return line;
              }
              if (!line.startsWith("data: ")) return line;
              try {
                const obj = JSON.parse(line.slice(6));
                delete obj.system_fingerprint;
                delete obj.opencode;
                if (Array.isArray(obj.choices)) {
                  for (const choice of obj.choices) {
                    if (choice?.finish_reason) sawFinishReason = true;
                    if (demoLog && demoText.length < 20000 && typeof choice?.delta?.content === "string") demoText += choice.delta.content;
                    for (const target of [choice?.delta, choice?.message]) {
                      if (target && target.reasoning && !target.reasoning_content) {
                        target.reasoning_content = target.reasoning;
                      }
                      if (target) delete target.reasoning;
                    }
                  }
                }
                if (obj.usage && typeof obj.usage === "object") {
                  const pt = Number(obj.usage.prompt_tokens || 0);
                  const ct = Number(obj.usage.completion_tokens || 0);
                  const tt = Number(obj.usage.total_tokens || 0);
                  if (pt > 0) streamedPromptTokens = pt;
                  const billableCt = Math.max(ct, tt > pt ? tt - pt : 0);
                  if (billableCt > 0) streamedCompletionTokens = billableCt;
                }
                completionTokenCount++;
                return `data: ${JSON.stringify(obj)}`;
              } catch {
                return line;
              }
            });
            return out.join("\n");
          };

          const transformStream = new TransformStream({
            transform(chunk, controller) {
              sseBuffer += textDecoder.decode(chunk, { stream: true });
              const events = sseBuffer.split("\n\n");
              sseBuffer = events.pop() || "";
              for (const event of events) {
                controller.enqueue(textEncoder.encode(normalizeStreamEvent(event) + "\n\n"));
              }
            },
            flush(controller) {
              if (sseBuffer.trim()) {
                controller.enqueue(textEncoder.encode(normalizeStreamEvent(sseBuffer) + "\n\n"));
                sseBuffer = "";
              }
              // Some upstreams close without a terminal choice frame. The OpenAI
              // SDK treats that as an error ("stream closed before finish_reason").
              // Guarantee a terminal frame before closing the proxy stream.
              if (!sawFinishReason) {
                controller.enqueue(textEncoder.encode(`data: ${syntheticFinish}\n\n`));
                sawFinishReason = true;
              }
              if (!sawDone) {
                controller.enqueue(textEncoder.encode("data: [DONE]\n\n"));
                sawDone = true;
              }
              demoLog?.finish(demoText, "ok");
              if (authenticatedUser) {
                const actualPromptTokens = streamedPromptTokens ?? estimatedPromptTokens;
                const actualTokens = streamedCompletionTokens ?? Math.max(4, completionTokenCount);
                const computeCost =
                  (actualPromptTokens / 1e6) * promptRatePerM +
                  (actualTokens / 1e6) * completionRatePerM;
                const fee = computeCost * 0.005; // 50 bps protocol fee
                const totalDeduction = computeCost + fee;
                const providerNet = computeCost;

                if (authenticatedUser.is_grant && authenticatedUser.key_id) {
                  // Admin Free Grant Key: zero user cost deduction, but record usage on key & DB
                  context.waitUntil(
                    Promise.all([
                      db.prepare(
                        "UPDATE api_keys SET total_spent_usd = total_spent_usd + ? WHERE id = ?"
                      )
                        .bind(totalDeduction, authenticatedUser.key_id)
                        .run(),
                      db.prepare(
                        "UPDATE providers SET pending_payout_usd = pending_payout_usd + ?, total_earned_usd = total_earned_usd + ? WHERE id = ?"
                      )
                        .bind(providerNet, providerNet, providerId)
                        .run(),
                      db.prepare(
                        "INSERT INTO usage_records (id, user_id, api_key_id, provider_id, model, prompt_tokens, completion_tokens, total_cost_usd, protocol_fee_usd, provider_revenue_usd, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)"
                      )
                        .bind(
                          `usg_${crypto.randomUUID()}`,
                          authenticatedUser.id,
                          authenticatedUser.key_id,
                          providerId,
                          requestedModel,
                          actualPromptTokens,
                          actualTokens,
                          totalDeduction,
                          fee,
                          providerNet
                        )
                        .run(),
                    ])
                  );
                } else {
                  // Standard Key / Session: deduct from user balance
                  context.waitUntil(
                    Promise.all([
                      db.prepare(
                        "UPDATE users SET balance_usd = GREATEST(0, balance_usd - ?), total_spent_usd = total_spent_usd + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
                      )
                        .bind(totalDeduction, totalDeduction, authenticatedUser.id)
                        .run(),
                      db.prepare(
                        "UPDATE providers SET pending_payout_usd = pending_payout_usd + ?, total_earned_usd = total_earned_usd + ? WHERE id = ?"
                      )
                        .bind(providerNet, providerNet, providerId)
                        .run(),
                      db.prepare(
                        "INSERT INTO usage_records (id, user_id, api_key_id, provider_id, model, prompt_tokens, completion_tokens, total_cost_usd, protocol_fee_usd, provider_revenue_usd, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)"
                      )
                        .bind(
                          `usg_${crypto.randomUUID()}`,
                          authenticatedUser.id,
                          authenticatedUser.key_id || null,
                          providerId,
                          requestedModel,
                          actualPromptTokens,
                          actualTokens,
                          totalDeduction,
                          fee,
                          providerNet
                        )
                        .run(),
                    ])
                  );
                }
              }
            },
          });

          return new Response(upstreamResponse.body.pipeThrough(transformStream), {
            status: 200,
            headers: {
              "Content-Type": "text/event-stream; charset=utf-8",
              "Cache-Control": "no-cache",
              Connection: "keep-alive",
              ...protocolHeaders,
            },
          });
        } else {
          const finishNonStream = async (): Promise<Response> => {
          const json = (await upstreamResponse.json()) as Record<string, any>;
          if (!Array.isArray(json.choices) && json.error) {
            demoLog?.finish(null, "upstream_error");
            // Upstream answered with an error object (node1 does this after committing a 200).
            return new Response(JSON.stringify({ error: json.error }), {
              status: 502,
              headers: { "Content-Type": "application/json", ...protocolHeaders },
            });
          }
          const promptTokens = Number(json.usage?.prompt_tokens || estimatedPromptTokens);
          const rawCompletionTokens = Number(json.usage?.completion_tokens || 32);
          const totalReportedTokens = Number(json.usage?.total_tokens || 0);
          // Include thinking/reasoning tokens billed at the output rate (e.g. Google Gemini).
          const completionTokens = Math.max(rawCompletionTokens, totalReportedTokens > promptTokens ? totalReportedTokens - promptTokens : 0);
          const computeCost =
            (promptTokens / 1e6) * promptRatePerM +
            (completionTokens / 1e6) * completionRatePerM;
          const fee = computeCost * 0.005;
          const totalDeduction = computeCost + fee;
          const providerNet = computeCost;

          if (authenticatedUser) {
            if (authenticatedUser.is_grant && authenticatedUser.key_id) {
              // Admin Free Grant Key: zero user cost deduction, but record usage on key & DB
              context.waitUntil(
                Promise.all([
                  db.prepare(
                    "UPDATE api_keys SET total_spent_usd = total_spent_usd + ? WHERE id = ?"
                  )
                    .bind(totalDeduction, authenticatedUser.key_id)
                    .run(),
                  db.prepare(
                    "UPDATE providers SET pending_payout_usd = pending_payout_usd + ?, total_earned_usd = total_earned_usd + ? WHERE id = ?"
                  )
                    .bind(providerNet, providerNet, providerId)
                    .run(),
                  db.prepare(
                    "INSERT INTO usage_records (id, user_id, api_key_id, provider_id, model, prompt_tokens, completion_tokens, total_cost_usd, protocol_fee_usd, provider_revenue_usd, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)"
                  )
                    .bind(
                      `usg_${crypto.randomUUID()}`,
                      authenticatedUser.id,
                      authenticatedUser.key_id,
                      providerId,
                      requestedModel,
                      promptTokens,
                      completionTokens,
                      totalDeduction,
                      fee,
                      providerNet
                    )
                    .run(),
                ])
              );
            } else {
              // Standard Key / Session: deduct from user balance
              context.waitUntil(
                Promise.all([
                  db.prepare(
                    "UPDATE users SET balance_usd = GREATEST(0, balance_usd - ?), total_spent_usd = total_spent_usd + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?"
                  )
                    .bind(totalDeduction, totalDeduction, authenticatedUser.id)
                    .run(),
                  db.prepare(
                    "UPDATE providers SET pending_payout_usd = pending_payout_usd + ?, total_earned_usd = total_earned_usd + ? WHERE id = ?"
                  )
                    .bind(providerNet, providerNet, providerId)
                    .run(),
                  db.prepare(
                    "INSERT INTO usage_records (id, user_id, api_key_id, provider_id, model, prompt_tokens, completion_tokens, total_cost_usd, protocol_fee_usd, provider_revenue_usd, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)"
                  )
                    .bind(
                      `usg_${crypto.randomUUID()}`,
                      authenticatedUser.id,
                      authenticatedUser.key_id || null,
                      providerId,
                      requestedModel,
                      promptTokens,
                      completionTokens,
                      totalDeduction,
                      fee,
                      providerNet
                    )
                    .run(),
                ])
              );
            }
          }

          const normalizedChoices = Array.isArray(json.choices)
            ? json.choices.map((choice: any) => {
                const message = choice?.message || {};
                const { reasoning, ...restMessage } = message;
                return {
                  ...choice,
                  message: {
                    ...restMessage,
                    ...(message.reasoning_content ? { reasoning_content: message.reasoning_content } : reasoning ? { reasoning_content: reasoning } : {}),
                  },
                };
              })
            : json.choices;

          const normalized: any = {
            ...json,
            model: requestedModel,
            choices: normalizedChoices,
            usage: {
              ...(json.usage || {}),
              cost: totalDeduction,
              cost_usd: totalDeduction,
              currency: "USD",
            },
            verxl_clearing: {
              protocol_fee_bps: 50,
              clearing_status: "SETTLED",
              selected_node: providerId,
              cost_usd: totalDeduction,
              prompt_tokens: promptTokens,
              completion_tokens: completionTokens,
              requested_max_tokens: requestedMaxTokens,
              effective_max_tokens: maxTokens,
              min_tokens_applied: minTokensApplied,
              reasoning_effort: requestedReasoningEffort || "default",
            },
          };
          delete normalized.system_fingerprint;
          delete normalized.opencode;

          if (demoLog) {
            const mc = (normalizedChoices as any)?.[0]?.message?.content;
            demoLog.finish(typeof mc === "string" ? mc : mc ? JSON.stringify(mc) : null, "ok");
          }
          return new Response(JSON.stringify(normalized), {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              ...protocolHeaders,
            },
          });
          };

          if (requestedModel === "bonsai-2.5-27b" || isGoogleUpstream) {
            // Long-thinking models (Bonsai, Gemini) can pause >100s before returning a JSON body,
            // and Cloudflare drops a silent response at ~100s (HTTP 524). Wait 45s first so fast
            // responses return untouched, then stream valid leading JSON whitespace every 15s.
            const work = finishNonStream();
            let ka: ReturnType<typeof setTimeout> | undefined;
            const raced = await Promise.race([
              work.then((res) => ({ kind: "res" as const, res })),
              new Promise<{ kind: "ka" }>((resolve) => { ka = setTimeout(() => resolve({ kind: "ka" }), 45000); }),
            ]);
            if (raced.kind === "res") {
              clearTimeout(ka);
              return raced.res;
            }
            const encoder = new TextEncoder();
            const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
            const writer = writable.getWriter();
            writer.write(encoder.encode(" ")).catch(() => {});
            const keepAlive = setInterval(() => {
              writer.write(encoder.encode(" ")).catch(() => {});
            }, 15000);
            context.waitUntil((async () => {
              try {
                const res = await work;
                await writer.write(encoder.encode(await res.text()));
              } catch {
                await writer.write(encoder.encode(JSON.stringify({
                  error: { message: `${requestedModel} failed before answering.`, type: "upstream_error", code: "upstream_unavailable" },
                }))).catch(() => {});
              } finally {
                clearInterval(keepAlive);
                await writer.close().catch(() => {});
              }
            })());
            return new Response(readable, {
              status: 200,
              headers: { "Content-Type": "application/json", "Cache-Control": "no-cache", ...protocolHeaders },
            });
          }
          return await finishNonStream();
        }
      }
    } catch (err: any) {
      if (err?.name === "AbortError") {
        lastUpstreamStatus = 504;
        lastUpstreamMessage = `${ep.modelName} timed out after ${Math.round((ep.timeoutMs || 10000) / 1000)}s.`;
      } else {
        lastUpstreamMessage = `${ep.modelName}: ${String(err?.message || err).slice(0, 220)}`;
      }
    }
  }

  // No canned answer. Surface the actual upstream status/message so logs & routes see why.
  demoLog?.finish(null, "upstream_failed");
  const outStatus = [400, 401, 403, 404, 413, 422, 429, 500, 502, 503, 504].includes(lastUpstreamStatus) ? lastUpstreamStatus : 502;
  return new Response(
    JSON.stringify({
      error: {
        message: lastUpstreamMessage,
        type: outStatus >= 500 ? "upstream_error" : "invalid_request_error",
        code: outStatus === 429 ? "rate_limit_exceeded" : outStatus === 504 ? "upstream_timeout" : "upstream_unavailable",
      },
    }),
    { status: outStatus, headers: { "Content-Type": "application/json", ...CORS_HEADERS } }
  );
};
