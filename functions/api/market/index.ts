// Public: the shared-model market. Every curated catalogue model + Smartness Tier summaries,
// live market prices, cheapest available sharer, and 30 days of price history — in one PG connection.
import { LOCAL_MODELS } from "../lib/localModels";
import { SHARED_FEE_BPS, ensureMarket, history, marketNow, snapshot, summarizeTiers } from "../lib/market";
import { withPgClient } from "../lib/db";

export const onRequestGet: PagesFunction = async (context) => {
  const { env } = context;
  await ensureMarket();
  const { markets, hist } = await withPgClient(async (client) => {
    const [m, h] = await Promise.all([marketNow(env, client), history(30, client)]);
    return { markets: m, hist: h };
  }, { setSearchPath: false });
  context.waitUntil(snapshot(markets).catch(() => {}));

  const models = LOCAL_MODELS.map((m) => {
    const mk = markets.find((x) => x.id === m.id)!;
    const best = mk.sellers.find((s) => s.available);
    return {
      ...m,
      market_in: mk.market_in,
      market_out: mk.market_out,
      online: mk.online,
      available: mk.available,
      best_in: best ? best.price_in : null,
      best_out: best ? best.price_out : null,
      sellers: mk.sellers.map((s) => ({
        name: s.name,
        available: s.available,
        price_in: s.price_in,
        price_out: s.price_out,
        mode: s.mode,
      })),
      history: hist[m.id] || [],
    };
  });

  return new Response(
    JSON.stringify({
      models,
      tiers: summarizeTiers(markets),
      fee_bps: SHARED_FEE_BPS,
      updated: new Date().toISOString(),
    }),
    {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=4",
        "Access-Control-Allow-Origin": "*",
      },
    }
  );
};
