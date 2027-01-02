import { CORS_HEADERS, verifySessionToken } from "../lib/auth";
import { withPgClient } from "../lib/db";

interface Env {}

export const onRequestOptions: PagesFunction<Env> = async () => {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
};

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const { request } = context;

  const authHeader = request.headers.get("Authorization");
  const token = authHeader && authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (!token) {
    return new Response(JSON.stringify({ error: "Missing authorization token" }), {
      status: 401,
      headers: { "Content-Type": "application/json", ...CORS_HEADERS },
    });
  }

  const payload = await verifySessionToken(token);
  if (!payload || !payload.sub) {
    return new Response(JSON.stringify({ error: "Invalid or expired session token" }), {
      status: 401,
      headers: { "Content-Type": "application/json", ...CORS_HEADERS },
    });
  }

  const result = await withPgClient(async (client) => {
    const userRes = await client.query(
      "SELECT id, email, password_hash, two_factor_enabled, wallet_address, balance_usd, total_deposited_usd, total_spent_usd FROM verxl.users WHERE id = $1",
      [payload.sub]
    );
    const user = userRes.rows[0];
    if (!user) return null;

    const [secRes, keysRes, recentUsageRes, usageSummaryRes, modelBreakdownRes, localUsageRes] = await Promise.all([
      client
        .query("SELECT require_password_with_email FROM verxl.user_security_settings WHERE user_id = $1", [user.id])
        .catch(() => ({ rows: [] as any[] })),
      client.query(
        `SELECT k.id, k.key_prefix, k.name, k.is_active, k.created_at,
                k.total_spent_usd,
                COUNT(u.id) AS request_count,
                COALESCE(SUM(u.prompt_tokens + u.completion_tokens), 0) AS total_tokens,
                COALESCE(SUM(u.total_cost_usd), 0) AS usage_spent_usd
         FROM verxl.api_keys k
         LEFT JOIN verxl.usage_records u ON u.api_key_id = k.id
         WHERE k.user_id = $1
         GROUP BY k.id, k.key_prefix, k.name, k.is_active, k.created_at, k.total_spent_usd
         ORDER BY k.created_at DESC`,
        [user.id]
      ),
      client.query(
        `SELECT id, model, prompt_tokens, completion_tokens, total_cost_usd, protocol_fee_usd, created_at
           FROM verxl.usage_records
          WHERE user_id = $1
          ORDER BY created_at DESC
          LIMIT 50`,
        [user.id]
      ),
      client.query(
        `SELECT COUNT(*)::int AS total_calls,
                COALESCE(SUM(prompt_tokens), 0)::bigint AS total_prompt_tokens,
                COALESCE(SUM(completion_tokens), 0)::bigint AS total_completion_tokens,
                COALESCE(SUM(total_cost_usd), 0)::float AS total_cost_usd,
                COALESCE(SUM(protocol_fee_usd), 0)::float AS total_fee_usd
           FROM verxl.usage_records
          WHERE user_id = $1`,
        [user.id]
      ),
      client.query(
        `SELECT model,
                COUNT(*)::int AS calls,
                COALESCE(SUM(prompt_tokens), 0)::bigint AS prompt_tokens,
                COALESCE(SUM(completion_tokens), 0)::bigint AS completion_tokens,
                COALESCE(SUM(total_cost_usd), 0)::float AS cost_usd
           FROM verxl.usage_records
          WHERE user_id = $1
          GROUP BY model
          ORDER BY cost_usd DESC, calls DESC
          LIMIT 20`,
        [user.id]
      ),
      client
        .query(
          `SELECT COUNT(*)::int AS calls,
                  COALESCE(SUM(payout_usd), 0)::float AS earned_usd,
                  COALESCE(SUM(payout_usd) FILTER (WHERE at > now() - interval '1 day'), 0)::float AS earned_24h_usd,
                  COALESCE(SUM(prompt_tokens + completion_tokens), 0)::bigint AS tokens
             FROM verxl.local_usage
            WHERE provider_id = $1 AND caller_id <> $1`,
          [user.id]
        )
        .catch(() => ({ rows: [] as any[] })),
    ]);

    return {
      user,
      requirePasswordWithEmail: Boolean(secRes.rows[0]?.require_password_with_email),
      keys: keysRes.rows || [],
      recentUsage: recentUsageRes.rows || [],
      usageSummary: usageSummaryRes.rows[0] || null,
      modelBreakdown: modelBreakdownRes.rows || [],
      localEarnings: localUsageRes.rows[0] || null,
    };
  }, { setSearchPath: false });

  if (!result) {
    return new Response(JSON.stringify({ error: "User not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json", ...CORS_HEADERS },
    });
  }

  const { user, requirePasswordWithEmail, keys, recentUsage, usageSummary, modelBreakdown, localEarnings } = result;

  return new Response(
    JSON.stringify({
      user: {
        id: user.id,
        email: user.email,
        wallet_address: user.wallet_address,
        balance_usd: Number(user.balance_usd || 0),
        total_deposited_usd: Number(user.total_deposited_usd || 0),
        total_spent_usd: Number(user.total_spent_usd || 0),
        has_active_key: keys.some((k: any) => k.is_active === 1 || k.is_active === true),
        has_password: Boolean(user.password_hash),
        two_factor_enabled: Boolean(user.two_factor_enabled),
        require_password_with_email: requirePasswordWithEmail,
        has_linked_email: Boolean(user.email && !user.email.endsWith("@web3.verxl.user")),
        is_admin:
          user.email?.toLowerCase() === "me@simonhavlik.com" ||
          user.wallet_address?.toLowerCase() === "0x14f10a865e277c0b1949e18dd9856602db11742b" ||
          user.wallet_address?.toLowerCase() === "0x9b64203878f24eb0cdf55c8c6fa7d08ba0cf77e5",
      },
      keys: keys.map((k: any) => ({
        ...k,
        spend_limit_usd: Number(k.spend_limit_usd || 0),
        total_spent_usd: Number(k.usage_spent_usd || k.total_spent_usd || 0),
        total_tokens: Number(k.total_tokens || 0),
        request_count: Number(k.request_count || 0),
      })),
      usage: recentUsage.map((u: any) => ({
        ...u,
        prompt_tokens: Number(u.prompt_tokens || 0),
        completion_tokens: Number(u.completion_tokens || 0),
        total_cost_usd: Number(u.total_cost_usd || 0),
        protocol_fee_usd: Number(u.protocol_fee_usd || 0),
      })),
      usage_summary: {
        total_calls: Number(usageSummary?.total_calls || 0),
        total_prompt_tokens: Number(usageSummary?.total_prompt_tokens || 0),
        total_completion_tokens: Number(usageSummary?.total_completion_tokens || 0),
        total_cost_usd: Number(usageSummary?.total_cost_usd || 0),
        total_fee_usd: Number(usageSummary?.total_fee_usd || 0),
        by_model: modelBreakdown.map((m: any) => ({
          model: String(m.model || "unknown"),
          calls: Number(m.calls || 0),
          prompt_tokens: Number(m.prompt_tokens || 0),
          completion_tokens: Number(m.completion_tokens || 0),
          cost_usd: Number(m.cost_usd || 0),
        })),
      },
      local_earnings: {
        calls: Number(localEarnings?.calls || 0),
        earned_usd: Number(localEarnings?.earned_usd || 0),
        earned_24h_usd: Number(localEarnings?.earned_24h_usd || 0),
        tokens: Number(localEarnings?.tokens || 0),
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS } }
  );
};
