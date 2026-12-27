#!/usr/bin/env node
// Headless Verxl server node: carries your routes (including optional personal self-hosted models on localhost)
// AND optionally runs Verxl Code (pi) remotely so your server appears among your machines everywhere in Verxl.
//
//   VERXL_API_KEY=vrxl_live_… VERXL_NODE_NAME="bulbasaur" node verxl-node.cjs
//
// Env:
//   VERXL_API_KEY (or VERXL_API_KEY_FILE) — your Verxl API key (vrxl_live_…)
//   VERXL_NODE_NAME       — display name (default: hostname)
//   VERXL_BASE            — https://verxl.com
//   VERXL_NODE_ID_FILE    — default ~/.verxl-node-id
//   VERXL_ALLOW_LOCAL     — 1 to allow personal routes to call localhost/127.0.0.1 OpenAI servers
//   VERXL_CODE            — 1 (default when pi is installed) or 0 to disable remote Verxl Code on this server
//   VERXL_CODE_CWD        — default working folder for remote Code sessions (default: $HOME)
//   VERXL_PI_CLI          — explicit path to pi binary/cli.js if not in PATH or ./node_modules
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const { makeNode } = require("./node-egress.cjs");
let agentHost = null;
try { agentHost = require("./agent-host.cjs"); } catch {}

const BASE = process.env.VERXL_BASE || "https://verxl.com";
const KEY = (process.env.VERXL_API_KEY || (process.env.VERXL_API_KEY_FILE ? fs.readFileSync(process.env.VERXL_API_KEY_FILE, "utf8") : "")).trim();
const NAME = (process.env.VERXL_NODE_NAME || os.hostname().replace(/\.local$/, "")).slice(0, 60);
const ID_FILE = process.env.VERXL_NODE_ID_FILE || path.join(os.homedir(), ".verxl-node-id");
const ALLOW_LOCAL = /^(1|true|yes|on)$/i.test(String(process.env.VERXL_ALLOW_LOCAL || "").trim());
const CODE_ENV = String(process.env.VERXL_CODE ?? "auto").trim().toLowerCase();
const CODE_CWD = process.env.VERXL_CODE_CWD || os.homedir();
const AGENT_DIR = process.env.VERXL_AGENT_DIR || path.join(os.homedir(), ".verxl-node-agent");
const VERSION = (() => {
  try { return String(JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8")).version || "0.4.4"); } catch { return "0.4.4"; }
})();

if (!KEY.startsWith("vrxl_live_")) { console.error("Set VERXL_API_KEY to one of your Verxl API keys (vrxl_live_…)."); process.exit(2); }
if (typeof WebSocket === "undefined") { console.error("Needs Node 22 or newer (built-in WebSocket)."); process.exit(2); }

function findPi() {
  if (["0", "false", "no", "off"].includes(CODE_ENV) || !agentHost) return null;
  if (process.env.VERXL_PI_CLI && fs.existsSync(process.env.VERXL_PI_CLI)) return { command: process.execPath, prefix: [process.env.VERXL_PI_CLI] };
  const localDir = path.join(__dirname, "node_modules", "@mariozechner", "pi-coding-agent");
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(localDir, "package.json"), "utf8"));
    const bin = path.join(localDir, typeof pkg.bin === "string" ? pkg.bin : pkg.bin.pi);
    if (fs.existsSync(bin)) return { command: process.execPath, prefix: [bin] };
  } catch {}
  try {
    const found = execFileSync("which", ["pi"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (found) return { command: found, prefix: [] };
  } catch {}
  return null;
}

const PI_BIN = findPi();
const CODE_ENABLED = Boolean(PI_BIN);

let raw = ""; try { raw = fs.readFileSync(ID_FILE, "utf8").trim(); } catch {}
if (!raw) { raw = crypto.randomUUID(); fs.writeFileSync(ID_FILE, raw, { mode: 0o600 }); }

let token = "", tokenAt = 0, ws = null, delay = 5000, served = 0;
let agent = null; // { pi, cwd, token }

async function session() {
  if (token && Date.now() - tokenAt < 12 * 3600 * 1000) return token;
  const r = await fetch(BASE + "/api/auth/login-key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ api_key: KEY }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.token) throw new Error(`sign-in failed (${r.status}): ${j.error || ""}`);
  token = j.token; tokenAt = Date.now();
  return token;
}

function broadcastAgent(line) {
  if (ws && ws.readyState === 1) {
    try { ws.send(JSON.stringify({ msg: JSON.parse(line) })); } catch {}
  }
}

function listSessions(cwd) {
  const root = path.join(AGENT_DIR, "sessions");
  const out = [];
  let dirs = []; try { dirs = fs.readdirSync(root); } catch { return []; }
  for (const d of dirs) {
    let files = []; try { files = fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith(".jsonl")); } catch { continue; }
    for (const f of files) {
      const file = path.join(root, d, f);
      try {
        const fd = fs.openSync(file, "r"); const buf = Buffer.alloc(65536); const n = fs.readSync(fd, buf, 0, 65536, 0); fs.closeSync(fd);
        const lines = buf.slice(0, n).toString("utf8").split("\n");
        if (JSON.parse(lines[0]).cwd !== cwd) continue;
        let title = "", name = "";
        for (const l of lines.slice(1)) {
          try {
            const e = JSON.parse(l);
            if (e.type === "session_info" && e.name) name = e.name;
            if (!title && e.type === "message" && e.message && e.message.role === "user") {
              const c = e.message.content;
              title = typeof c === "string" ? c : (c || []).map((b) => b.text || "").join(" ");
            }
          } catch {}
        }
        if (title || name) out.push({ path: file, title: (name || title).replace(/\s+/g, " ").slice(0, 80), mtime: fs.statSync(file).mtimeMs });
      } catch {}
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime).slice(0, 50);
}

async function startAgent(tok) {
  if (!PI_BIN || !agentHost) throw new Error("Verxl Code (pi) is not installed on this server.");
  const cwd = CODE_CWD;
  fs.mkdirSync(cwd, { recursive: true });
  if (agent && agent.cwd === cwd && agent.token === tok) return { cwd, reused: true };
  if (agent) { const old = agent; agent = null; old.pi.close(); }
  const models = await agentHost.verxlModelsJson(tok, BASE);
  agentHost.writeModelsJson(AGENT_DIR, models);
  const m = agentHost.startModel(models);
  const pi = agentHost.startPi({
    command: PI_BIN.command,
    args: [...PI_BIN.prefix, ...agentHost.PI_FLAGS, ...(m ? ["--model", m] : [])],
    cwd,
    env: { ...process.env, VERXL_TOKEN: tok, PI_CODING_AGENT_DIR: AGENT_DIR, PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" },
  });
  const entry = { pi, cwd, token: tok };
  agent = entry;
  pi.onRecord((line) => { if (agent === entry) broadcastAgent(line); });
  pi.onExit((e) => {
    if (agent === entry) agent = null;
    broadcastAgent(JSON.stringify({ type: "host_exit", code: e.code ?? null, error: e.error || (e.code ? String(e.stderr || "").slice(-400) : undefined) }));
  });
  broadcastAgent(JSON.stringify({ type: "host_ready", cwd }));
  return { cwd };
}

const node = makeNode({
  fetchImpl: (url, init) => fetch(url, init),
  send: (o) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ egress: o })); },
  onUse: (u) => { served++; console.log(new Date().toISOString(), "carried", u.host, u.status); },
  allowLocal: ALLOW_LOCAL,
});

async function connect() {
  try {
    const t = await session();
    const r = await fetch(BASE + "/api/agent/relay", { headers: { Authorization: `Bearer ${t}` } });
    const { url } = await r.json();
    if (!url) throw new Error("no relay address");
    const sock = new WebSocket(url);
    ws = sock;
    let opened = 0;
    sock.onopen = () => {
      opened = Date.now();
      sock.send(JSON.stringify({
        type: "hello", role: "host", token: t, device: raw, name: NAME,
        platform: `${process.platform}-node`, version: VERSION, node: true,
        allow_local: ALLOW_LOCAL, code: CODE_ENABLED,
      }));
      console.log("connected as", NAME, `(v${VERSION}, self-hosted: ${ALLOW_LOCAL ? "on" : "off"}, code: ${CODE_ENABLED ? "on" : "off"})`);
    };
    sock.onmessage = async (ev) => {
      let m; try { m = JSON.parse(String(ev.data)); } catch { return; }
      if (m.type === "relay_error") { console.error("relay:", m.error); token = ""; return; }
      if (m.egress) { node.handle(m.egress); return; }
      if (!m.msg || !CODE_ENABLED) return;
      const send = (msg) => { try { sock.send(JSON.stringify({ to: m.from, msg })); } catch {} };
      if (m.msg.type === "remote_hello") {
        try { const res = await startAgent(t); send({ type: "host_ready", cwd: res.cwd }); }
        catch (e) { send({ type: "host_error", error: String(e && e.message || e) }); }
        return;
      }
      if (m.msg.type === "remote_sessions") {
        send({ type: "host_sessions", cwd: agent ? agent.cwd : CODE_CWD, sessions: listSessions(agent ? agent.cwd : CODE_CWD) });
        return;
      }
      const line = agentHost.checkCommand(JSON.stringify(m.msg));
      if (line && agent) agent.pi.send(line);
    };
    sock.onclose = (ev) => {
      if (ws !== sock) return;
      ws = null;
      if (opened && Date.now() - opened > 60000) delay = 5000;
      console.log("disconnected", ev.code, `retry in ${delay / 1000}s`);
      setTimeout(connect, delay); delay = Math.min(delay * 2, 5 * 60 * 1000);
    };
  } catch (e) {
    console.error(String(e.message || e), `retry in ${delay / 1000}s`);
    setTimeout(connect, delay); delay = Math.min(delay * 2, 5 * 60 * 1000);
  }
}
// renew the session before it can run out, reconnecting with the fresh one
setInterval(() => { tokenAt = 0; if (ws) ws.close(); }, 24 * 3600 * 1000).unref();
connect();
