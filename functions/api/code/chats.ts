// Verxl Code chats, kept online so every device sees them. Title, folder and conversation are encrypted with AES-256-GCM
// before they reach the database (the same server-held key as provider keys); only which machine ran a chat, its size
// and times are stored in the clear. Signed-in sessions only, never API keys.
//   GET            -> { chats: [{ id, device_id, device_name, title, folder, session_path, size, updated_at }] }
//   GET ?id=       -> { chat: { ...meta, items } }
//   PUT            <- { id, device_id, device_name, title, folder, session_path, items, stub?, updated_at? }
//                     stub: a session the machine has but never sent; listed so every device sees it, never overwrites a saved chat
//   PATCH          <- { id, pinned?, group? }   pin it or put it in a group (the group name is encrypted)
//   DELETE ?id=
import { CORS_HEADERS } from "../lib/auth";
import { decryptSecret, encryptSecret, ensureSchema, requireCaller } from "../lib/routing";
import { execPg, queryPg } from "../lib/db";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...CORS_HEADERS } });
const MAX = 3 * 1024 * 1024;
const idOk = (id: string) => /^[A-Za-z0-9_-]{6,80}$/.test(id);

async function session(request: Request) {
  const caller = await requireCaller(request);
  if (caller instanceof Response) return caller;
  if (caller.keyId) return json({ error: "Code chats need a signed-in session." }, 403);
  await ensureSchema();
  return caller;
}
const grpOf = async (env: any, enc: string) => { if (!enc) return ""; try { return (await decryptSecret(env, enc)) || ""; } catch { return ""; } };
const meta = async (env: any, enc: string) => { try { return JSON.parse((await decryptSecret(env, enc)) || "{}"); } catch { return {}; } };

export const onRequestOptions: PagesFunction = async () => new Response(null, { status: 204, headers: CORS_HEADERS });

export const onRequestGet: PagesFunction = async ({ request, env }) => {
  const c = await session(request);
  if (c instanceof Response) return c;
  const id = new URL(request.url).searchParams.get("id");
  if (id) {
    const rows = await queryPg<any>("SELECT id, device_id, device_name, meta_enc, content_enc, size, updated_at FROM code_chats WHERE user_id = $1 AND id = $2", [c.userId, id]);
    const r = rows[0];
    if (!r) return json({ error: "Not found." }, 404);
    const m = await meta(env, r.meta_enc);
    const rawContent = JSON.parse((await decryptSecret(env, r.content_enc)) || "[]");
    if (rawContent && typeof rawContent === "object" && rawContent.e2ee && typeof rawContent.ciphertext === "string") {
      return json({
        chat: {
          id: r.id, device_id: r.device_id, device_name: r.device_name, size: r.size, updated_at: r.updated_at,
          e2ee: true,
          meta_ciphertext: m?.e2ee ? m.ciphertext : undefined,
          ...(m?.e2ee ? {} : m),
          content_ciphertext: rawContent.ciphertext,
          items: [],
        },
      });
    }
    return json({ chat: { id: r.id, device_id: r.device_id, device_name: r.device_name, size: r.size, updated_at: r.updated_at, ...(m?.e2ee ? { e2ee: true, meta_ciphertext: m.ciphertext } : m), items: Array.isArray(rawContent) ? rawContent : [] } });
  }
  const rows = await queryPg<any>("SELECT id, device_id, device_name, meta_enc, size, updated_at, pinned, grp_enc FROM code_chats WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 400", [c.userId]);
  const chats = await Promise.all(rows.map(async (r) => {
    const m = await meta(env, r.meta_enc);
    return {
      id: r.id, device_id: r.device_id, device_name: r.device_name, size: r.size, updated_at: r.updated_at, pinned: Boolean(r.pinned), group: await grpOf(env, r.grp_enc),
      ...(m?.e2ee ? { e2ee: true, meta_ciphertext: m.ciphertext } : m),
    };
  }));
  return json({ chats });
};

export const onRequestPut: PagesFunction = async ({ request, env }) => {
  const c = await session(request);
  if (c instanceof Response) return c;
  const raw = await request.text();
  if (raw.length > MAX) return json({ error: "This chat is too long to keep online." }, 413);
  let b: any; try { b = JSON.parse(raw); } catch { return json({ error: "Bad request." }, 400); }
  const id = String(b.id || "");
  const isE2ee = Boolean(b.e2ee && typeof b.meta_ciphertext === "string");
  if (!idOk(id) || (!isE2ee && !Array.isArray(b.items))) return json({ error: "Bad request." }, 400);
  const metaPayload = isE2ee
    ? JSON.stringify({ e2ee: true, ciphertext: String(b.meta_ciphertext) })
    : JSON.stringify({ title: String(b.title || "").slice(0, 120), folder: String(b.folder || "").slice(0, 400), session_path: String(b.session_path || "").slice(0, 600) });
  const contentPayload = isE2ee && typeof b.content_ciphertext === "string"
    ? JSON.stringify({ e2ee: true, ciphertext: String(b.content_ciphertext) })
    : JSON.stringify(Array.isArray(b.items) ? b.items : []);
  if (b.stub) {
    const t = Date.parse(String(b.updated_at || ""));
    await execPg(
      `INSERT INTO code_chats (id, user_id, device_id, device_name, meta_enc, content_enc, size, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,0, $7) ON CONFLICT (user_id, id) DO NOTHING`,
      [id, c.userId, String(b.device_id || "").slice(0, 32), String(b.device_name || "").slice(0, 60), await encryptSecret(env, metaPayload), await encryptSecret(env, isE2ee ? JSON.stringify({ e2ee: true, ciphertext: "" }) : "[]"), new Date(Number.isFinite(t) ? t : Date.now()).toISOString()],
    );
    return json({ ok: true });
  }
  await execPg(
    `INSERT INTO code_chats (id, user_id, device_id, device_name, meta_enc, content_enc, size, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7, now())
     ON CONFLICT (user_id, id) DO UPDATE SET device_id = EXCLUDED.device_id, device_name = EXCLUDED.device_name,
       meta_enc = EXCLUDED.meta_enc, content_enc = EXCLUDED.content_enc, size = EXCLUDED.size, updated_at = now()`,
    [id, c.userId, String(b.device_id || "").slice(0, 32), String(b.device_name || "").slice(0, 60), await encryptSecret(env, metaPayload), await encryptSecret(env, contentPayload), contentPayload.length],
  );
  return json({ ok: true });
};

export const onRequestPatch: PagesFunction = async ({ request, env }) => {
  const c = await session(request);
  if (c instanceof Response) return c;
  let b: any; try { b = await request.json(); } catch { return json({ error: "Bad request." }, 400); }
  const id = String(b.id || "");
  if (!idOk(id)) return json({ error: "Bad request." }, 400);
  if (typeof b.pinned === "boolean") await execPg("UPDATE code_chats SET pinned = $3 WHERE user_id = $1 AND id = $2", [c.userId, id, b.pinned]);
  if (typeof b.group === "string") {
    const g = b.group.trim().slice(0, 40);
    await execPg("UPDATE code_chats SET grp_enc = $3 WHERE user_id = $1 AND id = $2", [c.userId, id, g ? await encryptSecret(env, g) : ""]);
  }
  return json({ ok: true });
};

export const onRequestDelete: PagesFunction = async ({ request }) => {
  const c = await session(request);
  if (c instanceof Response) return c;
  const id = new URL(request.url).searchParams.get("id") || "";
  if (!idOk(id)) return json({ error: "Bad request." }, 400);
  await execPg("DELETE FROM code_chats WHERE user_id = $1 AND id = $2", [c.userId, id]);
  return json({ ok: true });
};
