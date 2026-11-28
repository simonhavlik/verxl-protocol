// Exposes one narrow call to verxl.com: run an app-only route step (e.g. the user's own ChatGPT sign-in) from this
// computer's network. The main process checks the page origin and the destination before sending anything.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("verxlNative", {
  platform: process.platform,
  request: (req) => ipcRenderer.invoke("verxl:provider-request", req),
});
