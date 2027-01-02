// Verxl routes: each user builds their own named routes ("my-fast", "agent", anything) out of their own
// providers (verxl's own models, BYOK keys for known gateways, or any OpenAI-compatible endpoint). The route's
// name is the model id their apps call; nothing is predefined. The edge walks the route's chain: skip providers over the user's caps or cooling down after a rate limit, move models
// that are failing or slow to the end, and fall through on errors before the first byte.
// Every attempt is logged to verxl.routing_events, which feeds the Console's per-model, per-provider
// and per-app statistics. BYOK traffic is free: the user pays their own providers. Steps that use
// verxl's own models are billed through the normal /v1/chat/completions path.
//
// Provider keys are encrypted with AES-GCM (Pages secret BYOK_ENC_KEY) and never given to API-key callers.
// Some providers run from the user's own device instead of verxl's edge ("app-only"): ChatGPT for everyone but the
// admin and accounts on personal routing (chatgpt.com blocks cloud servers), and any preset the
// admin switches off server-side. For those, a signed-in Verxl chat session gets the step back (409 client_step)
// with that user's own credentials and runs it from the browser or the Verxl desktop/Android app.

import { SUMMARY_PROMPT, approxJsonChars, fitContext } from "./compact";
import { contextOf, fmtCtx } from "./context";
import { execPg, queryPgDirect, execPgDirect, withPgClient } from "./db";
import { hashSha256, verifySessionToken } from "./auth";
import { thinkFor, withoutThink } from "./think";
import { ChatGPTError, asSSE, complete as chatgptComplete, egressFrom, refreshIfNeeded, type ChatGPTTokens } from "./chatgpt";

export type Profile = string;   // a route's name, chosen by the user
export type RouteSettings = { timeout_s?: number; slow_s?: number; ctx_cap?: number };
const RESERVED = new Set(["qwen3.5-4b-uncensored-64k", "qwen3.5-4b-uncensored-32k", "deepseek-v4.1-flash", "mimo-v2.6-flash", "bonsai-2.5-27b"]);

/** Route names are model ids: lowercase letters, digits, dot, dash, underscore and slash; not a verxl model. */
export function validRouteName(name: string): string | null {
  if (!/^[a-z0-9][a-z0-9._\/-]{0,47}$/.test(name)) return "Use 1–48 lowercase letters, digits, . _ - or /.";
  if (RESERVED.has(name)) return "That name is one of verxl's own models.";
  return null;
}

// Gateways people commonly bring keys for. "verxl" means verxl's own billed models.
export const PRESETS: Record<string, { name: string; base_url: string; key_optional?: boolean; note?: string; signin?: boolean; local_only?: boolean }> = {
  verxl: { name: "Verxl models", base_url: "", note: "verxl's own models, billed from your balance" },
  chatgpt: { name: "ChatGPT (sign in)", base_url: "https://chatgpt.com/backend-api/codex", signin: true,
             note: "Your own ChatGPT plan, used only by your own apps. Sign in with a code; OpenAI's terms and plan limits apply." },
  kilo: { name: "Kilo Gateway", base_url: "https://api.kilo.ai/api/gateway", key_optional: true, note: "free models work without a key" },
  openrouter: { name: "OpenRouter", base_url: "https://openrouter.ai/api/v1" },
  deepseek: { name: "DeepSeek", base_url: "https://api.deepseek.com/v1" },
  openai: { name: "OpenAI", base_url: "https://api.openai.com/v1" },
  groq: { name: "Groq", base_url: "https://api.groq.com/openai/v1" },
  mistral: { name: "Mistral", base_url: "https://api.mistral.ai/v1" },
  together: { name: "Together", base_url: "https://api.together.xyz/v1" },
  gemini: { name: "Google Gemini", base_url: "https://generativelanguage.googleapis.com/v1beta/openai" },
  literouter: { name: "LiteRouter", base_url: "https://api.literouter.com/v1" },
  xai: { name: "xAI (Grok)", base_url: "https://api.x.ai/v1" },
  moonshot: { name: "Moonshot (Kimi)", base_url: "https://api.moonshot.ai/v1" },
  xiaomi_plan: { name: "Xiaomi MiMo token plan", base_url: "https://token-plan-ams.xiaomimimo.com/v1" },
  qwen_plan: { name: "Alibaba Qwen token plan", base_url: "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1" },
  local: { name: "Self-hosted (your device)", base_url: "http://127.0.0.1:8000/v1", key_optional: true, local_only: true,
           note: "Any local OpenAI-compatible server on your own machine (llama.cpp, vLLM, LM Studio, Ollama). Runs only through your own device with self-hosted models enabled — personal use and routes only, never shared on the public market." },
  custom: { name: "Custom (OpenAI-compatible)", base_url: "" },
};

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
export function isLocalBaseUrl(u: string): boolean {
  try {
    const url = new URL(u);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password && LOCAL_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

// Per-route defaults: how long to wait for the first byte before moving on, and when a model counts as slow.
const DEFAULT_TIMEOUT_S = 90;
const DEFAULT_SLOW_S = 40;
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
        ALTER TABLE routing_profiles ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}'::jsonb;
        ALTER TABLE routing_profiles ADD COLUMN IF NOT EXISTS position INTEGER NOT NULL DEFAULT 0;
        CREATE TABLE IF NOT EXISTS code_chats (
          id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          device_id TEXT NOT NULL DEFAULT '',
          device_name TEXT NOT NULL DEFAULT '',
          meta_enc TEXT NOT NULL,      -- title, folder, pi session path: encrypted
          content_enc TEXT NOT NULL,   -- the conversation: encrypted
          size INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (user_id, id)
        );
        CREATE INDEX IF NOT EXISTS code_chats_user_time ON code_chats (user_id, updated_at DESC);
        ALTER TABLE code_chats ADD COLUMN IF NOT EXISTS pinned BOOLEAN NOT NULL DEFAULT false;
        ALTER TABLE code_chats ADD COLUMN IF NOT EXISTS grp_enc TEXT NOT NULL DEFAULT '';
        CREATE TABLE IF NOT EXISTS routing_nodes (
          user_id TEXT PRIMARY KEY,
          value JSONB NOT NULL DEFAULT '{}'::jsonb,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
        CREATE TABLE IF NOT EXISTS routing_admin (
          key TEXT PRIMARY KEY,
          value JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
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
    const rows = await queryPgDirect<{ user_id: string; id: string; name: string; is_active: any }>(
      "SELECT user_id, id, name, is_active FROM verxl.api_keys WHERE key_hash = $1",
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

// ---------------------------------------------------------------- admin
const ADMIN_EMAIL = "me@simonhavlik.com";
const ADMIN_WALLETS = new Set(["0x14f10a865e277c0b1949e18dd9856602db11742b", "0x9b64203878f24eb0cdf55c8c6fa7d08ba0cf77e5"]);
const userIdentityCache = new Map<string, { at: number; email: string | null; wallet_address: string | null }>();
async function cachedUserIdentity(userId: string, client?: any): Promise<{ email: string | null; wallet_address: string | null } | null> {
  const c = userIdentityCache.get(userId);
  if (c && Date.now() - c.at < 60_000) return c;
  const rows = client
    ? (await client.query("SELECT email, wallet_address FROM verxl.users WHERE id = $1", [userId])).rows
    : await queryPgDirect<{ email: string | null; wallet_address: string | null }>("SELECT email, wallet_address FROM verxl.users WHERE id = $1", [userId]);
  const u = rows[0] || { email: null, wallet_address: null };
  if (userIdentityCache.size > 256) userIdentityCache.clear();
  userIdentityCache.set(userId, { at: Date.now(), email: u.email, wallet_address: u.wallet_address });
  return u;
}
export async function isAdmin(userId: string): Promise<boolean> {
  const u = await cachedUserIdentity(userId);
  return Boolean(u && (u.email?.toLowerCase() === ADMIN_EMAIL || (u.wallet_address && ADMIN_WALLETS.has(u.wallet_address.toLowerCase()))));
}

// personal_*: who routes through the personal relay (EGRESS_URL) with Cloudflare only as the backup.
// Everyone else goes straight out from Cloudflare's edge ("general").
export type AdminSettings = { disabled_presets: string[]; personal_admin: boolean; personal_emails: string[] };
let adminCache: { at: number; v: AdminSettings } | null = null;
export async function adminSettings(client?: any): Promise<AdminSettings> {
  if (adminCache && Date.now() - adminCache.at < 30_000) return adminCache.v;
  const rows = client
    ? (await client.query("SELECT value FROM verxl.routing_admin WHERE key = 'settings'")).rows
    : await queryPgDirect<{ value: any }>("SELECT value FROM verxl.routing_admin WHERE key = 'settings'");
  const raw = rows[0]?.value || {};
  const v: AdminSettings = {
    disabled_presets: Array.isArray(raw.disabled_presets) ? raw.disabled_presets.filter((x: any) => PRESETS[x]) : [],
    personal_admin: raw.personal_admin !== false,   // the admin uses the relay unless switched off
    personal_emails: Array.isArray(raw.personal_emails) ? raw.personal_emails.map((e: any) => String(e).toLowerCase()) : [],
  };
  adminCache = { at: Date.now(), v };
  return v;
}
export async function saveAdminSettings(v: AdminSettings): Promise<void> {
  await execPgDirect(`INSERT INTO verxl.routing_admin (key, value, updated_at) VALUES ('settings', $1::jsonb, now())
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [JSON.stringify(v)]);
  adminCache = { at: Date.now(), v };
}
/** How this user's provider calls leave: through the relay ("personal", Cloudflare as backup) or from Cloudflare. */
export async function routingPath(userId: string, client?: any): Promise<{ admin: boolean; personal: boolean }> {
  const u = await cachedUserIdentity(userId, client);
  const a = await adminSettings(client);
  const admin = Boolean(u && (u.email?.toLowerCase() === ADMIN_EMAIL || (u.wallet_address && ADMIN_WALLETS.has(u.wallet_address.toLowerCase()))));
  const personal = admin ? a.personal_admin : Boolean(u?.email && a.personal_emails.includes(u.email.toLowerCase()));
  return { admin, personal };
}

/** Presets that must run from the user's own device. None for the admin or anyone on personal routing: their calls
 *  leave from the relay, where ChatGPT works and the admin's server-side switches don't apply. */
export async function appOnlyPresets(userId: string, client?: any): Promise<{ admin: boolean; personal: boolean; set: Set<string> }> {
  const path = await routingPath(userId, client);
  if (path.admin || path.personal) return { ...path, set: new Set() };
  return { ...path, set: new Set(["chatgpt", ...(await adminSettings(client)).disabled_presets]) };
}

const EGRESS_HOSTS = new Set(["chatgpt.com", "api.kilo.ai", "openrouter.ai", "api.deepseek.com", "api.openai.com", "api.groq.com",
  "api.mistral.ai", "api.together.xyz", "generativelanguage.googleapis.com", "api.literouter.com", "api.x.ai", "api.moonshot.ai",
  "token-plan-ams.xiaomimimo.com", "token-plan.ap-southeast-1.maas.aliyuncs.com"]);

// ---------------------------------------------------------------- device nodes
// The person's own Verxl apps (desktop, or the headless node) can carry their provider calls, so the calls leave
// from the person's own connection: ChatGPT plans work, and rate limits are their own IP's, not Cloudflare's.
// The relay picks the device: "sticky" keeps the one that worked last and switches only when it is offline,
// rate-limited or blocked; "order" follows the person's list. On by default.
export type NodeSettings = { own_hardware: boolean; mode: "sticky" | "order"; order: string[]; cloud_fallback: boolean };
export const NODE_DEFAULTS: NodeSettings = { own_hardware: true, mode: "sticky", order: [], cloud_fallback: true };
export function cleanNodeSettings(raw: any): NodeSettings {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    own_hardware: r.own_hardware !== false,
    mode: r.mode === "order" ? "order" : "sticky",
    order: Array.isArray(r.order) ? r.order.map((x: any) => String(x).slice(0, 32)).filter(Boolean).slice(0, 20) : [],
    cloud_fallback: r.cloud_fallback !== false,
  };
}
const nodeSettingsCache = new Map<string, { at: number; v: NodeSettings }>();
export async function nodeSettings(userId: string, client?: any): Promise<NodeSettings> {
  const c = nodeSettingsCache.get(userId);
  if (c && Date.now() - c.at < 30_000) return c.v;
  const rows = client
    ? (await client.query("SELECT value FROM verxl.routing_nodes WHERE user_id = $1", [userId]).catch(() => ({ rows: [] }))).rows
    : await queryPgDirect<{ value: any }>("SELECT value FROM verxl.routing_nodes WHERE user_id = $1", [userId]).catch(() => []);
  const v = cleanNodeSettings(rows[0]?.value);
  if (nodeSettingsCache.size > 256) nodeSettingsCache.clear();
  nodeSettingsCache.set(userId, { at: Date.now(), v });
  return v;
}
export async function saveNodeSettings(userId: string, v: NodeSettings): Promise<void> {
  await execPgDirect(`INSERT INTO verxl.routing_nodes (user_id, value, updated_at) VALUES ($1, $2::jsonb, now())
                ON CONFLICT (user_id) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [userId, JSON.stringify(v)]);
  nodeSettingsCache.set(userId, { at: Date.now(), v });
}
/** The relay's HTTP base (RELAY_URL is its wss:// address), or null when device nodes aren't set up. */
export const relayHttp = (env: any): string | null =>
  env?.RELAY_URL && env?.RELAY_KEY ? String(env.RELAY_URL).replace(/^ws/, "http").replace(/\/+$/, "") : null;
export async function relayDevices(env: any, userId: string, forget?: string): Promise<any> {
  const base = relayHttp(env);
  if (!base) return { sticky: null, devices: [], unavailable: true };
  const u = `${base}/devices?uid=${encodeURIComponent(userId)}${forget ? `&id=${encodeURIComponent(forget)}` : ""}`;
  const r = await fetch(u, { method: forget ? "DELETE" : "GET", headers: { "X-Relay-Key": env.RELAY_KEY }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`relay ${r.status}`);
  return r.json();
}
/** How a step's calls leave. */
export type Out = { userId: string; personal: boolean; nodes: NodeSettings };
type Init = RequestInit & { headers: Record<string, string> };
/** Ask the relay to run the call on one of the person's devices. */
async function onDevice(env: any, out: Out, url: string, init: Init): Promise<{ res: Response; via: string } | { none: string }> {
  const base = relayHttp(env);
  if (!base || !out.nodes.own_hardware) return { none: "off" };
  let r: Response;
  try {
    r = await fetch(base + "/egress", {
      method: "POST", signal: init.signal ?? undefined,
      headers: { "Content-Type": "application/json", "X-Relay-Key": env.RELAY_KEY },
      body: JSON.stringify({ uid: out.userId, url, method: init.method || "POST", headers: init.headers, body: typeof init.body === "string" ? init.body : "", mode: out.nodes.mode, order: out.nodes.order }),
    });
  } catch (e: any) {
    if (e?.name === "AbortError") throw e;
    return { none: "relay unreachable" };
  }
  if (r.headers.get("X-Verxl-Egress") === "device") {
    const name = decodeURIComponent(r.headers.get("X-Verxl-Device-Name") || "a device");
    const tried = decodeURIComponent(r.headers.get("X-Verxl-Tried") || "");
    return { res: r, via: `device ${name}${tried ? ` (after ${tried})` : ""}` };
  }
  const j: any = await r.json().catch(() => ({}));
  return { none: (Array.isArray(j.tried) && j.tried.length ? j.tried.join("; ") : j.error) || `relay ${r.status}` };
}
export class NoDevice extends Error {}
/** A fetch that only goes through the person's devices (for ChatGPT); throws NoDevice when none can. */
export const deviceFetcher = (env: any, out: Out, onVia: (v: string) => void) => async (url: string, init: Init): Promise<Response> => {
  const d = await onDevice(env, out, url, init);
  if ("res" in d) { onVia(d.via); return d.res; }
  throw new NoDevice(d.none);
};
export const devicesOn = (env: any, out: Out) => Boolean(out.nodes.own_hardware && relayHttp(env));

/** POST to a provider. Own devices first when switched on; then on personal routing it goes through the relay first; if the relay can't be reached (its answer
 *  lacks the relay's X-Verxl-Egress mark) the same request goes out from Cloudflare. */
export async function providerFetch(env: any, url: string, init: Init, outOrPersonal: Out | boolean, deviceOnly = false): Promise<{ res: Response; via: string; noDevice?: string }> {
  const out: Out | null = typeof outOrPersonal === "object" ? outOrPersonal : null;
  const personal = out ? out.personal : Boolean(outOrPersonal);
  let fellBack = "";
  if (out && devicesOn(env, out)) {
    const d = await onDevice(env, out, url, init);
    if ("res" in d) return d;
    if (deviceOnly || !out.nodes.cloud_fallback) {
      return { res: new Response(JSON.stringify({ error: { message: `None of your devices could make the call: ${d.none}` } }), { status: 503, headers: { "Content-Type": "application/json" } }), via: "no device", noDevice: d.none };
    }
    fellBack = ` (no device: ${d.none.slice(0, 80)})`;
  } else if (deviceOnly) {
    return { res: new Response(JSON.stringify({ error: { message: "Turn on 'Run on my own devices' and enable self-hosted models on your device to use local providers." } }), { status: 503, headers: { "Content-Type": "application/json" } }), via: "no device", noDevice: "own devices switched off" };
  }
  const r = await providerFetchCloud(env, url, init, personal);
  return { ...r, via: r.via + fellBack };
}
async function providerFetchCloud(env: any, url: string, init: Init, personal: boolean): Promise<{ res: Response; via: string }> {
  let host = "";
  try { host = new URL(url).hostname; } catch { /* custom URL problem: let fetch report it */ }
  const eg = egressFrom(env);
  if (personal && eg && EGRESS_HOSTS.has(host)) {
    try {
      const res = await fetch(eg.url.replace(/\/chatgpt$/, "/forward"), {
        ...init, headers: { ...init.headers, "X-Egress-Key": eg.key, "X-Egress-Target": url },
      });
      if (res.headers.get("X-Verxl-Egress")) return { res, via: "relay" };
      await res.body?.cancel().catch(() => {});
    } catch (e: any) {
      if (e?.name === "AbortError") throw e;
    }
    return { res: await fetch(url, init), via: "cloudflare (relay unreachable)" };
  }
  return { res: await fetch(url, init), via: "cloudflare" };
}

// ---------------------------------------------------------------- profiles and providers
export async function listProviders(userId: string): Promise<ProviderRow[]> {
  return queryPgDirect<ProviderRow>("SELECT * FROM verxl.routing_providers WHERE user_id = $1 ORDER BY created_at", [userId]);
}

/** The caller's route with this name (a key-specific copy wins over the account's), or null if none. */
export async function findRoute(userId: string, keyId: string | null, name: string): Promise<{ steps: Step[]; settings: RouteSettings } | null> {
  const rows = await queryPgDirect<{ api_key_id: string; steps: Step[]; settings: RouteSettings }>(
    "SELECT api_key_id, steps, settings FROM verxl.routing_profiles WHERE user_id = $1 AND profile = $2 AND api_key_id IN ('', $3)",
    [userId, name, keyId || ""],
  );
  const own = rows.find((r) => r.api_key_id && r.api_key_id === keyId);
  const acct = rows.find((r) => r.api_key_id === "");
  const r = own || acct;
  return r ? { steps: r.steps || [], settings: r.settings || {} } : null;
}

// ---------------------------------------------------------------- health and caps from recent events
type Recent = { provider_id: string; model: string; outcome: string; latency_ms: number | null; age_s: number };
type CapRow = { provider_id: string; used_min: number; used_hour: number; used_day: number; last_429_age_s: number | null };

function capReasonFromAgg(cap: CapRow | undefined, p: ProviderRow): string | null {
  if (!cap) return null;
  if (cap.last_429_age_s != null && cap.last_429_age_s < COOLDOWN_AFTER_429_S) return "cooling down after a rate limit";
  if (p.per_min && cap.used_min >= p.per_min) return "minute cap";
  if (p.per_hour && cap.used_hour >= p.per_hour) return "hour cap";
  if (p.per_day && cap.used_day >= p.per_day) return "day cap";
  return null;
}

function healthOf(recent: Recent[], providerId: string, model: string, slowS: number): "" | "slow" | "degraded" {
  // "busy" and "too_long" are not faults of the model, so they never count against health
  const mine = recent.filter((e) => e.provider_id === providerId && e.model === model && e.age_s < 1800 && e.outcome !== "busy" && e.outcome !== "too_long").slice(0, 12);
  const fails = mine.filter((e) => e.outcome !== "ok").length;
  if (mine.length >= 3 && fails / mine.length >= 0.6) return "degraded";
  const oks = mine.filter((e) => e.outcome === "ok").slice(0, 5).map((e) => (e.latency_ms || 0) / 1000).sort((a, b) => a - b);
  if (oks.length >= 3 && oks[Math.floor(oks.length / 2)] > slowS) return "slow";
  return "";
}

function capReason(recent: Recent[], p: ProviderRow): string | null {
  const mine = recent.filter((e) => e.provider_id === p.id);
  const last429 = mine.find((e) => e.outcome === "rate_limited");
  const counted = mine.filter((e) => e.outcome !== "busy" && e.outcome !== "too_long");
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
  await execPgDirect(
    `INSERT INTO verxl.routing_events (user_id, api_key_id, app, profile, provider_id, model, outcome, status_code, latency_ms, detail)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [e.userId, e.keyId, e.app, e.profile, e.providerId, e.model, e.outcome, e.status ?? null, e.latencyMs ?? null, e.detail ? e.detail.slice(0, 200) : null],
  );
  if (Math.random() < 0.01) {
    await execPgDirect(`DELETE FROM verxl.routing_events WHERE user_id = $1 AND created_at < now() - interval '${EVENT_RETENTION_DAYS} days'`, [e.userId]);
  }
}

function outcomeOf(status: number, detail = ""): string {
  if (status === 503 && /"(type|code)":\s*"busy"/.test(detail)) return "busy";
  if ((status === 400 || status === 413) && /context.{0,30}(length|window|limit|size|exceed)|maximum context|too long|n_ctx|token.{0,20}(limit|exceed)|input.{0,20}too large/i.test(detail)) return "too_long";
  if (status === 429) return "rate_limited";
  if (status === 401 || status === 402 || status === 403) return "refused";
  if (status === 404) return "gone";
  if (status >= 500) return "server_error";
  return "client_error";
}

// ---------------------------------------------------------------- streams
/** Read an OpenAI-style SSE stream until the first real output (text, reasoning or a tool call). Returns a stream
 *  that replays what was read and continues, or why there was no output (an error event, or an empty end). */
async function peekStream(body: ReadableStream<Uint8Array>): Promise<{ ok: true; stream: ReadableStream<Uint8Array>; first: string } | { ok: false; detail: string }> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  const seen: Uint8Array[] = [];
  let buf = "";
  const stop = (detail: string) => { reader.cancel().catch(() => {}); return { ok: false as const, detail: detail.slice(0, 160) }; };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return { ok: false, detail: `stream ended with no output${buf.trim() ? ": " + buf.trim().slice(0, 120) : ""}` };
    seen.push(value);
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return stop("stream ended with no output");
      let j: any;
      try { j = JSON.parse(data); } catch { continue; }
      if (j?.error) return stop("error in stream: " + JSON.stringify(j.error));
      const ch = j?.choices?.[0] || {};
      const d = ch.delta || {};
      const first = d.content ? "text" : d.reasoning || d.reasoning_content ? "reasoning" : d.tool_calls?.length ? "tool call" : "";
      if (first) {
        let replayed = false;
        const stream = new ReadableStream<Uint8Array>({
          async pull(c) {
            if (!replayed) { replayed = true; for (const v of seen) c.enqueue(v); return; }
            const r = await reader.read();
            if (r.done) c.close(); else c.enqueue(r.value);
          },
          cancel(reason) { return reader.cancel(reason); },
        });
        return { ok: true, stream, first };
      }
      if (ch.finish_reason) return stop(`stream finished (${ch.finish_reason}) with no output`);
    }
  }
}

// ---------------------------------------------------------------- app-only steps
/** What the user's own device needs to run one step: the endpoint and that user's own credentials. */
async function clientStep(env: any, p: ProviderRow, model: string) {
  if (p.preset === "chatgpt") {
    let tokens = JSON.parse((await decryptSecret(env, p.api_key_enc)) || "{}") as ChatGPTTokens;
    const fresh = await refreshIfNeeded(tokens);
    if (fresh) {
      tokens = fresh;
      await execPg("UPDATE routing_providers SET api_key_enc = $1, updated_at = now() WHERE id = $2", [await encryptSecret(env, JSON.stringify(fresh)), p.id]);
    }
    // access token only (short-lived); the refresh token never leaves verxl
    return { kind: "chatgpt", preset: "chatgpt", model, url: "https://chatgpt.com/backend-api/codex/responses", access_token: tokens.access_token, account_id: tokens.account_id || null };
  }
  const key = await decryptSecret(env, p.api_key_enc);
  return { kind: "openai", preset: p.preset, model, url: p.base_url.replace(/\/+$/, "") + "/chat/completions", api_key: key || null };
}

// ---------------------------------------------------------------- the router
const JSON_HEADERS = { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" };

type PreloadedRouteData = {
  providers: ProviderRow[];
  appOnly: { admin: boolean; personal: boolean; set: Set<string> };
  nodes: NodeSettings;
  recent: Recent[];
  capsByProvider: Map<string, CapRow>;
};

async function loadRouteDataOnClient(
  client: any,
  userId: string,
  steps: Step[],
  singleDirect: boolean,
  prefetchedProviders?: ProviderRow[],
): Promise<PreloadedRouteData> {
  const providers = prefetchedProviders
    ? prefetchedProviders
    : ((await client.query("SELECT * FROM verxl.routing_providers WHERE user_id = $1 ORDER BY created_at", [userId])).rows as ProviderRow[]);
  const appOnly = await appOnlyPresets(userId, client);
  const nodes = await nodeSettings(userId, client);
  const singleHasCaps = Boolean(singleDirect && providers[0] && (providers[0].per_min || providers[0].per_hour || providers[0].per_day));
  const needCaps = !singleDirect || singleHasCaps;
  const needHealth = steps.length > 1;
  const anyStepHasCaps = needCaps && providers.some((p) => p.per_min || p.per_hour || p.per_day);
  const capsByProvider = new Map<string, CapRow>();
  if (anyStepHasCaps || needHealth) {
    const capRows = (await client.query(
      `SELECT provider_id,
              count(*) FILTER (WHERE outcome NOT IN ('busy','too_long') AND created_at > now() - interval '1 minute')::int AS used_min,
              count(*) FILTER (WHERE outcome NOT IN ('busy','too_long') AND created_at > now() - interval '1 hour')::int AS used_hour,
              count(*) FILTER (WHERE outcome NOT IN ('busy','too_long'))::int AS used_day,
              MIN(EXTRACT(EPOCH FROM now() - created_at)::int) FILTER (WHERE outcome = 'rate_limited') AS last_429_age_s
         FROM verxl.routing_events
        WHERE user_id = $1 AND created_at > now() - interval '1 day'
          AND provider_id IS NOT NULL AND outcome NOT IN ('skip','handoff','retry','compacted','too_long')
        GROUP BY provider_id`,
      [userId],
    )).rows as CapRow[];
    for (const c of capRows) capsByProvider.set(c.provider_id, c);
  }
  const recent = needHealth
    ? ((await client.query(
        `SELECT provider_id, model, outcome, latency_ms, age_s FROM (
           SELECT provider_id, model, outcome, latency_ms,
                  EXTRACT(EPOCH FROM now() - created_at)::int AS age_s,
                  row_number() OVER (PARTITION BY provider_id, model ORDER BY created_at DESC) AS rn
             FROM verxl.routing_events
            WHERE user_id = $1 AND created_at > now() - interval '30 minutes'
              AND provider_id IS NOT NULL AND outcome NOT IN ('skip','handoff','retry','compacted','busy','too_long')
         ) t WHERE rn <= 12`,
        [userId],
      )).rows as Recent[])
    : [];
  return { providers, appOnly, nodes, recent, capsByProvider };
}

/** If the model id is one of the caller's routes or a direct personal provider model ("byok/<provider_id>/<model>"),
 *  run it; otherwise return null so the normal model path continues. */
export async function tryUserRoute(context: any, body: any, name: string): Promise<Response | null> {
  if (name.startsWith("byok/")) {
    const rest = name.slice(5);
    const slash = rest.indexOf("/");
    if (slash <= 0 || slash >= rest.length - 1) return null;
    const provider_id = rest.slice(0, slash);
    const model = rest.slice(slash + 1);
    const caller = await identify(context.request).catch(() => null);
    if (!caller) return null;
    await ensureSchema();
    const steps: Step[] = [{ provider_id, model }];
    const preloaded = await withPgClient(async (client) => {
      const rows = (await client.query(
        "SELECT * FROM verxl.routing_providers WHERE id = $1 AND user_id = $2 AND NOT disabled",
        [provider_id, caller.userId],
      )).rows as ProviderRow[];
      if (!rows.length) return null;
      return loadRouteDataOnClient(client, caller.userId, steps, true, rows);
    }, { setSearchPath: false });
    if (!preloaded) return null;
    return routeProfile(context, body, name, caller, { steps, settings: {} }, preloaded);
  }
  if (validRouteName(name)) return null;
  const caller = await identify(context.request).catch(() => null);
  if (!caller) return null;
  await ensureSchema();
  const found = await withPgClient(async (client) => {
    const rows = (await client.query(
      "SELECT api_key_id, steps, settings FROM verxl.routing_profiles WHERE user_id = $1 AND profile = $2 AND api_key_id IN ('', $3)",
      [caller.userId, name, caller.keyId || ""],
    )).rows as { api_key_id: string; steps: Step[]; settings: RouteSettings }[];
    const own = rows.find((r) => r.api_key_id && r.api_key_id === caller.keyId);
    const acct = rows.find((r) => r.api_key_id === "");
    const r = own || acct;
    if (!r) return null;
    const route = { steps: r.steps || [], settings: r.settings || {} };
    if (!route.steps.length) return { route, preloaded: undefined };
    const preloaded = await loadRouteDataOnClient(client, caller.userId, route.steps, false);
    return { route, preloaded };
  }, { setSearchPath: false });
  if (!found) return null;
  return routeProfile(context, body, name, caller, found.route, found.preloaded);
}

const hasThinkFields = (b: any): boolean =>
  Boolean(b && (b.reasoning_effort !== undefined || b.reasoning !== undefined || b.think !== undefined || b.enable_thinking !== undefined || b.chat_template_kwargs !== undefined));

export async function routeProfile(
  context: any,
  body: any,
  profile: Profile,
  caller: Caller,
  route: { steps: Step[]; settings: RouteSettings },
  preloaded?: PreloadedRouteData,
): Promise<Response> {
  const { request, env } = context;
  const app = appOf(request, caller);
  const steps = route.steps;
  if (!steps.length) {
    return new Response(JSON.stringify({ error: { message: `Route ${profile} has no steps yet. Add providers to it at https://verxl.com/console (Routes).`, type: "route_empty" } }), { status: 400, headers: JSON_HEADERS });
  }
  const timeoutMs = Math.max(5, Math.min(1800, Number(route.settings.timeout_s) || DEFAULT_TIMEOUT_S)) * 1000;
  const slowS = Math.max(1, Number(route.settings.slow_s) || DEFAULT_SLOW_S);
  const singleDirect = steps.length === 1 && profile.startsWith("byok/");
  const loaded = preloaded || await withPgClient(
    (client) => loadRouteDataOnClient(client, caller.userId, steps, singleDirect),
    { setSearchPath: false },
  );
  const { providers, appOnly, nodes, recent, capsByProvider } = loaded;

  const out: Out = { userId: caller.userId, personal: appOnly.personal, nodes };
  const viaDevices = devicesOn(env, out);
  // A signed-in Verxl chat (session token, never an API key) can run app-only steps itself.
  const client = caller.keyId ? "" : (request.headers.get("X-Verxl-Client") || "").toLowerCase();
  const handled = new Set((request.headers.get("X-Verxl-Skip") || "").split(",").map((x: string) => x.trim()).filter(Boolean));
  const byId = new Map(providers.map((p) => [p.id, p]));
  const rank = { "": 0, slow: 1, degraded: 2 } as const;
  const ordered = steps.length > 1
    ? steps
        .map((s, i) => ({ s, i, h: healthOf(recent, s.provider_id, s.model, slowS) }))
        .sort((a, b) => rank[a.h] - rank[b.h] || a.i - b.i)
    : steps.map((s, i) => ({ s, i, h: "" as const }));

  const stream = Boolean(body.stream);
  const pendingEvents: Parameters<typeof logEvent>[0][] = [];
  const log = (x: Parameters<typeof logEvent>[0]) => { pendingEvents.push(x); };
  const flush = () => {
    if (!pendingEvents.length) return;
    const batch = pendingEvents.splice(0, pendingEvents.length);
    context.waitUntil(
      withPgClient(async (client) => {
        for (const e of batch) {
          await client.query(
            `INSERT INTO verxl.routing_events (user_id, api_key_id, app, profile, provider_id, model, outcome, status_code, latency_ms, detail)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
            [e.userId, e.keyId, e.app, e.profile, e.providerId, e.model, e.outcome, e.status ?? null, e.latencyMs ?? null, e.detail ? e.detail.slice(0, 200) : null],
          );
        }
        if (Math.random() < 0.01) {
          await client.query(`DELETE FROM verxl.routing_events WHERE user_id = $1 AND created_at < now() - interval '${EVENT_RETENTION_DAYS} days'`, [caller.userId]);
        }
      }, { setSearchPath: false }).catch(() => {}),
    );
  };
  const tried: string[] = [];

  // Rough prompt token count (~3.5 chars/token conservative so we skip a too-small model before wasting a 400).
  // Zero-allocation walk instead of JSON.stringify on 150KB+ prompts; skipped entirely for single-step routes.
  const estPromptTokens = steps.length > 1
    ? Math.ceil((approxJsonChars(body?.messages) + (body?.tools ? approxJsonChars(body.tools) : 0)) / 3.5)
    : 0;
  const reportedCtxFor = (p: ProviderRow | undefined, modelId: string): number | null => {
    const list = p?.last_test?.models;
    if (!Array.isArray(list)) return null;
    const hit = list.find((m: any) => String(m?.id || "") === modelId && Number(m?.ctx) > 0);
    return hit ? Number(hit.ctx) : null;
  };
  const stepCtxOf = (p: ProviderRow | undefined, modelId: string) => contextOf(modelId, reportedCtxFor(p, modelId));
  const resolveStepModel = (p: ProviderRow, s: Step) => {
    const cachedFirst = Array.isArray(p.last_test?.cached_models) && p.last_test.cached_models.length ? String(p.last_test.cached_models[0]) : "";
    return s.model || cachedFirst || (p.preset === "local" || isLocalBaseUrl(p.base_url) || p.preset === "custom" ? "default" : "");
  };

  const runRoute = async (): Promise<Response> => {
  for (const [idx, { s }] of ordered.entries()) {
    const p = byId.get(s.provider_id);
    if (!p || p.disabled) continue;
    const stepModel = resolveStepModel(p, s);
    const label = `${p.name}:${stepModel || "default"}`;
    if (handled.has(`${p.id}:${stepModel}`)) continue;   // the app already tried this step itself

    // Context-aware fallthrough: if the prompt won't fit this step's context window (leaving room for output)
    // and a later active step in the route has a larger window, skip straight to the larger model with zero compaction loss.
    const stepCtx = stepCtxOf(p, stepModel);
    const reserveOut = Math.min(Number(body?.max_tokens || body?.max_completion_tokens) || 4096, Math.floor(stepCtx * 0.3));
    const stepBudget = Math.floor(stepCtx * 0.9) - reserveOut;
    const hasLargerLaterStep = ordered.slice(idx + 1).some(({ s: ns }) => {
      const np = byId.get(ns.provider_id);
      if (!np || np.disabled) return false;
      const nm = resolveStepModel(np, ns);
      if (handled.has(`${np.id}:${nm}`)) return false;
      return stepCtxOf(np, nm) > stepCtx;
    });
    if (estPromptTokens > stepBudget && hasLargerLaterStep) {
      const why = `prompt ~${fmtCtx(estPromptTokens)} exceeds ${fmtCtx(stepCtx)} context; using larger step`;
      log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: stepModel, outcome: "skip", detail: why });
      tried.push(`${label} (${why})`);
      continue;
    }
    // App-only steps (ChatGPT for most people) used to need the Verxl app itself as the caller. With device nodes on,
    // they first go through one of the person's devices; only when none can, the old app-only handling applies.
    const appOnlyStep = appOnly.set.has(p.preset);
    const appOnlyFallback = async (): Promise<Response | null> => {
      const canRun = client === "native" || (client === "browser" && p.preset !== "chatgpt");
      if (!canRun) {
        const why = p.preset === "chatgpt" ? (viaDevices ? "no device of yours online, and not called from the Verxl app" : "runs from the Verxl app") : "runs from Verxl chat or the app";
        log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: stepModel, outcome: "skip", detail: why });
        tried.push(`${label} (${why})`);
        return null;
      }
      try {
        const step = await clientStep(env, p, stepModel);
        log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: stepModel, outcome: "handoff", detail: client });
        flush();
        return new Response(JSON.stringify({
          error: { type: "client_step", message: `${label} runs on your device.` }, client_step: { ...step, id: `${p.id}:${stepModel}`, label, route: profile },
        }), { status: 409, headers: { ...JSON_HEADERS, "Cache-Control": "no-store" } });
      } catch (err: any) {
        log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: stepModel, outcome: "error", detail: String(err?.message || err).slice(0, 160) });
        tried.push(`${label} (sign-in expired)`);
        return null;
      }
    };
    if (appOnlyStep && !viaDevices) {
      const r = await appOnlyFallback();
      if (r) return r;
      continue;
    }
    const skip = capReasonFromAgg(capsByProvider.get(p.id), p);
    if (skip) {
      log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: stepModel, outcome: "skip", detail: skip });
      tried.push(`${label} (${skip})`);
      continue;
    }
    const t0 = Date.now();
    const ctrl = new AbortController();
    // the last step has nothing to fall back to, so it may take as long as it needs;
    // Bonsai & Gemini thinking models can take >2 min on large prompts (keepalive prevents CF 524).
    const stepTimeoutMs = /bonsai/i.test(stepModel) ? Math.max(timeoutMs, 600_000)
      : /gemini-(4|3\.1-pro)/i.test(stepModel) ? Math.max(timeoutMs, 300_000)
      : timeoutMs;
    const timer = idx < ordered.length - 1 ? setTimeout(() => ctrl.abort(), stepTimeoutMs) : undefined;
    if (p.preset === "chatgpt") {
      try {
        let tokens = JSON.parse((await decryptSecret(env, p.api_key_enc)) || "{}") as ChatGPTTokens;
        const fresh = await refreshIfNeeded(tokens);
        if (fresh) {
          tokens = fresh;
          await execPg("UPDATE routing_providers SET api_key_enc = $1, updated_at = now() WHERE id = $2", [await encryptSecret(env, JSON.stringify(fresh)), p.id]);
        }
        // only accounts on personal routing (the admin and people the admin adds) use the relay
        const req = thinkFor(body, "chatgpt", stepModel).body;
        let gptVia = "";
        let chat: any;
        try {
          chat = viaDevices
            ? await chatgptComplete(tokens, req, stepModel, ctrl.signal, null, deviceFetcher(env, out, (v) => { gptVia = v; }))
            // only accounts on personal routing (the admin and people the admin adds) use the personal relay
            : await chatgptComplete(tokens, req, stepModel, ctrl.signal, appOnly.personal ? egressFrom(env) : null);
        } catch (e) {
          if (!(e instanceof NoDevice)) throw e;
          if (appOnlyStep) { clearTimeout(timer); const r = await appOnlyFallback(); if (r) return r; continue; }
          gptVia = `personal relay (no device: ${String(e.message).slice(0, 60)})`;
          chat = await chatgptComplete(tokens, req, stepModel, ctrl.signal, appOnly.personal ? egressFrom(env) : null);
        }
        clearTimeout(timer);
        const total = Date.now() - t0;
        log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: stepModel, outcome: "ok", status: 200, latencyMs: total, detail: [stream ? "stream" : "", gptVia ? `via ${gptVia}` : ""].filter(Boolean).join(" · ") || null });
        flush();
        return new Response(stream ? asSSE(chat) : JSON.stringify(chat), {
          status: 200,
          headers: {
            "Content-Type": stream ? "text/event-stream" : "application/json", "Access-Control-Allow-Origin": "*",
            "Access-Control-Expose-Headers": "X-Verxl-Served-By, X-Verxl-Route", "X-Verxl-Served-By": label, "X-Verxl-Route": profile, "Cache-Control": "no-cache",
          },
        });
      } catch (err: any) {
        clearTimeout(timer);
        const status = err instanceof ChatGPTError ? err.status : 0;
        const outcome = status ? outcomeOf(status, String(err?.message || "")) : err?.name === "AbortError" ? "timeout" : "error";
        log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: stepModel, outcome, status: status || null, latencyMs: Date.now() - t0, detail: String(err?.message || err).slice(0, 160) });
        tried.push(`${label} (${outcome})`);
        continue;
      }
    }
    let via = "";
    try {
      let upstream: Response;
      if (p.preset === "verxl") {
        // verxl's own model: go through the normal billed path with the caller's credentials
        upstream = await fetch(new URL("/v1/chat/completions", request.url).toString(), {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${caller.bearer}`, "X-Title": app,
                     ...(s.skip_if_busy ? { "X-If-Busy": "skip" } : {}) },
          body: JSON.stringify({ ...thinkFor(body, "verxl", stepModel).body, model: stepModel }),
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
        const url = p.base_url.replace(/\/+$/, "") + "/chat/completions";
        const localStep = p.preset === "local" || isLocalBaseUrl(p.base_url);
        const mustUseDevice = appOnlyStep || localStep;
        // a smaller model than the conversation needs: compact on the way, only when it doesn't fit
        const fit = await fitContext(body, stepModel, async (text, maxTokens) => {
          const r = await providerFetch(env, url, { method: "POST", headers, signal: AbortSignal.timeout(180000), body: JSON.stringify({
            model: stepModel, stream: false, max_tokens: maxTokens,
            messages: [{ role: "system", content: SUMMARY_PROMPT }, { role: "user", content: text }] }) }, out, mustUseDevice);
          const j: any = await r.res.json().catch(() => ({}));
          const summary = j?.choices?.[0]?.message?.content;
          if (!r.res.ok || typeof summary !== "string" || !summary.trim()) throw new Error(`compaction failed (${r.res.status})`);
          return summary;
        }).catch((e) => ({ body, compacted: false, error: String(e?.message || e) }));
        if (fit.compacted) log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: stepModel, outcome: "compacted", detail: "conversation compacted to fit this model" });
        const STREAM_USAGE_PRESETS = new Set(["openai", "gemini", "openrouter", "deepseek", "groq", "xai", "moonshot"]);
        const rawStepBody = thinkFor(fit.body, p.preset, stepModel).body;
        const withUsageBody = stream && STREAM_USAGE_PRESETS.has(p.preset) && rawStepBody.stream_options === undefined
          ? { ...rawStepBody, stream_options: { include_usage: true } }
          : rawStepBody;
        const stepBody = url.includes("generativelanguage.googleapis.com") && Array.isArray(withUsageBody.messages)
          ? {
              ...withUsageBody,
              messages: withUsageBody.messages.map((m: any) => {
                if (!m || m.role !== "assistant" || !Array.isArray(m.tool_calls) || !m.tool_calls.length) return m;
                return {
                  ...m,
                  tool_calls: m.tool_calls.map((tc: any) =>
                    tc && typeof tc === "object" && !tc.extra_content?.google?.thought_signature
                      ? { ...tc, extra_content: { ...(tc.extra_content || {}), google: { ...(tc.extra_content?.google || {}), thought_signature: "skip_thought_signature_validator" } } }
                      : tc
                  ),
                };
              }),
            }
          : withUsageBody;
        let sent = await providerFetch(env, url, { method: "POST", headers, body: JSON.stringify({ ...stepBody, model: stepModel }), signal: ctrl.signal }, out, mustUseDevice);
        if (sent.noDevice && appOnlyStep && !localStep) { clearTimeout(timer); const r = await appOnlyFallback(); if (r) return r; continue; }
        if (sent.res.status === 400 && hasThinkFields(stepBody)) {
          // a provider that rejects the thinking setting still answers without it
          const why = await sent.res.clone().text().catch(() => "");
          if (/reason|effort|think/i.test(why)) {
            log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: stepModel, outcome: "retry", status: 400, detail: "thinking setting rejected; retried without it" });
            sent = await providerFetch(env, url, { method: "POST", headers, body: JSON.stringify({ ...withoutThink(stepBody), model: stepModel }), signal: ctrl.signal }, out, mustUseDevice);
          }
        }
        upstream = sent.res;
        via = sent.via;
      }
      const ms = Date.now() - t0;
      if (!upstream.ok) {
        clearTimeout(timer);
        const rawErr = (await upstream.text().catch(() => "")).slice(0, 200);
        const detail = ((via ? `via ${via}: ` : "") + rawErr).slice(0, 160);
        const outcome = outcomeOf(upstream.status, rawErr);
        log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: stepModel, outcome, status: upstream.status, latencyMs: ms, detail });
        const offlineHint = /fetch failed|ECONNREFUSED|no device|self-hosted/i.test(rawErr)
          ? "offline / not running on device"
          : outcome === "busy" ? "busy"
          : outcome === "too_long" ? "too long for model context"
          : `HTTP ${upstream.status}`;
        tried.push(`${label} (${offlineHint})`);
        continue;
      }
      const outHeaders = new Headers({
        "Content-Type": upstream.headers.get("Content-Type") || (stream ? "text/event-stream" : "application/json"),
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "X-Verxl-Served-By, X-Verxl-Route",
        "X-Verxl-Served-By": label,
        "X-Verxl-Route": profile,
        "Cache-Control": "no-cache",
      });
      if (stream) {
        // Commit only once real output arrives: a 200 that then errors or ends empty moves on to the next step.
        const peek = await peekStream(upstream.body!);
        clearTimeout(timer);
        const ttft = Date.now() - t0;
        if (peek.ok === false) {
          log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: s.model, outcome: "bad_answer", status: 200, latencyMs: ttft, detail: peek.detail });
          tried.push(`${label} (${peek.detail.slice(0, 60)})`);
          continue;
        }
        log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: s.model, outcome: "ok", status: 200, latencyMs: ttft, detail: `stream, first ${peek.first}${via ? " · via " + via : ""}` });
        flush();
        return new Response(peek.stream, { status: 200, headers: outHeaders });
      }
      // Non-streaming: make sure there is an answer before committing to this provider.
      const text = await upstream.text();
      clearTimeout(timer);
      let ok = false;
      try {
        const j = JSON.parse(text);
        const msg = j?.choices?.[0]?.message || {};
        ok = !j?.error && Boolean(msg.content || (msg.tool_calls && msg.tool_calls.length));
      } catch { ok = false; }
      const total = Date.now() - t0;
      if (!ok) {
        const bodyOutcome = outcomeOf(400, text) === "too_long" ? "too_long" : "bad_answer";
        log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: s.model, outcome: bodyOutcome, status: 200, latencyMs: total, detail: text.slice(0, 160) });
        tried.push(`${label} (${bodyOutcome === "too_long" ? "too long for model context" : "empty answer"})`);
        continue;
      }
      log({ userId: caller.userId, keyId: caller.keyId, app, profile, providerId: p.id, model: s.model, outcome: "ok", status: 200, latencyMs: total, detail: via ? `via ${via}` : null });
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
  return new Response(JSON.stringify({ error: { message: `Could not reach ${profile}: ${tried.join("; ") || "none available"}.`, type: "route_exhausted", tried } }), { status: 503, headers: JSON_HEADERS });
  };

  // Cloudflare drops any response that sends zero bytes for ~100-120s (HTTP 524).
  // Fast calls (<45s) return the exact upstream Response untouched; slower calls (e.g. Bonsai
  // reading long prompts or thinking for 2+ minutes) commit a 200 stream and send valid keepalive
  // bytes every 15s (leading JSON spaces or SSE comments) while the route loop keeps running and
  // falling through normally.
  const routePromise = runRoute();
  let kaTimer: ReturnType<typeof setTimeout> | undefined;
  const raced = await Promise.race([
    routePromise.then((res) => ({ kind: "res" as const, res })),
    new Promise<{ kind: "keepalive" }>((resolve) => { kaTimer = setTimeout(() => resolve({ kind: "keepalive" }), 45_000); }),
  ]);
  if (raced.kind === "res") {
    clearTimeout(kaTimer);
    return raced.res;
  }
  const enc = new TextEncoder();
  const filler = enc.encode(stream ? ": keepalive\n\n" : " ");
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  writer.write(filler).catch(() => {});
  const pulse = setInterval(() => { writer.write(filler).catch(() => {}); }, 15_000);
  context.waitUntil((async () => {
    try {
      const res = await routePromise;
      clearInterval(pulse);
      if (stream && res.ok && res.body && (res.headers.get("Content-Type") || "").includes("event-stream")) {
        const reader = res.body.getReader();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          await writer.write(value);
        }
      } else {
        const txt = await res.text();
        await writer.write(enc.encode(stream ? `data: ${txt.replace(/\r?\n/g, " ")}\n\ndata: [DONE]\n\n` : txt));
      }
    } catch (e: any) {
      clearInterval(pulse);
      const errJson = JSON.stringify({ error: { message: String(e?.message || "Route failed."), type: "route_error" } });
      await writer.write(enc.encode(stream ? `data: ${errJson}\n\ndata: [DONE]\n\n` : errJson)).catch(() => {});
    } finally {
      clearInterval(pulse);
      await writer.close().catch(() => {});
    }
  })());
  return new Response(readable, {
    status: 200,
    headers: {
      "Content-Type": stream ? "text/event-stream" : "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Expose-Headers": "X-Verxl-Served-By, X-Verxl-Route",
      "X-Verxl-Route": profile,
      "Cache-Control": "no-cache",
    },
  });
}

// ---------------------------------------------------------------- stats
export async function routingStats(userId: string, hours: number) {
  const h = Math.max(1, Math.min(24 * 30, Math.floor(hours)));
  const params = [userId, `${h} hours`];
  const { models, providers, apps, profiles, timeline, recentFails, daily, lastTries } = await withPgClient(async (client) => {
    const [mR, pR, aR, prR, tR, fR, dR, lR] = await Promise.all([
      client.query(
        `SELECT e.provider_id, COALESCE(p.name, e.provider_id) AS provider, e.model,
                count(*) FILTER (WHERE outcome NOT IN ('skip','handoff','retry','compacted','too_long')) AS attempts,
                count(*) FILTER (WHERE outcome = 'ok') AS ok,
                count(*) FILTER (WHERE outcome = 'rate_limited') AS rate_limited,
                count(*) FILTER (WHERE outcome = 'refused') AS refused,
                count(*) FILTER (WHERE outcome IN ('server_error','client_error','gone','error')) AS errors,
                count(*) FILTER (WHERE outcome = 'timeout') AS timeouts,
                count(*) FILTER (WHERE outcome = 'bad_answer') AS bad_answers,
                count(*) FILTER (WHERE outcome = 'skip') AS skipped,
                count(*) FILTER (WHERE outcome = 'busy') AS busy,
                count(*) FILTER (WHERE outcome NOT IN ('skip','handoff','retry','compacted','too_long') AND e.created_at > now() - interval '1 hour') AS hits_1h,
                round(avg(latency_ms) FILTER (WHERE outcome = 'ok'))::int AS ttft_avg_ms,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE outcome = 'ok') AS ttft_median_ms,
                percentile_cont(0.9) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE outcome = 'ok') AS ttft_p90_ms,
                max(e.created_at) FILTER (WHERE outcome = 'ok') AS last_ok,
                max(e.created_at) FILTER (WHERE outcome NOT IN ('ok','skip','handoff','retry','compacted','too_long')) AS last_fail
           FROM verxl.routing_events e LEFT JOIN verxl.routing_providers p ON p.id = e.provider_id
          WHERE e.user_id = $1 AND e.created_at > now() - $2::interval AND e.provider_id IS NOT NULL
          GROUP BY 1, 2, 3 ORDER BY attempts DESC`,
        params
      ),
      client.query(
        `SELECT e.provider_id, COALESCE(p.name, e.provider_id) AS provider, p.preset, p.per_min, p.per_hour, p.per_day,
                count(*) FILTER (WHERE outcome NOT IN ('skip','handoff','retry','compacted','too_long')) AS attempts,
                count(*) FILTER (WHERE outcome = 'ok') AS ok,
                count(*) FILTER (WHERE outcome = 'rate_limited') AS rate_limited,
                count(*) FILTER (WHERE outcome = 'refused') AS refused,
                count(*) FILTER (WHERE outcome = 'skip') AS skipped,
                count(*) FILTER (WHERE outcome NOT IN ('skip','handoff','retry','compacted','too_long') AND e.created_at > now() - interval '1 minute') AS used_min,
                count(*) FILTER (WHERE outcome NOT IN ('skip','handoff','retry','compacted','too_long') AND e.created_at > now() - interval '1 hour') AS used_hour,
                count(*) FILTER (WHERE outcome NOT IN ('skip','handoff','retry','compacted','too_long') AND e.created_at > now() - interval '1 day') AS used_day
           FROM verxl.routing_events e LEFT JOIN verxl.routing_providers p ON p.id = e.provider_id
          WHERE e.user_id = $1 AND e.created_at > now() - $2::interval AND e.provider_id IS NOT NULL
          GROUP BY 1, 2, 3, 4, 5, 6 ORDER BY attempts DESC`,
        params
      ),
      client.query(
        `SELECT COALESCE(app, 'unknown') AS app,
                count(*) FILTER (WHERE outcome = 'ok') AS served,
                count(*) FILTER (WHERE outcome = 'exhausted') AS failed,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE outcome = 'ok') AS median_ms,
                array_agg(DISTINCT profile) AS profiles, max(created_at) AS last
           FROM verxl.routing_events WHERE user_id = $1 AND created_at > now() - $2::interval
          GROUP BY 1 ORDER BY served DESC`,
        params
      ),
      client.query(
        `SELECT profile, count(*) FILTER (WHERE outcome = 'ok') AS served, count(*) FILTER (WHERE outcome = 'exhausted') AS failed,
                percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) FILTER (WHERE outcome = 'ok') AS median_ms
           FROM verxl.routing_events WHERE user_id = $1 AND created_at > now() - $2::interval GROUP BY 1`,
        params
      ),
      client.query(
        `SELECT date_trunc('hour', e.created_at) AS hour, COALESCE(p.name, e.provider_id, 'none') AS provider,
                count(*) FILTER (WHERE outcome = 'ok') AS ok,
                count(*) FILTER (WHERE outcome NOT IN ('ok','skip','handoff','retry','compacted','too_long')) AS failed
           FROM verxl.routing_events e LEFT JOIN verxl.routing_providers p ON p.id = e.provider_id
          WHERE e.user_id = $1 AND e.created_at > now() - $2::interval
          GROUP BY 1, 2 ORDER BY 1`,
        params
      ),
      client.query(
        `SELECT e.created_at, COALESCE(p.name, e.provider_id) AS provider, e.model, e.outcome, e.status_code, e.detail, e.app, e.profile
           FROM verxl.routing_events e LEFT JOIN verxl.routing_providers p ON p.id = e.provider_id
          WHERE e.user_id = $1 AND e.created_at > now() - $2::interval AND e.outcome NOT IN ('ok','skip','handoff','retry','compacted','too_long')
          ORDER BY e.created_at DESC LIMIT 30`,
        params
      ),
      client.query(
        `SELECT date_trunc('day', created_at) AS day,
                count(*) FILTER (WHERE outcome = 'ok') AS ok,
                count(*) FILTER (WHERE outcome NOT IN ('ok','skip','handoff','retry','compacted','busy','too_long')) AS failed
           FROM verxl.routing_events WHERE user_id = $1 AND created_at > now() - $2::interval AND provider_id IS NOT NULL
          GROUP BY 1 ORDER BY 1`,
        params
      ),
      client.query(
        `SELECT provider_id, model, array_agg(outcome ORDER BY created_at DESC) AS outcomes,
                array_agg(status_code ORDER BY created_at DESC) AS status_codes, array_agg(detail ORDER BY created_at DESC) AS details
           FROM (SELECT provider_id, model, outcome, status_code, detail, created_at,
                        row_number() OVER (PARTITION BY provider_id, model ORDER BY created_at DESC) AS n
                   FROM verxl.routing_events
                  WHERE user_id = $1 AND provider_id IS NOT NULL AND created_at > now() - interval '30 days'
                    AND outcome NOT IN ('skip','handoff','retry','compacted','busy','too_long')) t
          WHERE n <= 5 GROUP BY 1, 2`,
        [userId]
      ),
    ]);
    return {
      models: mR.rows,
      providers: pR.rows,
      apps: aR.rows,
      profiles: prR.rows,
      timeline: tR.rows,
      recentFails: fR.rows,
      daily: dR.rows,
      lastTries: lR.rows as { provider_id: string; model: string; outcomes: string[]; status_codes: (number | null)[]; details: (string | null)[] }[],
    };
  }, { setSearchPath: false });
  const tries = new Map(lastTries.map((r) => [`${r.provider_id}|${r.model}`, r]));
  for (const m of models as any[]) {
    Object.assign(m, modelStatus(m, tries.get(`${m.provider_id}|${m.model}`)));
  }
  const served = (profiles as any[]).reduce((a, p) => a + Number(p.served || 0), 0);
  const failedReq = (profiles as any[]).reduce((a, p) => a + Number(p.failed || 0), 0);
  const okLat = (models as any[]).filter((m) => m.ttft_median_ms != null);
  const summary = {
    requests: served + failedReq,
    served,
    failed: failedReq,
    success_rate: served + failedReq ? served / (served + failedReq) : null,
    median_ms: okLat.length ? okLat.map((m) => Number(m.ttft_median_ms)).sort((a, b) => a - b)[Math.floor(okLat.length / 2)] : null,
    not_working: (models as any[]).filter((m) => m.status === "not_working").length,
    failing: (models as any[]).filter((m) => m.status === "failing").length,
  };
  return { hours: h, generated_at: new Date().toISOString(), summary, models, providers, apps, profiles, timeline, daily, recent_failures: recentFails };
}

// "working" | "failing" | "not_working" | "idle", with a plain-language reason.
// not_working: the provider says the model is gone or refuses it, or the last 3+ tries all failed and none
// succeeded since. failing: most recent tries failed but it still answers sometimes.
export function modelStatus(m: any, last?: { outcomes: string[]; status_codes: (number | null)[]; details: (string | null)[] }) {
  const outcomes = last?.outcomes || [];
  const codes = last?.status_codes || [];
  const detail = (last?.details || []).find((d) => d) || "";
  const goneish = (o: string, c: number | null) => o === "gone" || c === 404 || (o === "refused" && c !== 429) || /model.{0,40}(not found|not exist|no longer|deprecat|retired|unavailable|not supported)/i.test(detail);
  if (outcomes.length && goneish(outcomes[0], codes[0] ?? null) && outcomes.slice(0, 2).every((o, i) => o !== "ok" && goneish(o, codes[i] ?? null))) {
    const c = codes[0];
    return { status: "not_working", status_reason:
      c === 404 || outcomes[0] === "gone" ? "The provider no longer offers this model (404): retired or renamed."
      : c === 402 ? "The provider wants payment for it (402): no longer free, or the account is out of credit."
      : c === 401 || c === 403 ? "The provider refuses it for this key (401/403)."
      : `The provider says the model is unavailable${detail ? `: ${detail.slice(0, 120)}` : "."}` };
  }
  const streak = outcomes.findIndex((o) => o === "ok");
  const failedInARow = streak === -1 ? outcomes.length : streak;
  if (failedInARow >= 3) {
    const kinds = [...new Set(outcomes.slice(0, failedInARow))].join(", ").replace(/_/g, " ");
    return { status: "not_working", status_reason: `Its last ${failedInARow} tries all failed (${kinds}).` };
  }
  const attempts = Number(m.attempts || 0);
  const ok = Number(m.ok || 0);
  if (attempts >= 3 && ok / attempts < 0.5) {
    return { status: "failing", status_reason: `Only ${Math.round((100 * ok) / attempts)}% of tries answered in this period.` };
  }
  if (!attempts) return { status: "idle", status_reason: "Not called in this period." };
  return { status: "working", status_reason: "" };
}

// ---------------------------------------------------------------- provider test
export async function testProvider(env: any, p: ProviderRow, model?: string, out?: Out) {
  const t0 = Date.now();
  const key = await decryptSecret(env, p.api_key_enc).catch(() => null);
  const headers: Record<string, string> = { "User-Agent": "verxl-router/1.0 (+https://verxl.com)" };
  if (key) headers.Authorization = `Bearer ${key}`;
  const base = p.base_url.replace(/\/+$/, "");
  const local = p.preset === "local" || isLocalBaseUrl(p.base_url);
  const call = async (url: string, init: Init) => local && out ? (await providerFetch(env, url, init, out, true)).res : fetch(url, init);
  const result: any = { at: new Date().toISOString() };
  try {
    const r = await call(base + "/models", { method: "GET", headers, signal: AbortSignal.timeout(15000) });
    result.models_status = r.status;
    if (r.ok) {
      const j: any = await r.json().catch(() => ({}));
      const list = Array.isArray(j?.data) ? j.data : Array.isArray(j) ? j : [];
      result.models = list.map((m: any) => ({ id: String(m.id), free: Boolean(m.isFree || /:free$|\/free$|-free$/.test(String(m.id))), ctx: m.context_length || null })).slice(0, 500);
    } else if (local) {
      result.models_error = (await r.text().catch(() => "")).slice(0, 140);
    }
  } catch (e: any) {
    result.models_error = String(e?.message || e).slice(0, 120);
  }
  if (model) {
    const t1 = Date.now();
    try {
      const r = await call(base + "/chat/completions", {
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
export const _forTests = { healthOf, capReason, outcomeOf, hashSha256, peekStream, modelStatus };
