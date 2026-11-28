// User routes: any number of named chains. The name is the model id apps call.
// GET lists them; PUT saves one (creating, renaming via old_name, or replacing its steps/settings);
// DELETE ?name= removes it. api_key_id "" = the account's route; a key id = that key's own copy.
import { CORS_HEADERS } from "../lib/auth";
import { execPg, queryPg } from "../lib/db";
import { ensureSchema, newId, requireCaller, validRouteName } from "../lib/routing";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...CORS_HEADERS } });

export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });

export const onRequestGet: PagesFunction = async ({ request }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  await ensureSchema();
  const rows = await queryPg<{ profile: string; api_key_id: string; steps: any[]; settings: any; position: number; updated_at: string }>(
    "SELECT profile, api_key_id, steps, settings, position, updated_at FROM routing_profiles WHERE user_id = $1 ORDER BY position, profile",
    [caller.userId]);
  return json({ routes: rows.map((r) => ({ name: r.profile, api_key_id: r.api_key_id, steps: r.steps || [], settings: r.settings || {}, position: r.position })) });
};

export const onRequestPut: PagesFunction = async ({ request }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  await ensureSchema();
  const body: any = await request.json().catch(() => ({}));
  const name = String(body.name || "").trim().toLowerCase();
  const bad = validRouteName(name);
  if (bad) return json({ error: bad }, 400);
  const apiKeyId = typeof body.api_key_id === "string" ? body.api_key_id : "";
  if (apiKeyId) {
    const own = await queryPg("SELECT id FROM api_keys WHERE id = $1 AND user_id = $2", [apiKeyId, caller.userId]);
    if (!own.length) return json({ error: "API key not found." }, 404);
  }
  const provs = await queryPg<{ id: string }>("SELECT id FROM routing_providers WHERE user_id = $1", [caller.userId]);
  const valid = new Set(provs.map((p) => p.id));
  const steps = (Array.isArray(body.steps) ? body.steps : [])
    .filter((s: any) => s && valid.has(String(s.provider_id)))
    .slice(0, 16)
    .map((s: any) => ({ provider_id: String(s.provider_id), model: String(s.model || "").trim().slice(0, 120), skip_if_busy: Boolean(s.skip_if_busy) }));
  const st = body.settings || {};
  const settings: Record<string, number> = {};
  if (Number(st.timeout_s) > 0) settings.timeout_s = Math.min(1800, Math.floor(Number(st.timeout_s)));
  if (Number(st.slow_s) > 0) settings.slow_s = Math.min(1800, Math.floor(Number(st.slow_s)));
  if (Number(st.ctx_cap) > 0) settings.ctx_cap = Math.max(4096, Math.min(2000000, Math.floor(Number(st.ctx_cap))));
  const position = Number.isFinite(Number(body.position)) ? Math.floor(Number(body.position)) : 0;

  const oldName = typeof body.old_name === "string" ? body.old_name.trim().toLowerCase() : "";
  if (oldName && oldName !== name) {
    const clash = await queryPg("SELECT 1 FROM routing_profiles WHERE user_id = $1 AND api_key_id = $2 AND profile = $3", [caller.userId, apiKeyId, name]);
    if (clash.length) return json({ error: `You already have a route called ${name}.` }, 409);
    await execPg("UPDATE routing_profiles SET profile = $1, updated_at = now() WHERE user_id = $2 AND api_key_id = $3 AND profile = $4",
      [name, caller.userId, apiKeyId, oldName]);
  }
  await execPg(
    `INSERT INTO routing_profiles (id, user_id, api_key_id, profile, steps, settings, position) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7)
     ON CONFLICT (user_id, api_key_id, profile) DO UPDATE SET steps = EXCLUDED.steps, settings = EXCLUDED.settings,
       position = EXCLUDED.position, updated_at = now()`,
    [newId("route"), caller.userId, apiKeyId, name, JSON.stringify(steps), JSON.stringify(settings), position],
  );
  return json({ route: { name, api_key_id: apiKeyId, steps, settings, position } });
};

export const onRequestDelete: PagesFunction = async ({ request }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  await ensureSchema();
  const url = new URL(request.url);
  const name = (url.searchParams.get("name") || "").toLowerCase();
  const apiKeyId = url.searchParams.get("api_key_id") || "";
  const res = await execPg("DELETE FROM routing_profiles WHERE user_id = $1 AND api_key_id = $2 AND profile = $3", [caller.userId, apiKeyId, name]);
  if (!res.rowCount) return json({ error: "Route not found." }, 404);
  return json({ deleted: name });
};
