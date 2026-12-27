// Admin only: the models Verxl offers publicly (providers table, "Bridge Master") and the free demo model.
// GET  → { demo_model, providers: [{ id, name, base_url, has_key, is_official_bridge, status, models: [...] }], node1_models }
// PUT  { demo_model }                         → set the free demo model
// PUT  { provider: { id?, name, base_url, api_key?, is_official_bridge, status, models } } → create or update
//      base_url "node1" means Verxl's own router (node1.verxl.com) with the server's key; api_key left empty keeps the stored one.
// DELETE ?id=…                                 → remove a provider
import { CORS_HEADERS } from "../lib/auth";
import { db, queryPg } from "../lib/db";
import { verifyAdminUser } from "./lib";
import { decryptSecret, ensureSchema } from "../lib/routing";
import { setSetting, demoModel, bonsaiPrice } from "../lib/settings";

const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS } });
export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });
const parse = (v: any) => { try { return typeof v === "string" ? JSON.parse(v) : v || []; } catch { return []; } };

export const onRequestGet: PagesFunction = async ({ request, env }) => {
  const admin = await verifyAdminUser(request);
  if (!admin.isAdmin) return admin.errorResponse!;
  const { results } = await db.prepare("SELECT id, name, base_url, api_key, is_official_bridge, status, models_config, created_at, total_earned_usd FROM providers ORDER BY is_official_bridge DESC, created_at ASC").all();
  const providers = (results || []).map((r: any) => ({ id: r.id, name: r.name, base_url: r.base_url, has_key: Boolean(r.api_key), is_official_bridge: Boolean(r.is_official_bridge), status: r.status, models: parse(r.models_config), earned: Number(r.total_earned_usd || 0) }));
  let node1: string[] = [];
  try {
    const r = await fetch("https://node1.verxl.com/v1/models", { headers: { Authorization: `Bearer ${(env as any).NODE1_API_KEY || ""}` } });
    const j: any = await r.json(); node1 = (j.data || []).map((m: any) => m.id);
  } catch {}
  let routing_providers: any[] = [];
  let routing_routes: any[] = [];
  try {
    await ensureSchema();
    const [rp, rr] = await Promise.all([
      queryPg<any>("SELECT id, name, preset, base_url, api_key_enc, last_test, disabled FROM routing_providers WHERE user_id = $1 AND preset <> 'verxl' ORDER BY created_at ASC", [admin.user!.id]),
      queryPg<any>("SELECT profile, steps, settings FROM routing_profiles WHERE user_id = $1 AND api_key_id = '' ORDER BY position, profile", [admin.user!.id]),
    ]);
    routing_providers = rp.map((r: any) => ({
      id: r.id, name: r.name, preset: r.preset, base_url: r.base_url, has_key: Boolean(r.api_key_enc), disabled: Boolean(r.disabled),
      cached_models: Array.isArray(r.last_test?.cached_models) ? r.last_test.cached_models : [],
    }));
    routing_routes = rr.map((r: any) => ({ name: r.profile, steps: r.steps || [], settings: r.settings || {} }));
  } catch {}
  return json({ demo_model: await demoModel(), bonsai_price: await bonsaiPrice(), providers, node1_models: node1, routing_providers, routing_routes });
};

export const onRequestPut: PagesFunction = async ({ request, env }) => {
  const admin = await verifyAdminUser(request);
  if (!admin.isAdmin) return admin.errorResponse!;
  const b: any = await request.json().catch(() => ({}));
  if (b.bonsai_price && typeof b.bonsai_price === "object") {
    const price = { in: Math.max(0, Number(b.bonsai_price.in) || 0), out: Math.max(0, Number(b.bonsai_price.out) || 0) };
    await setSetting("bonsai_price", price); return json({ ok: true, bonsai_price: price });
  }
  if (typeof b.demo_model === "string" && b.demo_model.trim()) { await setSetting("demo_model", b.demo_model.trim()); return json({ ok: true, demo_model: b.demo_model.trim() }); }
  const p = b.provider;
  if (!p || typeof p.name !== "string" || !p.name.trim()) return json({ error: "Give the provider a name." }, 400);
  const models = (Array.isArray(p.models) ? p.models : []).filter((m: any) => m && typeof m.model_id === "string" && m.model_id.trim()).map((m: any) => ({
    model_id: m.model_id.trim(), name: String(m.name || m.model_id).trim(), context_window: Math.max(1024, Number(m.context_window) || 32768),
    prompt_rate: Math.max(0, Number(m.prompt_rate) || 0), completion_rate: Math.max(0, Number(m.completion_rate) || 0), cached_prompt_rate: Math.max(0, Number(m.cached_prompt_rate ?? m.prompt_rate) || 0),
    allow_thinking: Boolean(m.allow_thinking), allow_tools: Boolean(m.allow_tools), allow_temperature: m.allow_temperature !== false,
    ...(m.upstream_model ? { upstream_model: String(m.upstream_model) } : {}), ...(m.description ? { description: String(m.description) } : {}),
  }));
  const id = typeof p.id === "string" && p.id.trim() ? p.id.trim() : `bridge-${crypto.randomUUID().slice(0, 8)}`;
  const existing = await db.prepare("SELECT api_key FROM providers WHERE id = ?").bind(id).first<{ api_key: string | null }>();
  let key = typeof p.api_key === "string" && p.api_key.trim() ? p.api_key.trim() : existing?.api_key ?? null;
  let baseUrl = p.base_url || null;
  // Admin can publish directly from one of their personal Routing providers (copies decrypted BYOK key server-side;
  // local self-hosted 127.0.0.1 providers are routed through the admin's own device node automatically).
  if (typeof p.from_routing_provider_id === "string" && p.from_routing_provider_id.trim()) {
    await ensureSchema();
    const srcRows = await queryPg<any>("SELECT base_url, api_key_enc FROM routing_providers WHERE id = $1 AND user_id = $2", [p.from_routing_provider_id.trim(), admin.user!.id]);
    const src = srcRows[0];
    if (src) {
      if (!baseUrl) baseUrl = src.base_url || null;
      if (!key && src.api_key_enc) key = await decryptSecret(env, src.api_key_enc).catch(() => null);
    }
  }
  const status = ["ACTIVE", "PAUSED", "INACTIVE"].includes(p.status) ? p.status : "ACTIVE";
  if (existing) {
    await db.prepare("UPDATE providers SET name = ?, base_url = ?, api_key = ?, is_official_bridge = ?, status = ?, models_config = ?::jsonb WHERE id = ?")
      .bind(p.name.trim(), baseUrl, key, Boolean(p.is_official_bridge), status, JSON.stringify(models), id).run();
  } else {
    await db.prepare(`INSERT INTO providers (id, name, user_id, base_url, api_key, payout_address, is_official_bridge, status, models_config, fallbacks, pending_payout_usd, total_earned_usd, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, '[]'::jsonb, 0, 0, CURRENT_TIMESTAMP)`)
      .bind(id, p.name.trim(), admin.user!.id, baseUrl, key, admin.user!.wallet_address || "0x14f10A865e277C0B1949e18Dd9856602DB11742b", Boolean(p.is_official_bridge), status, JSON.stringify(models)).run();
  }
  return json({ ok: true, id });
};

export const onRequestDelete: PagesFunction = async ({ request }) => {
  const admin = await verifyAdminUser(request);
  if (!admin.isAdmin) return admin.errorResponse!;
  const id = new URL(request.url).searchParams.get("id");
  if (!id) return json({ error: "Missing id." }, 400);
  await db.prepare("DELETE FROM providers WHERE id = ?").bind(id).run();
  return json({ ok: true });
};
