// Routing providers: list, add, change and remove the user's providers (BYOK and custom endpoints).
// Keys are encrypted at rest and never listed; the Console only sees the last four characters.
import { CORS_HEADERS } from "../lib/auth";
import { execPg, queryPg } from "../lib/db";
import { PRESETS, appOnlyPresets, encryptSecret, ensureSchema, isLocalBaseUrl, lastFour, listProviders, newId, requireCaller } from "../lib/routing";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...CORS_HEADERS } });

const capOrNull = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
};

function publicView(p: any) {
  const { api_key_enc, user_id, ...rest } = p;
  return { ...rest, has_key: Boolean(api_key_enc) };
}

function validBaseUrl(u: string, preset: string): string | null {
  if (preset === "local") {
    return isLocalBaseUrl(u) ? null : "Self-hosted URL must be http://127.0.0.1:PORT/v1 or http://localhost:PORT/v1 (no credentials).";
  }
  try {
    const url = new URL(u);
    if (url.protocol === "https:" && !url.username && !url.password) return null;
    if (isLocalBaseUrl(u)) return "For localhost / self-hosted servers, choose 'Self-hosted (your device)' instead.";
    return "Base URL must be an https:// address without credentials.";
  } catch {
    return "Base URL must be an https:// address without credentials.";
  }
}

export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });

export const onRequestGet: PagesFunction = async ({ request }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  await ensureSchema();
  const [rows, appOnly] = await Promise.all([listProviders(caller.userId), appOnlyPresets(caller.userId)]);
  // app_only: this provider runs from the user's own device (Verxl chat / app), not from verxl's servers
  return json({ providers: rows.map((p) => ({ ...publicView(p), app_only: appOnly.set.has(p.preset) })), presets: PRESETS, app_only_presets: [...appOnly.set] });
};

export const onRequestPost: PagesFunction = async ({ request, env }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  await ensureSchema();
  const body: any = await request.json().catch(() => ({}));
  if (typeof body.clone_from === "string" && body.clone_from.trim()) {
    const srcRows = await queryPg<any>("SELECT * FROM routing_providers WHERE id = $1 AND user_id = $2", [body.clone_from.trim(), caller.userId]);
    const src = srcRows[0];
    if (!src) return json({ error: "Provider not found." }, 404);
    if (src.preset === "verxl" || PRESETS[src.preset]?.signin) return json({ error: "This provider type cannot be duplicated." }, 400);
    const id = newId("prov");
    const name = String(body.name || `${src.name} (copy)`).trim().slice(0, 60) || `${src.name} (copy)`.slice(0, 60);
    await execPg(
      `INSERT INTO routing_providers (id, user_id, name, preset, base_url, api_key_enc, key_last4, per_min, per_hour, per_day)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [id, caller.userId, name, src.preset, src.base_url, src.api_key_enc, src.key_last4, src.per_min, src.per_hour, src.per_day],
    );
    const rows = await queryPg("SELECT * FROM routing_providers WHERE id = $1", [id]);
    return json({ provider: publicView(rows[0]) }, 201);
  }
  const preset = String(body.preset || "custom");
  if (!PRESETS[preset]) return json({ error: "Unknown provider type." }, 400);
  if (PRESETS[preset].signin) return json({ error: `${PRESETS[preset].name} is added by signing in, not with a key.` }, 400);
  const base_url = preset === "verxl" ? "" : String(body.base_url || PRESETS[preset].base_url || "").trim();
  const urlErr = preset === "verxl" ? null : validBaseUrl(base_url, preset);
  if (urlErr) return json({ error: urlErr }, 400);
  const name = String(body.name || PRESETS[preset].name).trim().slice(0, 60) || PRESETS[preset].name;
  const apiKey = typeof body.api_key === "string" ? body.api_key.trim() : "";
  if (preset !== "verxl" && !apiKey && !PRESETS[preset].key_optional && preset !== "custom") {
    return json({ error: `${PRESETS[preset].name} needs an API key.` }, 400);
  }
  if (preset === "verxl") {
    const existing = await queryPg("SELECT id FROM routing_providers WHERE user_id = $1 AND preset = 'verxl'", [caller.userId]);
    if (existing.length) return json({ error: "Verxl models are already in your providers." }, 409);
  }
  const id = newId("prov");
  await execPg(
    `INSERT INTO routing_providers (id, user_id, name, preset, base_url, api_key_enc, key_last4, per_min, per_hour, per_day)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [id, caller.userId, name, preset, base_url, apiKey ? await encryptSecret(env, apiKey) : null, apiKey ? lastFour(apiKey) : null,
     capOrNull(body.per_min), capOrNull(body.per_hour), capOrNull(body.per_day)],
  );
  const rows = await queryPg("SELECT * FROM routing_providers WHERE id = $1", [id]);
  return json({ provider: publicView(rows[0]) }, 201);
};

export const onRequestPatch: PagesFunction = async ({ request, env }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  await ensureSchema();
  const body: any = await request.json().catch(() => ({}));
  const rows = await queryPg<any>("SELECT * FROM routing_providers WHERE id = $1 AND user_id = $2", [String(body.id || ""), caller.userId]);
  const p = rows[0];
  if (!p) return json({ error: "Provider not found." }, 404);
  const sets: string[] = [];
  const vals: any[] = [];
  const set = (col: string, v: any) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
  if (typeof body.name === "string" && body.name.trim()) set("name", body.name.trim().slice(0, 60));
  if (typeof body.base_url === "string" && p.preset !== "verxl" && !PRESETS[p.preset]?.signin) {
    const urlErr = validBaseUrl(body.base_url.trim(), p.preset);
    if (urlErr) return json({ error: urlErr }, 400);
    set("base_url", body.base_url.trim());
  }
  if (typeof body.api_key === "string" && p.preset !== "verxl" && !PRESETS[p.preset]?.signin) {
    const k = body.api_key.trim();
    set("api_key_enc", k ? await encryptSecret(env, k) : null);
    set("key_last4", k ? lastFour(k) : null);
  }
  for (const c of ["per_min", "per_hour", "per_day"]) if (c in body) set(c, capOrNull(body[c]));
  if (typeof body.disabled === "boolean") set("disabled", body.disabled);
  if (!sets.length) return json({ provider: publicView(p) });
  vals.push(p.id);
  await execPg(`UPDATE routing_providers SET ${sets.join(", ")}, updated_at = now() WHERE id = $${vals.length}`, vals);
  const fresh = await queryPg("SELECT * FROM routing_providers WHERE id = $1", [p.id]);
  return json({ provider: publicView(fresh[0]) });
};

export const onRequestDelete: PagesFunction = async ({ request }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  await ensureSchema();
  const id = new URL(request.url).searchParams.get("id") || "";
  const res = await execPg("DELETE FROM routing_providers WHERE id = $1 AND user_id = $2", [id, caller.userId]);
  if (!res.rowCount) return json({ error: "Provider not found." }, 404);
  // drop the provider from every profile that used it
  const profs = await queryPg<{ id: string; steps: any[] }>("SELECT id, steps FROM routing_profiles WHERE user_id = $1", [caller.userId]);
  for (const pr of profs) {
    const kept = (pr.steps || []).filter((s: any) => s.provider_id !== id);
    if (kept.length !== (pr.steps || []).length) {
      await execPg("UPDATE routing_profiles SET steps = $1::jsonb, updated_at = now() WHERE id = $2", [JSON.stringify(kept), pr.id]);
    }
  }
  return json({ deleted: id });
};
