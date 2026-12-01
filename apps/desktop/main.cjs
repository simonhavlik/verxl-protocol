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

// Verxl Code: pi, the coding agent, runs only here on this computer. One pi per app, kept running while the window is
// closed (tray), so this computer can be driven from Verxl on a phone, the web or another computer via the relay.
// Settings, the signed-in token (encrypted with the OS keychain) and pi's sessions live in the app's data folder.
const os = require("os");
const crypto = require("crypto");
const { Tray, Menu, safeStorage, nativeImage } = require("electron");
const DATA = () => app.getPath("userData");
const AGENT_DIR = () => path.join(DATA(), "pi-agent");
const DEFAULT_CWD = () => path.join(os.homedir(), "Verxl Code");
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const settingsFile = () => path.join(DATA(), "settings.json");
let settings = null;
function getSettings() { if (!settings) settings = { autostart: false, background: true, cwd: "", ...readJson(settingsFile(), {}) }; return settings; }
function saveSettings(patch) {
  settings = { ...getSettings(), ...patch };
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
  app.setLoginItemSettings({ openAtLogin: Boolean(settings.autostart), openAsHidden: true, args: ["--hidden"] });
  return settings;
}
function saveToken(token) {
  try { if (safeStorage.isEncryptionAvailable()) fs.writeFileSync(path.join(DATA(), "token.bin"), safeStorage.encryptString(token)); } catch {}
}
function loadToken() {
  try { return safeStorage.decryptString(fs.readFileSync(path.join(DATA(), "token.bin"))); } catch { return ""; }
}
function deviceId() {
  const f = path.join(DATA(), "device-id");
  let d = ""; try { d = fs.readFileSync(f, "utf8"); } catch { d = crypto.randomUUID(); fs.writeFileSync(f, d); }
  return { raw: d, id: crypto.createHash("sha256").update(d).digest("hex").slice(0, 12) };
}

function piCli() {
  const dir = path.join(__dirname, "node_modules", "@earendil-works", "pi-coding-agent");
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  return path.join(dir, typeof pkg.bin === "string" ? pkg.bin : pkg.bin.pi);
}
function webAccess() {
  const dir = path.join(__dirname, "node_modules", "pi-web-access");
  try { const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")); return ((pkg.pi && pkg.pi.extensions) || []).flatMap((e) => ["-e", path.join(dir, e)]); } catch { return []; }
}

let agent = null; // { pi, cwd, token }
function broadcast(line) {
  for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send("verxl:agent-record", line);
  if (relay && relay.readyState === 1) { try { relay.send(JSON.stringify({ msg: JSON.parse(line) })); } catch {} }
}
async function startAgent({ cwd, token, model, restart }) {
  cwd = cwd || getSettings().cwd || DEFAULT_CWD();
  fs.mkdirSync(cwd, { recursive: true });
  if (agent && agent.cwd === cwd && agent.token === token && !restart) { void startRelay(token); return { cwd, reused: true }; }
  if (agent) { const old = agent; agent = null; old.pi.close(); }
  const models = await agentHost.verxlModelsJson(token);
  agentHost.writeModelsJson(AGENT_DIR(), models);
  const m = agentHost.startModel(models, model);
  const pi = agentHost.startPi({
    command: process.execPath,
    args: [piCli(), ...agentHost.PI_FLAGS, ...webAccess(), ...(m ? ["--model", m] : [])],
    cwd,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", VERXL_TOKEN: token, PI_CODING_AGENT_DIR: AGENT_DIR(), PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" },
  });
  const entry = { pi, cwd, token };
  agent = entry;
  saveSettings({ cwd }); saveToken(token);
  pi.onRecord((line) => { if (agent === entry) broadcast(line); });
  pi.onExit((e) => {
    if (agent === entry) agent = null;
    broadcast(JSON.stringify({ type: "host_exit", code: e.code ?? null, error: e.error || (e.code ? String(e.stderr || "").slice(-400) : undefined) }));
  });
  void startRelay(token);
  broadcast(JSON.stringify({ type: "host_ready", cwd }));
  return { cwd };
}

// The relay only passes messages between your own signed-in devices; pi runs here and nowhere else.
// Reconnects back off (10 s doubling to 10 min) so a flapping link can't hammer verxl.com's API, and stop
// for good when the relay says this computer was replaced (4001) or the sign-in is no longer valid.
let relay = null, relayToken = "", relayRetry = null, relayUrl = null, relayDelay = 10000, relayDeadToken = "";
const RELAY_MAX_DELAY = 10 * 60 * 1000;
function retryRelay(token) {
  clearTimeout(relayRetry);
  relayRetry = setTimeout(() => { relayToken = ""; startRelay(token); }, relayDelay);
  relayDelay = Math.min(relayDelay * 2, RELAY_MAX_DELAY);
}
async function startRelay(token) {
  if (!token || token === relayDeadToken || (relayToken === token && relay && relay.readyState <= 1)) return;
  relayToken = token;
  try { relay && relay.close(); } catch {}
  let url = relayUrl;
  if (!url) {
    try {
      const r = await fetch("https://verxl.com/api/agent/relay", { headers: { Authorization: `Bearer ${token}` } });
      if (r.status === 401) { relayDeadToken = token; return; } // signed out: wait for a new sign-in
      url = relayUrl = (await r.json()).url;
    } catch {}
  }
  if (!url) { retryRelay(token); return; }
  const ws = new WebSocket(url);
  relay = ws;
  let openedAt = 0;
  ws.onopen = () => { openedAt = Date.now(); ws.send(JSON.stringify({ type: "hello", role: "host", token, device: deviceId().raw, name: os.hostname().replace(/\.local$/, "") })); };
  ws.onmessage = async (ev) => {
    let m; try { m = JSON.parse(String(ev.data)); } catch { return; }
    if (m && m.type === "relay_error") { relayDeadToken = token; return; } // relay rejected the sign-in
    if (!m || !m.msg) return;
    const send = (msg) => { try { ws.send(JSON.stringify({ to: m.from, msg })); } catch {} };
    if (m.msg.type === "remote_hello") {
      try { const r = await startAgent({ token: relayToken }); send({ type: "host_ready", cwd: r.cwd }); }
      catch (e) { send({ type: "host_error", error: String(e && e.message || e) }); }
      return;
    }
    if (m.msg.type === "remote_sessions") { send({ type: "host_sessions", cwd: agent ? agent.cwd : "", sessions: agent ? listSessions(agent.cwd) : [] }); return; }
    const line = agentHost.checkCommand(JSON.stringify(m.msg));
    if (line && agent) agent.pi.send(line);
  };
  ws.onclose = (ev) => {
    if (relay !== ws) return;
    relay = null;
    if (ev && ev.code === 4001) return; // another copy of the app on this computer took over
    if (token === relayDeadToken) return;
    if (openedAt && Date.now() - openedAt > 60000) relayDelay = 10000; // it was healthy: start over
    retryRelay(token);
  };
}

const guard = (event) => { if (!fromVerxl(event)) throw new Error("not allowed from this page"); };
const fromVerxl = (event) => new URL(event.senderFrame.url).origin === ALLOWED_ORIGIN;
ipcMain.handle("verxl:agent-info", (event) => { guard(event); return { deviceId: deviceId().id, defaultCwd: DEFAULT_CWD(), cwd: agent ? agent.cwd : (getSettings().cwd || DEFAULT_CWD()), running: Boolean(agent), settings: getSettings() }; });
ipcMain.handle("verxl:agent-settings", (event, patch) => {
  guard(event);
  const p = {}; if (patch && typeof patch.autostart === "boolean") p.autostart = patch.autostart; if (patch && typeof patch.background === "boolean") p.background = patch.background;
  return saveSettings(p);
});
ipcMain.handle("verxl:agent-pick-folder", async (event) => {
  guard(event);
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { title: "Where Code works", defaultPath: (agent && agent.cwd) || DEFAULT_CWD(), properties: ["openDirectory", "createDirectory"] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle("verxl:agent-start", async (event, opts) => {
  guard(event);
  const token = String((opts && opts.token) || "");
  if (!token) throw new Error("Sign in first.");
  const cwd = opts && opts.cwd ? String(opts.cwd) : "";
  if (cwd && fs.existsSync(cwd) && !fs.statSync(cwd).isDirectory()) throw new Error("That isn't a folder.");
  const r = await startAgent({ cwd, token, model: opts && opts.model, restart: opts && opts.restart });
  return { cwd: r.cwd, where: "local", reused: Boolean(r.reused) };
});
ipcMain.on("verxl:agent-send", (event, line) => { if (!fromVerxl(event)) return; const ok = agentHost.checkCommand(line); if (agent && ok) agent.pi.send(ok); });
ipcMain.handle("verxl:agent-stop", async (event) => { guard(event); if (agent) { const a = agent; agent = null; a.pi.close(); } return true; });
ipcMain.handle("verxl:agent-sessions", async (event, cwd) => { guard(event); return listSessions(cwd); });
function listSessions(cwd) {
  const root = path.join(AGENT_DIR(), "sessions");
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
            if (!title && e.type === "message" && e.message && e.message.role === "user") { const c = e.message.content; title = typeof c === "string" ? c : (c || []).map((b) => b.text || "").join(" "); }
          } catch {}
        }
        if (title || name) out.push({ path: file, title: (name || title).replace(/\s+/g, " ").slice(0, 80), mtime: fs.statSync(file).mtimeMs });
      } catch {}
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime).slice(0, 50);
}

let tray = null, quitting = false;
function makeTray() {
  if (tray) return;
  try {
    const img = nativeImage.createFromPath(path.join(__dirname, "build", "icon.png")).resize({ width: 18, height: 18 });
    tray = new Tray(img);
    tray.setToolTip("Verxl — Code keeps running");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Open Verxl", click: () => showWindow() },
      { type: "separator" },
      { label: "Quit", click: () => { quitting = true; app.quit(); } },
    ]));
    tray.on("click", () => showWindow());
  } catch {}
}
function showWindow() { const w = BrowserWindow.getAllWindows()[0]; if (w) { w.show(); w.focus(); } else createWindow(); }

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
  // closing the window keeps Code (pi) and remote control running; the window itself is freed
  win.on("close", () => { if (!quitting && getSettings().background) makeTray(); });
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

app.on("before-quit", () => { quitting = true; if (agent) agent.pi.close(); });
app.whenReady().then(() => {
  // signed in before: start Code and remote control right away, even with no window
  const t = loadToken();
  if (t) startAgent({ token: t }).catch(() => {});
  if (getSettings().background) makeTray();
  if (!process.argv.includes("--hidden") && !app.getLoginItemSettings().wasOpenedAsHidden) createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (!getSettings().background && process.platform !== "darwin") app.quit();
});
