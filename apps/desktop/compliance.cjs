// Compliance for shared models. A model is offered to other people only when
//  1. the server answering on 127.0.0.1:11434 is the official Ollama build
//     (macOS: Ollama.app signed by Ollama's Apple team; Windows: Authenticode signature of Ollama Inc.;
//      Linux: the official install path and a released version, since Linux binaries carry no signature),
//  2. the model on disk is exactly what Ollama's registry publishes for that tag (same weights, same default
//     settings, same template), not a renamed or locally modified model, and its weight files are intact,
//  3. it runs with the settings set in this app (context no larger than the model supports, KV cache not
//     squeezed below 8 bits).
// Results go to the relay with every status update; the relay routes only to models that passed.
const os = require("os");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");

const OLLAMA = "http://127.0.0.1:11434";
const APPLE_TEAM = "3MU9H2V9Y9"; // Ollama's Apple Developer team
const WIN_SIGNER = /Ollama Inc/i;
const sh = (cmd, args, timeout = 8000) => new Promise((res) => execFile(cmd, args, { timeout, maxBuffer: 4 << 20 }, (e, out, err) => res({ ok: !e, out: String(out || ""), err: String(err || "") })));
const getJson = async (url, init = {}, ms = 8000) => { const r = await fetch(url, { ...init, signal: AbortSignal.timeout(ms) }); if (!r.ok) throw Object.assign(new Error(`${r.status}`), { status: r.status }); return r.json(); };

// ------------------------------------------------------------------ 1. the Ollama build
let build = { ok: false, state: "checking", reason: "Checking Ollama…", pid: 0, checkedAt: 0 };
const releaseSeen = new Map(); // version -> bool

async function listenerPid() {
  if (process.platform === "win32") {
    const r = await sh("powershell", ["-NoProfile", "-Command", "(Get-NetTCPConnection -LocalPort 11434 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess"]);
    return Number(r.out.trim()) || 0;
  }
  const r = await sh("lsof", ["-nP", "-iTCP:11434", "-sTCP:LISTEN", "-Fp"]);
  const m = r.out.match(/^p(\d+)/m);
  if (m) return Number(m[1]);
  if (process.platform === "linux") {
    // the system service runs as its own user, so lsof can't see it; systemd can say which process it is
    const s = await sh("systemctl", ["show", "ollama", "-p", "MainPID", "--value"]);
    return Number(s.out.trim()) || 0;
  }
  return 0;
}

async function processEnv(pid) {
  const env = {};
  try {
    if (process.platform === "linux") {
      for (const kv of fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0")) { const i = kv.indexOf("="); if (i > 0) env[kv.slice(0, i)] = kv.slice(i + 1); }
    } else if (process.platform === "darwin") {
      const r = await sh("ps", ["eww", "-o", "command=", "-p", String(pid)]);
      for (const m of r.out.matchAll(/\b(OLLAMA_[A-Z_]+)=(\S*)/g)) env[m[1]] = m[2];
      if (!env.OLLAMA_KV_CACHE_TYPE) { const l = await sh("launchctl", ["getenv", "OLLAMA_KV_CACHE_TYPE"]); if (l.out.trim()) env.OLLAMA_KV_CACHE_TYPE = l.out.trim(); }
    } else if (process.platform === "win32") {
      for (const scope of ["User", "Machine"]) {
        const r = await sh("powershell", ["-NoProfile", "-Command", `[Environment]::GetEnvironmentVariable('OLLAMA_KV_CACHE_TYPE','${scope}')`]);
        if (r.out.trim()) { env.OLLAMA_KV_CACHE_TYPE = r.out.trim(); break; }
      }
    }
  } catch {}
  if (process.platform === "linux" && !env.OLLAMA_KV_CACHE_TYPE) {
    const s = await sh("systemctl", ["show", "ollama", "-p", "Environment", "--value"]);
    const m = s.out.match(/OLLAMA_KV_CACHE_TYPE=(\S+)/); if (m) env.OLLAMA_KV_CACHE_TYPE = m[1];
  }
  return env;
}

async function checkMac(pid) {
  const r = await sh("ps", ["-o", "comm=", "-p", String(pid)]);
  const exe = r.out.trim();
  const app = exe.match(/^(.*\/Ollama\.app)\//);
  if (!app) return { ok: false, exe, reason: exe ? `Port 11434 is answered by ${path.basename(exe)} at ${exe}, not the Ollama app. Homebrew and self-built Ollama can't share; install Ollama from ollama.com.` : "Couldn't tell which program answers on port 11434." };
  const v = await sh("codesign", ["--verify", "--strict", "--deep", app[1]], 60000);
  if (!v.ok) return { ok: false, exe, reason: "Ollama.app's signature doesn't check out (the app was modified). Reinstall Ollama from ollama.com." };
  const d = await sh("codesign", ["-dv", exe]);
  if (!(d.err + d.out).includes(`TeamIdentifier=${APPLE_TEAM}`)) return { ok: false, exe, reason: "The Ollama server isn't signed by Ollama. Reinstall Ollama from ollama.com." };
  return { ok: true, exe, method: "signature" };
}

async function checkWindows(pid) {
  const r = await sh("powershell", ["-NoProfile", "-Command", `$e=(Get-Process -Id ${pid}).Path; $s=Get-AuthenticodeSignature -FilePath $e; "$e|$($s.Status)|$($s.SignerCertificate.Subject)"`], 20000);
  const [exe = "", status = "", subject = ""] = r.out.trim().split("|");
  if (!exe) return { ok: false, exe, reason: "Couldn't tell which program answers on port 11434." };
  if (!/ollama/i.test(path.basename(exe))) return { ok: false, exe, reason: `Port 11434 is answered by ${path.basename(exe)}, not Ollama. Install Ollama from ollama.com.` };
  if (status !== "Valid") return { ok: false, exe, reason: `Ollama's signature is ${status || "missing"} (${exe}). Reinstall Ollama from ollama.com.` };
  if (!WIN_SIGNER.test(subject)) return { ok: false, exe, reason: `Ollama is signed by "${subject}", not Ollama Inc. Reinstall Ollama from ollama.com.` };
  return { ok: true, exe, method: "signature" };
}

async function checkLinux(pid, version) {
  let exe = "";
  try { exe = fs.readlinkSync(`/proc/${pid}/exe`); } catch {}
  if (!exe) { try { exe = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")[0]; } catch {} }
  if (!exe) return { ok: false, exe, reason: "Couldn't tell which program answers on port 11434. Install Ollama with the official script from ollama.com." };
  const official = ["/usr/local/bin/ollama", "/usr/bin/ollama"];
  if (!official.includes(exe)) return { ok: false, exe, reason: `Ollama runs from ${exe}. Only the official install (/usr/local/bin/ollama, from ollama.com's script) can share.` };
  const v = await sh(exe, ["--version"]);
  const local = (v.out.match(/(\d+\.\d+\.\d+[\w.-]*)/) || [])[1] || "";
  if (local && version && local !== version) return { ok: false, exe, reason: `The running Ollama (${version}) isn't the installed one (${local}). Restart Ollama.` };
  if (!releaseSeen.has(version)) {
    try { await getJson(`https://api.github.com/repos/ollama/ollama/releases/tags/v${version}`, { headers: { Accept: "application/vnd.github+json" } }); releaseSeen.set(version, true); }
    catch (e) { if (e.status === 404) releaseSeen.set(version, false); else return { ok: true, exe, method: "path" }; }
  }
  if (!releaseSeen.get(version)) return { ok: false, exe, reason: `Ollama ${version} isn't an official release. Install it with the script from ollama.com.` };
  return { ok: true, exe, method: "path" };
}

async function checkBuild(force) {
  let version = "";
  try { version = (await getJson(OLLAMA + "/api/version", {}, 2000)).version || ""; } catch {}
  if (!version) { build = { ok: false, state: "failed", reason: "Ollama isn't running.", pid: 0, checkedAt: Date.now() }; return build; }
  const pid = await listenerPid();
  if (!force && build.state !== "checking" && pid && pid === build.pid && build.version === version && Date.now() - build.checkedAt < 10 * 60 * 1000) return build;
  if (!pid) { build = { ok: false, state: "failed", reason: "Couldn't tell which program answers on port 11434.", pid: 0, version, checkedAt: Date.now() }; return build; }
  const r = process.platform === "darwin" ? await checkMac(pid) : process.platform === "win32" ? await checkWindows(pid) : await checkLinux(pid, version);
  const env = await processEnv(pid);
  const kv = (env.OLLAMA_KV_CACHE_TYPE || "f16").toLowerCase();
  if (r.ok && !["f16", "q8_0", ""].includes(kv)) { r.ok = false; r.reason = `Ollama's KV cache is set to ${kv}, which lowers answer quality. Remove OLLAMA_KV_CACHE_TYPE or set it to q8_0, then restart Ollama.`; }
  build = { ok: r.ok, state: r.ok ? "verified" : "failed", reason: r.ok ? "" : r.reason, method: r.method || "", exe: r.exe || "", version, kv, pid, checkedAt: Date.now() };
  return build;
}

// ------------------------------------------------------------------ 2 + 3. the models
function modelDirs() {
  const home = os.homedir();
  return [process.env.OLLAMA_MODELS, path.join(home, ".ollama", "models"), "/usr/share/ollama/.ollama/models", "/var/lib/ollama/.ollama/models",
    process.platform === "win32" ? path.join(process.env.USERPROFILE || home, ".ollama", "models") : ""].filter(Boolean);
}
/** "lfm3" -> registry.ollama.ai/library/lfm3:latest ; "hf.co/u/r:Q4_K_M" -> hf.co/u/r:Q4_K_M */
function parseTag(tag) {
  let [name, ref] = [tag, "latest"];
  const i = tag.lastIndexOf(":"); if (i > tag.lastIndexOf("/")) { name = tag.slice(0, i); ref = tag.slice(i + 1); }
  const parts = name.split("/");
  let host = "registry.ollama.ai";
  if (parts.length > 1 && parts[0].includes(".")) host = parts.shift();
  if (parts.length === 1) parts.unshift("library");
  return { host, repo: parts.join("/"), ref };
}
const contentLayers = (m) => (m.layers || []).filter((l) => String(l.mediaType || "").startsWith("application/vnd.ollama.image."));
const WEIGHTS = /image\.(model|tensor|projector|adapter)$/;
const layerKey = (m) => [m.config && m.config.digest, ...contentLayers(m).map((l) => l.digest).sort()].join(",");

const ACCEPT = "application/vnd.ollama.manifest.list.v2+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.v2+json";
const registryCache = new Map(); // tag -> { at, manifests: [] }
async function registryManifests(t) {
  const key = `${t.host}/${t.repo}:${t.ref}`;
  const hit = registryCache.get(key);
  if (hit && Date.now() - hit.at < 60 * 60 * 1000) return hit.manifests;
  const base = t.host === "hf.co" ? `https://hf.co/v2/${t.repo}/manifests/` : `https://${t.host}/v2/${t.repo}/manifests/`;
  const top = await getJson(base + encodeURIComponent(t.ref), { headers: { Accept: ACCEPT }, redirect: "follow" }, 15000);
  // a manifest list's children are stored as blobs; each must hash to the digest the list names
  const blobs = base.replace(/manifests\/$/, "blobs/");
  const child = async (digest) => {
    const r = await fetch(blobs + digest, { redirect: "follow", signal: AbortSignal.timeout(20000) });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if ("sha256:" + crypto.createHash("sha256").update(buf).digest("hex") !== digest) return null;
    return JSON.parse(buf.toString("utf8"));
  };
  const manifests = Array.isArray(top.manifests) ? await Promise.all(top.manifests.map((c) => child(c.digest).catch(() => null))) : [top];
  registryCache.set(key, { at: Date.now(), manifests: manifests.filter(Boolean) });
  return registryCache.get(key).manifests;
}

// Weight files hashed once; remembered by path, size and modification time.
let hashCachePath = "";
let hashCache = {};
function setCacheDir(dir) { hashCachePath = path.join(dir, "verified-blobs.json"); try { hashCache = JSON.parse(fs.readFileSync(hashCachePath, "utf8")); } catch { hashCache = {}; } }
function saveHashCache() { if (hashCachePath) try { fs.writeFileSync(hashCachePath, JSON.stringify(hashCache)); } catch {} }
function hashFile(file) {
  return new Promise((res, rej) => { const h = crypto.createHash("sha256"); fs.createReadStream(file, { highWaterMark: 4 << 20 }).on("data", (d) => h.update(d)).on("end", () => res(h.digest("hex"))).on("error", rej); });
}

const results = new Map(); // share id -> result
const inflight = new Map(); // share id -> promise

async function verifyModel(s) {
  const base = { params: "", quant: "", ctx: s.ctx, max_ctx: 0, layers_hash: "", format: "" };
  const fail = (reason, extra = {}) => ({ ...base, ...extra, ok: false, state: "failed", reason, checkedAt: Date.now() });
  if (/(:|-)cloud$/i.test(s.tag)) return fail("Ollama Cloud models run on Ollama's servers, not this computer, so they can't be shared.");
  let show;
  try { show = await getJson(OLLAMA + "/api/show", { method: "POST", body: JSON.stringify({ model: s.tag }) }, 10000); } catch { return fail("This model isn't downloaded."); }
  const d = show.details || {};
  const info = show.model_info || {};
  const maxCtx = Number(Object.entries(info).find(([k]) => k.endsWith(".context_length"))?.[1] || d.context_length || 0);
  Object.assign(base, { params: d.parameter_size || (info["general.parameter_count"] ? `${(info["general.parameter_count"] / 1e9).toFixed(1)}B` : ""), quant: d.quantization_level || "", max_ctx: maxCtx, format: d.format || "" });
  if (show.remote_host || show.remote_model) return fail("Ollama Cloud models run on Ollama's servers, not this computer, so they can't be shared.");
  if (d.parent_model) return fail(`This is a copy made on this computer from ${d.parent_model}. Share the original instead.`);
  if (maxCtx && s.ctx > maxCtx) return fail(`Context set to ${s.ctx}, but the model supports ${maxCtx}.`);

  const t = parseTag(s.tag);
  let dir = "", file = "";
  for (const m of modelDirs()) { const f = path.join(m, "manifests", t.host, ...t.repo.split("/"), t.ref); if (fs.existsSync(f)) { dir = m; file = f; break; } }
  if (!file) return fail("Couldn't find this model's files on disk, so it can't be checked.");
  let local; try { local = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fail("This model's manifest is unreadable. Download it again."); }

  let published;
  try { published = await registryManifests(t); } catch (e) { return fail(e.status === 404 ? "This model isn't published on ollama.com (it was made or renamed locally)." : "Couldn't reach ollama.com to check this model. Retrying."); }
  const mine = layerKey(local);
  const match = published.find((p) => layerKey(p) === mine);
  if (!match) return fail("This model differs from what ollama.com publishes for this tag (changed locally, or out of date). Download it again.");

  // weight files: right size always; right content checked once
  for (const l of contentLayers(local)) {
    const blob = path.join(dir, "blobs", l.digest.replace(":", "-"));
    let st; try { st = fs.statSync(blob); } catch { return fail("Some of this model's files are missing. Download it again."); }
    if (st.size !== l.size) return fail("Some of this model's files changed. Download it again.");
    if (!WEIGHTS.test(l.mediaType)) continue;
    const ck = `${blob}|${st.size}|${st.mtimeMs}`;
    if (hashCache[ck] === l.digest) continue;
    const got = "sha256:" + (await hashFile(blob));
    if (got !== l.digest) return fail("This model's weight files were modified. Download it again.");
    hashCache[ck] = l.digest;
  }
  saveHashCache();
  base.layers_hash = crypto.createHash("sha256").update(mine).digest("hex").slice(0, 16);
  return { ...base, ok: true, state: "verified", reason: "", manifest: file, mtime: fs.statSync(file).mtimeMs, checkedAt: Date.now() };
}

/** Fresh enough? Cheap test: manifest unchanged and the last full check under 10 minutes old. */
function stillGood(r, s) {
  if (!r || r.tag !== s.tag || r.ctx !== s.ctx) return false;
  if (Date.now() - r.checkedAt > (r.ok ? 10 * 60 * 1000 : 60 * 1000)) return false;
  if (r.ok) { try { if (fs.statSync(r.manifest).mtimeMs !== r.mtime) return false; } catch { return false; } }
  return true;
}

/** Re-check the build and every shared model as needed. Returns { build, models: { [id]: result } }. */
async function refresh(shared, { force = false, onUpdate } = {}) {
  await checkBuild(force);
  const ids = new Set(shared.map((s) => s.id));
  for (const id of [...results.keys()]) if (!ids.has(id)) results.delete(id);
  for (const s of shared) {
    if (!force && stillGood(results.get(s.id), s)) continue;
    if (inflight.has(s.id)) continue;
    if (!results.has(s.id) || results.get(s.id).tag !== s.tag) results.set(s.id, { ok: false, state: "checking", reason: "Checking against ollama.com…", tag: s.tag, ctx: s.ctx, checkedAt: 0 });
    const p = verifyModel(s).catch((e) => ({ ok: false, state: "failed", reason: `Check failed: ${String(e.message || e).slice(0, 80)}`, checkedAt: Date.now() }))
      .then((r) => { results.set(s.id, { ...r, tag: s.tag, ctx: s.ctx }); inflight.delete(s.id); if (onUpdate) onUpdate(); });
    inflight.set(s.id, p);
  }
  return snapshot();
}

function snapshot() {
  const models = {};
  for (const [id, r] of results) models[id] = { ok: Boolean(r.ok && build.ok), state: build.ok ? r.state : r.state === "verified" ? "failed" : r.state, reason: build.ok ? r.reason || "" : r.reason || build.reason, params: r.params || "", quant: r.quant || "", ctx: r.ctx || 0, max_ctx: r.max_ctx || 0, format: r.format || "", layers_hash: r.layers_hash || "" };
  return { build: { ok: build.ok, state: build.state, reason: build.reason, method: build.method || "", version: build.version || "", kv: build.kv || "" }, models };
}
const passes = (id) => Boolean(build.ok && results.get(id)?.ok);

module.exports = { refresh, snapshot, passes, setCacheDir, parseTag, _verifyModel: verifyModel, _checkBuild: checkBuild };
