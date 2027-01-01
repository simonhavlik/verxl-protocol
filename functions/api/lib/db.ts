import pg from "pg";

const { Client, types } = pg;

// Parse PostgreSQL NUMERIC (OID 1700) and BIGINT (OID 20) as JavaScript numbers
if (types && typeof types.setTypeParser === "function") {
  types.setTypeParser(1700, (val: string) => (val === null ? 0 : parseFloat(val)));
  types.setTypeParser(20, (val: string) => (val === null ? 0 : parseInt(val, 10)));
}

// PostgreSQL Configuration (strictly isolated to 'verxl' schema)
// Used across Verxl Protocol for non-custodial user balances, api keys, deposits, and usage records.
let _env: any = null;

export function setDbEnv(env: any) {
  if (env) _env = env;
}

export function createPgClient(connStr?: string): pg.Client {
  const hyperdriveStr = _env?.HYPERDRIVE?.connectionString;
  const fallbackStr = _env?.DATABASE_URL;
  const isHyperdrive = Boolean(hyperdriveStr && !connStr);
  const targetStr = connStr || hyperdriveStr || fallbackStr;

  if (!targetStr) {
    throw new Error("Database is not configured: bind HYPERDRIVE or set DATABASE_URL");
  }

  return new Client({
    connectionString: targetStr,
    ssl: isHyperdrive
      ? false
      : {
          rejectUnauthorized: false,
        },
    connectionTimeoutMillis: 7000,
  });
}

/**
 * Run multiple queries on a single PostgreSQL client connection to avoid
 * repeated pure-JS wire handshakes (critical under Cloudflare Workers' 10ms CPU limit).
 */
export async function withPgClient<T>(
  fn: (client: pg.Client) => Promise<T>,
  opts?: { connStr?: string; setSearchPath?: boolean }
): Promise<T> {
  const client = createPgClient(opts?.connStr);
  await client.connect();
  try {
    if (opts?.setSearchPath !== false) {
      await client.query("SET search_path TO verxl, public;");
    }
    return await fn(client);
  } finally {
    try {
      await client.end();
    } catch {
      // ignore close errors
    }
  }
}

/**
 * Execute a query against PostgreSQL in schema 'verxl'.
 * Ensures zero interference with any 'public.*' tables used by other apps.
 */
export async function queryPg<T = any>(
  sql: string,
  params: any[] = [],
  customConnStr?: string
): Promise<T[]> {
  return withPgClient(async (client) => {
    const res = await client.query(sql, params);
    return res.rows as T[];
  }, { connStr: customConnStr, setSearchPath: true });
}

/**
 * Execute a query whose tables are already schema-qualified (e.g. verxl.*),
 * skipping the extra SET search_path round-trip.
 */
export async function queryPgDirect<T = any>(
  sql: string,
  params: any[] = [],
  customConnStr?: string
): Promise<T[]> {
  return withPgClient(async (client) => {
    const res = await client.query(sql, params);
    return res.rows as T[];
  }, { connStr: customConnStr, setSearchPath: false });
}

/**
 * Execute a mutation query (INSERT, UPDATE, DELETE) against PostgreSQL.
 */
export async function execPg(
  sql: string,
  params: any[] = [],
  customConnStr?: string
): Promise<{ rowCount: number }> {
  return withPgClient(async (client) => {
    const res = await client.query(sql, params);
    return { rowCount: res.rowCount ?? 0 };
  }, { connStr: customConnStr, setSearchPath: true });
}

/**
 * Execute a schema-qualified mutation without the extra SET search_path round-trip.
 */
export async function execPgDirect(
  sql: string,
  params: any[] = [],
  customConnStr?: string
): Promise<{ rowCount: number }> {
  return withPgClient(async (client) => {
    const res = await client.query(sql, params);
    return { rowCount: res.rowCount ?? 0 };
  }, { connStr: customConnStr, setSearchPath: false });
}

/**
 * Normalizes SQL queries:
 * 1. Converts ? parameter placeholders to PostgreSQL $1, $2, ...
 * 2. Converts SQLite datetime('now') to PostgreSQL CURRENT_TIMESTAMP
 * 3. Rewrites unqualified table references to explicit 'verxl.<table_name>'
 *    to guarantee 100% data isolation from public tables.
 */
const KNOWN_VERXL_TABLES = [
  "users",
  "api_keys",
  "auth_codes",
  "deposits",
  "providers",
  "payout_requests",
  "usage_records",
  "proposals",
  "dao_stats",
  "votes",
  "sync_logs",
  "chat_conversations",
  "provider_applications",
  "provider_messages",
  "admin_settings",
  "routing_providers",
  "routing_profiles",
  "routing_events",
  "routing_nodes",
  "routing_admin",
  "code_chats",
  "demo_requests",
];
const KNOWN_TABLES_RE = new RegExp(`(?<!verxl\\.)\\b(${KNOWN_VERXL_TABLES.join("|")})\\b`, "gi");

export function normalizeSqlForPostgres(sql: string): string {
  let paramIndex = 1;
  let out = sql.replace(/\?/g, () => `$${paramIndex++}`);
  out = out.replace(/datetime\('now'\)/gi, "CURRENT_TIMESTAMP");
  return out.replace(KNOWN_TABLES_RE, "verxl.$1");
}

/**
 * Clean, drop-in replacement for the old Cloudflare D1 interface.
 * Strictly executes on PostgreSQL (schema: verxl) with zero SQLite / D1 overhead.
 */
export const db = {
  prepare(sql: string) {
    const pgSql = normalizeSqlForPostgres(sql);

    const makeRunner = (params: any[]) => ({
      async first<T = any>(): Promise<T | null> {
        const rows = await queryPgDirect<T>(pgSql, params);
        return rows.length > 0 ? rows[0] : null;
      },
      async all<T = any>(): Promise<{ results: T[] }> {
        const results = await queryPgDirect<T>(pgSql, params);
        return { results };
      },
      async run(): Promise<{ success: boolean; changes: number }> {
        const res = await execPgDirect(pgSql, params);
        return { success: true, changes: res.rowCount };
      },
    });

    return {
      bind(...params: any[]) {
        return makeRunner(params);
      },
      ...makeRunner([]),
    };
  },
};
