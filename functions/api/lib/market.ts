// The shared-model market: people share curated models from their own Ollama (Verxl app → Share).
// Callers use them as "local/<model>" (exact model) or "local/tier/<quick|balanced|smart|flagship>" (auto-routed
// by smartness level) and pay per token; the sharer keeps 95% (a 5% platform fee on shared models).
//
// Pricing, per model:
//   market price = median of the fixed prices of the people sharing it right now; with nobody on a fixed price,
//                  the last recorded market price, else the catalogue's starting price.
//   each sharer picks: "under" (5% below market, the default), "market", or "fixed" (their own price).
// Calls go to the cheapest sharer who is online and available; on failure the next one.
import {
  LOCAL_MODELS,
  SMARTNESS_TIERS,
  localModel,
  smartnessTier,
  type SmartnessLevel,
  type SmartnessTier,
} from "./localModels";
import { withPgClient } from "./db";
import { ensureSchema, identify, relayHttp } from "./routing";

export type Offer = { mode: "under" | "market" | "fixed"; price_in: number; price_out: number };
export const SHARED_FEE_BPS = 500; // 5% platform fee; sharers keep 95%
const FEE = SHARED_FEE_BPS / 10000;
const JSONH = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" };

let ready: Promise<void> | null = null;
export function ensureMarket(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await ensureSchema();
      await withPgClient(async (client) => {
        await client.query(`
          CREATE TABLE IF NOT EXISTS verxl.local_offers (
            user_id TEXT NOT NULL, model_id TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'under',
            price_in NUMERIC(10,4) NOT NULL DEFAULT 0, price_out NUMERIC(10,4) NOT NULL DEFAULT 0,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (user_id, model_id));
          CREATE TABLE IF NOT EXISTS verxl.local_price_history (
            model_id TEXT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT now(),
            price_in NUMERIC(10,4) NOT NULL, price_out NUMERIC(10,4) NOT NULL, providers INTEGER NOT NULL DEFAULT 0);
          CREATE INDEX IF NOT EXISTS local_price_history_model ON verxl.local_price_history (model_id, at DESC);
          CREATE TABLE IF NOT EXISTS verxl.local_usage (
            id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now(), model_id TEXT NOT NULL,
            caller_id TEXT NOT NULL, provider_id TEXT NOT NULL, device TEXT, prompt_tokens INTEGER, completion_tokens INTEGER,
            cost_usd NUMERIC(14,8) NOT NULL DEFAULT 0, payout_usd NUMERIC(14,8) NOT NULL DEFAULT 0, ms INTEGER);
          CREATE INDEX IF NOT EXISTS local_usage_provider ON verxl.local_usage (provider_id, at DESC);
        `);
      }, { setSearchPath: false });
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

type Spec = { params: string; quant: string; ctx: number; format: string };
type Dev = { uid: string; device: string; name: string; serves: string[]; specs?: Record<string, Spec>; available: boolean; busy: number };
async function relayMarket(env: any): Promise<Dev[]> {
  const base = relayHttp(env);
  if (!base) return [];
  try {
    const r = await fetch(base + "/market", { headers: { "X-Relay-Key": env.RELAY_KEY }, signal: AbortSignal.timeout(5000) });
    return r.ok ? ((await r.json()) as any).devices || [] : [];
  } catch { return []; }
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN;
};
const r4 = (x: number) => Math.round(x * 10000) / 10000;

export type Seller = Dev & { price_in: number; price_out: number; mode: Offer["mode"]; spec: Spec | null };
export type ModelMarket = { id: string; market_in: number; market_out: number; sellers: Seller[]; online: number; available: number };

export type TierMarketSummary = {
  id: SmartnessTier;
  level: SmartnessLevel;
  label: string;
  short: string;
  blurb: string;
  model_id: string;
  models: string[];
  online: number;
  available: number;
  best_in: number | null;
  best_out: number | null;
  min_market_out: number;
  max_market_out: number;
  max_ctx: number;
};

/** Summarize each Smartness Tier from live market data (cheapest available seller, online counts, price range). */
export function summarizeTiers(markets: ModelMarket[]): TierMarketSummary[] {
  const byId = new Map(markets.map((m) => [m.id, m]));
  return SMARTNESS_TIERS.map((t) => {
    const tierModels = LOCAL_MODELS.filter((m) => m.tier === t.id);
    const mks = tierModels.map((m) => byId.get(m.id)).filter(Boolean) as ModelMarket[];
    const online = mks.reduce((sum, x) => sum + x.online, 0);
    const available = mks.reduce((sum, x) => sum + x.available, 0);
    const availSellers = mks.flatMap((x) => x.sellers.filter((s) => s.available));
    availSellers.sort((a, b) => a.price_out - b.price_out || a.busy - b.busy);
    const best = availSellers[0] || null;
    const refOuts = mks.length ? mks.map((x) => x.market_out) : tierModels.map((m) => m.ref[1]);
    return {
      id: t.id,
      level: t.level,
      label: t.label,
      short: t.short,
      blurb: t.blurb,
      model_id: t.modelId,
      models: tierModels.map((m) => m.id),
      online,
      available,
      best_in: best ? best.price_in : null,
      best_out: best ? best.price_out : null,
      min_market_out: r4(Math.min(...refOuts)),
      max_market_out: r4(Math.max(...refOuts)),
      max_ctx: Math.max(...tierModels.map((m) => m.maxCtx)),
    };
  });
}

async function readMarketRows(client: any): Promise<{ offers: any[]; last: any[] }> {
  const [offersRes, lastRes] = await Promise.all([
    client.query("SELECT user_id, model_id, mode, price_in::float AS price_in, price_out::float AS price_out FROM verxl.local_offers"),
    client.query("SELECT DISTINCT ON (model_id) model_id, price_in::float AS price_in, price_out::float AS price_out FROM verxl.local_price_history ORDER BY model_id, at DESC"),
  ]);
  return { offers: offersRes.rows || [], last: lastRes.rows || [] };
}

function buildMarkets(devs: Dev[], offers: any[], last: any[]): ModelMarket[] {
  const offerOf = new Map(offers.map((o) => [`${o.user_id}|${o.model_id}`, o]));
  const lastOf = new Map(last.map((l) => [l.model_id, l]));
  return LOCAL_MODELS.map((m) => {
    const here = devs.filter((d) => d.serves.includes(m.id));
    const withOffer = here.map((d) => ({ d, o: offerOf.get(`${d.uid}|${m.id}`) || { mode: "under", price_in: 0, price_out: 0 } }));
    const fixed = withOffer.filter((x) => x.o.mode === "fixed" && x.o.price_out > 0);
    const prev = lastOf.get(m.id);
    const mIn = fixed.length ? median(fixed.map((x) => Number(x.o.price_in))) : prev ? prev.price_in : m.ref[0];
    const mOut = fixed.length ? median(fixed.map((x) => Number(x.o.price_out))) : prev ? prev.price_out : m.ref[1];
    const sellers: Seller[] = withOffer
      .map(({ d, o }) => {
        const k = o.mode === "fixed" ? 1 : o.mode === "market" ? 1 : 0.95;
        return {
          ...d,
          spec: (d.specs || {})[m.id] || null,
          mode: o.mode,
          price_in: r4(o.mode === "fixed" ? Number(o.price_in) : mIn * k),
          price_out: r4(o.mode === "fixed" ? Number(o.price_out) : mOut * k),
        };
      })
      .sort((a, b) => Number(b.available) - Number(a.available) || a.price_out - b.price_out || a.busy - b.busy);
    return {
      id: m.id,
      market_in: r4(mIn),
      market_out: r4(mOut),
      sellers,
      online: here.length,
      available: here.filter((d) => d.available).length,
    };
  });
}

/** The whole market now: per catalogue model, its market price and who sells it at what price.
 *  Pass an existing pg.Client to avoid opening an extra connection. */
export async function marketNow(env: any, existingClient?: any): Promise<ModelMarket[]> {
  await ensureMarket();
  const [devs, dbData] = await Promise.all([
    relayMarket(env),
    existingClient
      ? readMarketRows(existingClient)
      : withPgClient((client) => readMarketRows(client), { setSearchPath: false }),
  ]);
  return buildMarkets(devs, dbData.offers, dbData.last);
}

/** Record the market price at most once an hour per model (only for models someone shares) in ONE connection. */
export async function snapshot(markets: ModelMarket[]): Promise<void> {
  const live = markets.filter((m) => m.online > 0);
  if (!live.length) return;
  await withPgClient(async (client) => {
    const recent = await client.query(
      "SELECT model_id FROM verxl.local_price_history WHERE at > now() - interval '1 hour' GROUP BY model_id"
    );
    const skip = new Set((recent.rows || []).map((r: any) => r.model_id));
    const toInsert = live.filter((m) => !skip.has(m.id));
    if (!toInsert.length) return;
    const values: any[] = [];
    const tuples: string[] = [];
    toInsert.forEach((m, i) => {
      const cheapest = m.sellers.find((s) => s.available) || m.sellers[0];
      const base = i * 4;
      tuples.push(`($${base + 1},$${base + 2},$${base + 3},$${base + 4})`);
      values.push(m.id, cheapest ? cheapest.price_in : m.market_in, cheapest ? cheapest.price_out : m.market_out, m.online);
    });
    await client.query(
      `INSERT INTO verxl.local_price_history (model_id, price_in, price_out, providers) VALUES ${tuples.join(",")}`,
      values
    );
  }, { setSearchPath: false });
}

export async function history(
  days = 30,
  existingClient?: any
): Promise<Record<string, { at: string; price_in: number; price_out: number; providers: number }[]>> {
  const run = async (client: any) => {
    const res = await client.query(
      `SELECT model_id, date_trunc('hour', at) AS at, avg(price_in)::float AS price_in, avg(price_out)::float AS price_out, max(providers) AS providers
         FROM verxl.local_price_history WHERE at > now() - ($1 || ' days')::interval GROUP BY 1, 2 ORDER BY 2`,
      [String(days)]
    );
    return res.rows || [];
  };
  const rows = existingClient ? await run(existingClient) : await withPgClient(run, { setSearchPath: false });
  const out: Record<string, any[]> = {};
  for (const r of rows) {
    (out[r.model_id] ||= []).push({
      at: r.at,
      price_in: r4(r.price_in),
      price_out: r4(r.price_out),
      providers: Number(r.providers),
    });
  }
  return out;
}

// ---------------------------------------------------------------- serving a call
function errorJson(status: number, message: string, code: string) {
  return new Response(
    JSON.stringify({ error: { message, type: status === 402 ? "insufficient_quota" : "api_error", code } }),
    { status, headers: JSONH }
  );
}

/** Turn the device's SSE into one chat.completion (for callers that didn't ask to stream). */
function assemble(sse: string, model: string) {
  let content = "", reasoning = "", usage: any = null, finish = "stop";
  const calls: any[] = [];
  for (const line of sse.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("data:") || t === "data: [DONE]") continue;
    let j: any;
    try { j = JSON.parse(t.slice(5)); } catch { continue; }
    if (j.usage) usage = j.usage;
    const c = j.choices?.[0];
    if (!c) continue;
    const d = c.delta || {};
    if (d.content) content += d.content;
    if (d.reasoning || d.reasoning_content) reasoning += d.reasoning || d.reasoning_content;
    for (const tc of d.tool_calls || []) {
      const i = tc.index ?? calls.length;
      calls[i] ||= { id: tc.id, type: "function", function: { name: "", arguments: "" } };
      if (tc.id) calls[i].id = tc.id;
      if (tc.function?.name) calls[i].function.name += tc.function.name;
      if (tc.function?.arguments) calls[i].function.arguments += tc.function.arguments;
    }
    if (c.finish_reason) finish = c.finish_reason;
  }
  return {
    id: `chatcmpl-${crypto.randomUUID().slice(0, 12)}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{
      index: 0,
      finish_reason: finish,
      message: {
        role: "assistant",
        content,
        ...(reasoning ? { reasoning_content: reasoning } : {}),
        ...(calls.length ? { tool_calls: calls.filter(Boolean) } : {}),
      },
    }],
    usage,
  };
}

type Candidate = { modelId: string; seller: Seller; pick: boolean };

export async function serveLocal(context: any, body: any, rawTarget: string): Promise<Response> {
  const { request, env } = context;
  const isTierCall = rawTarget.startsWith("tier/");
  const tierInfo = isTierCall ? smartnessTier(rawTarget.slice(5)) : null;
  const singleModel = isTierCall ? null : localModel(rawTarget);

  if (isTierCall && !tierInfo) {
    return errorJson(
      404,
      `Unknown smartness tier 'local/${rawTarget}'. Valid tiers: local/tier/quick, local/tier/balanced, local/tier/smart, local/tier/flagship.`,
      "tier_not_found"
    );
  }
  if (!isTierCall && !singleModel) {
    return errorJson(404, `Unknown shared model 'local/${rawTarget}'. See https://verxl.com/share for active shared models.`, "model_not_found");
  }

  const caller = await identify(request);
  if (!caller) return errorJson(401, "Send your verxl API key as Authorization: Bearer vrxl_…", "unauthorized");
  await ensureMarket();

  // Single PG connection for offers + last prices + caller balance
  const [devs, dbSnap] = await Promise.all([
    relayMarket(env),
    withPgClient(async (client) => {
      const [rows, balRes] = await Promise.all([
        readMarketRows(client),
        client.query("SELECT balance_usd::float AS b FROM verxl.users WHERE id = $1", [caller.userId]),
      ]);
      return { ...rows, balance: Number(balRes.rows[0]?.b || 0) };
    }, { setSearchPath: false }),
  ]);

  const markets = buildMarkets(devs, dbSnap.offers, dbSnap.last);
  const candidates: Candidate[] = [];

  if (tierInfo) {
    const tierModels = LOCAL_MODELS.filter((m) => m.tier === tierInfo.id);
    for (const tm of tierModels) {
      const mk = markets.find((x) => x.id === tm.id);
      for (const s of (mk?.sellers || []).filter((x) => x.available)) {
        candidates.push({ modelId: tm.id, seller: s, pick: Boolean(tm.pick) });
      }
    }
    if (!candidates.length) {
      return errorJson(
        503,
        `Nobody is sharing a ${tierInfo.label} (${tierInfo.short}) model right now. Try another smartness level or check https://verxl.com/share.`,
        "no_provider_online"
      );
    }
  } else {
    const mk = markets.find((x) => x.id === singleModel!.id);
    for (const s of (mk?.sellers || []).filter((x) => x.available)) {
      candidates.push({ modelId: singleModel!.id, seller: s, pick: Boolean(singleModel!.pick) });
    }
    if (!candidates.length) {
      return errorJson(
        503,
        `Nobody is sharing ${singleModel!.name} right now. Try again later, or pick a smartness tier at https://verxl.com/share.`,
        "no_provider_online"
      );
    }
  }

  const own = candidates.some((c) => c.seller.uid === caller.userId);
  if (!own && !(dbSnap.balance > 0)) {
    return errorJson(402, "Your verxl balance is empty. Top up at https://verxl.com/console.", "insufficient_balance");
  }

  // Own devices first (free), then cheapest output price, then least busy, preferring curated picks on ties
  candidates.sort((a, b) => {
    const ownDiff = Number(b.seller.uid === caller.userId) - Number(a.seller.uid === caller.userId);
    if (ownDiff !== 0) return ownDiff;
    const priceDiff = a.seller.price_out - b.seller.price_out;
    if (priceDiff !== 0) return priceDiff;
    const busyDiff = a.seller.busy - b.seller.busy;
    if (busyDiff !== 0) return busyDiff;
    return Number(b.pick) - Number(a.pick);
  });

  const wantStream = Boolean(body.stream);
  const payload = JSON.stringify({
    messages: body.messages,
    temperature: body.temperature,
    max_tokens: body.max_tokens,
    tools: body.tools,
    reasoning_effort: body.reasoning_effort,
  });
  const base = relayHttp(env)!;
  const tried: string[] = [];

  for (const cand of candidates) {
    const s = cand.seller;
    const chosenModelId = cand.modelId;
    const t0 = Date.now();
    let r: Response;
    try {
      r = await fetch(base + "/serve", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Relay-Key": env.RELAY_KEY },
        body: JSON.stringify({ uid: s.uid, device: s.device, model: chosenModelId, body: payload }),
      });
    } catch {
      tried.push(`${s.name}: unreachable`);
      continue;
    }
    if (!r.ok || !r.body) {
      tried.push(`${s.name}: ${r.status}`);
      await r.body?.cancel().catch(() => {});
      continue;
    }
    const free = s.uid === caller.userId;
    const settle = async (sse: string) => {
      let usage: any = null;
      for (const line of sse.split("\n")) {
        const t = line.trim();
        if (t.startsWith("data:") && t.includes('"usage"')) {
          try {
            const j = JSON.parse(t.slice(5));
            if (j.usage) usage = j.usage;
          } catch {}
        }
      }
      const pt = Number(usage?.prompt_tokens) || Math.ceil(JSON.stringify(body.messages || []).length / 4);
      const msg: any = assemble(sse, "").choices[0].message;
      const ct = Number(usage?.completion_tokens) || Math.ceil(((msg.content || "").length + (msg.reasoning_content || "").length + JSON.stringify(msg.tool_calls || "").length) / 4);
      const cost = free ? 0 : (pt * s.price_in + ct * s.price_out) / 1e6;
      const payout = cost * (1 - FEE);
      await withPgClient(async (client) => {
        await client.query(
          "INSERT INTO verxl.local_usage (model_id, caller_id, provider_id, device, prompt_tokens, completion_tokens, cost_usd, payout_usd, ms) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
          [chosenModelId, caller.userId, s.uid, s.name, pt, ct, cost, payout, Date.now() - t0]
        );
        if (cost > 0) {
          await client.query(
            "UPDATE verxl.users SET balance_usd = GREATEST(0, balance_usd - $1), total_spent_usd = total_spent_usd + $1 WHERE id = $2",
            [cost, caller.userId]
          );
          await client.query(
            "UPDATE verxl.users SET balance_usd = balance_usd + $1 WHERE id = $2",
            [payout, s.uid]
          );
        }
      }, { setSearchPath: false });
    };

    const headers: Record<string, string> = {
      ...JSONH,
      "X-Verxl-Served-By": `local/${chosenModelId} · ${s.name}`,
      "X-Verxl-Price-Per-M": `${s.price_in}/${s.price_out}`,
      ...(tierInfo ? { "X-Verxl-Tier": tierInfo.id } : {}),
      "Access-Control-Expose-Headers": "X-Verxl-Served-By, X-Verxl-Price-Per-M, X-Verxl-Tier",
    };
    if (!wantStream) {
      const sse = await r.text();
      context.waitUntil(settle(sse).catch(() => {}));
      return new Response(JSON.stringify(assemble(sse, `local/${chosenModelId}`)), { status: 200, headers });
    }
    let all = "";
    const dec = new TextDecoder();
    const tap = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, ctrl) { all += dec.decode(chunk, { stream: true }); ctrl.enqueue(chunk); },
      flush() { context.waitUntil(settle(all).catch(() => {})); },
    });
    return new Response(r.body.pipeThrough(tap), {
      status: 200,
      headers: { ...headers, "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
    });
  }

  const label = tierInfo ? `${tierInfo.label} (${tierInfo.short})` : singleModel!.name;
  return errorJson(503, `Everyone sharing ${label} is busy right now (${tried.join("; ")}). Nothing was billed.`, "providers_busy");
}
