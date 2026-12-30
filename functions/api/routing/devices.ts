// Your devices as route nodes. GET: your settings and your Verxl apps (online or not, last used, calls carried).
// PUT: change the settings (signed in only, not with an API key). DELETE ?id=: forget a device you no longer use.
import { CORS_HEADERS } from "../lib/auth";
import { cleanNodeSettings, ensureSchema, nodeSettings, relayDevices, requireCaller, saveNodeSettings } from "../lib/routing";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS } });

export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });

async function view(env: any, userId: string, forget?: string, overrideSettings?: ReturnType<typeof cleanNodeSettings>) {
  const [settings, dev] = await Promise.all([
    overrideSettings ? Promise.resolve(overrideSettings) : nodeSettings(userId),
    relayDevices(env, userId, forget).catch(() => ({ sticky: null, devices: [], unavailable: true })),
  ]);
  return { settings, ...dev };
}

export const onRequestGet: PagesFunction = async ({ request, env }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  await ensureSchema();
  return json(await view(env, caller.userId));
};

export const onRequestPut: PagesFunction = async ({ request, env }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  if (caller.keyId) return json({ error: "Change this while signed in to verxl.com, not with an API key." }, 403);
  await ensureSchema();
  const body: any = await request.json().catch(() => ({}));
  const next = cleanNodeSettings({ ...(await nodeSettings(caller.userId)), ...body });
  await saveNodeSettings(caller.userId, next);
  return json(await view(env, caller.userId, undefined, next));
};

export const onRequestDelete: PagesFunction = async ({ request, env }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  if (caller.keyId) return json({ error: "Sign in to forget a device." }, 403);
  const id = new URL(request.url).searchParams.get("id") || "";
  if (!/^[a-f0-9]{12}$/.test(id)) return json({ error: "Which device?" }, 400);
  await ensureSchema();
  return json(await view(env, caller.userId, id));
};
