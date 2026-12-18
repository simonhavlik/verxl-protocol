// Market prices for the home page ticker. Fetched here, not in the browser, so visitors' IP addresses never
// reach an exchange. Source: Kraken's public market data, returned in the shape the ticker reads
// (ticker/24hr and klines, Binance style). Only those two endpoints exist; answers are cached for 30 s.
const PAIRS: Record<string, string> = { ETHUSDT: "ETHUSD", ARBUSDT: "ARBUSD", USDCUSDT: "USDCUSD" };
const json = (d: unknown, status = 200) =>
  new Response(JSON.stringify(d), { status, headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=30" } });

async function ohlc(pair: string): Promise<number[][]> {
  const r = await fetch(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=60`, { cf: { cacheTtl: 30, cacheEverything: true } } as any);
  const j: any = await r.json();
  if (j.error?.length) throw new Error(j.error.join(", "));
  const key = Object.keys(j.result || {}).find((k) => k !== "last");
  return ((key && j.result[key]) || []).map((c: any[]) => c.map(Number)); // [time, open, high, low, close, vwap, volume, count]
}

export const onRequestGet: PagesFunction = async ({ request, params }) => {
  const path = ([] as string[]).concat((params as any).path || []).join("/");
  const url = new URL(request.url);
  try {
    if (path === "klines") {
      const pair = PAIRS[url.searchParams.get("symbol") || ""];
      if (!pair) return json({ error: "unknown symbol" }, 400);
      const limit = Math.min(Number(url.searchParams.get("limit")) || 24, 200);
      const rows = (await ohlc(pair)).slice(-limit);
      return json(rows.map((c) => [c[0] * 1000, String(c[1]), String(c[2]), String(c[3]), String(c[4]), String(c[6])]));
    }
    if (path === "ticker/24hr") {
      let wanted: string[] = Object.keys(PAIRS);
      try { wanted = JSON.parse(url.searchParams.get("symbols") || "[]").filter((s: string) => PAIRS[s]); } catch {}
      const out = await Promise.all(wanted.map(async (symbol) => {
        const day = (await ohlc(PAIRS[symbol])).slice(-24);
        if (!day.length) return null;
        const last = day[day.length - 1][4], open = day[0][1];
        return {
          symbol, lastPrice: String(last), priceChangePercent: String(open ? ((last - open) / open) * 100 : 0),
          highPrice: String(Math.max(...day.map((c) => c[2]))), lowPrice: String(Math.min(...day.map((c) => c[3]))),
        };
      }));
      return json(out.filter(Boolean));
    }
  } catch (e: any) {
    return json({ error: String(e?.message || e) }, 502);
  }
  return json({ error: "not found" }, 404);
};
