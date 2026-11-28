// Runs pi (the coding agent, https://pi.dev) as a child process in RPC mode and passes its JSONL records through.
// Used by the desktop app (pi on the user's own computer) and by the Code sandbox server (pi in a container).
// Pi talks to models only through Verxl: one "verxl" provider, the caller's own token, the caller's models and routes.
const fs = require("fs");
const path = require("path");

const VERXL = "https://verxl.com";

/** The caller's Verxl models and routes, in pi's models.json form. */
async function verxlModelsJson(token, base = VERXL) {
  const r = await fetch(base + "/v1/models", { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) throw new Error(`Couldn't load your models (${r.status})`);
  const j = await r.json();
  const models = (j.data || []).filter((m) => m && m.id).map((m) => ({
    id: String(m.id),
    name: m.is_user_route ? `${m.id} (your route)` : String(m.name || m.id),
    reasoning: true,
    input: ["text"],
    contextWindow: Number(m.context_length || m.context_window || 128000),
    // small-context models need the room for history, so they answer in at most 8k
    maxTokens: Number(m.context_length || m.context_window || 128000) <= 65536 ? 8192 : 16384,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }));
  return {
    providers: {
      verxl: {
        baseUrl: base + "/v1",
        api: "openai-completions",
        apiKey: "$VERXL_TOKEN",
        headers: { "X-Title": "Verxl Code" },
        compat: { supportsDeveloperRole: false, supportsStore: false, supportsReasoningEffort: true, maxTokensField: "max_tokens" },
        models,
      },
    },
  };
}

/** Pick the model pi starts with: the one asked for if the caller has it, else their first route, else Verxl's first. */
function startModel(modelsJson, wanted) {
  const list = modelsJson.providers.verxl.models;
  const hit = wanted && list.find((m) => m.id === wanted);
  const route = list.find((m) => m.name.endsWith("(your route)"));
  const m = hit || route || list[0];
  return m ? `verxl/${m.id}` : undefined;
}

/**
 * Start pi. `command` + `args` is how to run it (node + cli.js, or docker run ... pi). Returns a handle:
 * send(line) writes one command, onRecord(fn) gets each stdout record as a string, onExit(fn), close().
 */
function startPi({ command, args, cwd, env }) {
  const { spawn } = require("child_process");
  const child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  const recordFns = new Set();
  const exitFns = new Set();
  let buf = "";
  let errTail = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    let i;
    // records end at LF only; U+2028/U+2029 inside JSON strings are not boundaries
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, "");
      buf = buf.slice(i + 1);
      if (line.trim()) for (const fn of recordFns) fn(line);
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => { errTail = (errTail + d).slice(-2000); });
  child.on("error", (e) => { for (const fn of exitFns) fn({ code: null, error: e.message }); });
  child.on("exit", (code, signal) => { for (const fn of exitFns) fn({ code, signal, stderr: errTail }); });
  return {
    pid: child.pid,
    send(line) {
      if (child.stdin.writable) child.stdin.write(String(line).replace(/\n/g, " ") + "\n");
    },
    onRecord(fn) { recordFns.add(fn); return () => recordFns.delete(fn); },
    onExit(fn) { exitFns.add(fn); return () => exitFns.delete(fn); },
    close() { try { child.stdin.end(); } catch {} setTimeout(() => { try { child.kill(); } catch {} }, 5000).unref?.(); },
    kill() { try { child.kill("SIGKILL"); } catch {} },
  };
}

/** A command line from the page must be one JSON object with a string type, nothing else. */
function checkCommand(line) {
  if (typeof line !== "string" || line.length > 4 * 1024 * 1024) return null;
  try {
    const o = JSON.parse(line);
    if (!o || typeof o !== "object" || Array.isArray(o) || typeof o.type !== "string") return null;
    return JSON.stringify(o);
  } catch { return null; }
}

function writeModelsJson(agentDir, modelsJson) {
  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(path.join(agentDir, "models.json"), JSON.stringify(modelsJson, null, 2));
  // compact when 8k tokens are left (pi's default is 16k, too much for small-context models)
  const sp = path.join(agentDir, "settings.json");
  let settings = {};
  try { settings = JSON.parse(fs.readFileSync(sp, "utf8")); } catch {}
  settings.compaction = { ...(settings.compaction || {}), reserveTokens: 8192 };
  fs.writeFileSync(sp, JSON.stringify(settings, null, 2));
}

/** Common pi flags: RPC mode, continue the folder's last session, no extensions/MCP (their dialogs need a TUI). */
const PI_FLAGS = ["--mode", "rpc", "--continue", "--no-extensions", "--no-mcp", "--offline"];

module.exports = { VERXL, verxlModelsJson, startModel, startPi, checkCommand, writeModelsJson, PI_FLAGS };
