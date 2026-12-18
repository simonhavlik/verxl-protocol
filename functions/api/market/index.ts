// Public: the shared-model market. Every catalogue model with who shares it now (names only), its market price,
// the cheapest price on offer and 30 days of price history.
import { LOCAL_MODELS } from "../lib/localModels";
import { history, marketNow, snapshot } from "../lib/market";

export const onRequestGet: PagesFunction = async (context) => {
  const { env } = context;
  const markets = await marketNow(env);
  context.waitUntil(snapshot(markets).catch(() => {}));
  const hist = await history(30);
  const models = LOCAL_MODELS.map((m) => {
    const mk = markets.find((x) => x.id === m.id)!;
    const best = mk.sellers.find((s) => s.available);
    return {
      ...m, market_in: mk.market_in, market_out: mk.market_out, online: mk.online, available: mk.available,
      best_in: best ? best.price_in : null, best_out: best ? best.price_out : null,
      sellers: mk.sellers.map((s) => ({ name: s.name, available: s.available, price_in: s.price_in, price_out: s.price_out, mode: s.mode })),
      history: hist[m.id] || [],
    };
  });
  return new Response(JSON.stringify({ models, fee_bps: 50, updated: new Date().toISOString() }), {
    headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=20", "Access-Control-Allow-Origin": "*" },
  });
};
