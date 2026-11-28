const path = require("path");
const { app, BrowserWindow, ipcMain, net, shell } = require("electron");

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
