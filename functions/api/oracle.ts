// The quality oracle: canary probes against every model Verxl serves. Each round asks every model the same tiny
// question with a known answer and records whether it answered, whether the answer was right, and how long it took.
// A round runs at most every 10 minutes, started by whoever opens the page (in the background, never blocking).
// GET → { updated, models: [{ id, name, provider, kind, last: {...}, uptime_24h, p50_ms, p90_ms, hours: [{h, ok, n}] }], shared }
import { CORS_HEADERS } from "./lib/auth";
import { db } from "./lib/db";
import { getCatalog, providerChatUrl } from "./lib/modelCatalog";
import { marketNow } from "./lib/market";
import { isTempDisabled } from "../../src/lib/tempModels";

const ROUND_MS = 10 * 60 * 1000;
const WORD = "lighthouse";
let ready = false;
async function ensure() {
  if (ready) return;
  await db.prepare("CREATE TABLE IF NOT EXISTS oracle_probes (id bigserial PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), model text NOT NULL, provider text, ok boolean NOT NULL, correct boolean NOT NULL DEFAULT false, status integer, ms integer, note text)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS oracle_probes_model_at ON oracle_probes (model, at DESC)").run();
  ready = true;
}

type Target = { id: string; name: string; provider: string; kind: string; url: string; headers: Record<string, string>; upstream: string; ping?: boolean };
async function targets(env: any): Promise<Target[]> {
  const node1 = { "Content-Type": "application/json", Authorization: `Bearer ${env?.NODE1_API_KEY || ""}`, "X-If-Busy": "skip" };
  const out: Target[] = [{ id: "bonsai-2.5-27b", name: "Bonsai 2.5 27B", provider: "Verxl · bulbasaur", kind: "verxl", url: "https://node1.verxl.com/v1/models", headers: node1, upstream: "bonsai-2.5-27b", ping: true }];
  for (const m of (await getCatalog()).values()) {
    if (m.isOfficialBridge) continue; // official APIs cost real money per call; the oracle never probes them
    const isNode1 = (m.baseUrl || "").trim().toLowerCase() === "node1";
    const url = isNode1 ? "https://node1.verxl.com/v1/models" : providerChatUrl(m.baseUrl);
    if (!url || out.some((t) => t.id === m.id)) continue;
    const headers: Record<string, string> = isNode1 ? node1 : { "Content-Type": "application/json", ...(m.apiKey ? { Authorization: `Bearer ${m.apiKey}` } : {}) };
    out.push({ id: m.id, name: m.id, provider: m.providerName, kind: m.isOfficialBridge ? "official" : isNode1 ? "verxl" : "provider", url, headers, upstream: m.modelId, ping: isNode1 });
  }
  return out;
}

async function probe(t: Target) {
  const started = Date.now();
  if (t.ping) {
    // Our own machines: is the computer on and serving this model? A model list, no GPU work.
    try {
      const r = await fetch(t.url, { headers: { Authorization: t.headers.Authorization || "" }, signal: AbortSignal.timeout(10000) });
      const j: any = await r.json().catch(() => ({}));
      const listed = (j.data || []).some((m: any) => m.id === t.upstream || (m.aliases || []).includes(t.upstream));
      return { ok: r.ok && listed, correct: r.ok && listed, status: r.status, ms: Date.now() - started, note: r.ok ? (listed ? "online" : "machine on, model not loaded") : "machine unreachable" };
    } catch {
      return { ok: false, correct: false, status: 0, ms: Date.now() - started, note: "machine unreachable" };
    }
  }
  try {
    const r = await fetch(t.url, { method: "POST", headers: t.headers, signal: AbortSignal.timeout(45000),
      body: JSON.stringify({ model: t.upstream, stream: false, max_tokens: 400, temperature: 0, messages: [{ role: "user", content: `Reply with exactly one word: ${WORD}` }] }) });
    const ms = Date.now() - started;
    const j: any = await r.json().catch(() => ({}));
    const msg = j?.choices?.[0]?.message || {};
    const text = String(msg.content || "");
    const busy = r.status === 503 || r.status === 429;
    return { ok: r.ok && Boolean(text || msg.reasoning_content || msg.reasoning), correct: text.toLowerCase().includes(WORD), status: r.status, ms, note: busy ? "busy" : r.ok ? text.slice(0, 80) : r.status === 401 || r.status === 403 ? "provider refused the request" : `error ${r.status}` };
  } catch (e: any) {
    return { ok: false, correct: false, status: 0, ms: Date.now() - started, note: e?.name === "TimeoutError" ? "timed out after 45 s" : "no response" };
  }
}

async function round(env: any) {
  const list = (await targets(env)).filter((t) => !isTempDisabled(t.id));
  const results = await Promise.all(list.map(async (t) => ({ t, r: await probe(t) })));
  for (const { t, r } of results) {
    await db.prepare("INSERT INTO oracle_probes (model, provider, ok, correct, status, ms, note) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(t.id, t.provider, r.ok, r.correct, r.status, r.ms, r.note).run();
  }
}

let lastKick = 0;
export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });
export const onRequestGet: PagesFunction = async (context) => {
  await ensure();
  const env = context.env as any;
  const last = await db.prepare("SELECT max(at) AS at FROM oracle_probes").first<{ at: string | null }>();
  const age = last?.at ? Date.now() - new Date(last.at).getTime() : Infinity;
  if (age > ROUND_MS && Date.now() - lastKick > 60000) { lastKick = Date.now(); context.waitUntil(round(env).catch(() => {})); }

  const list = await targets(env);
  const { results } = await db.prepare(`SELECT model, at, ok, correct, status, ms, note FROM oracle_probes WHERE at > now() - interval '24 hours' ORDER BY at ASC`).all();
  const rows = (results || []) as any[];
  const models = list.map((t) => {
    const mine = rows.filter((r) => r.model === t.id);
    const oks = mine.filter((r) => r.ok);
    const lat = oks.map((r) => Number(r.ms)).sort((a, b) => a - b);
    const q = (p: number) => (lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))] : null);
    const hours = Array.from({ length: 24 }, (_, i) => {
      const from = Date.now() - (24 - i) * 3600e3, to = from + 3600e3;
      const inH = mine.filter((r) => { const x = new Date(r.at).getTime(); return x >= from && x < to; });
      return { n: inH.length, ok: inH.filter((r) => r.ok).length, busy: inH.filter((r) => r.note === "busy").length };
    });
    const l = mine[mine.length - 1];
    if (isTempDisabled(t.id)) return { id: t.id, name: t.name, provider: t.provider, kind: t.kind, paused: true, last: null, checks_24h: 0, uptime_24h: null, correct_24h: null, p50_ms: null, p90_ms: null, hours: hours.map(() => ({ n: 0, ok: 0, busy: 0 })) };
    return { id: t.id, name: t.name, provider: t.provider, kind: t.kind, paused: false, last: l ? { at: l.at, ok: l.ok, correct: l.correct, status: l.status, ms: l.ms, note: l.note } : null,
      checks_24h: mine.length, uptime_24h: mine.length ? oks.length / mine.length : null, correct_24h: mine.length ? mine.filter((r) => r.correct).length / mine.length : null, p50_ms: q(0.5), p90_ms: q(0.9), hours };
  });
  let shared: any[] = [];
  try { shared = (await marketNow(env)).filter((m: any) => m.online > 0).map((m: any) => ({ id: m.id, sellers: m.online, available: m.available, price_out: m.market_out })); } catch {}
  return new Response(JSON.stringify({ updated: last?.at || null, next_round_in_s: Math.max(0, Math.round((ROUND_MS - (Number.isFinite(age) ? age : ROUND_MS)) / 1000)), models, shared }),
    { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=20", ...CORS_HEADERS } });
};
