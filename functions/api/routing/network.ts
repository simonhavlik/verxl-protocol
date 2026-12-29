// Admin only: the verxl network's own model router (node1) — every free and local model it tries, whether each
// still answers, and which free models the rotator found dead. node1's /stats needs the node1 key from outside,
// so it is fetched here with the Pages secret NODE1_API_KEY and never reaches the browser.
import { CORS_HEADERS } from "../lib/auth";
import { isAdmin, requireCaller } from "../lib/routing";

const JSON_HEADERS = { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS };

export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });

export const onRequestGet: PagesFunction = async ({ request, env }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  if (caller.keyId || !(await isAdmin(caller.userId))) {
    return new Response(JSON.stringify({ error: "admin only" }), { status: 403, headers: JSON_HEADERS });
  }
  const hours = Math.max(1, Math.min(168, Number(new URL(request.url).searchParams.get("hours") || 168) || 168));
  try {
    const r = await fetch(`https://node1.verxl.com/stats?hours=${hours}`, {
      headers: { Authorization: `Bearer ${(env as any)?.NODE1_API_KEY || ""}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error(`node1 answered HTTP ${r.status}`);
    const s: any = await r.json();
    // Keep only what the console shows; drop app names' raw request lists and internal telemetry.
    return new Response(JSON.stringify({
      updated: s.updated, hours: s.hours,
      models: (s.models || []).map((m: any) => ({
        model: m.model, provider: m.provider, attempts: m.attempts, ok: m.ok, success_rate: m.success_rate,
        ttft_median: m.ttft_median, health: m.health, status: m.status, status_reason: m.status_reason,
        last_ok: m.last_ok, last_fail: m.last_fail ? { t: m.last_fail.t, outcome: m.last_fail.outcome } : null,
      })),
      routes: s.routes, timeline: s.timeline, daily: s.daily, alerts: s.alerts || [],
      availability: s.availability, cooldowns_min: s.cooldowns_min,
    }), { headers: JSON_HEADERS });
  } catch (e: any) {
    return new Response(JSON.stringify({ error: `Couldn't reach node1: ${e?.message || e}` }), { status: 502, headers: JSON_HEADERS });
  }
};
