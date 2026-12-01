// Verxl Code relay: lets a phone or browser drive Code on the person's own computer, like Remote Control.
// It only passes messages between WebSockets of the same Verxl account. No code runs here: the desktop app runs pi,
// and only accepts pi commands from the relay. Env: PORT (default 8788), VERXL_BASE (default https://verxl.com).
const http = require("http");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const PORT = Number(process.env.PORT || 8788);
const BASE = process.env.VERXL_BASE || "https://verxl.com";
const ORIGINS = new Set(["https://verxl.com", "https://www.verxl.com", "capacitor://localhost", "https://localhost", ""]);
const users = new Map(); // user id -> { hosts: Map(deviceId -> {ws, name}), clients: Set(ws) }

// Who a token belongs to. Uses the cheap /api/auth/whoami (signature check, no database) and remembers
// answers for 10 minutes, so reconnecting devices don't spend Workers CPU on every connection.
const known = new Map(); // token -> { uid, until }
async function whoIs(token) {
  const hit = known.get(token);
  if (hit && hit.until > Date.now()) return hit.uid;
  const headers = { Authorization: `Bearer ${token}` };
  let r = await fetch(BASE + "/api/auth/whoami", { headers });
  if (r.status === 404) r = await fetch(BASE + "/api/auth/me", { headers }); // site without whoami yet
  if (!r.ok) return null;
  const j = await r.json();
  const uid = j && j.user && j.user.id ? String(j.user.id) : null;
  if (uid) {
    if (known.size > 5000) known.clear();
    known.set(token, { uid, until: Date.now() + 10 * 60 * 1000 });
  }
  return uid;
}
const bucket = (uid) => { if (!users.has(uid)) users.set(uid, { hosts: new Map(), clients: new Set() }); return users.get(uid); };
const devices = (b) => JSON.stringify({ type: "relay_devices", devices: [...b.hosts].map(([id, h]) => ({ id, name: h.name })) });
const tell = (b) => { const m = devices(b); for (const c of b.clients) if (c.readyState === 1) c.send(m); };

const server = http.createServer((req, res) => { res.writeHead(req.url === "/relay/health" ? 200 : 404); res.end(); });
const wss = new WebSocketServer({ server, path: "/relay", maxPayload: 8 * 1024 * 1024 });

wss.on("connection", (ws, req) => {
  if (!ORIGINS.has(req.headers.origin || "")) { ws.close(1008, "origin"); return; }
  let me = null; // { uid, role, id }
  const t = setTimeout(() => ws.close(1008, "hello"), 15000);
  ws.on("message", async (data) => {
    const text = data.toString();
    if (!me) {
      clearTimeout(t);
      let h; try { h = JSON.parse(text); } catch { h = null; }
      if (!h || h.type !== "hello" || typeof h.token !== "string" || !["host", "client"].includes(h.role)) { ws.close(1008, "hello"); return; }
      const uid = await whoIs(h.token).catch(() => null);
      if (!uid) { ws.send(JSON.stringify({ type: "relay_error", error: "Sign in again." })); ws.close(); return; }
      const b = bucket(uid);
      if (h.role === "host") {
        const id = crypto.createHash("sha256").update(String(h.device || crypto.randomUUID())).digest("hex").slice(0, 12);
        // 4001 = replaced by a newer connection from the same computer; the app must not reconnect on it
        b.hosts.get(id)?.ws.close(4001, "replaced");
        b.hosts.set(id, { ws, name: String(h.name || "Computer").slice(0, 60) });
        me = { uid, role: "host", id };
        tell(b);
      } else {
        b.clients.add(ws);
        me = { uid, role: "client", id: null };
        ws.send(devices(b));
      }
      return;
    }
    const b = bucket(me.uid);
    let m; try { m = JSON.parse(text); } catch { return; }
    if (me.role === "client") {
      // { to: deviceId, msg } -> that computer, tagged with which client sent it
      const h = b.hosts.get(String(m.to || ""));
      if (h && h.ws.readyState === 1 && m.msg) h.ws.send(JSON.stringify({ from: clientId(ws), msg: m.msg }));
    } else {
      // from a computer: { to?: clientId, msg } -> that client, or every client of this account
      const out = JSON.stringify({ device: me.id, msg: m.msg });
      for (const c of b.clients) if (c.readyState === 1 && (!m.to || clientId(c) === m.to)) c.send(out);
    }
  });
  ws.on("close", () => {
    clearTimeout(t);
    if (!me) return;
    const b = bucket(me.uid);
    if (me.role === "host" && b.hosts.get(me.id)?.ws === ws) { b.hosts.delete(me.id); tell(b); }
    if (me.role === "client") b.clients.delete(ws);
  });
});

const ids = new WeakMap();
function clientId(ws) { if (!ids.has(ws)) ids.set(ws, crypto.randomUUID().slice(0, 8)); return ids.get(ws); }

setInterval(() => { for (const ws of wss.clients) { try { ws.ping(); } catch {} } }, 25000).unref();
server.listen(PORT, "127.0.0.1", () => console.log("relay listening", PORT));
