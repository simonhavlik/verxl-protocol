// Where the Code relay is (it only passes messages between a person's own devices; code runs on their computer).
import { CORS_HEADERS } from "../lib/auth";
import { requireCaller } from "../lib/routing";

export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });

export const onRequestGet: PagesFunction<{ RELAY_URL?: string }> = async ({ request, env }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  return new Response(JSON.stringify({ url: caller.keyId ? null : env.RELAY_URL || null }), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS },
  });
};
