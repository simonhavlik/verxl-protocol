// Verxl Code sandbox server: lets verxl.com in a browser or the phone app use pi, running in a container per person.
// A WebSocket client says hello with its Verxl session token; Verxl says whether that person may use a sandbox.
// Each person gets one long-lived pi process (in Docker, with their own workspace volume); every tab they open attaches
// to it, and it stops after IDLE_MIN minutes with no tab open and nothing running.
//
// Env: PORT (default 8787), VERXL_BASE (default https://verxl.com), IMAGE (default verxl-pi), HOMES (pi config dirs),
// IDLE_MIN (default 30), MEMORY (default 2g), CPUS (default 2).
const crypto = require("crypto");
const path = require("path");
const http = require("http");
const { WebSocketServer } = require("ws");
const host = require(process.env.AGENT_HOST || path.join(__dirname, "agent-host.cjs"));

const PORT = Number(process.env.PORT || 8787);
const BASE = process.env.VERXL_BASE || host.VERXL;
const IMAGE = process.env.IMAGE || "verxl-pi";
const HOMES = process.env.HOMES || path.join(__dirname, "homes");
const IDLE_MS = Number(process.env.IDLE_MIN || 30) * 60000;
const ORIGINS = new Set(["https://verxl.com", "https://www.verxl.com", "capacitor://localhost", "https://localhost"]);

const sessions = new Map(); // user id -> { pi, clients:Set, busy, idleTimer, started }

const log = (...a) => console.log(new Date().toISOString(), ...a);

async function access(token) {
  const r = await fetch(BASE + "/api/agent/access", { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) return null;
  const j = await r.json();
  return j && j.remote && j.remote.allowed && j.user_id ? j : null;
}

function idOf(userId) {
  return crypto.createHash("sha256").update(String(userId)).digest("hex").slice(0, 16);
}

async function sessionFor(userId, token, model) {
  const have = sessions.get(userId);
  if (have) return have;
  const id = idOf(userId);
  const agentDir = path.join(HOMES, id);
  const models = await host.verxlModelsJson(token, BASE);
  host.writeModelsJson(agentDir, models);
  const m = host.startModel(models, model);
  const args = [
    "run", "--rm", "-i", "--name", `verxl-pi-${id}`,
    "--memory", process.env.MEMORY || "2g", "--cpus", process.env.CPUS || "2", "--pids-limit", "512",
    "--security-opt", "no-new-privileges",
    "-e", "VERXL_TOKEN", "-e", "PI_SKIP_VERSION_CHECK=1", "-e", "PI_TELEMETRY=0",
    "-v", `${agentDir}:/root/.pi/agent`, "-v", `verxl-pi-ws-${id}:/workspace`, "-w", "/workspace",
    IMAGE, ...host.PI_FLAGS, ...(m ? ["--model", m] : []),
  ];
  const pi = host.startPi({ command: "docker", args, cwd: __dirname, env: { ...process.env, VERXL_TOKEN: token } });
  const s = { pi, clients: new Set(), busy: false, idleTimer: null, started: Date.now(), id };
  sessions.set(userId, s);
  log("start", id);
  pi.onRecord((line) => {
    if (line.includes('"agent_start"')) s.busy = true;
    if (line.includes('"agent_settled"')) { s.busy = false; armIdle(userId); }
    for (const ws of s.clients) if (ws.readyState === 1) ws.send(line);
  });
  pi.onExit((e) => {
    log("exit", id, e.code ?? e.error ?? "");
    sessions.delete(userId);
    const msg = JSON.stringify({ type: "host_exit", code: e.code ?? null, error: e.error || (e.code ? (e.stderr || "").slice(-400) : undefined) });
    for (const ws of s.clients) { try { ws.send(msg); ws.close(); } catch {} }
  });
  return s;
}

function armIdle(userId) {
  const s = sessions.get(userId);
  if (!s) return;
  clearTimeout(s.idleTimer);
  if (s.clients.size > 0 || s.busy) return;
  s.idleTimer = setTimeout(() => {
    const now = sessions.get(userId);
    if (now === s && s.clients.size === 0 && !s.busy) { log("idle stop", s.id); s.pi.close(); }
  }, IDLE_MS);
}

const server = http.createServer((req, res) => {
  if (req.url === "/agent/health") { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ ok: true, sessions: sessions.size })); return; }
  res.writeHead(404); res.end();
});
const wss = new WebSocketServer({ server, path: "/agent", maxPayload: 8 * 1024 * 1024 });

wss.on("connection", (ws, req) => {
  const origin = req.headers.origin || "";
  if (origin && !ORIGINS.has(origin)) { ws.close(1008, "origin"); return; }
  let userId = null;
  const hello = setTimeout(() => ws.close(1008, "hello"), 15000);
  ws.on("message", async (data) => {
    const text = data.toString();
    if (!userId) {
      clearTimeout(hello);
      let h; try { h = JSON.parse(text); } catch { h = null; }
      if (!h || h.type !== "hello" || typeof h.token !== "string") { ws.close(1008, "hello"); return; }
      try {
        const a = await access(h.token);
        if (!a) { ws.send(JSON.stringify({ type: "host_error", error: "Your account can't use a Verxl sandbox." })); ws.close(); return; }
        const s = await sessionFor(a.user_id, h.token, typeof h.model === "string" ? h.model : "");
        userId = a.user_id;
        s.clients.add(ws);
        clearTimeout(s.idleTimer);
        ws.send(JSON.stringify({ type: "host_ready", where: "sandbox", cwd: "/workspace", busy: s.busy }));
      } catch (e) {
        ws.send(JSON.stringify({ type: "host_error", error: String(e && e.message || e).slice(0, 300) }));
        ws.close();
      }
      return;
    }
    const s = sessions.get(userId);
    const line = host.checkCommand(text);
    if (s && line) s.pi.send(line);
  });
  ws.on("close", () => {
    clearTimeout(hello);
    const s = userId && sessions.get(userId);
    if (s) { s.clients.delete(ws); armIdle(userId); }
  });
});

setInterval(() => { for (const ws of wss.clients) { try { ws.ping(); } catch {} } }, 25000).unref();
server.listen(PORT, "127.0.0.1", () => log("listening", PORT));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { for (const s of sessions.values()) s.pi.close(); setTimeout(() => process.exit(0), 3000); });
