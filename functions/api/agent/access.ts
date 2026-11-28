// Verxl Code: where the coding agent (pi) can run for this person. On a computer the Verxl desktop app runs it
// locally; in a browser or on a phone it needs a hosted sandbox, offered to the admin and the people on the
// admin's personal-routing list. The sandbox server asks this same endpoint to check a token.
import { CORS_HEADERS } from "../lib/auth";
import { ensureSchema, requireCaller, routingPath } from "../lib/routing";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS } });

export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });

export const onRequestGet: PagesFunction<{ AGENT_URL?: string }> = async ({ request, env }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  await ensureSchema();
  const path = caller.keyId ? { admin: false, personal: false } : await routingPath(caller.userId);
  const allowed = Boolean((path.admin || path.personal) && env.AGENT_URL);
  return json({
    user_id: caller.userId,
    remote: { allowed, url: allowed ? env.AGENT_URL : null },
  });
};
