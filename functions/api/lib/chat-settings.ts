// Per-user chat, memory, MCP, and schedule preferences. Secret API keys
// are encrypted at rest with a key derived from the deployment secret.
import { getJwtSecret } from "./auth";
import { db } from "./db";

export interface MemorySettings {
  enabled: boolean;
  provider: "honcho" | "custom";
  urls: string[];
  workspace: string;
  peer: string;
  aiPeer: string;
  apiKey: string;
}

export interface McpConnection {
  name: string;
  url: string;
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
};

const DEFAULT_MEMORY: MemorySettings = {
  enabled: false,
  provider: "honcho",
  urls: [],
  workspace: "default",
  peer: "user",
  aiPeer: "assistant",
  apiKey: "",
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
    ? {
        enabled: Boolean(rawMem.enabled),
        provider: rawMem.provider === "custom" ? "custom" : "honcho",
        urls: Array.isArray(rawMem.urls) ? rawMem.urls.map(String).filter(Boolean).slice(0, 6) : defaultMem.urls,
        workspace: String(rawMem.workspace || defaultMem.workspace).slice(0, 64),
        peer: String(rawMem.peer || defaultMem.peer).slice(0, 64),
        aiPeer: String(rawMem.aiPeer || defaultMem.aiPeer).slice(0, 64),
        apiKey: rawMem.apiKeyEnc ? await decryptSearchKey(String(rawMem.apiKeyEnc)) : "",
      }
    : defaultMem;
  const mcpConnections: McpConnection[] = Array.isArray(extra.mcpConnections)
    ? extra.mcpConnections
        .filter((c: any) => c && typeof c.url === "string")
        .map((c: any) => ({ name: String(c.name || c.url).slice(0, 80), url: String(c.url).slice(0, 500) }))
        .slice(0, 30)
    : [];
  const schedules: ScheduledTask[] = Array.isArray(extra.schedules)
    ? extra.schedules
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
        .slice(0, 50)
    : [];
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
  };
}

export async function writeChatSettings(userId: string, settings: ChatSettings): Promise<void> {
  await ensureChatSettingsTable();
  const encryptedKey = await encryptSearchKey(settings.searchKey.slice(0, 512));
  const extra: Record<string, any> = {};
  if (settings.memory) {
    extra.memory = {
      enabled: Boolean(settings.memory.enabled),
      provider: settings.memory.provider === "custom" ? "custom" : "honcho",
      urls: (settings.memory.urls || []).map((u) => String(u).trim()).filter(Boolean).slice(0, 6),
      workspace: String(settings.memory.workspace || "").trim().slice(0, 64),
      peer: String(settings.memory.peer || "").trim().slice(0, 64),
      aiPeer: String(settings.memory.aiPeer || "").trim().slice(0, 64),
      apiKeyEnc: settings.memory.apiKey ? await encryptSearchKey(settings.memory.apiKey.slice(0, 512)) : "",
    };
  }
  if (Array.isArray(settings.mcpConnections)) {
    extra.mcpConnections = settings.mcpConnections.slice(0, 30);
  }
  if (Array.isArray(settings.schedules)) {
    extra.schedules = settings.schedules.slice(0, 50);
  }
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
