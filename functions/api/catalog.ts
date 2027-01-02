// Every model you can call on Verxl, in one list, for the model browser (Chat, Code, Registry):
//   official   bridges to a model maker's own API (is_official_bridge)
//   verxl      run by verxl itself (node1, bulbasaur)
//   shared     curated models people share from their own computers ("local/<id>" + "local/tier/<level>")
//   provider   approved community providers
//   route      the caller's own routes (only with a key or session)
import { LOCAL_MODELS, paramsOf } from "./lib/localModels";
import { ensureMarket, history, marketNow, snapshot, summarizeTiers } from "./lib/market";
import { withPgClient } from "./lib/db";

const kindOf = (m: any): string =>
  m.is_user_route
    ? "route"
    : m.is_official_bridge
    ? "official"
    : /bulbasaur|verxl|node1|prague/i.test(`${m.owned_by} ${m.provider_id || ""}`)
    ? "verxl"
    : "provider";

export const onRequestGet: PagesFunction = async (context) => {
  const { request, env } = context;
  const auth = request.headers.get("Authorization");
  await ensureMarket().catch(() => {});

  const [listed, marketSnap] = await Promise.all([
    fetch(new URL("/v1/models", request.url), { headers: auth ? { Authorization: auth } : {} })
      .then((r) => r.json())
      .then((j: any) => j.data || [])
      .catch(() => []),
    withPgClient(async (client) => {
      const [markets, hist] = await Promise.all([marketNow(env, client), history(30, client)]);
      return { markets, hist };
    }, { setSearchPath: false }).catch(() => ({ markets: [] as any[], hist: {} as Record<string, any[]> })),
  ]);

  const { markets, hist } = marketSnap;
  context.waitUntil(snapshot(markets).catch(() => {}));

  const models: any[] = [];
  for (const m of listed as any[]) {
    if (String(m.id).startsWith("local/") || m.is_user_byok) continue;
    const p = m.pricing || {};
    models.push({
      id: m.id,
      name: m.name || m.id,
      maker: m.owned_by || "",
      kind: kindOf(m),
      params_b: paramsOf(m.id, m.name || m.id),
      context: m.context_length || null,
      price_in: p.prompt_usd_per_1m ?? p.prompt_per_million ?? null,
      price_out: p.completion_usd_per_1m ?? p.completion_per_million ?? null,
      sharers: 0,
      available: true,
      history: [],
      tier: m.tier || "",
      uncensored: /uncensored/i.test(m.id),
      tags: [],
      reasoning: Boolean(m.capabilities?.reasoning),
      tools: Boolean(m.capabilities?.tools),
    });
  }

  for (const lm of LOCAL_MODELS) {
    const mk = markets.find((x) => x.id === lm.id);
    const best = mk?.sellers?.find((s: any) => s.available);
    models.push({
      id: `local/${lm.id}`,
      name: lm.name,
      maker: lm.maker,
      kind: "shared",
      params_b: paramsOf(lm.id, lm.name),
      context: lm.maxCtx,
      price_in: best ? best.price_in : mk ? mk.market_in : lm.ref[0],
      price_out: best ? best.price_out : mk ? mk.market_out : lm.ref[1],
      market_in: mk ? mk.market_in : lm.ref[0],
      market_out: mk ? mk.market_out : lm.ref[1],
      sharers: mk?.online || 0,
      available: (mk?.available || 0) > 0,
      history: hist[lm.id] || [],
      sellers: (mk?.sellers || []).map((s: any) => ({
        name: s.name,
        available: s.available,
        price_in: s.price_in,
        price_out: s.price_out,
      })),
      smartness_tier: lm.tier,
      smartness_level: lm.smartness,
      uncensored: Boolean(lm.uncensored),
      tags: lm.kinds,
      blurb: lm.blurb,
      size_gb: lm.size,
      mem_gb: lm.mem,
      ollama: lm.tag,
      pick: Boolean(lm.pick),
      reasoning: lm.kinds.includes("reasoning"),
      tools: lm.kinds.includes("agent") || lm.kinds.includes("coding"),
    });
  }

  return new Response(
    JSON.stringify({
      models,
      tiers: summarizeTiers(markets),
      updated: new Date().toISOString(),
    }),
    {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": auth ? "private, no-store" : "public, max-age=20",
        "Access-Control-Allow-Origin": "*",
      },
    }
  );
};
