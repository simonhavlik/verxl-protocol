// Device node: runs a provider call that verxl.com's router sent here through the relay, from this device's own
// connection, and streams the answer back. Used by the desktop app and by the headless node (verxl-node.cjs).
// Only calls to model providers leave: known gateways, or any other public https host (a person's own
// OpenAI-compatible endpoint). Never plain http, IP addresses, localhost or LAN names, so the relay can't use
// this device to reach the person's home network — unless the user explicitly opts in to personal self-hosted
// models (allowLocal), in which case loopback OpenAI-compatible LLM paths (/models, /chat/completions) are
// reachable for that user's own routes only (never shared on the public market).
const KNOWN = new Set([
  "chatgpt.com", "api.kilo.ai", "openrouter.ai", "api.deepseek.com", "api.openai.com", "api.groq.com", "api.mistral.ai",
  "api.together.xyz", "generativelanguage.googleapis.com", "api.literouter.com", "api.x.ai", "api.moonshot.ai",
  "token-plan-ams.xiaomimimo.com", "token-plan.ap-southeast-1.maas.aliyuncs.com",
]);
const MAX_BODY = 8 * 1024 * 1024;
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const LOCAL_LLM_PATH = /\/(models|chat\/completions|completions|embeddings)\/?$/i;

function isLocalUrl(raw) {
  let u; try { u = new URL(String(raw)); } catch { return false; }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password) return false;
  return LOCAL_HOSTS.has(u.hostname.toLowerCase());
}

function allowed(raw, opts = {}) {
  let u; try { u = new URL(String(raw)); } catch { return "bad address"; }
  if (u.username || u.password) return "no credentials in URL";
  const h = u.hostname.toLowerCase();
  if (LOCAL_HOSTS.has(h)) {
    if (u.protocol !== "http:" && u.protocol !== "https:") return "only http or https";
    const on = typeof opts.allowLocal === "function" ? Boolean(opts.allowLocal()) : Boolean(opts.allowLocal);
    if (!on) return "self-hosted models are off on this device";
    if (!LOCAL_LLM_PATH.test(u.pathname)) return "only OpenAI-compatible model endpoints on localhost";
    return null;
  }
  if (u.protocol !== "https:") return "only https";
  if (KNOWN.has(h)) return null;
  if (/^[\d.]+$/.test(h) || h.includes(":") || h.startsWith("[")) return "no IP addresses";
  if (!h.includes(".") || /(^|\.)(localhost|local|lan|home|internal|intranet|corp|home\.arpa)$/.test(h)) return "no local names";
  return null;
}

/**
 * makeNode({ fetchImpl, send, onUse, allowLocal }) -> { handle(msg) }. `send(obj)` sends an { egress: obj } frame to the relay.
 * Messages: egress {id,url,method,headers,body} | egress_abort {id}.
 * Answers: egress_head {id,status,content_type} -> egress_chunk {id,data}* -> egress_end {id}, or egress_fail {id,error}.
 */
function makeNode({ fetchImpl, send, onUse, allowLocal = false }) {
  const running = new Map(); // id -> AbortController
  async function run(m) {
    const why = allowed(m.url, { allowLocal });
    if (why) return send({ type: "egress_fail", id: m.id, error: `refused: ${why}` });
    const body = typeof m.body === "string" ? m.body : "";
    if (body.length > MAX_BODY) return send({ type: "egress_fail", id: m.id, error: "request too large" });
    const method = m.method === "GET" ? "GET" : "POST";
    const headers = {};
    for (const [k, v] of Object.entries(m.headers || {})) if (!/^(host|content-length|connection|cookie)$/i.test(k)) headers[k] = String(v);
    const ctrl = new AbortController();
    running.set(m.id, ctrl);
    const timer = setTimeout(() => ctrl.abort(), 30 * 60 * 1000);
    try {
      const res = await fetchImpl(String(m.url), { method, headers, body: method === "POST" ? body : undefined, signal: ctrl.signal });
      const ct = res.headers.get("content-type") || "";
      if (onUse) try { onUse({ host: new URL(m.url).hostname, status: res.status }); } catch {}
      // errors are read whole, so the relay can decide whether another device should try
      if (res.status >= 400) {
        const text = (await res.text().catch(() => "")).slice(0, 64 * 1024);
        send({ type: "egress_head", id: m.id, status: res.status, content_type: ct });
        if (text) send({ type: "egress_chunk", id: m.id, data: text });
        return send({ type: "egress_end", id: m.id });
      }
      send({ type: "egress_head", id: m.id, status: res.status, content_type: ct });
      if (res.body) {
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "", last = Date.now();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          // small batches keep streaming smooth without one frame per token
          if (buf.length > 16384 || Date.now() - last > 40) { send({ type: "egress_chunk", id: m.id, data: buf }); buf = ""; last = Date.now(); }
        }
        buf += dec.decode();
        if (buf) send({ type: "egress_chunk", id: m.id, data: buf });
      }
      send({ type: "egress_end", id: m.id });
    } catch (e) {
      send({ type: "egress_fail", id: m.id, error: ctrl.signal.aborted ? "stopped" : `network: ${String((e && e.message) || e).slice(0, 80)}` });
    } finally {
      clearTimeout(timer);
      running.delete(m.id);
    }
  }
  return {
    handle(m) {
      if (!m || typeof m.id !== "string") return;
      if (m.type === "egress") void run(m);
      else if (m.type === "egress_abort") { const c = running.get(m.id); if (c) c.abort(); }
    },
    busy: () => running.size,
  };
}

module.exports = { makeNode, allowed, isLocalUrl };
