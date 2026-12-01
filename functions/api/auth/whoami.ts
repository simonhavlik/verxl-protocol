// Cheap identity check for the Code relay: verifies the session token's signature and expiry only.
// No database work, so it stays far below the Workers CPU limit even when called often.
import { CORS_HEADERS, verifySessionToken } from "../lib/auth";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS } });

export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });

export const onRequestGet: PagesFunction = async ({ request }) => {
  const auth = request.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token.startsWith("vtok_")) return json({ error: "Sign in again." }, 401);
  const payload = await verifySessionToken(token);
  if (!payload?.sub) return json({ error: "Sign in again." }, 401);
  return json({ user: { id: String(payload.sub) }, exp: payload.exp || null });
};
