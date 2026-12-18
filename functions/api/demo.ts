// Public: which model the free demo runs right now (set by the admin).
import { CORS_HEADERS } from "./lib/auth";
import { demoModel } from "./lib/settings";
export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });
export const onRequestGet: PagesFunction = async () =>
  new Response(JSON.stringify({ model: await demoModel() }), { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=15", ...CORS_HEADERS } });
