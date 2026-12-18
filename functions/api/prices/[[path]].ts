// Market prices for the home page ticker. Fetched here, not in the browser, so visitors' IP addresses never
// reach the exchange. Only the two public read-only endpoints the ticker uses are allowed; answers are cached.
const ALLOWED = new Set(["ticker/24hr", "klines"]);

export const onRequestGet: PagesFunction = async ({ request, params }) => {
  const path = ([] as string[]).concat((params as any).path || []).join("/");
  if (!ALLOWED.has(path)) return new Response("Not found", { status: 404 });
  const url = new URL(request.url);
  const upstream = `https://data-api.binance.vision/api/v3/${path}${url.search}`;
  const res = await fetch(upstream, { cf: { cacheTtl: 30, cacheEverything: true } } as any);
  return new Response(res.body, {
    status: res.status,
    headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=30" },
  });
};
