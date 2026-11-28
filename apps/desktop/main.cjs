const fs = require("fs");
const path = require("path");
const { app, BrowserWindow, dialog, ipcMain, net, shell } = require("electron");
const agentHost = require("./agent-host.cjs");

const APP_URL = "https://verxl.com/chat?app=1";
const ALLOWED_ORIGIN = "https://verxl.com";

// Where an app-only route step may go: the providers verxl offers as presets. Anything else is refused, so the page
// can't use this app as a general proxy.
const PROVIDER_HOSTS = new Set([
  "chatgpt.com", "api.kilo.ai", "openrouter.ai", "api.deepseek.com", "api.openai.com", "api.groq.com", "api.mistral.ai",
  "api.together.xyz", "generativelanguage.googleapis.com", "api.literouter.com", "api.x.ai", "api.moonshot.ai",
  "token-plan-ams.xiaomimimo.com", "token-plan.ap-southeast-1.maas.aliyuncs.com",
]);
const MAX_BODY = 8 * 1024 * 1024;

ipcMain.handle("verxl:provider-request", async (event, req) => {
  if (new URL(event.senderFrame.url).origin !== ALLOWED_ORIGIN) throw new Error("not allowed from this page");
  const url = new URL(String(req && req.url));
  if (url.protocol !== "https:" || !PROVIDER_HOSTS.has(url.hostname)) throw new Error("destination not allowed");
  const body = String(req.body || "");
  if (body.length > MAX_BODY) throw new Error("request too large");
  const headers = Object.fromEntries(Object.entries(req.headers || {}).map(([k, v]) => [String(k), String(v)]));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 180000);
  try {
    const res = await net.fetch(url.toString(), { method: "POST", headers, body, signal: ctrl.signal });
    const text = await res.text();
    return { status: res.status, text: text.slice(0, MAX_BODY) };
  } finally {
    clearTimeout(timer);
  }
});

// Verxl Code: pi, the coding agent, runs here on this computer in a folder the person picks, one per window.
// It uses this app's own Node (Electron in Node mode) and keeps its settings and sessions in the app's data folder.
const agents = new Map(); // webContents id -> { pi, cwd, token }
let latest = null; // the agent your phone or browser drives through the relay

// Remote control: this computer connects out to the Verxl relay so your phone or browser can drive Code here.
// The relay only passes messages between your own signed-in devices; pi runs here and nowhere else.
let relay = null, relayToken = "", relayRetry = null;
function relaySend(o) { try { if (relay && relay.readyState === 1) relay.send(JSON.stringify(o)); } catch {} }
async function startRelay(token) {
  if (relayToken === token && relay && relay.readyState <= 1) return;
  relayToken = token;
  try { relay && relay.close(); } catch {}
  let url = null;
  try { const r = await fetch("https://verxl.com/api/agent/relay", { headers: { Authorization: `Bearer ${token}` } }); url = (await r.json()).url; } catch {}
  if (!url) return;
  const idFile = path.join(app.getPath("userData"), "device-id");
  let device = ""; try { device = fs.readFileSync(idFile, "utf8"); } catch { device = require("crypto").randomUUID(); fs.writeFileSync(idFile, device); }
  const ws = new WebSocket(url);
  relay = ws;
  ws.onopen = () => ws.send(JSON.stringify({ type: "hello", role: "host", token, device, name: require("os").hostname() }));
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(String(ev.data)); } catch { return; }
    if (!m || !m.msg) return;
    if (!latest) { relaySend({ to: m.from, msg: { type: "host_error", error: "Open Code in the Verxl app on that computer first." } }); return; }
    if (m.msg.type === "remote_hello") { relaySend({ to: m.from, msg: { type: "host_ready", cwd: latest.cwd } }); return; }
    const line = agentHost.checkCommand(JSON.stringify(m.msg));
    if (line) latest.pi.send(line);
  };
  ws.onclose = () => { if (relay === ws) { relay = null; clearTimeout(relayRetry); relayRetry = setTimeout(() => { const t = relayToken; relayToken = ""; startRelay(t); }, 10000); } };
}
const fromVerxl = (event) => new URL(event.senderFrame.url).origin === ALLOWED_ORIGIN;

function piCli() {
  const dir = path.join(__dirname, "node_modules", "@earendil-works", "pi-coding-agent");
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin.pi;
  return path.join(dir, bin);
}

// pi-web-access (web search and page fetch for pi) ships inside the app and is loaded explicitly
function webAccess() {
  const dir = path.join(__dirname, "node_modules", "pi-web-access");
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    return ((pkg.pi && pkg.pi.extensions) || []).flatMap((e) => ["-e", path.join(dir, e)]);
  } catch { return []; }
}

ipcMain.handle("verxl:agent-pick-folder", async (event) => {
  if (!fromVerxl(event)) throw new Error("not allowed from this page");
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
    title: "Choose a folder for Code", properties: ["openDirectory", "createDirectory"],
  });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle("verxl:agent-start", async (event, opts) => {
  if (!fromVerxl(event)) throw new Error("not allowed from this page");
  const cwd = String((opts && opts.cwd) || "");
  const token = String((opts && opts.token) || "");
  if (!token) throw new Error("Sign in first.");
  if (!cwd || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) throw new Error("That folder doesn't exist.");
  const wc = event.sender;
  const have = agents.get(wc.id);
  if (have && have.cwd === cwd && have.token === token && !(opts && opts.restart)) { latest = have; void startRelay(token); return { cwd, where: "local", reused: true }; }
  if (have) { agents.delete(wc.id); have.pi.close(); }
  const agentDir = path.join(app.getPath("userData"), "pi-agent");
  const models = await agentHost.verxlModelsJson(token);
  agentHost.writeModelsJson(agentDir, models);
  const m = agentHost.startModel(models, opts && opts.model);
  const pi = agentHost.startPi({
    command: process.execPath,
    args: [piCli(), ...agentHost.PI_FLAGS, ...webAccess(), ...(m ? ["--model", m] : [])],
    cwd,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", VERXL_TOKEN: token, PI_CODING_AGENT_DIR: agentDir, PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" },
  });
  const entry = { pi, cwd, token };
  agents.set(wc.id, entry);
  latest = entry;
  void startRelay(token);
  pi.onRecord((line) => {
    if (!wc.isDestroyed()) wc.send("verxl:agent-record", line);
    if (latest === entry && relay) { try { relaySend({ msg: JSON.parse(line) }); } catch {} }
  });
  pi.onExit((e) => {
    if (agents.get(wc.id) === entry) agents.delete(wc.id);
    if (latest === entry) latest = null;
    const error = e.error || (e.code ? String(e.stderr || "").slice(-400) : undefined);
    if (!wc.isDestroyed()) wc.send("verxl:agent-record", JSON.stringify({ type: "host_exit", code: e.code ?? null, error }));
  });
  return { cwd, where: "local" };
});

// Past Code sessions for one folder: pi keeps them as JSONL files whose first line names the folder
ipcMain.handle("verxl:agent-sessions", async (event, cwd) => {
  if (!fromVerxl(event)) return [];
  const root = path.join(app.getPath("userData"), "pi-agent", "sessions");
  const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(root); } catch { return []; }
  for (const d of dirs) {
    let files = [];
    try { files = fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith(".jsonl")); } catch { continue; }
    for (const f of files) {
      const file = path.join(root, d, f);
      try {
        const fd = fs.openSync(file, "r"); const buf = Buffer.alloc(65536); const n = fs.readSync(fd, buf, 0, 65536, 0); fs.closeSync(fd);
        const lines = buf.slice(0, n).toString("utf8").split("\n");
        const head = JSON.parse(lines[0]);
        if (head.cwd !== cwd) continue;
        let title = "", name = "";
        for (const l of lines.slice(1)) {
          try {
            const e = JSON.parse(l);
            if (e.type === "session_info" && e.name) name = e.name;
            if (!title && e.type === "message" && e.message && e.message.role === "user") {
              const c = e.message.content; title = typeof c === "string" ? c : (c || []).map((b) => b.text || "").join(" ");
            }
          } catch {}
        }
        if (!title && !name) continue;
        out.push({ path: file, title: (name || title).replace(/\s+/g, " ").slice(0, 80), mtime: fs.statSync(file).mtimeMs });
      } catch {}
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime).slice(0, 50);
});

ipcMain.on("verxl:agent-send", (event, line) => {
  if (!fromVerxl(event)) return;
  const a = agents.get(event.sender.id);
  const ok = agentHost.checkCommand(line);
  if (a && ok) a.pi.send(ok);
});

ipcMain.handle("verxl:agent-stop", async (event) => {
  if (!fromVerxl(event)) return false;
  const a = agents.get(event.sender.id);
  if (a) { agents.delete(event.sender.id); a.pi.close(); }
  return true;
});

app.on("web-contents-created", (_e, wc) => {
  wc.once("destroyed", () => { const a = agents.get(wc.id); if (a) { agents.delete(wc.id); a.pi.close(); } });
});

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: "#070a0f",
    title: "Verxl",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });

  win.setMenuBarVisibility(false);
  win.loadURL(APP_URL);

  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      if (new URL(url).origin === ALLOWED_ORIGIN) return { action: "allow" };
    } catch {}
    void shell.openExternal(url);
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, url) => {
    try {
      if (new URL(url).origin === ALLOWED_ORIGIN) return;
    } catch {}
    event.preventDefault();
    void shell.openExternal(url);
  });
}

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
