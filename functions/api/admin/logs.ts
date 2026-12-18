// Admin only: the logs. ?type=demo (free demo, full question and answer) | usage (billed calls) | routing (route steps)
// | shared (calls served by people sharing models). &q= filters text, &before= pages back (id or ISO time), &limit<=200.
import { CORS_HEADERS } from "../lib/auth";
import { queryPg } from "../lib/db";
import { verifyAdminUser } from "./lib";

const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS } });
export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });

export const onRequestGet: PagesFunction = async ({ request }) => {
  const admin = await verifyAdminUser(request);
  if (!admin.isAdmin) return admin.errorResponse!;
  const u = new URL(request.url);
  const type = u.searchParams.get("type") || "demo";
  const q = (u.searchParams.get("q") || "").trim();
  const before = u.searchParams.get("before");
  const limit = Math.max(1, Math.min(200, Number(u.searchParams.get("limit")) || 50));
  const like = q ? `%${q}%` : null;
  try {
    if (type === "demo") {
      const rows = await queryPg<any>(
        `SELECT id, created_at, ip, country, city, site, origin, user_agent, model, prompt, response, outcome FROM verxl.demo_requests
          WHERE ($1::bigint IS NULL OR id < $1::bigint) AND ($2::text IS NULL OR prompt ILIKE $2 OR response ILIKE $2 OR ip ILIKE $2 OR model ILIKE $2)
          ORDER BY id DESC LIMIT $3`, [before && /^\d+$/.test(before) ? before : null, like, limit]);
      const stats = await queryPg<any>(`SELECT count(*)::int AS total, count(*) FILTER (WHERE created_at > now() - interval '1 day')::int AS day,
          count(DISTINCT ip) FILTER (WHERE created_at > now() - interval '1 day')::int AS ips_day FROM verxl.demo_requests`);
      return json({ type, rows, stats: stats[0], next: rows.length === limit ? String(rows[rows.length - 1].id) : null });
    }
    if (type === "usage") {
      const rows = await queryPg<any>(
        `SELECT r.id, r.created_at, u.email, u.wallet_address, r.api_key_id, r.provider_id, r.model, r.prompt_tokens, r.completion_tokens,
                r.total_cost_usd::float AS cost, r.protocol_fee_usd::float AS fee
           FROM usage_records r LEFT JOIN users u ON u.id = r.user_id
          WHERE ($1::timestamptz IS NULL OR r.created_at < $1::timestamptz) AND ($2::text IS NULL OR r.model ILIKE $2 OR u.email ILIKE $2 OR r.provider_id ILIKE $2)
          ORDER BY r.created_at DESC LIMIT $3`, [before && !/^\d+$/.test(before) ? before : null, like, limit]);
      return json({ type, rows, next: rows.length === limit ? new Date(rows[rows.length - 1].created_at).toISOString() : null });
    }
    if (type === "routing") {
      const rows = await queryPg<any>(
        `SELECT e.*, u.email FROM routing_events e LEFT JOIN users u ON u.id = e.user_id
          WHERE ($1::bigint IS NULL OR e.id < $1::bigint) AND ($2::text IS NULL OR e.profile ILIKE $2 OR e.provider_id ILIKE $2 OR u.email ILIKE $2 OR e.app ILIKE $2)
          ORDER BY e.id DESC LIMIT $3`, [before && /^\d+$/.test(before) ? before : null, like, limit]);
      return json({ type, rows, next: rows.length === limit ? String(rows[rows.length - 1].id) : null });
    }
    if (type === "shared") {
      const rows = await queryPg<any>(
        `SELECT l.id, l.at AS created_at, l.model_id, c.email AS caller, p.email AS provider, l.device, l.prompt_tokens, l.completion_tokens,
                l.cost_usd::float AS cost, l.payout_usd::float AS payout, l.ms
           FROM local_usage l LEFT JOIN users c ON c.id = l.caller_id LEFT JOIN users p ON p.id = l.provider_id
          WHERE ($1::bigint IS NULL OR l.id < $1::bigint) AND ($2::text IS NULL OR l.model_id ILIKE $2 OR c.email ILIKE $2 OR p.email ILIKE $2 OR l.device ILIKE $2)
          ORDER BY l.id DESC LIMIT $3`, [before && /^\d+$/.test(before) ? before : null, like, limit]);
      return json({ type, rows, next: rows.length === limit ? String(rows[rows.length - 1].id) : null });
    }
    return json({ error: "Unknown log type." }, 400);
  } catch (e: any) {
    return json({ error: String(e?.message || e), rows: [] }, /does not exist/.test(String(e?.message)) ? 200 : 500);
  }
};
