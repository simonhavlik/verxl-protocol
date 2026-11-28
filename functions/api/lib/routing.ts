// Verxl routing profiles: verxl-fast / verxl-slow / verxl-agentic.
//
// A user adds providers (verxl's own models, BYOK keys for known gateways, or any OpenAI-compatible
// endpoint) and orders them into three profiles. Their apps call model "verxl-fast" (etc.) and the edge
// walks the chain: skip providers over the user's caps or cooling down after a rate limit, move models
// that are failing or slow to the end, and fall through on errors before the first byte.
// Every attempt is logged to verxl.routing_events, which feeds the Console's per-model, per-provider
// and per-app statistics. BYOK traffic is free: the user pays their own providers. Steps that use
// verxl's own models are billed through the normal /v1/chat/completions path.
//
// Provider keys are encrypted with AES-GCM (Pages secret BYOK_ENC_KEY) and never returned to the browser.

import { queryPg, execPg } from "./db";
import { hashSha256, verifySessionToken } from "./auth";

export const PROFILES = ["fast", "slow", "agentic"] as const;
export type Profile = (typeof PROFILES)[number];
export const PROFILE_MODELS: Record<string, Profile> = {
  "verxl-fast": "fast",
  "verxl-slow": "slow",
  "verxl-agentic": "agentic",
};

// Gateways people commonly bring keys for. "verxl" means verxl's own billed models.
export const PRESETS: Record<string, { name: string; base_url: string; key_optional?: boolean; note?: string }> = {
  verxl: { name: "Verxl models", base_url: "", note: "verxl's own models, billed from your balance" },
  kilo: { name: "Kilo Gateway", base_url: "https://api.kilo.ai/api/gateway", key_optional: true, note: "free models work without a key" },
  openrouter: { name: "OpenRouter", base_url: "https://openrouter.ai/api/v1" },
  deepseek: { name: "DeepSeek", base_url: "https://api.deepseek.com/v1" },
  openai: { name: "OpenAI", base_url: "https://api.openai.com/v1" },
  groq: { name: "Groq", base_url: "https://api.groq.com/openai/v1" },
  mistral: { name: "Mistral", base_url: "https://api.mistral.ai/v1" },
  together: { name: "Together", base_url: "https://api.together.xyz/v1" },
  gemini: { name: "Google Gemini", base_url: "https://generativelanguage.googleapis.com/v1beta/openai" },
  literouter: { name: "LiteRouter", base_url: "https://api.literouter.com/v1" },
  custom: { name: "Custom (OpenAI-compatible)", base_url: "" },
};

// How long to wait for the first byte before moving on, per profile.
const FIRST_BYTE_TIMEOUT_MS: Record<Profile, number> = { fast: 45_000, agentic: 90_000, slow: 600_000 };
// A model whose recent median exceeds this (seconds) is tried after the healthy ones.
const SLOW_S: Record<Profile, number> = { fast: 25, agentic: 40, slow: 240 };
const COOLDOWN_AFTER_429_S = 300;
const EVENT_RETENTION_DAYS = 30;

// skip_if_busy: when this model is busy (e.g. Bonsai's single GPU slot), go to the next step instead of queueing
export type Step = { provider_id: string; model: string; skip_if_busy?: boolean };
export type ProviderRow = {
  id: string;
  user_id: string;
  name: string;
  preset: string;
  base_url: string;
  api_key_enc: string | null;
  key_last4: string | null;
  per_min: number | null;
  per_hour: number | null;
  per_day: number | null;
  disabled: boolean;
  last_test: any;
  created_at: string;
};

// ---------------------------------------------------------------- schema (self-migrating)
let schemaReady: Promise<void> | null = null;
export function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      await execPg(`
        CREATE TABLE IF NOT EXISTS routing_providers (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          preset TEXT NOT NULL DEFAULT 'custom',
          base_url TEXT NOT NULL DEFAULT '',
          api_key_enc TEXT,
          key_last4 TEXT,
          per_min INTEGER, per_hour INTEGER, per_day INTEGER,
          disabled BOOLEAN NOT NULL DEFAULT FALSE,
          last_test JSONB,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS routing_providers_user ON routing_providers (user_id);
        CREATE TABLE IF NOT EXISTS routing_profiles (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          api_key_id TEXT NOT NULL DEFAULT '',
          profile TEXT NOT NULL,
          steps JSONB NOT NULL DEFAULT '[]'::jsonb,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          UNIQUE (user_id, api_key_id, profile)
        );
        CREATE TABLE IF NOT EXISTS routing_events (
          id BIGSERIAL PRIMARY KEY,
          user_id TEXT NOT NULL,
          api_key_id TEXT,
          app TEXT,
          profile TEXT,
          provider_id TEXT,
          model TEXT,
          outcome TEXT NOT NULL,
          status_code INTEGER,
          latency_ms INTEGER,
          detail TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS routing_events_user_time ON routing_events (user_id, created_at DESC);
      `);
    })().catch((e) => {
      schemaReady = null;
      throw e;
    });
  }
  return schemaReady;
}

// ---------------------------------------------------------------- secrets
let encKey: CryptoKey | null = null;
async function getEncKey(env: any): Promise<CryptoKey> {
  if (encKey) return encKey;
  const raw = env?.BYOK_ENC_KEY;
  if (!raw) throw new Error("BYOK_ENC_KEY is not configured");
  const bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
  encKey = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  return encKey;
}
const b64 = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf as ArrayBuffer)));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function encryptSecret(env: any, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await getEncKey(env), new TextEncoder().encode(plain));
  return `v1:${b64(iv)}:${b64(ct)}`;
}
export async function decryptSecret(env: any, stored: string | null): Promise<string | null> {
  if (!stored) return null;
  const [v, iv, ct] = stored.split(":");
  if (v !== "v1") return null;
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await getEncKey(env), unb64(ct));
  return new TextDecoder().decode(pt);
}

// ---------------------------------------------------------------- identity
export type Caller = { userId: string; keyId: string | null; keyName: string | null; bearer: string };

/** A session token (Console) or a vrxl_ API key, both as "Authorization: Bearer ...". */
export async function identify(request: Request): Promise<Caller | null> {
  const auth = request.headers.get("Authorization") || "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!bearer) return null;
  if (bearer.startsWith("vrxl_")) {
    const rows = await queryPg<{ user_id: string; id: string; name: string; is_active: any }>(
      "SELECT user_id, id, name, is_active FROM api_keys WHERE key_hash = $1",
      [await hashSha256(bearer)],
    );
    const k = rows[0];
    if (!k || k.is_active === false || k.is_active === 0) return null;
    return { userId: String(k.user_id), keyId: String(k.id), keyName: k.name, bearer };
  }
  const payload = await verifySessionToken(bearer);
  if (!payload?.sub) return null;
  return { userId: String(payload.sub), keyId: null, keyName: null, bearer };
}

/** Which app sent this: the OpenRouter-style X-Title / HTTP-Referer, an X-App header, else the key's name. */
export function appOf(request: Request, caller: Caller): string {
  const h = request.headers;
  const t = (h.get("X-Title") || h.get("X-App") || "").trim();
  if (t) return t.slice(0, 60);
  const ref = h.get("HTTP-Referer") || h.get("Referer") || "";
  if (ref) {
    try { return new URL(ref).hostname.slice(0, 60); } catch { /* not a URL */ }
  }
  return caller.keyName ? `key: ${caller.keyName}`.slice(0, 60) : "verxl console";
}

// ---------------------------------------------------------------- profiles and providers
export async function listProviders(userId: string): Promise<ProviderRow[]> {
  return queryPg<ProviderRow>("SELECT * FROM routing_providers WHERE user_id = $1 ORDER BY created_at", [userId]);
}

export async function getSteps(userId: string, keyId: string | null, profile: Profile): Promise<{ steps: Step[]; source: "key" | "account" | "none" }> {
  const rows = await queryPg<{ api_key_id: string; steps: Step[] }>(
    "SELECT api_key_id, steps FROM routing_profiles WHERE user_id = $1 AND profile = $2 AND api_key_id IN ('', $3)",
    [userId, profile, keyId || ""],
  );
  const own = rows.find((r) => r.api_key_id && r.api_key_id === keyId && (r.steps || []).length);
  if (own) return { steps: own.steps, source: "key" };
  const acct = rows.find((r) => r.api_key_id === "");
  return acct && (acct.steps || []).length ? { steps: acct.steps, source: "account" } : { steps: [], source: "none" };
}

// ---------------------------------------------------------------- health and caps from recent events
type Recent = { provider_id: string; model: string; outcome: string; latency_ms: number | null; age_s: number };

async function recentEvents(userId: string): Promise<Recent[]> {
  return queryPg<Recent>(
    `SELECT provider_id, model, outcome, latency_ms, EXTRACT(EPOCH FROM now() - created_at)::int AS age_s
       FROM routing_events
      WHERE user_id = $1 AND created_at > now() - interval '1 day' AND provider_id IS NOT NULL AND outcome <> 'skip'
      ORDER BY created_at DESC LIMIT 3000`,
    [userId],
  );
}

function healthOf(recent: Recent[], providerId: string, model: string, profile: Profile): "" | "slow" | "degraded" {
  // "busy" is not a fault (the model is just occupied), so it never counts against health
  const mine = recent.filter((e) => e.provider_id === providerId && e.model === model && e.age_s < 1800 && e.outcome !== "busy").slice(0, 12);
  const fails = mine.filter((e) => e.outcome !== "ok").length;
  if (mine.length >= 3 && fails / mine.length >= 0.6) return "degraded";
  const oks = mine.filter((e) => e.outcome === "ok").slice(0, 5).map((e) => (e.latency_ms || 0) / 1000).sort((a, b) => a - b);
  if (oks.length >= 3 && oks[Math.floor(oks.length / 2)] > SLOW_S[profile]) return "slow";
  return "";
}

function capReason(recent: Recent[], p: ProviderRow): string | null {
  const mine = recent.filter((e) => e.provider_id === p.id);
  const last429 = mine.find((e) => e.outcome === "rate_limited");
  const counted = mine.filter((e) => e.outcome !== "busy");
  if (last429 && last429.age_s < COOLDOWN_AFTER_429_S) return "cooling down after a rate limit";
  if (p.per_min && counted.filter((e) => e.age_s < 60).length >= p.per_min) return "minute cap";
  if (p.per_hour && counted.filter((e) => e.age_s < 3600).length >= p.per_hour) return "hour cap";
  if (p.per_day && counted.length >= p.per_day) return "day cap";
  return null;
}

// ---------------------------------------------------------------- events
export async function logEvent(e: {
  userId: string; keyId: string | null; app: string; profile: string; providerId: string | null; model: string | null;
  outcome: string; status?: number | null; latencyMs?: number | null; detail?: string | null;
}) {
  await execPg(
    `INSERT INTO routing_events (user_id, api_key_id, app, profile, provider_id, model, outcome, status_code, latency_ms, detail)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [e.userId, e.keyId, e.app, e.profile, e.providerId, e.model, e.outcome, e.status ?? null, e.latencyMs ?? null, e.detail ? e.detail.slice(0, 200) : null],
  );
  if (Math.random() < 0.01) {
    await execPg(`DELETE FROM routing_events WHERE user_id = $1 AND created_at < now() - interval '${EVENT_RETENTION_DAYS} days'`, [e.userId]);
  }
}

function outcomeOf(status: number, detail = ""): string {
  if (status === 503 && /"(type|code)":\s*"busy"/.test(detail)) return "busy";
  if (status === 429) return "rate_limited";
  if (status === 401 || status === 402 || status === 403) return "refused";
  if (status === 404) return "gone";
  if (status >= 500) return "server_error";
  return "client_error";
}

// ---------------------------------------------------------------- the router
const JSON_HEADERS = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" };

export async function routeProfile(context: any, body: any, profile: Profile): Promise<Response> {
  const { request, env } = context;
  await ensureSchema();
  const caller = await identify(request);
  if (!caller) {
    return new Response(JSON.stringify({ error: { message: "verxl routing profiles need a verxl API key (Authorization: Bearer vrxl_...).", type: "unauthorized" } }), { status: 401, headers: JSON_HEADERS });
  }
  const app = appOf(request, caller);
  const [{ steps }, providers, recent] = await Promise.all([
    getSteps(caller.userId, caller.keyId, profile),
    listProviders(caller.userId),
    recentEvents(caller.userId),
  ]);
  if (!steps.length) {
    return new Response(JSON.stringify({ error: { message: `Profile verxl-${profile} has no models yet. Set it up at https://verxl.com/console under Routing.`, type: "profile_empty" } }), { status: 400, headers: JSON_HEADERS });
  }
  const byId = new Map(providers.map((p) => [p.id, p]));
  const rank = { "": 0, slow: 1, degraded: 2 } as const;
  const ordered = steps
    .map((s, i) => ({ s, i, h: healthOf(recent, s.provider_id, s.model, profile) }))
    .sort((a, b) => rank[a.h] - rank[b.h] || a.i - b.i);

  const stream = Boolean(body.stream);
  const pending: Promise<any>[] = [];
  const log = (x: Parameters<typeof logEvent>[0]) => pending.push(logEvent(x).catch(() => {}));
  const flush = () => context.waitUntil(Promise.all(pending));
  const tried: string[] = [];

  for (const { s } of ordered) {
    const p = byId.get(s.provider_id);
    if (!p || p.disabled) continue;
    const label = `${p.name}:${s.model}`;
    const skip = capReason(recent, p);
    if (skip) {
      log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: s.model, outcome: "skip", detail: skip });
      tried.push(`${label} (${skip})`);
      continue;
    }
    const t0 = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FIRST_BYTE_TIMEOUT_MS[profile]);
    try {
      let upstream: Response;
      if (p.preset === "verxl") {
        // verxl's own model: go through the normal billed path with the caller's credentials
        upstream = await fetch(new URL("/v1/chat/completions", request.url).toString(), {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${caller.bearer}`, "X-Title": app,
                     ...(s.skip_if_busy ? { "X-If-Busy": "skip" } : {}) },
          body: JSON.stringify({ ...body, model: s.model }),
          signal: ctrl.signal,
        });
      } else {
        const key = await decryptSecret(env, p.api_key_enc);
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          "User-Agent": "verxl-router/1.0 (+https://verxl.com)",
          "HTTP-Referer": "https://verxl.com",
          "X-Title": app,
        };
        if (key) headers.Authorization = `Bearer ${key}`;
        if (s.skip_if_busy) headers["X-If-Busy"] = "skip";
        upstream = await fetch(p.base_url.replace(/\/+$/, "") + "/chat/completions", {
          method: "POST", headers, body: JSON.stringify({ ...body, model: s.model }), signal: ctrl.signal,
        });
      }
      clearTimeout(timer);
      const ms = Date.now() - t0;
      if (!upstream.ok) {
        const detail = (await upstream.text().catch(() => "")).slice(0, 160);
        const outcome = outcomeOf(upstream.status, detail);
        log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: s.model, outcome, status: upstream.status, latencyMs: ms, detail });
        tried.push(`${label} (${outcome === "busy" ? "busy" : "HTTP " + upstream.status})`);
        continue;
      }
      const outHeaders = new Headers({
        "Content-Type": upstream.headers.get("Content-Type") || (stream ? "text/event-stream" : "application/json"),
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "X-Verxl-Served-By, X-Verxl-Profile",
        "X-Verxl-Served-By": label,
        "X-Verxl-Profile": `verxl-${profile}`,
        "Cache-Control": "no-cache",
      });
      if (stream) {
        log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: s.model, outcome: "ok", status: 200, latencyMs: ms, detail: "stream" });
        flush();
        return new Response(upstream.body, { status: 200, headers: outHeaders });
      }
      // Non-streaming: make sure there is an answer before committing to this provider.
      const text = await upstream.text();
      let ok = false;
      try {
        const j = JSON.parse(text);
        const msg = j?.choices?.[0]?.message || {};
        ok = !j?.error && Boolean(msg.content || (msg.tool_calls && msg.tool_calls.length));
      } catch { ok = false; }
      const total = Date.now() - t0;
      if (!ok) {
        log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: s.model, outcome: "bad_answer", status: 200, latencyMs: total, detail: text.slice(0, 160) });
        tried.push(`${label} (empty answer)`);
        continue;
      }
      log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: s.model, outcome: "ok", status: 200, latencyMs: total });
      flush();
      return new Response(text, { status: 200, headers: outHeaders });
    } catch (err: any) {
      clearTimeout(timer);
      const ms = Date.now() - t0;
      const timedOut = err?.name === "AbortError";
      log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: s.model, outcome: timedOut ? "timeout" : "error", latencyMs: ms, detail: String(err?.message || err).slice(0, 160) });
      tried.push(`${label} (${timedOut ? "timeout" : "error"})`);
    }
  }
  log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: null, model: null, outcome: "exhausted", detail: tried.join("; ") });
  flush();
  return new Response(JSON.stringify({ error: { message: `Every model in verxl-${profile} failed or was held back: ${tried.join("; ") || "none available"}.`, type: "profile_exhausted", tried } }), { status: 502, headers: JSON_HEADERS });
}

// ---------------------------------------------------------------- stats
export async function routingStats(userId: string, hours: number) {
  const h = Math.max(1, Math.min(24 * 30, Math.floor(hours)));
  const params = [userId, `${h} hours`];
  const [models, providers, apps, profiles, timeline, recentFails] = await Promise.all([
    queryPg(
      `SELECT e.provider_id, COALESCE(p.name, e.provider_id) AS provider, e.model,
              count(*) FILTER (WHERE outcome <> 'skip') AS attempts,
              count(*) FILTER (WHERE outcome = 'ok') AS ok,
              count(*) FILTER (WHERE outcome = 'rate_limited') AS rate_limited,
              count(*) FILTER (WHERE outcome = 'refused') AS refused,
              count(*) FILTER (WHERE outcome IN ('server_error','client_error','gone','error')) AS errors,
              count(*) FILTER (WHERE outcome = 'timeout') AS timeouts,
              count(*) FILTER (WHERE outcome = 'bad_answer') AS bad_answers,
              count(*) FILTER (WHERE outcome = 'skip') AS skipped,
              count(*) FILTER (WHERE outcome = 'busy') AS busy,
              count(*) FILTER (WHERE outcome <> 'skip' AND created_at > now() - interval '1 hour') AS hits_1h,
              round(avg(latency_ms) FILTER (WHERE outcome = 'ok'))::int AS ttft_avg_ms,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE outcome = 'ok') AS ttft_median_ms,
              percentile_cont(0.9) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE outcome = 'ok') AS ttft_p90_ms,
              max(created_at) FILTER (WHERE outcome = 'ok') AS last_ok,
              max(created_at) FILTER (WHERE outcome NOT IN ('ok','skip')) AS last_fail
         FROM routing_events e LEFT JOIN routing_providers p ON p.id = e.provider_id
        WHERE e.user_id = $1 AND e.created_at > now() - $2::interval AND e.provider_id IS NOT NULL
        GROUP BY 1, 2, 3 ORDER BY attempts DESC`, params),
    queryPg(
      `SELECT e.provider_id, COALESCE(p.name, e.provider_id) AS provider, p.preset, p.per_min, p.per_hour, p.per_day,
              count(*) FILTER (WHERE outcome <> 'skip') AS attempts,
              count(*) FILTER (WHERE outcome = 'ok') AS ok,
              count(*) FILTER (WHERE outcome = 'rate_limited') AS rate_limited,
              count(*) FILTER (WHERE outcome = 'refused') AS refused,
              count(*) FILTER (WHERE outcome = 'skip') AS skipped,
              count(*) FILTER (WHERE outcome <> 'skip' AND created_at > now() - interval '1 minute') AS used_min,
              count(*) FILTER (WHERE outcome <> 'skip' AND created_at > now() - interval '1 hour') AS used_hour,
              count(*) FILTER (WHERE outcome <> 'skip' AND created_at > now() - interval '1 day') AS used_day
         FROM routing_events e LEFT JOIN routing_providers p ON p.id = e.provider_id
        WHERE e.user_id = $1 AND e.created_at > now() - $2::interval AND e.provider_id IS NOT NULL
        GROUP BY 1, 2, 3, 4, 5, 6 ORDER BY attempts DESC`, params),
    queryPg(
      `SELECT COALESCE(app, 'unknown') AS app,
              count(*) FILTER (WHERE outcome = 'ok') AS served,
              count(*) FILTER (WHERE outcome = 'exhausted') AS failed,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE outcome = 'ok') AS median_ms,
              array_agg(DISTINCT profile) AS profiles, max(created_at) AS last
         FROM routing_events WHERE user_id = $1 AND created_at > now() - $2::interval
        GROUP BY 1 ORDER BY served DESC`, params),
    queryPg(
      `SELECT profile, count(*) FILTER (WHERE outcome = 'ok') AS served, count(*) FILTER (WHERE outcome = 'exhausted') AS failed,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE outcome = 'ok') AS median_ms
         FROM routing_events WHERE user_id = $1 AND created_at > now() - $2::interval GROUP BY 1`, params),
    queryPg(
      `SELECT date_trunc('hour', e.created_at) AS hour, COALESCE(p.name, e.provider_id, 'none') AS provider,
              count(*) FILTER (WHERE outcome = 'ok') AS ok,
              count(*) FILTER (WHERE outcome NOT IN ('ok','skip')) AS failed
         FROM routing_events e LEFT JOIN routing_providers p ON p.id = e.provider_id
        WHERE e.user_id = $1 AND e.created_at > now() - $2::interval
        GROUP BY 1, 2 ORDER BY 1`, params),
    queryPg(
      `SELECT e.created_at, COALESCE(p.name, e.provider_id) AS provider, e.model, e.outcome, e.status_code, e.detail, e.app, e.profile
         FROM routing_events e LEFT JOIN routing_providers p ON p.id = e.provider_id
        WHERE e.user_id = $1 AND e.created_at > now() - $2::interval AND e.outcome NOT IN ('ok','skip')
        ORDER BY e.created_at DESC LIMIT 30`, params),
  ]);
  return { hours: h, generated_at: new Date().toISOString(), models, providers, apps, profiles, timeline, recent_failures: recentFails };
}

// ---------------------------------------------------------------- provider test
export async function testProvider(env: any, p: ProviderRow, model?: string) {
  const t0 = Date.now();
  const key = await decryptSecret(env, p.api_key_enc).catch(() => null);
  const headers: Record<string, string> = { "User-Agent": "verxl-router/1.0 (+https://verxl.com)" };
  if (key) headers.Authorization = `Bearer ${key}`;
  const base = p.base_url.replace(/\/+$/, "");
  const result: any = { at: new Date().toISOString() };
  try {
    const r = await fetch(base + "/models", { headers, signal: AbortSignal.timeout(15000) });
    result.models_status = r.status;
    if (r.ok) {
      const j: any = await r.json().catch(() => ({}));
      const list = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : [];
      result.models = list.map((m: any) => ({ id: String(m.id), free: Boolean(m.isFree || /:free$|\/free$|-free$/.test(String(m.id))), ctx: m.context_length || null })).slice(0, 500);
    }
  } catch (e: any) {
    result.models_error = String(e?.message || e).slice(0, 120);
  }
  if (model) {
    const t1 = Date.now();
    try {
      const r = await fetch(base + "/chat/completions", {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" }, signal: AbortSignal.timeout(60000),
        body: JSON.stringify({ model, max_tokens: 50, messages: [{ role: "user", content: "Reply with exactly: OK" }] }),
      });
      result.chat_status = r.status;
      result.chat_ms = Date.now() - t1;
      if (!r.ok) result.chat_error = (await r.text().catch(() => "")).slice(0, 160);
    } catch (e: any) {
      result.chat_error = String(e?.message || e).slice(0, 120);
    }
  }
  result.total_ms = Date.now() - t0;
  return result;
}

export async function requireCaller(request: Request): Promise<Caller | Response> {
  const caller = await identify(request);
  if (!caller) {
    return new Response(JSON.stringify({ error: "Sign in or send a verxl API key." }), { status: 401, headers: JSON_HEADERS });
  }
  return caller;
}

export const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
export const lastFour = (key: string) => (key.length > 4 ? key.slice(-4) : "****");
export const _forTests = { healthOf, capReason, outcomeOf, hashSha256 };
