// Cloudflare Pages Function: /v1/models
// Standard OpenAI SDK compatible model registry endpoint with 1M context, cached tokens & special hours fees

import { contextOf, routeContext } from "../api/lib/context";
import { CHATGPT_MODELS } from "../api/lib/chatgpt";
import { db, queryPg } from "../api/lib/db";
import { ensureSchema, identify, listProviders } from "../api/lib/routing";
import { marketNow } from "../api/lib/market";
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
  return new Response(null, {
    status: 204,
    headers: CORS_HEADERS,
  });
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

  // The registry is the source of truth. A provider's models_config (edited in
  // the console) supplies the context window and price; the static list above is
  // only a resilience fallback when the database is unavailable.
  let models = fallbackModels;
  let modelsSource = "fallback";
  try {
    const { results: providerRows } = await db.prepare(
      "SELECT id, name, is_official_bridge, models_config FROM providers WHERE status = 'ACTIVE' ORDER BY is_official_bridge DESC, created_at ASC"
    ).all();

    const dynamic: any[] = [];
    const seen = new Set<string>();
    for (const row of providerRows || []) {
      let configs: any[] = [];
      try {
        configs = typeof (row as any).models_config === "string"
          ? JSON.parse((row as any).models_config)
          : ((row as any).models_config || []);
      } catch {
        continue;
      }
      for (const m of configs) {
        const rawId = typeof m?.model_id === "string" ? m.model_id : m?.id;
        const id = typeof rawId === "string" && rawId.trim() ? rawId.trim() : "";
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const rawContext = Number(m.context_window ?? m.context_length ?? m.max_model_len ?? 0);
        const context = Number.isFinite(rawContext) && rawContext > 0 ? Math.floor(rawContext) : 128000;
        const allowThinking = m.allow_thinking === true || m.allowThinking === true;
        const allowTemperature = m.allow_temperature !== false && m.allowTemperature !== false;
        const allowTools = m.allow_tools === true || m.allowTools === true;
        dynamic.push({
          id,
          object: "model",
          created: 1730000000,
          owned_by: (row as any).name || "verxl-provider",
          permission: [],
          root: id,
          context_window: context,
          context_length: context,
          max_model_len: context,
          context_display: context >= 1000000 ? `${(context / 1000000).toFixed(0)},000,000 tokens (${(context / 1000000).toFixed(0)}M)` : `${context.toLocaleString()} tokens (${Math.round(context / 1024)}K)`,
          tier: (row as any).is_official_bridge ? "Official Bridge" : "Community Provider",
          is_official_bridge: Boolean((row as any).is_official_bridge),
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
          provider_id: (row as any).id,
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
  } catch {
    // Keep the static fallback; /v1/models must remain usable if the DB is down.
  }

  // TEMPORARY (2026-11-28): Bonsai 2.5 27B on the Bulbasaur GPU, routed in code (not the registry).
  if (!models.some((m: any) => m.id === "bonsai-2.5-27b")) {
    models = [...models, {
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
    }];
  }

  // Bonsai's live price comes from the admin setting (0 = free), whichever list it came from.
  try {
    const bp = await bonsaiPrice();
    models = models.map((m: any) => m.id !== "bonsai-2.5-27b" ? m : {
      ...m, owned_by: "verxl", free: !(bp.in > 0 || bp.out > 0),
      pricing: { ...(m.pricing || {}), prompt_usd_per_1m: bp.in, cached_prompt_usd_per_1m: bp.in, completion_usd_per_1m: bp.out },
    });
  } catch { /* keep listed price */ }

  // The caller's own routes (Console → Routes) and personal provider models (byok/<provider>/<model>)
  // are models too, but only for them: listed when a key or session is sent.
  let hasCaller = false;
  try {
    const caller = await identify(context.request);
    if (caller) {
      hasCaller = true;
      await ensureSchema();
      const [routes, providers] = await Promise.all([
        queryPg<{ profile: string; steps: any[]; settings: any }>(
          "SELECT DISTINCT ON (profile) profile, steps, settings FROM routing_profiles WHERE user_id = $1 AND api_key_id IN ('', $2) ORDER BY profile, api_key_id DESC",
          [caller.userId, caller.keyId || ""]),
        listProviders(caller.userId).catch(() => []),
      ]);
      const knownByProv = new Map<string, Set<string>>();
      for (const r of routes) {
        models = [...models, {
          id: r.profile, object: "model", created: 1795870000, owned_by: "your-route", permission: [], root: r.profile,
          tier: `Your route · ${(r.steps || []).length} step${(r.steps || []).length === 1 ? "" : "s"}`,
          is_user_route: true, context_length: routeContext(r.steps || [], r.settings || {}), is_official_bridge: false, capabilities: MODEL_CAPABILITIES, parameters: MODEL_PARAMETERS,
        } as any];
        for (const s of r.steps || []) {
          if (s?.provider_id && s?.model) {
            if (!knownByProv.has(s.provider_id)) knownByProv.set(s.provider_id, new Set());
            knownByProv.get(s.provider_id)!.add(String(s.model));
          }
        }
      }
      // Personal provider models (DB-cached + ChatGPT presets + route-referenced models — zero upstream latency)
      const byokSeen = new Set<string>();
      for (const p of providers) {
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
          models = [...models, {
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
          } as any];
        }
      }
    }
  } catch {
    // routes and personal providers are extras; the public list must work without them
  }

  // Models people are sharing from their own computers right now (Verxl app → Share).
  try {
    const live = (await marketNow(context.env)).filter((m) => m.available > 0);
    for (const mk of live) {
      const lm = localModel(mk.id)!;
      const best = mk.sellers.find((x) => x.available)!;
      models = [...models, {
        id: `local/${mk.id}`, object: "model", created: 1797552000, owned_by: "verxl-sharers", permission: [], root: lm.tag, name: `${lm.name} (shared)`,
        tier: `Shared by ${mk.available} ${mk.available === 1 ? "person" : "people"} · from $${best.price_in}/$${best.price_out} per 1M`,
        context_length: 32768, is_official_bridge: false, capabilities: MODEL_CAPABILITIES, parameters: MODEL_PARAMETERS,
        pricing: { prompt_per_million: best.price_in, completion_per_million: best.price_out }, uncensored: Boolean(lm.uncensored),
      } as any];
    }
  } catch {
    // the market is an extra too
  }

  return new Response(
    JSON.stringify(
      {
        object: "list",
        data: models,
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
