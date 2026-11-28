// Sign in to a subscription service (ChatGPT for now) and keep it as one of the user's routing providers.
// POST {action:"start", service:"chatgpt"} -> a code to enter at auth.openai.com/codex/device
// POST {action:"poll", service, device_auth_id, user_code, provider_id?} -> {pending:true} until approved, then
//   creates the provider (or refreshes the sign-in on provider_id) with the tokens encrypted.
import { CORS_HEADERS } from "../lib/auth";
import { execPg, queryPg } from "../lib/db";
import { ensureSchema, encryptSecret, newId, requireCaller } from "../lib/routing";
import { ChatGPTError, emailOf, pollDeviceLogin, startDeviceLogin } from "../lib/chatgpt";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...CORS_HEADERS } });

export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });

export const onRequestPost: PagesFunction = async ({ request, env }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  await ensureSchema();
  const body: any = await request.json().catch(() => ({}));
  if (body.service !== "chatgpt") return json({ error: "Only ChatGPT sign-in is available." }, 400);
  try {
    if (body.action === "start") {
      return json(await startDeviceLogin());
    }
    if (body.action === "poll") {
      const tokens = await pollDeviceLogin(String(body.device_auth_id || ""), String(body.user_code || ""));
      if (!tokens) return json({ pending: true });
      const enc = await encryptSecret(env, JSON.stringify(tokens));
      const email = emailOf(tokens);
      const tag = (tokens.account_id || "").slice(-4) || null;
      if (body.provider_id) {
        const res = await execPg(
          "UPDATE routing_providers SET api_key_enc = $1, key_last4 = $2, updated_at = now() WHERE id = $3 AND user_id = $4 AND preset = 'chatgpt'",
          [enc, tag, String(body.provider_id), caller.userId]);
        if (!res.rowCount) return json({ error: "Provider not found." }, 404);
        return json({ provider_id: body.provider_id, signed_in_as: email });
      }
      const id = newId("prov");
      await execPg(
        `INSERT INTO routing_providers (id, user_id, name, preset, base_url, api_key_enc, key_last4, per_min, per_hour, per_day)
         VALUES ($1,$2,$3,'chatgpt',$4,$5,$6,4,40,300)`,
        [id, caller.userId, email ? `ChatGPT (${email})`.slice(0, 60) : "ChatGPT", "https://chatgpt.com/backend-api/codex", enc, tag]);
      const rows = await queryPg("SELECT id, name FROM routing_providers WHERE id = $1", [id]);
      return json({ provider_id: id, name: rows[0]?.name, signed_in_as: email }, 201);
    }
    return json({ error: "Unknown action." }, 400);
  } catch (e: any) {
    const status = e instanceof ChatGPTError ? 502 : 500;
    return json({ error: String(e?.message || e).slice(0, 200) }, status);
  }
};
