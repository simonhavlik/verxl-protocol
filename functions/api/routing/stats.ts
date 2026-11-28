// Routing statistics for the signed-in user: per model, provider, app and profile, plus an hourly timeline.
import { CORS_HEADERS } from "../lib/auth";
import { ensureSchema, requireCaller, routingStats } from "../lib/routing";

export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });

export const onRequestGet: PagesFunction = async ({ request }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  await ensureSchema();
  const hours = Number(new URL(request.url).searchParams.get("hours") || 24);
  const stats = await routingStats(caller.userId, Number.isFinite(hours) ? hours : 24);
  return new Response(JSON.stringify(stats), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS },
  });
};
