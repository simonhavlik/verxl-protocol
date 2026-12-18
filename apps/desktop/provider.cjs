// Share models: this computer serves models from its own Ollama to other verxl users, who pay per token.
// Handles: what hardware this is, whether Ollama is installed/running (install or start it), downloads with progress,
// and serving requests the relay sends ({ serve }) — only for models the person chose to share, only to the local
// Ollama at 127.0.0.1, never to any other address.
const os = require("os");
const fs = require("fs");
const path = require("path");
const { execFile, spawn } = require("child_process");

const OLLAMA = "http://127.0.0.1:11434";
const sh = (cmd, args, timeout = 8000) => new Promise((res) => execFile(cmd, args, { timeout }, (e, out) => res(e ? "" : String(out || ""))));

/** What this machine can run: Apple Silicon (unified memory), an NVIDIA/AMD card with its VRAM, or nothing usable. */
async function hardware() {
  const ram = Math.round(os.totalmem() / 1e9);
  if (process.platform === "darwin") {
    const cpu = (await sh("sysctl", ["-n", "machdep.cpu.brand_string"])).trim();
    if (process.arch === "arm64" || /Apple/.test(cpu)) return { kind: "apple", gpu: cpu || "Apple Silicon", memGB: ram, ram };
    return { kind: "intel", gpu: cpu || "Intel Mac", memGB: 0, ram };
  }
  const nv = (await sh("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"])).trim();
  if (nv) {
    const best = nv.split("\n").map((l) => { const [n, m] = l.split(","); return { n: n.trim(), m: Number(m) / 1024 }; }).sort((a, b) => b.m - a.m)[0];
    return { kind: "nvidia", gpu: best.n, memGB: Math.round(best.m * 10) / 10, ram };
  }
  if (process.platform === "linux") {
    // AMD: the driver reports VRAM in sysfs
    try {
      for (const c of fs.readdirSync("/sys/class/drm")) {
        const f = `/sys/class/drm/${c}/device/mem_info_vram_total`;
        if (/^card\d+$/.test(c) && fs.existsSync(f)) {
          const gb = Number(fs.readFileSync(f, "utf8")) / 1e9;
          if (gb >= 1) return { kind: "amd", gpu: "AMD Radeon", memGB: Math.round(gb * 10) / 10, ram };
        }
      }
    } catch {}
  }
  if (process.platform === "win32") {
    const out = await sh("powershell", ["-NoProfile", "-Command", "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name"]);
    if (/Radeon/i.test(out)) {
      // Windows under-reports VRAM above 4 GB; ask the registry for the real size
      const q = await sh("powershell", ["-NoProfile", "-Command", "(Get-ItemProperty 'HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue).'HardwareInformation.qwMemorySize' | Measure-Object -Maximum | Select-Object -ExpandProperty Maximum"]);
      const gb = Number(q.trim()) / 1e9;
      return { kind: "amd", gpu: out.split("\n").find((l) => /Radeon/i.test(l)).trim(), memGB: gb ? Math.round(gb * 10) / 10 : 0, ram };
    }
  }
  return { kind: "none", gpu: "", memGB: 0, ram };
}

function ollamaPaths() {
  if (process.platform === "darwin") return ["/Applications/Ollama.app/Contents/Resources/ollama", "/usr/local/bin/ollama", "/opt/homebrew/bin/ollama"];
  if (process.platform === "win32") return [path.join(process.env.LOCALAPPDATA || "", "Programs", "Ollama", "ollama.exe")];
  return ["/usr/local/bin/ollama", "/usr/bin/ollama", path.join(os.homedir(), ".local/bin/ollama")];
}
const installed = () => ollamaPaths().find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || "";

async function status() {
  let version = "";
  try { const r = await fetch(OLLAMA + "/api/version", { signal: AbortSignal.timeout(1500) }); if (r.ok) version = (await r.json()).version || "?"; } catch {}
  return { installed: Boolean(installed() || version), running: Boolean(version), version };
}

/** Start Ollama with settings that fit sharing: flash attention and an 8-bit KV cache (about half the cache memory). */
async function start(optimise) {
  const env = { ...process.env, ...(optimise ? { OLLAMA_FLASH_ATTENTION: "1", OLLAMA_KV_CACHE_TYPE: "q8_0" } : {}), OLLAMA_HOST: "127.0.0.1:11434" };
  if (process.platform === "darwin" && fs.existsSync("/Applications/Ollama.app")) {
    if (optimise) { await sh("launchctl", ["setenv", "OLLAMA_FLASH_ATTENTION", "1"]); await sh("launchctl", ["setenv", "OLLAMA_KV_CACHE_TYPE", "q8_0"]); }
    await sh("open", ["-g", "-a", "Ollama"]);
  } else if (process.platform === "win32" && fs.existsSync(path.join(process.env.LOCALAPPDATA || "", "Programs", "Ollama", "ollama app.exe"))) {
    spawn(path.join(process.env.LOCALAPPDATA, "Programs", "Ollama", "ollama app.exe"), [], { detached: true, stdio: "ignore", env }).unref();
  } else {
    const bin = installed();
    if (!bin) throw new Error("Ollama isn't installed.");
    spawn(bin, ["serve"], { detached: true, stdio: "ignore", env }).unref();
  }
  for (let i = 0; i < 20; i++) { await new Promise((r) => setTimeout(r, 750)); if ((await status()).running) return status(); }
  throw new Error("Ollama didn't start. Open it once yourself, then try again.");
}

/** Install Ollama from ollama.com. macOS: the app into /Applications. Windows: the official installer.
 *  Linux needs root for the official script, so the page shows the command instead. */
async function install(onProgress, net) {
  if (process.platform === "linux") return { manual: "curl -fsSL https://ollama.com/install.sh | sh" };
  const url = process.platform === "darwin" ? "https://ollama.com/download/Ollama-darwin.zip" : "https://ollama.com/download/OllamaSetup.exe";
  const dest = path.join(os.tmpdir(), path.basename(url));
  const res = await net.fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const total = Number(res.headers.get("content-length")) || 0;
  const out = fs.createWriteStream(dest);
  const reader = res.body.getReader();
  let got = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    out.write(Buffer.from(value)); got += value.length;
    onProgress({ stage: "download", completed: got, total });
  }
  await new Promise((r) => out.end(r));
  onProgress({ stage: "install" });
  if (process.platform === "darwin") {
    await sh("ditto", ["-x", "-k", dest, "/Applications"], 120000);
    if (!fs.existsSync("/Applications/Ollama.app")) throw new Error("Couldn't put Ollama in Applications.");
    return start(true);
  }
  await new Promise((resolve, reject) => {
    const p = spawn(dest, ["/SILENT"], { stdio: "ignore" });
    p.on("exit", (c) => (c === 0 ? resolve() : reject(new Error(`Installer exited with ${c}`))));
    p.on("error", reject);
  });
  return start(true);
}

async function localModels() {
  try { const r = await fetch(OLLAMA + "/api/tags", { signal: AbortSignal.timeout(3000) }); return ((await r.json()).models || []).map((m) => ({ name: m.name, size: m.size })); } catch { return []; }
}

/** Download a model through Ollama's own pull, reporting its progress (bytes done of total, across all layers). */
const pulls = new Map(); // tag -> AbortController
async function pull(tag, onProgress) {
  if (pulls.has(tag)) return { already: true };
  const ctrl = new AbortController();
  pulls.set(tag, ctrl);
  try {
    const r = await fetch(OLLAMA + "/api/pull", { method: "POST", body: JSON.stringify({ model: tag, stream: true }), signal: ctrl.signal });
    if (!r.ok || !r.body) throw new Error(`Ollama said ${r.status}`);
    const layers = new Map();
    const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let e; try { e = JSON.parse(line); } catch { continue; }
        if (e.error) throw new Error(e.error);
        if (e.digest && e.total) layers.set(e.digest, { total: e.total, completed: e.completed || 0 });
        let total = 0, completed = 0; for (const l of layers.values()) { total += l.total; completed += l.completed; }
        onProgress({ tag, status: e.status || "", total, completed });
      }
    }
    onProgress({ tag, status: "success", done: true });
    return { ok: true };
  } catch (e) {
    onProgress({ tag, status: ctrl.signal.aborted ? "cancelled" : "error", error: String(e.message || e), done: true });
    return { ok: false, error: String(e.message || e) };
  } finally { pulls.delete(tag); }
}
const cancelPull = (tag) => { const c = pulls.get(tag); if (c) c.abort(); };
async function remove(tag) { await fetch(OLLAMA + "/api/delete", { method: "DELETE", body: JSON.stringify({ model: tag }) }); }

/**
 * Serving: the relay sends { serve: { id, model, body } }. `shared()` returns the models this person shares, as
 * [{ id, tag, ctx }]. Answers go back as egress_* frames (same as device nodes).
 */
function makeServer({ shared, send, onServed }) {
  const running = new Map();
  async function run(m) {
    const s = shared().find((x) => x.id === m.model);
    if (!s) return send({ type: "egress_fail", id: m.id, error: "not shared here" });
    let body; try { body = JSON.parse(m.body); } catch { return send({ type: "egress_fail", id: m.id, error: "bad request" }); }
    // only chat fields pass; the model and its context are set here, never by the caller
    const req = {
      model: s.tag, messages: body.messages, stream: true, stream_options: { include_usage: true },
      ...(typeof body.temperature === "number" ? { temperature: body.temperature } : {}),
      ...(body.max_tokens ? { max_tokens: Math.min(Number(body.max_tokens) || 4096, 32768) } : {}),
      ...(Array.isArray(body.tools) ? { tools: body.tools } : {}),
      ...(body.reasoning_effort ? { reasoning_effort: body.reasoning_effort } : {}),
      options: { num_ctx: s.ctx },
    };
    const ctrl = new AbortController(); running.set(m.id, ctrl);
    const t0 = Date.now();
    try {
      const r = await fetch(OLLAMA + "/v1/chat/completions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req), signal: ctrl.signal });
      send({ type: "egress_head", id: m.id, status: r.status, content_type: r.headers.get("content-type") || "text/event-stream" });
      const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = "", last = Date.now(), all = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const t = dec.decode(value, { stream: true }); buf += t; all += t.length;
        if (buf.length > 8192 || Date.now() - last > 40) { send({ type: "egress_chunk", id: m.id, data: buf }); buf = ""; last = Date.now(); }
      }
      buf += dec.decode(); if (buf) send({ type: "egress_chunk", id: m.id, data: buf });
      send({ type: "egress_end", id: m.id });
      if (onServed) onServed({ model: s.id, ms: Date.now() - t0, chars: all });
    } catch (e) {
      send({ type: "egress_fail", id: m.id, error: ctrl.signal.aborted ? "stopped" : `ollama: ${String(e.message || e).slice(0, 80)}` });
    } finally { running.delete(m.id); }
  }
  return {
    handle(m) {
      if (!m || typeof m.id !== "string") return;
      if (m.type === "serve") void run(m);
      else if (m.type === "egress_abort") { const c = running.get(m.id); if (c) c.abort(); }
    },
    busy: () => running.size,
  };
}

module.exports = { hardware, status, start, install, localModels, pull, cancelPull, remove, makeServer };
