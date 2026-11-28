// Hidden admin switches for routing. GET tells anyone whether they are the admin (and, if so, the settings);
// PUT lets the admin take presets off verxl's servers. A disabled preset still works for its users from Verxl chat
// and the Verxl app, where the request leaves from their own device.
import { CORS_HEADERS } from "../lib/auth";
import { PRESETS, adminSettings, ensureSchema, isAdmin, requireCaller, saveAdminSettings } from "../lib/routing";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS } });

export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });

export const onRequestGet: PagesFunction = async ({ request }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  await ensureSchema();
  if (caller.keyId || !(await isAdmin(caller.userId))) return json({ is_admin: false });
  return json({ is_admin: true, ...(await adminSettings()), presets: Object.fromEntries(Object.entries(PRESETS).map(([k, v]) => [k, v.name])) });
};

export const onRequestPut: PagesFunction = async ({ request }) => {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  await ensureSchema();
  if (caller.keyId || !(await isAdmin(caller.userId))) return json({ error: "Not found." }, 404);
  const body: any = await request.json().catch(() => ({}));
  const list = Array.isArray(body.disabled_presets) ? body.disabled_presets.map(String).filter((p: string) => PRESETS[p] && p !== "custom") : [];
  const next = { disabled_presets: [...new Set<string>(list)] };
  await saveAdminSettings(next);
  return json({ is_admin: true, ...next });
};
