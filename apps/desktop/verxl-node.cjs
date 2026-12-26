#!/usr/bin/env node
// Headless Verxl device node: the "Let my routes use this device" part of the Verxl app, without a window or Code.
// For servers and always-on boxes. It signs in with one of your Verxl API keys (vrxl_live_…), turns that into a
// session every 12 hours, and carries your routes' provider calls from this machine's connection.
//
//   VERXL_API_KEY=vrxl_live_… VERXL_NODE_NAME="home server" node verxl-node.cjs
//
// Env: VERXL_API_KEY (or VERXL_API_KEY_FILE), VERXL_NODE_NAME (default: hostname), VERXL_BASE (https://verxl.com),
//      VERXL_NODE_ID_FILE (default ~/.verxl-node-id), VERXL_ALLOW_LOCAL (1 to allow your own routes to call
//      self-hosted OpenAI-compatible servers on localhost/127.0.0.1; personal use only, never public market).
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { makeNode } = require("./node-egress.cjs");

const BASE = process.env.VERXL_BASE || "https://verxl.com";
const KEY = (process.env.VERXL_API_KEY || (process.env.VERXL_API_KEY_FILE ? fs.readFileSync(process.env.VERXL_API_KEY_FILE, "utf8") : "")).trim();
const NAME = (process.env.VERXL_NODE_NAME || os.hostname().replace(/\.local$/, "")).slice(0, 60);
const ID_FILE = process.env.VERXL_NODE_ID_FILE || path.join(os.homedir(), ".verxl-node-id");
const ALLOW_LOCAL = /^(1|true|yes|on)$/i.test(String(process.env.VERXL_ALLOW_LOCAL || "").trim());
if (!KEY.startsWith("vrxl_live_")) { console.error("Set VERXL_API_KEY to one of your Verxl API keys (vrxl_live_…)."); process.exit(2); }
if (typeof WebSocket === "undefined") { console.error("Needs Node 22 or newer (built-in WebSocket)."); process.exit(2); }

let raw = ""; try { raw = fs.readFileSync(ID_FILE, "utf8").trim(); } catch {}
if (!raw) { raw = crypto.randomUUID(); fs.writeFileSync(ID_FILE, raw, { mode: 0o600 }); }

let token = "", tokenAt = 0, ws = null, delay = 5000, served = 0;
async function session() {
  if (token && Date.now() - tokenAt < 12 * 3600 * 1000) return token;
  const r = await fetch(BASE + "/api/auth/login-key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ api_key: KEY }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.token) throw new Error(`sign-in failed (${r.status}): ${j.error || ""}`);
  token = j.token; tokenAt = Date.now();
  return token;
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
    sock.onopen = () => { opened = Date.now(); sock.send(JSON.stringify({ type: "hello", role: "host", token: t, device: raw, name: NAME, platform: `${process.platform}-node`, node: true, allow_local: ALLOW_LOCAL })); console.log("connected as", NAME, ALLOW_LOCAL ? "(self-hosted models: on)" : "(self-hosted models: off)"); };
    sock.onmessage = (ev) => {
      let m; try { m = JSON.parse(String(ev.data)); } catch { return; }
      if (m.type === "relay_error") { console.error("relay:", m.error); token = ""; return; }
      if (m.egress) node.handle(m.egress);
      // Code commands are ignored: a headless node runs no agent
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
