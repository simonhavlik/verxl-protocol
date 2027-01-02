// Per-user chat, memory, MCP, and schedule preferences. Secret API keys
// are encrypted at rest with a key derived from the deployment secret.
import { getJwtSecret } from "./auth";
import { db } from "./db";

export type MemoryProviderId = "honcho" | "mem0" | "supermemory" | "hindsight" | "custom";
export type MemoryBudget = "auto" | "compact" | "standard" | "full";

export interface MemorySettings {
  enabled: boolean;
  provider: MemoryProviderId;
  urls: string[];
  workspace: string;
  peer: string;
  aiPeer: string;
  apiKey: string;
  autoRecall?: boolean;
  autoCapture?: boolean;
  includeProfile?: boolean;
  contextBudget?: MemoryBudget;
  topK?: number;
  dialectic?: boolean;
  captureUrl?: string;
}

const VALID_MEMORY_PROVIDERS = new Set<MemoryProviderId>(["honcho", "mem0", "supermemory", "hindsight", "custom"]);
const VALID_MEMORY_BUDGETS = new Set<MemoryBudget>(["auto", "compact", "standard", "full"]);

export function cleanMemory(raw: any, fallback?: MemorySettings): MemorySettings {
  const fb = fallback || DEFAULT_MEMORY;
  const prov = VALID_MEMORY_PROVIDERS.has(raw?.provider) ? (raw.provider as MemoryProviderId) : fb.provider;
  const budget = VALID_MEMORY_BUDGETS.has(raw?.contextBudget) ? (raw.contextBudget as MemoryBudget) : (fb.contextBudget || "auto");
  const topKNum = Number(raw?.topK);
  const topK = Number.isFinite(topKNum) && topKNum >= 1 ? Math.min(20, Math.round(topKNum)) : (fb.topK || 5);
  return {
    enabled: Boolean(raw?.enabled),
    provider: prov,
    urls: Array.isArray(raw?.urls)
      ? raw.urls.map((u: any) => String(u).trim()).filter(Boolean).slice(0, 6)
      : fb.urls,
    workspace: String(raw?.workspace ?? fb.workspace ?? "").trim().slice(0, 64),
    peer: String(raw?.peer ?? fb.peer ?? "").trim().slice(0, 64),
    aiPeer: String(raw?.aiPeer ?? fb.aiPeer ?? "").trim().slice(0, 64),
    apiKey: typeof raw?.apiKey === "string" ? raw.apiKey.trim().slice(0, 512) : "",
    autoRecall: raw?.autoRecall !== false,
    autoCapture: raw?.autoCapture !== false,
    includeProfile: raw?.includeProfile !== false,
    contextBudget: budget,
    topK,
    dialectic: Boolean(raw?.dialectic),
    captureUrl: typeof raw?.captureUrl === "string" ? raw.captureUrl.trim().slice(0, 500) : "",
  };
}

export interface McpToolSpec {
  name: string;
  description?: string;
  inputSchema?: any;
}

export interface McpConnection {
  name: string;
  url: string;
  enabled?: boolean;
  token?: string;
  hasToken?: boolean;
  tools?: McpToolSpec[];
  lastTestedAt?: number;
}

export function cleanMcpConnections(raw: any[], existing?: McpConnection[]): McpConnection[] {
  const prevByUrl = new Map((existing || []).map((c) => [c.url, c]));
  const out: McpConnection[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item.url !== "string") continue;
    const url = item.url.trim().slice(0, 500);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const prev = prevByUrl.get(url);
    const clearToken = item.clearToken === true;
    const rawToken = typeof item.token === "string" ? item.token.trim().slice(0, 512) : "";
    const token = clearToken ? "" : rawToken || prev?.token || "";
    const tools: McpToolSpec[] | undefined = Array.isArray(item.tools)
      ? item.tools
          .filter((t: any) => t && typeof t.name === "string" && t.name.trim())
          .slice(0, 60)
          .map((t: any) => ({
            name: String(t.name).trim().slice(0, 80),
            ...(typeof t.description === "string" ? { description: t.description.slice(0, 400) } : {}),
            ...(t.inputSchema && typeof t.inputSchema === "object" ? { inputSchema: t.inputSchema } : {}),
          }))
      : prev?.tools;
    out.push({
      name: String(item.name || url).trim().slice(0, 80),
      url,
      enabled: item.enabled !== false,
      ...(token ? { token, hasToken: true } : { hasToken: false }),
      ...(tools ? { tools } : {}),
      ...(Number(item.lastTestedAt) > 0
        ? { lastTestedAt: Number(item.lastTestedAt) }
        : prev?.lastTestedAt
        ? { lastTestedAt: prev.lastTestedAt }
        : {}),
    });
    if (out.length >= 30) break;
  }
  return out;
}

export interface ScheduledTask {
  id: string;
  name: string;
  every_mins: number;
  cwd: string;
  prompt: string;
  model?: string | null;
  enabled: boolean;
  last_run_ms?: number;
}

export interface ChatSettings {
  think: "off" | "low" | "medium" | "high" | "xhigh";
  searchProvider: "firecrawl" | "exa" | "brave" | "custom";
  searchKey: string;
  searchBaseUrl: string;
  searchTool: boolean;
  memory?: MemorySettings;
  mcpConnections?: McpConnection[];
  schedules?: ScheduledTask[];
  fluid?: FluidSettings;
}

/** Code: carry a running chat to another machine when its machine goes offline. */
export interface FluidSettings {
  on: boolean;
  mode: "order" | "hardware";
  order: string[];
}

export function cleanFluid(raw: any): FluidSettings | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  return {
    on: raw.on === true,
    mode: raw.mode === "order" ? "order" : "hardware",
    order: Array.isArray(raw.order) ? raw.order.map((x: any) => String(x).slice(0, 64)).filter(Boolean).slice(0, 30) : [],
  };
}

const SIMON_DEFAULT_MEMORY: MemorySettings = {
  enabled: true,
  provider: "honcho",
  urls: [
    "http://diglett.home.arpa:8000",
    "http://100.64.0.8:8000",
    "https://212.227.211.88:6769",
  ],
  workspace: "hermes",
  peer: "simon",
  aiPeer: "opencode",
  apiKey: "",
  autoRecall: true,
  autoCapture: true,
  includeProfile: true,
  contextBudget: "auto",
  topK: 5,
  dialectic: false,
  captureUrl: "",
};

const DEFAULT_MEMORY: MemorySettings = {
  enabled: false,
  provider: "honcho",
  urls: ["https://api.honcho.dev"],
  workspace: "default",
  peer: "user",
  aiPeer: "assistant",
  apiKey: "",
  autoRecall: true,
  autoCapture: true,
  includeProfile: true,
  contextBudget: "auto",
  topK: 5,
  dialectic: false,
  captureUrl: "",
};

const textEnc = new TextEncoder();
const textDec = new TextDecoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));

let cachedKey: Promise<CryptoKey> | null = null;

const settingsKey = (): Promise<CryptoKey> => {
  if (!cachedKey) {
    cachedKey = (async () => {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        textEnc.encode(`${getJwtSecret()}::verxl-chat-settings-v1`)
      );
      return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
    })();
  }
  return cachedKey;
};

export async function encryptSearchKey(value: string): Promise<string> {
  if (!value) return "";
  const key = await settingsKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, textEnc.encode(value));
  return `v1.${b64(iv)}.${b64(new Uint8Array(cipher))}`;
}

export async function decryptSearchKey(value: string | null): Promise<string> {
  if (!value) return "";
  const [version, ivB64, cipherB64] = value.split(".");
  if (version !== "v1" || !ivB64 || !cipherB64) return "";
  try {
    const key = await settingsKey();
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(ivB64) },
      key,
      unb64(cipherB64)
    );
    return textDec.decode(plain);
  } catch {
    return "";
  }
}

let tableReady = false;

export async function ensureChatSettingsTable(): Promise<void> {
  if (tableReady) return;
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS user_chat_settings (
      user_id TEXT PRIMARY KEY,
      think VARCHAR(8) NOT NULL DEFAULT 'medium',
      search_provider VARCHAR(16) NOT NULL DEFAULT 'firecrawl',
      search_key_enc TEXT,
      search_base_url TEXT,
      search_tool BOOLEAN NOT NULL DEFAULT TRUE,
      extra_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`
  ).run();
  await db.prepare(
    `ALTER TABLE user_chat_settings ADD COLUMN IF NOT EXISTS extra_json JSONB NOT NULL DEFAULT '{}'::jsonb`
  ).run().catch(() => {});
  // Legacy tables created user_id as UUID, which breaks string IDs like usr_simonhavlik.
  await db.prepare(
    `DO $$ DECLARE c RECORD; BEGIN
       IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='user_chat_settings' AND column_name='user_id' AND data_type='uuid') THEN
         FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='user_chat_settings'::regclass AND contype='f' LOOP
           EXECUTE format('ALTER TABLE user_chat_settings DROP CONSTRAINT %I', c.conname);
         END LOOP;
         ALTER TABLE user_chat_settings ALTER COLUMN user_id TYPE TEXT USING user_id::text;
       END IF;
     END $$;`
  ).run().catch(() => {});
  tableReady = true;
}

export const DEFAULT_SETTINGS: ChatSettings = {
  think: "medium",
  searchProvider: "firecrawl",
  searchKey: "",
  searchBaseUrl: "",
  searchTool: true,
  memory: DEFAULT_MEMORY,
  mcpConnections: [],
  schedules: [],
};

export async function readChatSettings(userId: string): Promise<ChatSettings | null> {
  await ensureChatSettingsTable();
  const row = await db
    .prepare(
      "SELECT think, search_provider, search_key_enc, search_base_url, search_tool, extra_json FROM user_chat_settings WHERE user_id = ?"
    )
    .bind(userId)
    .first<any>();
  const defaultMem = userId === "usr_simonhavlik" ? SIMON_DEFAULT_MEMORY : DEFAULT_MEMORY;
  if (!row) {
    if (userId === "usr_simonhavlik") {
      return { ...DEFAULT_SETTINGS, memory: SIMON_DEFAULT_MEMORY };
    }
    return null;
  }
  const extra = row.extra_json && typeof row.extra_json === "object" ? row.extra_json : {};
  const rawMem = extra.memory && typeof extra.memory === "object" ? extra.memory : null;
  const memory: MemorySettings = rawMem
    ? cleanMemory(
        {
          ...rawMem,
          apiKey: rawMem.apiKeyEnc ? await decryptSearchKey(String(rawMem.apiKeyEnc)) : "",
        },
        defaultMem
      )
    : defaultMem;
  const mcpConnections: McpConnection[] = Array.isArray(extra.mcpConnections)
    ? await Promise.all(
        extra.mcpConnections
          .filter((c: any) => c && typeof c.url === "string")
          .slice(0, 30)
          .map(async (c: any) => {
            const decToken = typeof c.tokenEnc === "string" && c.tokenEnc ? await decryptSearchKey(c.tokenEnc) : "";
            return {
              name: String(c.name || c.url).slice(0, 80),
              url: String(c.url).slice(0, 500),
              enabled: c.enabled !== false,
              ...(decToken ? { token: decToken, hasToken: true } : { hasToken: false }),
              ...(Array.isArray(c.tools) ? { tools: c.tools.slice(0, 60) } : {}),
              ...(Number(c.lastTestedAt) > 0 ? { lastTestedAt: Number(c.lastTestedAt) } : {}),
            };
          })
      )
    : [];
  let rawSchedules: any[] = [];
  if (typeof extra.schedulesEnc === "string" && extra.schedulesEnc) {
    try {
      const dec = await decryptSearchKey(extra.schedulesEnc);
      const parsed = JSON.parse(dec || "[]");
      if (Array.isArray(parsed)) rawSchedules = parsed;
    } catch {}
  } else if (Array.isArray(extra.schedules)) {
    rawSchedules = extra.schedules;
  }
  const schedules: ScheduledTask[] = rawSchedules
    .filter((s: any) => s && typeof s.id === "string" && typeof s.prompt === "string")
    .map((s: any) => ({
      id: String(s.id).slice(0, 64),
      name: String(s.name || s.id).slice(0, 80),
      every_mins: Math.max(1, Math.min(43200, Number(s.every_mins) || 60)),
      cwd: String(s.cwd || "").slice(0, 400),
      prompt: String(s.prompt).slice(0, 4000),
      model: s.model ? String(s.model).slice(0, 80) : null,
      enabled: s.enabled !== false,
      last_run_ms: Number(s.last_run_ms) || 0,
    }))
    .slice(0, 50);
  return {
    think: (["off", "low", "medium", "high", "xhigh"].includes(row.think) ? row.think : "medium") as ChatSettings["think"],
    searchProvider: (["firecrawl", "exa", "brave", "custom"].includes(row.search_provider)
      ? row.search_provider
      : "firecrawl") as ChatSettings["searchProvider"],
    searchKey: await decryptSearchKey(row.search_key_enc),
    searchBaseUrl: String(row.search_base_url || ""),
    searchTool: row.search_tool !== false,
    memory,
    mcpConnections,
    schedules,
    fluid: cleanFluid(extra.fluid),
  };
}

export async function writeChatSettings(userId: string, settings: ChatSettings): Promise<void> {
  await ensureChatSettingsTable();
  const encryptedKey = await encryptSearchKey(settings.searchKey.slice(0, 512));
  const extra: Record<string, any> = {};
  if (settings.memory) {
    const m = cleanMemory(settings.memory);
    extra.memory = {
      enabled: m.enabled,
      provider: m.provider,
      urls: m.urls,
      workspace: m.workspace,
      peer: m.peer,
      aiPeer: m.aiPeer,
      apiKeyEnc: m.apiKey ? await encryptSearchKey(m.apiKey) : "",
      autoRecall: m.autoRecall !== false,
      autoCapture: m.autoCapture !== false,
      includeProfile: m.includeProfile !== false,
      contextBudget: m.contextBudget || "auto",
      topK: m.topK || 5,
      dialectic: Boolean(m.dialectic),
      captureUrl: m.captureUrl || "",
    };
  }
  if (Array.isArray(settings.mcpConnections)) {
    extra.mcpConnections = await Promise.all(
      settings.mcpConnections.slice(0, 30).map(async (c) => ({
        name: String(c.name || c.url).slice(0, 80),
        url: String(c.url).slice(0, 500),
        enabled: c.enabled !== false,
        ...(c.token ? { tokenEnc: await encryptSearchKey(c.token.slice(0, 512)) } : {}),
        ...(Array.isArray(c.tools) ? { tools: c.tools.slice(0, 60) } : {}),
        ...(Number(c.lastTestedAt) > 0 ? { lastTestedAt: Number(c.lastTestedAt) } : {}),
      }))
    );
  }
  if (Array.isArray(settings.schedules)) {
    // Encrypt schedule prompts, paths, and names at rest in Postgres
    extra.schedulesEnc = await encryptSearchKey(JSON.stringify(settings.schedules.slice(0, 50)));
  }
  const fluid = cleanFluid(settings.fluid);
  if (fluid) extra.fluid = fluid;
  await db
    .prepare(
      `INSERT INTO user_chat_settings
        (user_id, think, search_provider, search_key_enc, search_base_url, search_tool, extra_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?::jsonb, CURRENT_TIMESTAMP)
       ON CONFLICT (user_id) DO UPDATE SET
         think = EXCLUDED.think,
         search_provider = EXCLUDED.search_provider,
         search_key_enc = EXCLUDED.search_key_enc,
         search_base_url = EXCLUDED.search_base_url,
         search_tool = EXCLUDED.search_tool,
         extra_json = EXCLUDED.extra_json,
         updated_at = CURRENT_TIMESTAMP`
    )
    .bind(
      userId,
      settings.think,
      settings.searchProvider,
      encryptedKey,
      settings.searchBaseUrl.slice(0, 500),
      settings.searchTool,
      JSON.stringify(extra)
    )
    .run();
}
