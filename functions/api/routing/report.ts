// The Verxl chat/app reports how an app-only step it ran on the user's device went, so it shows in the stats.
import { CORS_HEADERS } from "../lib/auth";
import { appOf, ensureSchema, listProviders, logEvent, requireCaller } from "../lib/routing";

const OUTCOMES = new Set(["ok", "error", "timeout", "rate_limited", "auth", "bad_answer", "blocked"]);

export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });

export const onRequestPost: PagesFunction = async ({ request }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  await ensureSchema();
  const b: any = await request.json().catch(() => ({}));
  const [providerId, ...rest] = String(b.id || "").split(":");
  const model = rest.join(":");
  const own = (await listProviders(caller.userId)).some((p) => p.id === providerId);
  if (!own || !model) return new Response(JSON.stringify({ error: "Unknown step." }), { status: 400, headers: { "Content-Type": "application/json", ...CORS_HEADERS } });
  const outcome = OUTCOMES.has(b.outcome) ? b.outcome : "error";
  await logEvent({
    userId: caller.userId, keyId: caller.keyId, app: appOf(request, caller), profile: String(b.route || "").slice(0, 48), providerId, model,
    outcome, status: Number.isFinite(Number(b.status)) ? Number(b.status) : null,
    latencyMs: Number.isFinite(Number(b.latency_ms)) ? Math.round(Number(b.latency_ms)) : null,
    detail: `${String(b.via || "device").slice(0, 20)}${b.detail ? ": " + String(b.detail).slice(0, 140) : ""}`,
  });
  return new Response(null, { status: 204, headers: CORS_HEADERS });
};
