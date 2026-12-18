// Keeps the Verxl app current on its own. Every few hours it reads the latest GitHub release, downloads the build
// for this platform, checks it against the release's SHA256SUMS and swaps it in when this computer isn't busy
// serving a shared model or running Code, then restarts. Nothing runs that doesn't match the published checksum.
//   macOS    the .dmg is mounted and its Verxl.app replaces this one (same folder), then the app restarts
//   Windows  the installer runs silently over this install and starts the new version (--force-run)
//   Linux    the new AppImage replaces this one ($APPIMAGE), then the app restarts
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile, spawn } = require("child_process");

const REPO = "simonhavlik/verxl-protocol";
const run = (cmd, args, timeout = 120000) => new Promise((res, rej) => execFile(cmd, args, { timeout, maxBuffer: 8 << 20 }, (e, out, err) => (e ? rej(new Error(String(err || e.message).trim())) : res(String(out)))));
const newer = (a, b) => { const p = (v) => String(v).replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0); const x = p(a), y = p(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };

function assetName(version) {
  if (process.platform === "darwin" && process.arch === "arm64") return `Verxl-${version}-mac-arm64.dmg`;
  if (process.platform === "win32" && process.arch === "x64") return `Verxl-${version}-win-x64.exe`;
  if (process.platform === "linux" && process.arch === "x64" && process.env.APPIMAGE) return `Verxl-${version}-linux-x86_64.AppImage`;
  return null; // no build for this platform, or not running from an AppImage: nothing to swap
}

function makeUpdater({ app, fetchImpl, isBusy, onState }) {
  let state = { current: app.getVersion(), latest: null, stage: "idle", error: "", checkedAt: 0 };
  const set = (p) => { state = { ...state, ...p }; try { onState && onState(state); } catch {} };
  let running = false;

  async function download(url, file) {
    const r = await fetchImpl(url);
    if (!r.ok) throw new Error(`download failed (${r.status})`);
    const out = fs.createWriteStream(file);
    const hash = crypto.createHash("sha256");
    const total = Number(r.headers.get("content-length")) || 0;
    let done = 0;
    const reader = r.body.getReader();
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      hash.update(value); done += value.length;
      if (!out.write(Buffer.from(value))) await new Promise((ok) => out.once("drain", ok));
      if (total) set({ progress: Math.round((done / total) * 100) });
    }
    await new Promise((ok, bad) => out.end((e) => (e ? bad(e) : ok())));
    return hash.digest("hex");
  }

  async function install(file) {
    if (process.platform === "darwin") {
      const bundle = path.resolve(process.execPath, "..", "..", ".."); // …/Verxl.app
      if (!bundle.endsWith(".app")) throw new Error("not running from an app bundle");
      const mount = fs.mkdtempSync(path.join(os.tmpdir(), "verxl-mnt-"));
      await run("hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", mount, file]);
      const staged = `${bundle}.new`, old = `${bundle}.old`;
      try {
        fs.rmSync(staged, { recursive: true, force: true }); fs.rmSync(old, { recursive: true, force: true });
        await run("ditto", [path.join(mount, "Verxl.app"), staged], 300000);
      } finally { await run("hdiutil", ["detach", mount, "-quiet"]).catch(() => {}); }
      fs.renameSync(bundle, old); fs.renameSync(staged, bundle);
      fs.rmSync(old, { recursive: true, force: true });
      app.relaunch(); app.exit(0);
    } else if (process.platform === "win32") {
      // the installer closes this app, installs over it in place and starts the new version
      spawn(file, ["--updated", "/S", "--force-run"], { detached: true, stdio: "ignore" }).unref();
      setTimeout(() => app.exit(0), 1500);
    } else {
      const target = process.env.APPIMAGE;
      fs.chmodSync(file, 0o755);
      fs.copyFileSync(file, `${target}.new`); fs.chmodSync(`${target}.new`, 0o755);
      fs.renameSync(`${target}.new`, target); // the running copy keeps its old inode
      spawn(target, [], { detached: true, stdio: "ignore" }).unref();
      setTimeout(() => app.exit(0), 500);
    }
  }

  async function check({ force } = {}) {
    if (running || (!app.isPackaged && !force)) return state;
    running = true;
    try {
      set({ stage: "checking", error: "", progress: 0 });
      const r = await fetchImpl(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: "application/vnd.github+json", "User-Agent": "verxl-desktop" } });
      if (!r.ok) throw new Error(`release check failed (${r.status})`);
      const rel = await r.json();
      const latest = String(rel.tag_name || "").replace(/^v/, "");
      set({ latest, checkedAt: Date.now() });
      if (!latest || !newer(latest, app.getVersion())) { set({ stage: "current" }); return state; }
      const name = assetName(latest);
      const asset = name && (rel.assets || []).find((a) => a.name === name);
      const sums = (rel.assets || []).find((a) => a.name === "SHA256SUMS");
      if (!asset || !sums) { set({ stage: "manual" }); return state; }
      const want = (await (await fetchImpl(sums.browser_download_url)).text()).split("\n").map((l) => l.trim().split(/\s+/)).find((p) => p[1] === name);
      if (!want) throw new Error("no checksum published for this build");
      const file = path.join(os.tmpdir(), name);
      set({ stage: "downloading" });
      const got = await download(asset.browser_download_url, file);
      if (got !== want[0].toLowerCase()) { fs.rmSync(file, { force: true }); throw new Error("checksum mismatch, update skipped"); }
      set({ stage: "ready" });
      // don't cut off someone's answer or a running Code turn: wait (up to a day) for a quiet moment
      for (let waited = 0; isBusy() && waited < 24 * 3600 * 1000; waited += 30000) await new Promise((ok) => setTimeout(ok, 30000));
      set({ stage: "installing" });
      await install(file);
    } catch (e) {
      set({ stage: "error", error: String((e && e.message) || e) });
    } finally { running = false; }
    return state;
  }

  return { check, state: () => state, start() { setTimeout(() => void check(), 60000); setInterval(() => void check(), 6 * 3600 * 1000).unref?.(); } };
}

module.exports = { makeUpdater, newer };
