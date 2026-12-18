// Exposes narrow calls to verxl.com: run an app-only route step (e.g. the user's own ChatGPT sign-in) from this
// computer's network, and drive Verxl Code (pi, the coding agent) in a folder on this computer. The main process
// checks the page origin, and for route steps the destination, before doing anything.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("verxlNative", {
  platform: process.platform,
  update: {
    info: () => ipcRenderer.invoke("verxl:update-info"),
    check: () => ipcRenderer.invoke("verxl:update-check"),
    onState: (fn) => { const h = (_e, s) => fn(s); ipcRenderer.on("verxl:update-state", h); return () => ipcRenderer.removeListener("verxl:update-state", h); },
  },
  request: (req) => ipcRenderer.invoke("verxl:provider-request", req),
  node: {
    signin: (token) => ipcRenderer.invoke("verxl:node-signin", String(token || "")),
    info: () => ipcRenderer.invoke("verxl:node-info"),
  },
  provider: {
    info: () => ipcRenderer.invoke("verxl:provider-info"),
    start: () => ipcRenderer.invoke("verxl:provider-start"),
    install: () => ipcRenderer.invoke("verxl:provider-install"),
    pull: (tag) => ipcRenderer.invoke("verxl:provider-pull", String(tag)),
    cancel: (tag) => ipcRenderer.invoke("verxl:provider-cancel", String(tag)),
    remove: (tag) => ipcRenderer.invoke("verxl:provider-remove", String(tag)),
    share: (patch) => ipcRenderer.invoke("verxl:provider-share", patch || {}),
    recheck: () => ipcRenderer.invoke("verxl:provider-recheck"),
    onProgress: (fn) => {
      const h = (_e, p) => fn(p);
      ipcRenderer.on("verxl:provider-progress", h);
      return () => ipcRenderer.removeListener("verxl:provider-progress", h);
    },
  },
  agent: {
    pickFolder: () => ipcRenderer.invoke("verxl:agent-pick-folder"),
    start: (opts) => ipcRenderer.invoke("verxl:agent-start", opts),
    send: (line) => ipcRenderer.send("verxl:agent-send", String(line)),
    stop: () => ipcRenderer.invoke("verxl:agent-stop"),
    info: () => ipcRenderer.invoke("verxl:agent-info"),
    settings: (patch) => ipcRenderer.invoke("verxl:agent-settings", patch || {}),
    sessions: (cwd) => ipcRenderer.invoke("verxl:agent-sessions", String(cwd || "")),
    onRecord: (fn) => {
      const h = (_e, line) => fn(line);
      ipcRenderer.on("verxl:agent-record", h);
      return () => ipcRenderer.removeListener("verxl:agent-record", h);
    },
  },
});
