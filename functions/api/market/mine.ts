// Your sharing: GET your prices and earnings; PUT { model_id, mode, price_in, price_out } to set how you price a model.
import { CORS_HEADERS } from "../lib/auth";
import { requireCaller } from "../lib/routing";
import { localModel } from "../lib/localModels";
import { ensureMarket } from "../lib/market";
import { withPgClient } from "../lib/db";

const json = (d: unknown, status = 200) =>
  new Response(JSON.stringify(d), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS },
  });

export const onRequestOptions: PagesFunction = async () =>
  new Response(null, { status: 204, headers: CORS_HEADERS });

async function readMine(client: any, userId: string) {
  const [offersRes, earnRes, byModelRes] = await Promise.all([
    client.query(
      "SELECT model_id, mode, price_in::float AS price_in, price_out::float AS price_out FROM verxl.local_offers WHERE user_id = $1",
      [userId]
    ),
    client.query(
      `SELECT count(*)::int AS calls, coalesce(sum(payout_usd),0)::float AS earned,
              count(*) FILTER (WHERE at > now() - interval '1 day')::int AS calls_24h,
              coalesce(sum(payout_usd) FILTER (WHERE at > now() - interval '1 day'),0)::float AS earned_24h,
              coalesce(sum(prompt_tokens + completion_tokens),0)::bigint AS tokens
         FROM verxl.local_usage WHERE provider_id = $1 AND caller_id <> $1`,
      [userId]
    ),
    client.query(
      `SELECT model_id, count(*)::int AS calls, coalesce(sum(payout_usd),0)::float AS earned
         FROM verxl.local_usage WHERE provider_id = $1 AND caller_id <> $1 GROUP BY 1`,
      [userId]
    ),
  ]);
  const e0 = earnRes.rows[0] || { calls: 0, earned: 0, calls_24h: 0, earned_24h: 0, tokens: 0 };
  return {
    offers: offersRes.rows || [],
    earnings: {
      calls: Number(e0.calls || 0),
      earned: Number(e0.earned || 0),
      calls_24h: Number(e0.calls_24h || 0),
      earned_24h: Number(e0.earned_24h || 0),
      tokens: Number(e0.tokens || 0),
    },
    by_model: byModelRes.rows || [],
  };
}

export const onRequestGet: PagesFunction = async ({ request }) => {
  const c = await requireCaller(request);
  if (c instanceof Response) return c;
  await ensureMarket();
  const data = await withPgClient((client) => readMine(client, c.userId), { setSearchPath: false });
  return json(data);
};

export const onRequestPut: PagesFunction = async ({ request }) => {
  const c = await requireCaller(request);
  if (c instanceof Response) return c;
  if (c.keyId) return json({ error: "Set prices while signed in." }, 403);
  await ensureMarket();
  const b: any = await request.json().catch(() => ({}));
  if (!localModel(String(b.model_id || ""))) return json({ error: "Unknown model." }, 400);
  const mode = ["under", "market", "fixed"].includes(b.mode) ? b.mode : "under";
  const pin = Math.max(0, Math.min(50, Number(b.price_in) || 0));
  const pout = Math.max(0, Math.min(100, Number(b.price_out) || 0));
  if (mode === "fixed" && !(pout > 0)) return json({ error: "Set a price per million output tokens." }, 400);

  const data = await withPgClient(async (client) => {
    await client.query(
      `INSERT INTO verxl.local_offers (user_id, model_id, mode, price_in, price_out, updated_at) VALUES ($1,$2,$3,$4,$5, now())
       ON CONFLICT (user_id, model_id) DO UPDATE SET mode = EXCLUDED.mode, price_in = EXCLUDED.price_in, price_out = EXCLUDED.price_out, updated_at = now()`,
      [c.userId, b.model_id, mode, pin, pout]
    );
    return readMine(client, c.userId);
  }, { setSearchPath: false });
  return json(data);
};
