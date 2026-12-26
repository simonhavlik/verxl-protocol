// Live models across the caller's personal routing providers (BYOK, ChatGPT sign-in, self-hosted local servers).
// Used by the "Choose model" browser so users can pick any specific provider + model directly without making a route.
import { CORS_HEADERS } from "../lib/auth";
import { CHATGPT_MODELS } from "../lib/chatgpt";
import { execPg, queryPg } from "../lib/db";
import {
  decryptSecret,
  ensureSchema,
  isLocalBaseUrl,
  listProviders,
  nodeSettings,
  providerFetch,
  requireCaller,
  routingPath,
  type Out,
  type ProviderRow,
} from "../lib/routing";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store", ...CORS_HEADERS },
  });

export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });

function hostOf(u: string): string {
  try {
    return new URL(u).host;
  } catch {
    return u;
  }
}

async function fetchModelsFor(env: any, p: ProviderRow, out: Out, known: string[]) {
  const host = hostOf(p.base_url);
  if (p.preset === "chatgpt") {
    const models = CHATGPT_MODELS.map((id) => ({ id, ctx: null as number | null, free: false, live: true }));
    return { id: p.id, name: p.name, preset: p.preset, base_url: p.base_url, host, online: Boolean(p.api_key_enc), error: null as string | null, models };
  }
  const key = await decryptSecret(env, p.api_key_enc).catch(() => null);
  const headers: Record<string, string> = { "User-Agent": "verxl-router/1.0 (+https://verxl.com)" };
  if (key) headers.Authorization = `Bearer ${key}`;
  const base = p.base_url.replace(/\/+$/, "");
  const local = p.preset === "local" || isLocalBaseUrl(p.base_url);
  const seen = new Map<string, { id: string; ctx: number | null; free: boolean; live: boolean }>();
  let online = false;
  let error: string | null = null;
  try {
    const url = base + "/models";
    const init = { method: "GET", headers, signal: AbortSignal.timeout(4500) };
    const r = local ? (await providerFetch(env, url, init, out, true)).res : await fetch(url, init);
    if (r.ok) {
      online = true;
      const j: any = await r.json().catch(() => ({}));
      const list = Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : Array.isArray(j) ? j : [];
      for (const m of list.slice(0, 400)) {
        const id = String(m?.id || m?.model || m?.name || "").trim();
        if (!id) continue;
        seen.set(id, {
          id,
          ctx: Number(m?.context_length || m?.max_model_len || 0) || null,
          free: Boolean(m?.isFree || /:free$|\/free$|-free$/.test(id)),
          live: true,
        });
      }
    } else {
      error = `HTTP ${r.status}`;
    }
  } catch (e: any) {
    error = e?.name === "TimeoutError" || e?.name === "AbortError" ? "timed out" : String(e?.message || e).slice(0, 80);
  }
  // Keep any models previously cached on this provider or referenced in the user's routes so offline local providers still list their models.
  const cached: string[] = Array.isArray(p.last_test?.cached_models) ? p.last_test.cached_models.map(String) : [];
  for (const id of [...known, ...cached]) {
    if (id && !seen.has(id)) seen.set(id, { id, ctx: null, free: false, live: false });
  }
  const models = [...seen.values()];
  // Remember models seen on local/small providers so they stay listed even when temporarily turned off.
  if (online && models.length > 0 && models.length <= 50) {
    const ids = models.map((m) => m.id);
    if (JSON.stringify(ids) !== JSON.stringify(cached)) {
      const nextTest = { ...(p.last_test && typeof p.last_test === "object" ? p.last_test : {}), cached_models: ids };
      execPg("UPDATE routing_providers SET last_test = $1::jsonb WHERE id = $2", [JSON.stringify(nextTest), p.id]).catch(() => {});
    }
  }
  return { id: p.id, name: p.name, preset: p.preset, base_url: p.base_url, host, online, error, models };
}

export const onRequestGet: PagesFunction = async ({ request, env }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  await ensureSchema();
  const [providers, profiles, path, nodes] = await Promise.all([
    listProviders(caller.userId),
    queryPg<{ steps: any[] }>("SELECT steps FROM routing_profiles WHERE user_id = $1", [caller.userId]),
    routingPath(caller.userId),
    nodeSettings(caller.userId),
  ]);
  const knownByProv = new Map<string, Set<string>>();
  for (const pr of profiles) {
    for (const s of pr.steps || []) {
      if (!s?.provider_id || !s?.model) continue;
      if (!knownByProv.has(s.provider_id)) knownByProv.set(s.provider_id, new Set());
      knownByProv.get(s.provider_id)!.add(String(s.model));
    }
  }
  const out: Out = { userId: caller.userId, personal: path.personal, nodes };
  const active = providers.filter((p) => !p.disabled && p.preset !== "verxl");
  const list = await Promise.all(active.map((p) => fetchModelsFor(env, p, out, [...(knownByProv.get(p.id) || [])])));
  return json({ providers: list, updated: new Date().toISOString() });
};
