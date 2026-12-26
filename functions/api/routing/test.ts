// Check a provider: list its models (and which are free) and optionally send one tiny request to a model.
// The result is stored on the provider so the Console can show availability.
import { CORS_HEADERS } from "../lib/auth";
import { execPg, queryPg } from "../lib/db";
import { ensureSchema, nodeSettings, requireCaller, routingPath, testProvider } from "../lib/routing";
import { CHATGPT_MODELS } from "../lib/chatgpt";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...CORS_HEADERS } });

export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });

export const onRequestPost: PagesFunction = async ({ request, env }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  await ensureSchema();
  const body: any = await request.json().catch(() => ({}));
  const rows = await queryPg<any>("SELECT * FROM routing_providers WHERE id = $1 AND user_id = $2", [String(body.id || ""), caller.userId]);
  const p = rows[0];
  if (!p) return json({ error: "Provider not found." }, 404);
  if (p.preset === "verxl") return json({ result: { at: new Date().toISOString(), note: "verxl models are checked by verxl itself" } });
  if (p.preset === "chatgpt") {
    const result = { at: new Date().toISOString(), models_status: 200, models: CHATGPT_MODELS.map((id) => ({ id, free: false, ctx: null })) };
    await execPg("UPDATE routing_providers SET last_test = $1::jsonb, updated_at = now() WHERE id = $2",
      [JSON.stringify({ at: result.at, models_status: 200, model_count: CHATGPT_MODELS.length, free_count: 0 }), p.id]);
    return json({ result });
  }
  const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : undefined;
  const [path, nodes] = await Promise.all([routingPath(caller.userId), nodeSettings(caller.userId)]);
  const result = await testProvider(env, p, model, { userId: caller.userId, personal: path.personal, nodes });
  const stored = { ...result, models: undefined, model_count: result.models?.length ?? null, free_count: result.models?.filter((m: any) => m.free).length ?? null, tested_model: model || null };
  await execPg("UPDATE routing_providers SET last_test = $1::jsonb, updated_at = now() WHERE id = $2", [JSON.stringify(stored), p.id]);
  return json({ result });
};
