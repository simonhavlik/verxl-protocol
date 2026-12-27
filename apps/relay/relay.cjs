// Verxl relay. Two jobs, both only between a person's OWN signed-in devices:
//  1. Code remote control: a phone or browser drives Code (pi) on the person's computer. Messages pass through;
//     no code runs here.
//  2. Device nodes: verxl.com's router sends a person's provider calls (ChatGPT plan, API keys, any route step) out
//     through one of that person's own Verxl apps, so they leave from the person's own connection.
//     Which device: "sticky" (keep the device that worked last, switch only when it is offline, rate-limited or
//     blocked) or "order" (the person's waterfall). Only verxl.com may ask (X-Relay-Key); each app then checks
//     the destination itself.
//  3. Shared models: people who share their Ollama models announce them ({ serves, available }); verxl.com asks for
//     the market (GET /relay/market) and sends a paid request to one chosen device (POST /relay/serve). The device
//     only runs models its owner shares, on its own Ollama.
// Env: PORT (8788), VERXL_BASE (https://verxl.com), RELAY_KEY (shared with verxl.com), RELAY_DATA (state file).
const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { WebSocketServer } = require("ws");

const PORT = Number(process.env.PORT || 8788);
const BASE = process.env.VERXL_BASE || "https://verxl.com";
const RELAY_KEY = process.env.RELAY_KEY || "";
const STATE_FILE = process.env.RELAY_DATA || path.join(os.homedir(), ".verxl-relay", "state.json");
const ORIGINS = new Set(["https://verxl.com", "https://www.verxl.com", "capacitor://localhost", "https://localhost", ""]);
const users = new Map(); // user id -> { hosts: Map(deviceId -> {ws, name, node, platform}), clients: Set(ws) }

// ------------------------------------------------------------------ remembered devices (also while offline)
// { [uid]: { sticky: deviceId|null, devices: { [id]: { name, platform, node, last_seen, last_ok, served } } } }
let state = {};
try { state = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); } catch { state = {}; }
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
      fs.writeFileSync(STATE_FILE + ".tmp", JSON.stringify(state));
      fs.renameSync(STATE_FILE + ".tmp", STATE_FILE);
    } catch (e) { console.error("state save failed", e.message); }
  }, 1000);
}
const userState = (uid) => (state[uid] ||= { sticky: null, devices: {} });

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
const devices = (b) => JSON.stringify({ type: "relay_devices", devices: [...b.hosts].map(([id, h]) => ({ id, name: h.name, platform: h.platform, node: h.node, allow_local: Boolean(h.allow_local), code: Boolean(h.code) })) });
const tell = (b) => { const m = devices(b); for (const c of b.clients) if (c.readyState === 1) c.send(m); };

// ------------------------------------------------------------------ device nodes
const pendingEgress = new Map(); // request id -> handlers of the device that was asked
const cooldown = new Map();      // `${uid}:${device}:${host}` -> until (ms): rate-limited or blocked there
const HEAD_TIMEOUT = 60000;

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
/** The person's online node devices, in the order to try them. */
function candidates(uid, mode, order, host, localOnly = false) {
  const b = users.get(uid);
  if (!b) return [];
  const st = userState(uid);
  const online = [...b.hosts].filter(([, h]) => h.node && (!localOnly || h.allow_local) && h.ws.readyState === 1).map(([id]) => id);
  const cool = (id) => (cooldown.get(`${uid}:${id}:${host}`) || 0) > Date.now();
  const lastOk = (id) => (st.devices[id] && st.devices[id].last_ok) || 0;
  let list;
  if (mode === "order" && Array.isArray(order) && order.length) {
    const pos = (id) => { const i = order.indexOf(id); return i < 0 ? 1000 : i; };
    list = [...online].sort((a, z) => pos(a) - pos(z) || lastOk(z) - lastOk(a));
  } else {
    list = [...online].sort((a, z) => (z === st.sticky) - (a === st.sticky) || lastOk(z) - lastOk(a));
  }
  // devices cooling down for this provider go last, not away: better a maybe than nothing
  return [...list.filter((id) => !cool(id)), ...list.filter(cool)];
}

/** Ask one device to run the request. Resolves when its answer starts, or with why it couldn't (then the next one). */
function tryDevice(uid, id, job, res, closers) {
  return new Promise((resolve) => {
    const h = users.get(uid) && users.get(uid).hosts.get(id);
    if (!h || h.ws.readyState !== 1) return resolve({ ok: false, why: "offline" });
    const rid = crypto.randomUUID();
    let started = false, done = false;
    const send = (o) => { try { h.ws.send(JSON.stringify({ egress: o })); } catch {} };
    const finish = (r) => { if (done) return; done = true; clearTimeout(t); if (!started) pendingEgress.delete(rid); resolve(r); };
    const t = setTimeout(() => { send({ type: "egress_abort", id: rid }); finish({ ok: false, why: "no answer in time" }); }, HEAD_TIMEOUT);
    pendingEgress.set(rid, {
      ws: h.ws,
      onHead: (m) => {
        // worth another device: rate-limited here, or this network is blocked (ChatGPT answers 403 with an HTML page)
        const blocked = m.status === 403 && /text\/html/i.test(String(m.content_type || ""));
        if (m.status === 429 || blocked) {
          cooldown.set(`${uid}:${id}:${job.host}`, Date.now() + (m.status === 429 ? 60000 : 30 * 60000));
          send({ type: "egress_abort", id: rid });
          return finish({ ok: false, why: m.status === 429 ? "rate-limited" : "blocked on that network" });
        }
        started = true;
        res.writeHead(m.status, {
          "Content-Type": m.content_type || "application/octet-stream",
          "X-Verxl-Egress": "device", "X-Verxl-Device": id, "X-Verxl-Device-Name": encodeURIComponent(h.name),
          "X-Verxl-Tried": encodeURIComponent(job.tried.join("; ").slice(0, 300)), "Cache-Control": "no-cache",
        });
        if (m.status < 400) {
          const st = userState(uid);
          st.sticky = id;
          const d = st.devices[id]; if (d) { d.last_ok = Date.now(); d.served = (d.served || 0) + 1; }
          save();
        }
        finish({ ok: true });
      },
      onChunk: (m) => { if (!res.writableEnded) res.write(String(m.data || "")); },
      onEnd: () => { pendingEgress.delete(rid); if (!res.writableEnded) res.end(); },
      onFail: (m) => {
        pendingEgress.delete(rid);
        if (started) { if (!res.writableEnded) res.end(); return; }
        finish({ ok: false, why: String(m.error || "failed").slice(0, 80) });
      },
    });
    closers.push(() => { if (pendingEgress.has(rid)) { send({ type: "egress_abort", id: rid }); pendingEgress.delete(rid); } });
    send({ type: "egress", id: rid, url: job.url, method: job.method, headers: job.headers, body: job.body });
  });
}

async function handleEgress(req, res) {
  let raw = "";
  for await (const c of req) { raw += c; if (raw.length > 12 * 1024 * 1024) { res.writeHead(413); return res.end(); } }
  let j; try { j = JSON.parse(raw); } catch { res.writeHead(400); return res.end(); }
  const uid = String(j.uid || "");
  let host = ""; try { host = new URL(String(j.url)).hostname; } catch {}
  if (!uid || !host) { res.writeHead(400); return res.end(); }
  const job = { url: String(j.url), method: String(j.method || "POST"), headers: j.headers || {}, body: typeof j.body === "string" ? j.body : "", host, tried: [] };
  const closers = [];
  res.on("close", () => { for (const f of closers) f(); });
  const localOnly = LOCAL_HOSTS.has(host.toLowerCase());
  const list = candidates(uid, j.mode, j.order, host, localOnly);
  for (const id of list) {
    const r = await tryDevice(uid, id, job, res, closers);
    if (r.ok) return;
    job.tried.push(`${(userState(uid).devices[id] || {}).name || id}: ${r.why}`);
    if (res.destroyed) return;
  }
  res.writeHead(503, { "Content-Type": "application/json", "X-Verxl-Egress-None": "1" });
  const noneMsg = localOnly
    ? (list.length ? "None of your self-hosted devices answered." : "None of your online devices has self-hosted models enabled.")
    : (list.length ? "None of your devices could make the call." : "None of your devices is online.");
  res.end(JSON.stringify({ error: noneMsg, tried: job.tried }));
}

const cleanServes = (x) => (Array.isArray(x) ? x.map((v) => String(v).slice(0, 64)).filter(Boolean).slice(0, 12) : []);
// Compliance: the app checks that it runs the official Ollama and that each model is exactly what ollama.com
// publishes (see apps/desktop/compliance.cjs) and reports { [model]: { ok, params, quant, ctx, layers_hash } }.
// Apps that send no report (older versions) share nothing.
const str = (v, n) => String(v == null ? "" : v).slice(0, n);
function cleanVerified(x) {
  const out = {};
  if (!x || typeof x !== "object") return out;
  for (const [k, v] of Object.entries(x).slice(0, 12)) {
    if (!v || typeof v !== "object") continue;
    out[str(k, 64)] = { ok: v.ok === true, reason: str(v.reason, 200), params: str(v.params, 16), quant: str(v.quant, 24), ctx: Math.max(0, Math.min(1 << 20, Number(v.ctx) || 0)), format: str(v.format, 16), layers_hash: str(v.layers_hash, 32) };
  }
  return out;
}
const cleanStatus = (x) => ({ enabled: x.enabled === true, idle_only: x.idle_only === true, idle: x.idle === true, ollama_running: x.ollama_running === true,
  ollama_ok: x.ollama_ok !== false, build_reason: str(x.build_reason, 200), chosen: Array.isArray(x.chosen) ? x.chosen.slice(0, 12).map((v) => str(v, 64)) : [] });
/** Everyone sharing a model id with the same quantisation must serve the same files: the version most
 *  sharers run wins, the others stay out until they download it again. */
function pins() {
  const count = new Map(); // "model|quant" -> Map(hash -> n)
  for (const [, b] of users) for (const [, h] of b.hosts) {
    if (h.ws.readyState !== 1) continue;
    for (const id of h.serves || []) {
      const v = (h.verified || {})[id];
      if (!v || !v.ok || !v.layers_hash) continue;
      const k = `${id}|${v.quant}`; if (!count.has(k)) count.set(k, new Map());
      const m = count.get(k); m.set(v.layers_hash, (m.get(v.layers_hash) || 0) + 1);
    }
  }
  const out = new Map();
  for (const [k, m] of count) out.set(k, [...m.entries()].sort((a, z) => z[1] - a[1] || (a[0] < z[0] ? -1 : 1))[0][0]);
  return out;
}
/** The models this device may be sent: shared, verified on the device, and the same files as the others. */
function offered(h, pin = pins()) {
  return (h.serves || []).filter((id) => { const v = (h.verified || {})[id]; return v && v.ok && v.layers_hash && pin.get(`${id}|${v.quant}`) === v.layers_hash; });
}
/** Every device sharing models right now, across all people. */
function market() {
  const out = [];
  const pin = pins();
  for (const [uid, b] of users) for (const [id, h] of b.hosts) {
    if (h.ws.readyState !== 1) continue;
    const serves = offered(h, pin);
    if (!serves.length) continue;
    const specs = {}; for (const m of serves) { const v = h.verified[m]; specs[m] = { params: v.params, quant: v.quant, ctx: v.ctx, format: v.format }; }
    out.push({ uid, device: id, name: h.name, serves, specs, available: h.available, busy: h.busy || 0 });
  }
  return out;
}
/** Send one request to one sharing device; streams its answer, or 503 if it can't take it. */
async function handleServe(req, res) {
  let raw = "";
  for await (const c of req) { raw += c; if (raw.length > 12 * 1024 * 1024) { res.writeHead(413); return res.end(); } }
  let j; try { j = JSON.parse(raw); } catch { res.writeHead(400); return res.end(); }
  const b = users.get(String(j.uid || ""));
  const h = b && b.hosts.get(String(j.device || ""));
  const model = String(j.model || "");
  if (!h || h.ws.readyState !== 1 || !h.available || !offered(h).includes(model)) {
    res.writeHead(503, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ error: "That device isn't sharing this model right now." }));
  }
  const rid = crypto.randomUUID();
  let started = false;
  const send = (o) => { try { h.ws.send(JSON.stringify(o)); } catch {} };
  h.busy = (h.busy || 0) + 1;
  const done = () => { if (pendingEgress.delete(rid)) h.busy = Math.max(0, (h.busy || 1) - 1); };
  const t = setTimeout(() => { if (!started) { send({ egress: { type: "egress_abort", id: rid } }); done(); res.writeHead(504); res.end(); } }, 90000);
  pendingEgress.set(rid, {
    ws: h.ws,
    onHead: (m) => { started = true; clearTimeout(t); res.writeHead(m.status, { "Content-Type": m.content_type || "text/event-stream", "X-Verxl-Device-Name": encodeURIComponent(h.name), "Cache-Control": "no-cache" }); },
    onChunk: (m) => { if (!res.writableEnded) res.write(String(m.data || "")); },
    onEnd: () => { done(); if (!res.writableEnded) res.end(); },
    onFail: (m) => { clearTimeout(t); done(); if (!started) { res.writeHead(503, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: String(m.error || "failed") })); } else if (!res.writableEnded) res.end(); },
  });
  res.on("close", () => { if (pendingEgress.has(rid)) { send({ egress: { type: "egress_abort", id: rid } }); done(); } });
  send({ serve: { type: "serve", id: rid, model, body: typeof j.body === "string" ? j.body : "" } });
}

/** One plain answer to "is this device sharing, and if not, why not", for the Share page. */
function shareState(h) {
  if (!h || h.ws.readyState !== 1) return { state: "offline" };
  if (String(h.platform).endsWith("-node")) return { state: "node" };
  const st = h.status || {};
  // 0.4.1 and older send no version and can't update themselves; 0.4.1 still shares, 0.4.0 can't
  if (!h.version) {
    const live = offered(h);
    if (live.length) return { state: h.available ? "sharing" : "paused", update: true, models: live.map((id) => ({ id, ok: true, reason: "" })) };
    return { state: "update", reason: "This copy of the Verxl app is too old to share. Update it once and it keeps itself current from then on." };
  }
  if (!st.enabled) return { state: "off" };
  if (!st.ollama_running) return { state: "blocked", reason: "Ollama isn't running on this computer." };
  if (st.ollama_ok === false) return { state: "blocked", reason: st.build_reason || "This Ollama build can't share. Install Ollama from ollama.com." };
  const chosen = Array.isArray(st.chosen) ? st.chosen.slice(0, 12).map(String) : [];
  if (!chosen.length) return { state: "blocked", reason: "No model picked to share yet." };
  const live = offered(h);
  const models = chosen.map((id) => {
    const v = (h.verified || {})[id];
    const ok = live.includes(id);
    return { id, ok, reason: ok ? "" : !v ? "Checking…" : !v.ok ? (v.reason || "Didn't pass the check.") : "Other sharers run a different version of these files. Download the model again." };
  });
  if (!live.length) return { state: models.some((m) => m.reason === "Checking…") ? "checking" : "blocked", models };
  if (!h.available) return { state: st.idle_only && !st.idle ? "waiting" : "paused", models };
  return { state: "sharing", models };
}

function listDevices(uid) {
  const st = userState(uid);
  const b = users.get(uid);
  return {
    sticky: st.sticky,
    devices: Object.entries(st.devices).map(([id, d]) => {
      const h = b && b.hosts.get(id);
      return { id, name: d.name, platform: d.platform || "", version: (h && h.version) || d.version || "", node: h ? h.node : Boolean(d.node), allow_local: h ? Boolean(h.allow_local) : Boolean(d.allow_local), code: h ? Boolean(h.code) : Boolean(d.code), online: Boolean(h && h.ws.readyState === 1),
               last_seen: d.last_seen || null, last_ok: d.last_ok || null, served: d.served || 0, share: shareState(h) };
    }).sort((a, z) => (Number(z.online) - Number(a.online)) || ((z.last_seen || 0) - (a.last_seen || 0))),
  };
}

const keyOk = (req) => {
  const k = String(req.headers["x-relay-key"] || "");
  return Boolean(RELAY_KEY) && k.length === RELAY_KEY.length && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(RELAY_KEY));
};
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://relay");
  if (u.pathname === "/relay/health") { res.writeHead(200); return res.end(); }
  if (!["/relay/egress", "/relay/devices", "/relay/market", "/relay/serve"].includes(u.pathname)) { res.writeHead(404); return res.end(); }
  if (!keyOk(req)) { res.writeHead(401); return res.end(); }
  try {
    if (u.pathname === "/relay/market") { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ devices: market() })); }
    if (u.pathname === "/relay/serve" && req.method === "POST") return await handleServe(req, res);
    if (u.pathname === "/relay/egress" && req.method === "POST") return await handleEgress(req, res);
    const uid = String(u.searchParams.get("uid") || "");
    if (!uid) { res.writeHead(400); return res.end(); }
    if (req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(listDevices(uid)));
    }
    if (req.method === "DELETE") {
      const id = String(u.searchParams.get("id") || "");
      const st = userState(uid);
      delete st.devices[id]; if (st.sticky === id) st.sticky = null; save();
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(listDevices(uid)));
    }
    res.writeHead(405); res.end();
  } catch (e) {
    console.error("http", e);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
const wss = new WebSocketServer({ server, path: "/relay", maxPayload: 12 * 1024 * 1024 });

wss.on("connection", (ws, req) => {
  if (!ORIGINS.has(req.headers.origin || "")) { ws.close(1008, "origin"); return; }
  ws.alive = true;
  ws.on("pong", () => { ws.alive = true; });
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
        const name = String(h.name || "Computer").slice(0, 60);
        const platform = String(h.platform || "").slice(0, 20);
        const node = h.node === true;
        const allow_local = h.allow_local === true;
        const code = h.code !== undefined ? h.code === true : !platform.endsWith("-node");
        const version = String(h.version || "").slice(0, 20);
        b.hosts.set(id, { ws, name, node, allow_local, code, platform, version, status: cleanStatus(h), serves: cleanServes(h.serves), verified: cleanVerified(h.verified), available: h.available === true, busy: 0 });
        const st = userState(uid);
        st.devices[id] = { ...(st.devices[id] || {}), name, platform, version, node, allow_local, code, last_seen: Date.now() };
        save();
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
    } else if (m.egress) {
      // a device answering a node request: only the device that was asked may answer it
      const e = m.egress, p = pendingEgress.get(String(e.id || ""));
      if (!p || p.ws !== ws) return;
      if (e.type === "egress_head") p.onHead(e);
      else if (e.type === "egress_chunk") p.onChunk(e);
      else if (e.type === "egress_end") p.onEnd(e);
      else if (e.type === "egress_fail") p.onFail(e);
    } else if (m.provider_status) {
      const h = b.hosts.get(me.id);
      if (h) { h.serves = cleanServes(m.provider_status.serves); h.verified = cleanVerified(m.provider_status.verified); h.available = m.provider_status.available === true; h.status = cleanStatus(m.provider_status); tell(b); }
    } else if (m.node_status) {
      // the app switched "let my routes use this device" or "allow self-hosted models" on or off
      const h = b.hosts.get(me.id);
      if (h) {
        if ("node" in m.node_status) h.node = m.node_status.node === true;
        if ("allow_local" in m.node_status) h.allow_local = m.node_status.allow_local === true;
        const d = userState(me.uid).devices[me.id]; if (d) { d.node = h.node; d.allow_local = h.allow_local; }
        save(); tell(b);
      }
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
    if (me.role === "host" && b.hosts.get(me.id)?.ws === ws) {
      b.hosts.delete(me.id); tell(b);
      const d = userState(me.uid).devices[me.id]; if (d) { d.last_seen = Date.now(); save(); }
      // calls this device had not started answering go to the next device
      for (const [, p] of [...pendingEgress]) if (p.ws === ws) p.onFail({ error: "device went offline" });
    }
    if (me.role === "client") b.clients.delete(ws);
  });
});

const ids = new WeakMap();
function clientId(ws) { if (!ids.has(ws)) ids.set(ws, crypto.randomUUID().slice(0, 8)); return ids.get(ws); }

setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.alive === false) { try { ws.terminate(); } catch {} continue; }
    ws.alive = false;
    try { ws.ping(); } catch { try { ws.terminate(); } catch {} }
  }
}, 20000).unref();
server.listen(PORT, "127.0.0.1", () => console.log("relay listening", PORT, RELAY_KEY ? "(device nodes on)" : "(device nodes off: no RELAY_KEY)"));
