// Site settings the admin can change at runtime (e.g. which model the free demo runs). One row per key, JSON value.
import { db } from "./db";

let ready = false;
const cache = new Map<string, { v: any; at: number }>();
async function ensure() {
  if (ready) return;
  await db.prepare("CREATE TABLE IF NOT EXISTS admin_settings (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())").run();
  ready = true;
}
export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const c = cache.get(key);
  if (c && Date.now() - c.at < 15000) return c.v as T;
  try {
    await ensure();
    const row = await db.prepare("SELECT value FROM admin_settings WHERE key = ?").bind(key).first<{ value: any }>();
    const v = row ? (typeof row.value === "string" ? JSON.parse(row.value) : row.value) : fallback;
    cache.set(key, { v, at: Date.now() });
    return v as T;
  } catch { return fallback; }
}
export async function setSetting(key: string, value: unknown) {
  await ensure();
  await db.prepare("INSERT INTO admin_settings (key, value, updated_at) VALUES (?, ?::jsonb, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()").bind(key, JSON.stringify(value)).run();
  cache.set(key, { v: value, at: Date.now() });
}
export const DEFAULT_DEMO_MODEL = "bonsai-2.5-27b";
export const demoModel = () => getSetting<string>("demo_model", DEFAULT_DEMO_MODEL);
/** Bonsai's price in USD per 1M tokens, set by the admin. 0 = free (and no balance needed). */
export const bonsaiPrice = () => getSetting<{ in: number; out: number }>("bonsai_price", { in: 0, out: 0 });
