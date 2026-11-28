// Routing profiles: the ordered model chains behind verxl-fast, verxl-slow and verxl-agentic.
// api_key_id "" is the account-wide chain; a key id holds that key's override (empty = use the account's).
import { CORS_HEADERS } from "../lib/auth";
import { execPg, queryPg } from "../lib/db";
import { PROFILES, ensureSchema, newId, requireCaller } from "../lib/routing";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...CORS_HEADERS } });

export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });

export const onRequestGet: PagesFunction = async ({ request }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  await ensureSchema();
  const rows = await queryPg<{ api_key_id: string; profile: string; steps: any[]; updated_at: string }>(
    "SELECT api_key_id, profile, steps, updated_at FROM routing_profiles WHERE user_id = $1", [caller.userId]);
  const account: Record<string, any[]> = { fast: [], slow: [], agentic: [] };
  const keys: Record<string, Record<string, any[]>> = {};
  for (const r of rows) {
    if (!r.api_key_id) account[r.profile] = r.steps || [];
    else (keys[r.api_key_id] ||= {})[r.profile] = r.steps || [];
  }
  return json({ account, keys });
};

export const onRequestPut: PagesFunction = async ({ request }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  await ensureSchema();
  const body: any = await request.json().catch(() => ({}));
  const profile = String(body.profile || "");
  if (!(PROFILES as readonly string[]).includes(profile)) return json({ error: "Profile must be fast, slow or agentic." }, 400);
  const apiKeyId = typeof body.api_key_id === "string" ? body.api_key_id : "";
  if (apiKeyId) {
    const own = await queryPg("SELECT id FROM api_keys WHERE id = $1 AND user_id = $2", [apiKeyId, caller.userId]);
    if (!own.length) return json({ error: "API key not found." }, 404);
  }
  const provs = await queryPg<{ id: string }>("SELECT id FROM routing_providers WHERE user_id = $1", [caller.userId]);
  const valid = new Set(provs.map((p) => p.id));
  const steps = (Array.isArray(body.steps) ? body.steps : [])
    .filter((s: any) => s && valid.has(String(s.provider_id)) && typeof s.model === "string" && s.model.trim())
    .slice(0, 12)
    .map((s: any) => ({ provider_id: String(s.provider_id), model: String(s.model).trim().slice(0, 120), skip_if_busy: Boolean(s.skip_if_busy) }));
  await execPg(
    `INSERT INTO routing_profiles (id, user_id, api_key_id, profile, steps) VALUES ($1,$2,$3,$4,$5::jsonb)
     ON CONFLICT (user_id, api_key_id, profile) DO UPDATE SET steps = EXCLUDED.steps, updated_at = now()`,
    [newId("prof"), caller.userId, apiKeyId, profile, JSON.stringify(steps)],
  );
  return json({ profile, api_key_id: apiKeyId, steps });
};
