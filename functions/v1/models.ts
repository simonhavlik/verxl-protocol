// Cloudflare Pages Function: /v1/models
// Standard OpenAI SDK compatible model registry endpoint with Smartness Tiers, curated shared models,
// user routes, and BYOK models — consolidated onto a single PostgreSQL connection to stay well under
// Cloudflare Workers' 10 ms CPU limit.

import { contextOf, routeContext } from "../api/lib/context";
import { CHATGPT_MODELS } from "../api/lib/chatgpt";
import { hashSha256, verifySessionToken } from "../api/lib/auth";
import { withPgClient } from "../api/lib/db";
import { ensureSchema } from "../api/lib/routing";
import { ensureMarket, marketNow, summarizeTiers } from "../api/lib/market";
import { localModel } from "../api/lib/localModels";
import { bonsaiPrice } from "../api/lib/settings";

interface Env {}

const MODEL_PARAMETERS = {
  temperature: { type: "number", minimum: 0, maximum: 2, default: 0.7 },
  think: {
    type: "boolean | string",
    values: ["off", "low", "medium", "high", "max"],
    aliases: ["enable_thinking", "reasoning_effort"],
    description: "Caller-controlled thinking. false/off disables; true/medium enables.",
  },
  reasoning_effort: {
    type: "string",
    values: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
    description: "Alias for think; passed through to the model.",
  },
};

const MODEL_CAPABILITIES = {
  chat: true,
  streaming: true,
  temperature: true,
  reasoning: true,
  supports_temperature: true,
  supports_reasoning: true,
};

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

export const onRequestOptions: PagesFunction<Env> = async () => {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
};

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const fallbackModels = [
    {
      id: "qwen3.5-4b-uncensored-64k",
      object: "model",
      created: 1730000000,
      owned_by: "verxl",
      permission: [],
      root: "qwen3.5-4b-uncensored-64k",
      context_window: 65536,
      context_length: 65536,
      max_model_len: 65536,
      context_display: "65,536 tokens (64K)",
      tier: "Inference Terminal Live Host (Bulbasaur Bare-Metal · 64K Context Resident)",
      is_official_bridge: false,
      capabilities: MODEL_CAPABILITIES,
      parameters: MODEL_PARAMETERS,
      pricing: {
        prompt_usd_per_1m: 0.05,
        cached_prompt_usd_per_1m: 0.010,
        completion_usd_per_1m: 0.10,
        special_hours_pricing: null,
        protocol_fee_bps: 50,
      },
    },
    {
      id: "deepseek-v4.1-flash",
      object: "model",
      created: 1730000000,
      owned_by: "deepseek-official-bridge",
      permission: [],
      root: "deepseek-v4.1-flash",
      context_window: 1000000,
      context_length: 1000000,
      max_model_len: 1000000,
      context_display: "1,000,000 tokens (1M)",
      tier: "Official Bridge to Public API",
      is_official_bridge: true,
      capabilities: MODEL_CAPABILITIES,
      parameters: MODEL_PARAMETERS,
      pricing: {
        prompt_usd_per_1m: 0.30,
        cached_prompt_usd_per_1m: 0.006,
        completion_usd_per_1m: 1.20,
        special_hours_pricing: {
          prompt_usd_per_1m: 0.15,
          completion_usd_per_1m: 0.60,
          cached_prompt_usd_per_1m: 0.003,
          window: "Off-Peak (50% Off outside 01:00-04:00 & 06:00-10:00 UTC Mon-Fri, all weekends)",
        },
        protocol_fee_bps: 50,
      },
    },
    {
      id: "mimo-v2.6-flash",
      object: "model",
      created: 1730000000,
      owned_by: "xiaomi-official-bridge",
      permission: [],
      root: "mimo-v2.6-flash",
      context_window: 1000000,
      context_length: 1000000,
      max_model_len: 1000000,
      context_display: "1,000,000 tokens (1M)",
      tier: "Official Bridge to Public API",
      is_official_bridge: true,
      capabilities: MODEL_CAPABILITIES,
      parameters: MODEL_PARAMETERS,
      pricing: {
        prompt_usd_per_1m: 0.14,
        cached_prompt_usd_per_1m: 0.0028,
        completion_usd_per_1m: 0.28,
        special_hours_pricing: null,
        protocol_fee_bps: 50,
      },
    },
  ];

  // Parse caller token up front without opening a DB connection yet
  const authHeader = context.request.headers.get("Authorization") || "";
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const bearerIsKey = bearer.startsWith("vrxl_");
  const keyHashPromise = bearerIsKey ? hashSha256(bearer) : Promise.resolve(null);
  const sessionPromise = bearer && !bearerIsKey ? verifySessionToken(bearer).catch(() => null) : Promise.resolve(null);

  let models: any[] = fallbackModels;
  let modelsSource = "fallback";
  let hasCaller = false;
  let markets: any[] = [];
  let bp: { in: number; out: number } = { in: 0, out: 0 };

  try {
    const [keyHash, session] = await Promise.all([keyHashPromise, sessionPromise]);
    await ensureSchema().catch(() => {});
    await ensureMarket().catch(() => {});

    const dbSnap = await withPgClient(async (client) => {
      // 1. Public provider registry + admin bonsai_price + market data
      const [provRes, settingRes, marketList, keyRow] = await Promise.all([
        client
          .query(
            "SELECT id, name, is_official_bridge, models_config FROM verxl.providers WHERE status = 'ACTIVE' ORDER BY is_official_bridge DESC, created_at ASC"
          )
          .catch(() => ({ rows: [] as any[] })),
        client
          .query("SELECT value FROM verxl.admin_settings WHERE key = 'bonsai_price'")
          .catch(() => ({ rows: [] as any[] })),
        marketNow(context.env, client).catch(() => []),
        keyHash
          ? client
              .query("SELECT user_id, id, is_active FROM verxl.api_keys WHERE key_hash = $1", [keyHash])
              .then((r) => r.rows[0] || null)
              .catch(() => null)
          : Promise.resolve(null),
      ]);

      let callerUserId: string | null = null;
      let callerKeyId = "";
      if (keyRow && keyRow.is_active !== false && keyRow.is_active !== 0) {
        callerUserId = String(keyRow.user_id);
        callerKeyId = String(keyRow.id);
      } else if (session?.sub) {
        callerUserId = String(session.sub);
      }

      let routes: any[] = [];
      let userProviders: any[] = [];
      if (callerUserId) {
        const [rRes, pRes] = await Promise.all([
          client
            .query(
              "SELECT DISTINCT ON (profile) profile, steps, settings FROM verxl.routing_profiles WHERE user_id = $1 AND api_key_id IN ('', $2) ORDER BY profile, api_key_id DESC",
              [callerUserId, callerKeyId]
            )
            .catch(() => ({ rows: [] as any[] })),
          client
            .query(
              "SELECT id, name, preset, disabled, last_test FROM verxl.routing_providers WHERE user_id = $1 ORDER BY created_at ASC",
              [callerUserId]
            )
            .catch(() => ({ rows: [] as any[] })),
        ]);
        routes = rRes.rows || [];
        userProviders = pRes.rows || [];
      }

      return {
        providerRows: provRes.rows || [],
        bonsaiRow: settingRes.rows[0]?.value ?? null,
        marketList,
        callerUserId,
        routes,
        userProviders,
      };
    }, { setSearchPath: false });

    markets = dbSnap.marketList;
    if (dbSnap.bonsaiRow != null) {
      const parsed = typeof dbSnap.bonsaiRow === "string" ? JSON.parse(dbSnap.bonsaiRow) : dbSnap.bonsaiRow;
      if (parsed && typeof parsed === "object") bp = { in: Number(parsed.in || 0), out: Number(parsed.out || 0) };
    } else {
      bp = await bonsaiPrice().catch(() => ({ in: 0, out: 0 }));
    }

    const dynamic: any[] = [];
    const seen = new Set<string>();
    for (const row of dbSnap.providerRows) {
      let configs: any[] = [];
      try {
        configs = typeof row.models_config === "string" ? JSON.parse(row.models_config) : (row.models_config || []);
      } catch {
        continue;
      }
      for (const m of configs) {
        const rawId = typeof m?.model_id === "string" ? m.model_id : m?.id;
        const id = typeof rawId === "string" && rawId.trim() ? rawId.trim() : "";
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const rawContext = Number(m.context_window ?? m.context_length ?? m.max_model_len ?? 0);
        const ctx = Number.isFinite(rawContext) && rawContext > 0 ? Math.floor(rawContext) : 128000;
        const allowThinking = m.allow_thinking === true || m.allowThinking === true;
        const allowTemperature = m.allow_temperature !== false && m.allowTemperature !== false;
        const allowTools = m.allow_tools === true || m.allowTools === true;
        dynamic.push({
          id,
          object: "model",
          created: 1730000000,
          owned_by: row.name || "verxl-provider",
          permission: [],
          root: id,
          context_window: ctx,
          context_length: ctx,
          max_model_len: ctx,
          context_display:
            ctx >= 1000000
              ? `${(ctx / 1000000).toFixed(0)},000,000 tokens (${(ctx / 1000000).toFixed(0)}M)`
              : `${ctx.toLocaleString()} tokens (${Math.round(ctx / 1024)}K)`,
          tier: row.is_official_bridge ? "Official Bridge" : "Community Provider",
          is_official_bridge: Boolean(row.is_official_bridge),
          capabilities: {
            ...MODEL_CAPABILITIES,
            temperature: allowTemperature,
            supports_temperature: allowTemperature,
            reasoning: allowThinking,
            supports_reasoning: allowThinking,
            tools: allowTools,
            supports_tools: allowTools,
          },
          parameters: {
            ...(allowTemperature ? { temperature: MODEL_PARAMETERS.temperature } : {}),
            ...(allowThinking ? { think: MODEL_PARAMETERS.think, reasoning_effort: MODEL_PARAMETERS.reasoning_effort } : {}),
          },
          provider_id: row.id,
          pricing: {
            prompt_usd_per_1m: Number(m.price_prompt_usd ?? m.prompt_rate ?? 0),
            cached_prompt_usd_per_1m: Number(m.price_cached_prompt_usd ?? m.cached_prompt_rate ?? 0),
            completion_usd_per_1m: Number(m.price_completion_usd ?? m.completion_rate ?? 0),
            special_hours_pricing: m.special_hours_discount || null,
            protocol_fee_bps: 50,
          },
        });
      }
    }
    if (dynamic.length > 0) {
      models = dynamic;
      modelsSource = "provider_registry";
    }

    if (dbSnap.callerUserId) {
      hasCaller = true;
      const knownByProv = new Map<string, Set<string>>();
      for (const r of dbSnap.routes) {
        models = [
          ...models,
          {
            id: r.profile,
            object: "model",
            created: 1795870000,
            owned_by: "your-route",
            permission: [],
            root: r.profile,
            tier: `Your route · ${(r.steps || []).length} step${(r.steps || []).length === 1 ? "" : "s"}`,
            is_user_route: true,
            context_length: routeContext(r.steps || [], r.settings || {}),
            is_official_bridge: false,
            capabilities: MODEL_CAPABILITIES,
            parameters: MODEL_PARAMETERS,
          },
        ];
        for (const s of r.steps || []) {
          if (s?.provider_id && s?.model) {
            if (!knownByProv.has(s.provider_id)) knownByProv.set(s.provider_id, new Set());
            knownByProv.get(s.provider_id)!.add(String(s.model));
          }
        }
      }

      const byokSeen = new Set<string>();
      for (const p of dbSnap.userProviders) {
        if (p.disabled || p.preset === "verxl") continue;
        const pModels = new Map<string, number | null>();
        if (p.preset === "chatgpt") {
          for (const mid of CHATGPT_MODELS) pModels.set(mid, null);
        }
        const testModels = Array.isArray(p.last_test?.models) ? p.last_test.models : [];
        for (const m of testModels) {
          const mid = String(m?.id || "").trim();
          if (mid) pModels.set(mid, Number(m?.ctx) > 0 ? Number(m.ctx) : null);
        }
        const cached = Array.isArray(p.last_test?.cached_models) ? p.last_test.cached_models : [];
        for (const mid of cached) {
          const s = String(mid || "").trim();
          if (s && !pModels.has(s)) pModels.set(s, null);
        }
        for (const mid of knownByProv.get(p.id) || []) {
          if (mid && !pModels.has(mid)) pModels.set(mid, null);
        }
        for (const [mid, reportedCtx] of pModels.entries()) {
          const fullId = `byok/${p.id}/${mid}`;
          if (byokSeen.has(fullId)) continue;
          byokSeen.add(fullId);
          const ctx = contextOf(mid, reportedCtx);
          models = [
            ...models,
            {
              id: fullId,
              name: `${mid} · ${p.name}`,
              object: "model",
              created: 1795870000,
              owned_by: p.name || "your-provider",
              permission: [],
              root: mid,
              tier: `${p.name} (personal provider)`,
              is_user_byok: true,
              context_window: ctx,
              context_length: ctx,
              max_model_len: ctx,
              is_official_bridge: false,
              capabilities: MODEL_CAPABILITIES,
              parameters: MODEL_PARAMETERS,
            },
          ];
        }
      }
    }
  } catch {
    // Keep fallback models if DB is unavailable
  }

  // Bonsai 2.5 27B on Verxl GPU
  if (!models.some((m: any) => m.id === "bonsai-2.5-27b")) {
    models = [
      ...models,
      {
        id: "bonsai-2.5-27b",
        object: "model",
        created: 1795800000,
        owned_by: "verxl",
        permission: [],
        root: "bonsai-2.5-27b",
        context_window: 73728,
        context_length: 73728,
        max_model_len: 73728,
        context_display: "73,728 tokens (72K)",
        tier: "Verxl GPU, Prague (Ternary Bonsai 2.5 27B, Qwen3.8-27B base)",
        is_official_bridge: false,
        capabilities: MODEL_CAPABILITIES,
        parameters: MODEL_PARAMETERS,
        pricing: {
          prompt_usd_per_1m: 0.10,
          cached_prompt_usd_per_1m: 0.02,
          completion_usd_per_1m: 0.30,
          special_hours_pricing: null,
          protocol_fee_bps: 50,
        },
      },
    ];
  }

  models = models.map((m: any) =>
    m.id !== "bonsai-2.5-27b"
      ? m
      : {
          ...m,
          owned_by: "verxl",
          free: !(bp.in > 0 || bp.out > 0),
          pricing: {
            ...(m.pricing || {}),
            prompt_usd_per_1m: bp.in,
            cached_prompt_usd_per_1m: bp.in,
            completion_usd_per_1m: bp.out,
          },
        }
  );

  // Smartness Tiers (local/tier/*) — auto-routed across the best available curated shared models in each level
  const tierSummaries = summarizeTiers(markets);
  for (const t of tierSummaries) {
    models.push({
      id: t.model_id,
      object: "model",
      created: 1798000000,
      owned_by: "verxl-sharers",
      permission: [],
      root: t.id,
      name: `${t.label} (${t.short} · Shared)`,
      tier: `${t.short} · ${t.blurb}`,
      smartness_tier: t.id,
      smartness_level: t.level,
      is_smartness_tier: true,
      included_models: t.models.map((id) => `local/${id}`),
      online_providers: t.online,
      available_providers: t.available,
      context_length: t.max_ctx,
      is_official_bridge: false,
      capabilities: MODEL_CAPABILITIES,
      parameters: MODEL_PARAMETERS,
      pricing: {
        prompt_usd_per_1m: t.best_in ?? null,
        completion_usd_per_1m: t.best_out ?? t.min_market_out,
        min_market_out_usd_per_1m: t.min_market_out,
        max_market_out_usd_per_1m: t.max_market_out,
        protocol_fee_bps: 500,
      },
    });
  }

  // Exact shared models currently available online (for expert users)
  for (const mk of markets.filter((m) => m.available > 0)) {
    const lm = localModel(mk.id);
    if (!lm) continue;
    const best = mk.sellers.find((x: any) => x.available);
    if (!best) continue;
    models.push({
      id: `local/${mk.id}`,
      object: "model",
      created: 1797552000,
      owned_by: "verxl-sharers",
      permission: [],
      root: lm.tag,
      name: `${lm.name} (shared)`,
      tier: `Shared by ${mk.available} ${mk.available === 1 ? "person" : "people"} · from $${best.price_in}/$${best.price_out} per 1M`,
      smartness_tier: lm.tier,
      smartness_level: lm.smartness,
      context_length: lm.maxCtx,
      is_official_bridge: false,
      capabilities: MODEL_CAPABILITIES,
      parameters: MODEL_PARAMETERS,
      pricing: {
        prompt_usd_per_1m: best.price_in,
        completion_usd_per_1m: best.price_out,
        prompt_per_million: best.price_in,
        completion_per_million: best.price_out,
        protocol_fee_bps: 500,
      },
      uncensored: Boolean(lm.uncensored),
    });
  }

  return new Response(
    JSON.stringify(
      {
        object: "list",
        data: models,
        smartness_tiers: tierSummaries,
        source: modelsSource,
        verxl_clearing: {
          protocol_fee_bps: 50,
          governance_token: "0x8F590f2098D71A8253ad50450D7A73F3201402F0",
          dao_vault: "0xf0e51fB0FFBD8ef36281b6f643E0f7953BD5111a",
        },
        verxl_docs: {
          docs: "https://verxl.com/docs",
          openapi: "https://verxl.com/openapi.json",
          llms_txt: "https://verxl.com/llms.txt",
          health: "https://verxl.com/api/health",
          mcp: "https://verxl.com/mcp",
          authentication: "All inference requires Authorization: Bearer vrxl_live_... . Documentation, models and health are public.",
          inference_auth_required: true,
        },
      },
      null,
      2
    ),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": hasCaller ? "private, no-store" : "public, max-age=10, s-maxage=10, stale-while-revalidate=30",
        ...CORS_HEADERS,
      },
    }
  );
};

export const onRequestHead: PagesFunction<Env> = async (context) => {
  const res = await onRequestGet(context);
  return new Response(null, { status: res.status, headers: res.headers });
};
