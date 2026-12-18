// The shared-model market: people share models from their own Ollama (Verxl app → Share), callers use them as
// "local/<model>" and pay per token; the sharer gets 95% (a 5% platform fee on shared models).
//
// Pricing, per model:
//   market price = median of the fixed prices of the people sharing it right now; with nobody on a fixed price,
//                  the last recorded market price, else the catalogue's starting price.
//   each sharer picks: "under" (5% below market, the default), "market", or "fixed" (their own price).
// Calls go to the cheapest sharer who is online and available; on failure the next one.
// History: a snapshot per model at most hourly while anyone looks (local_price_history), shown like OpenRouter.
import { LOCAL_MODELS, localModel } from "./localModels";
import { execPg, queryPg } from "./db";
import { ensureSchema, identify, relayHttp } from "./routing";

export type Offer = { mode: "under" | "market" | "fixed"; price_in: number; price_out: number };
const FEE = 0.05;
const JSONH = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" };

let ready: Promise<void> | null = null;
export function ensureMarket(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await ensureSchema();
      await execPg(`
        CREATE TABLE IF NOT EXISTS local_offers (
          user_id TEXT NOT NULL, model_id TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'under',
          price_in NUMERIC(10,4) NOT NULL DEFAULT 0, price_out NUMERIC(10,4) NOT NULL DEFAULT 0,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (user_id, model_id));
        CREATE TABLE IF NOT EXISTS local_price_history (
          model_id TEXT NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT now(),
          price_in NUMERIC(10,4) NOT NULL, price_out NUMERIC(10,4) NOT NULL, providers INTEGER NOT NULL DEFAULT 0);
        CREATE INDEX IF NOT EXISTS local_price_history_model ON local_price_history (model_id, at DESC);
        CREATE TABLE IF NOT EXISTS local_usage (
          id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now(), model_id TEXT NOT NULL,
          caller_id TEXT NOT NULL, provider_id TEXT NOT NULL, device TEXT, prompt_tokens INTEGER, completion_tokens INTEGER,
          cost_usd NUMERIC(14,8) NOT NULL DEFAULT 0, payout_usd NUMERIC(14,8) NOT NULL DEFAULT 0, ms INTEGER);
        CREATE INDEX IF NOT EXISTS local_usage_provider ON local_usage (provider_id, at DESC);
      `);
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

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : NaN; };
const r4 = (x: number) => Math.round(x * 10000) / 10000;

export type Seller = Dev & { price_in: number; price_out: number; mode: Offer["mode"]; spec: Spec | null };
export type ModelMarket = { id: string; market_in: number; market_out: number; sellers: Seller[]; online: number; available: number };

/** The whole market now: per catalogue model, its market price and who sells it at what price. */
export async function marketNow(env: any): Promise<ModelMarket[]> {
  await ensureMarket();
  const [devs, offers, last] = await Promise.all([
    relayMarket(env),
    queryPg<any>("SELECT user_id, model_id, mode, price_in::float AS price_in, price_out::float AS price_out FROM local_offers"),
    queryPg<any>(`SELECT DISTINCT ON (model_id) model_id, price_in::float AS price_in, price_out::float AS price_out FROM local_price_history ORDER BY model_id, at DESC`),
  ]);
  const offerOf = new Map(offers.map((o) => [`${o.user_id}|${o.model_id}`, o]));
  const lastOf = new Map(last.map((l) => [l.model_id, l]));
  return LOCAL_MODELS.map((m) => {
    const here = devs.filter((d) => d.serves.includes(m.id));
    const withOffer = here.map((d) => ({ d, o: offerOf.get(`${d.uid}|${m.id}`) || { mode: "under", price_in: 0, price_out: 0 } }));
    const fixed = withOffer.filter((x) => x.o.mode === "fixed" && x.o.price_out > 0);
    const prev = lastOf.get(m.id);
    const mIn = fixed.length ? median(fixed.map((x) => Number(x.o.price_in))) : prev ? prev.price_in : m.ref[0];
    const mOut = fixed.length ? median(fixed.map((x) => Number(x.o.price_out))) : prev ? prev.price_out : m.ref[1];
    const sellers: Seller[] = withOffer.map(({ d, o }) => {
      const k = o.mode === "fixed" ? 1 : o.mode === "market" ? 1 : 0.95;
      return { ...d, spec: (d.specs || {})[m.id] || null, mode: o.mode, price_in: r4(o.mode === "fixed" ? Number(o.price_in) : mIn * k), price_out: r4(o.mode === "fixed" ? Number(o.price_out) : mOut * k) };
    }).sort((a, b) => (Number(b.available) - Number(a.available)) || (a.price_out - b.price_out) || (a.busy - b.busy));
    return { id: m.id, market_in: r4(mIn), market_out: r4(mOut), sellers, online: here.length, available: here.filter((d) => d.available).length };
  });
}

/** Record the market price at most once an hour per model (only for models someone shares). */
export async function snapshot(markets: ModelMarket[]): Promise<void> {
  const live = markets.filter((m) => m.online > 0);
  if (!live.length) return;
  const recent = await queryPg<any>("SELECT model_id FROM local_price_history WHERE at > now() - interval '1 hour' GROUP BY model_id");
  const skip = new Set(recent.map((r) => r.model_id));
  for (const m of live) {
    if (skip.has(m.id)) continue;
    const cheapest = m.sellers.find((s) => s.available) || m.sellers[0];
    await execPg("INSERT INTO local_price_history (model_id, price_in, price_out, providers) VALUES ($1,$2,$3,$4)",
      [m.id, cheapest ? cheapest.price_in : m.market_in, cheapest ? cheapest.price_out : m.market_out, m.online]);
  }
}

export async function history(days = 30): Promise<Record<string, { at: string; price_in: number; price_out: number; providers: number }[]>> {
  const rows = await queryPg<any>(
    `SELECT model_id, date_trunc('hour', at) AS at, avg(price_in)::float AS price_in, avg(price_out)::float AS price_out, max(providers) AS providers
       FROM local_price_history WHERE at > now() - ($1 || ' days')::interval GROUP BY 1, 2 ORDER BY 2`, [String(days)]);
  const out: Record<string, any[]> = {};
  for (const r of rows) (out[r.model_id] ||= []).push({ at: r.at, price_in: r4(r.price_in), price_out: r4(r.price_out), providers: Number(r.providers) });
  return out;
}

// ---------------------------------------------------------------- serving a call
function errorJson(status: number, message: string, code: string) {
  return new Response(JSON.stringify({ error: { message, type: status === 402 ? "insufficient_quota" : "api_error", code } }), { status, headers: JSONH });
}

/** Turn the device's SSE into one chat.completion (for callers that didn't ask to stream). */
function assemble(sse: string, model: string) {
  let content = "", reasoning = "", usage: any = null, finish = "stop";
  const calls: any[] = [];
  for (const line of sse.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("data:") || t === "data: [DONE]") continue;
    let j: any; try { j = JSON.parse(t.slice(5)); } catch { continue; }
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
    id: `chatcmpl-${crypto.randomUUID().slice(0, 12)}`, object: "chat.completion", created: Math.floor(Date.now() / 1000), model,
    choices: [{ index: 0, finish_reason: finish, message: { role: "assistant", content, ...(reasoning ? { reasoning_content: reasoning } : {}), ...(calls.length ? { tool_calls: calls.filter(Boolean) } : {}) } }],
    usage,
  };
}

export async function serveLocal(context: any, body: any, modelId: string): Promise<Response> {
  const { request, env } = context;
  const m = localModel(modelId);
  if (!m) return errorJson(404, `Unknown shared model 'local/${modelId}'. See https://verxl.com/share for what people share.`, "model_not_found");
  const caller = await identify(request);
  if (!caller) return errorJson(401, "Send your verxl API key as Authorization: Bearer vrxl_…", "unauthorized");
  await ensureMarket();
  const [mk] = (await marketNow(env)).filter((x) => x.id === modelId);
  const sellers = (mk?.sellers || []).filter((s) => s.available);
  if (!sellers.length) return errorJson(503, `Nobody is sharing ${m.name} right now. Try again later, or pick another model at https://verxl.com/share.`, "no_provider_online");
  const bal = await queryPg<any>("SELECT balance_usd::float AS b FROM users WHERE id = $1", [caller.userId]);
  const own = sellers.some((s) => s.uid === caller.userId);
  if (!own && !(Number(bal[0]?.b) > 0)) return errorJson(402, "Your verxl balance is empty. Top up at https://verxl.com/console.", "insufficient_balance");

  // your own devices first and free; then the cheapest available sharer
  const order = [...sellers.filter((s) => s.uid === caller.userId), ...sellers.filter((s) => s.uid !== caller.userId)];
  const wantStream = Boolean(body.stream);
  const payload = JSON.stringify({ messages: body.messages, temperature: body.temperature, max_tokens: body.max_tokens, tools: body.tools, reasoning_effort: body.reasoning_effort });
  const base = relayHttp(env)!;
  const tried: string[] = [];
  for (const s of order) {
    const t0 = Date.now();
    let r: Response;
    try {
      r = await fetch(base + "/serve", { method: "POST", headers: { "Content-Type": "application/json", "X-Relay-Key": env.RELAY_KEY }, body: JSON.stringify({ uid: s.uid, device: s.device, model: modelId, body: payload }) });
    } catch { tried.push(`${s.name}: unreachable`); continue; }
    if (!r.ok || !r.body) { tried.push(`${s.name}: ${r.status}`); await r.body?.cancel().catch(() => {}); continue; }
    const free = s.uid === caller.userId;
    const settle = async (sse: string) => {
      let usage: any = null;
      for (const line of sse.split("\n")) { const t = line.trim(); if (t.startsWith("data:") && t.includes('"usage"')) { try { const j = JSON.parse(t.slice(5)); if (j.usage) usage = j.usage; } catch {} } }
      const pt = Number(usage?.prompt_tokens) || Math.ceil(JSON.stringify(body.messages || []).length / 4);
      const msg: any = assemble(sse, "").choices[0].message;
      const ct = Number(usage?.completion_tokens) || Math.ceil(((msg.content || "").length + (msg.reasoning_content || "").length + JSON.stringify(msg.tool_calls || "").length) / 4);
      const cost = free ? 0 : (pt * s.price_in + ct * s.price_out) / 1e6;
      const payout = cost * (1 - FEE);
      await execPg("INSERT INTO local_usage (model_id, caller_id, provider_id, device, prompt_tokens, completion_tokens, cost_usd, payout_usd, ms) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [modelId, caller.userId, s.uid, s.name, pt, ct, cost, payout, Date.now() - t0]);
      if (cost > 0) {
        await execPg("UPDATE users SET balance_usd = GREATEST(0, balance_usd - $1), total_spent_usd = total_spent_usd + $1 WHERE id = $2", [cost, caller.userId]);
        await execPg("UPDATE users SET balance_usd = balance_usd + $1 WHERE id = $2", [payout, s.uid]);
      }
    };
    const headers = { ...JSONH, "X-Verxl-Served-By": `local/${modelId} · ${s.name}`, "X-Verxl-Price-Per-M": `${s.price_in}/${s.price_out}`, "Access-Control-Expose-Headers": "X-Verxl-Served-By, X-Verxl-Price-Per-M" };
    if (!wantStream) {
      const sse = await r.text();
      context.waitUntil(settle(sse).catch(() => {}));
      return new Response(JSON.stringify(assemble(sse, `local/${modelId}`)), { status: 200, headers });
    }
    let all = "";
    const dec = new TextDecoder();
    const tap = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, ctrl) { all += dec.decode(chunk, { stream: true }); ctrl.enqueue(chunk); },
      flush() { context.waitUntil(settle(all).catch(() => {})); },
    });
    return new Response(r.body.pipeThrough(tap), { status: 200, headers: { ...headers, "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } });
  }
  return errorJson(503, `Everyone sharing ${m.name} is busy right now (${tried.join("; ")}). Nothing was billed.`, "providers_busy");
}
