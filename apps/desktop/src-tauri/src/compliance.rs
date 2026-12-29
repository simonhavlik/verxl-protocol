use crate::config::{now_ms, SharedModel};
use crate::provider::{run_cmd, OLLAMA};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Mutex;

const APPLE_TEAM: &str = "3MU9H2V9Y9";
const ACCEPT: &str = "application/vnd.ollama.manifest.list.v2+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.v2+json";

#[derive(Clone, Default)]
struct BuildState {
    ok: bool,
    state: String,
    reason: String,
    method: String,
    version: String,
    kv: String,
    pid: u32,
    checked_at: u64,
}

#[derive(Clone, Default)]
struct ModelCheck {
    ok: bool,
    state: String,
    reason: String,
    params: String,
    quant: String,
    ctx: u32,
    max_ctx: u32,
    format: String,
    layers_hash: String,
    tag: String,
    manifest: PathBuf,
    mtime: u64,
    checked_at: u64,
}

pub struct Compliance {
    client: reqwest::Client,
    cache_dir: PathBuf,
    build: Mutex<BuildState>,
    results: Mutex<HashMap<String, ModelCheck>>,
    inflight: Mutex<HashSet<String>>,
    release_seen: Mutex<HashMap<String, bool>>,
    registry_cache: Mutex<HashMap<String, (u64, Vec<Value>)>>,
    hash_cache: Mutex<HashMap<String, String>>,
}

impl Compliance {
    pub fn new(client: reqwest::Client, cache_dir: PathBuf) -> Self {
        let cache_path = cache_dir.join("verified-blobs.json");
        let hash_cache: HashMap<String, String> = fs::read_to_string(&cache_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        Self {
            client,
            cache_dir,
            build: Mutex::new(BuildState {
                ok: false,
                state: "checking".into(),
                reason: "Checking Ollama…".into(),
                ..Default::default()
            }),
            results: Mutex::new(HashMap::new()),
            inflight: Mutex::new(HashSet::new()),
            release_seen: Mutex::new(HashMap::new()),
            registry_cache: Mutex::new(HashMap::new()),
            hash_cache: Mutex::new(hash_cache),
        }
    }

    async fn save_hash_cache(&self) {
        let map = self.hash_cache.lock().await;
        if let Ok(txt) = serde_json::to_string(&*map) {
            let _ = fs::create_dir_all(&self.cache_dir);
            let _ = fs::write(self.cache_dir.join("verified-blobs.json"), txt);
        }
    }

    pub async fn passes(&self, id: &str) -> bool {
        let b = self.build.lock().await.ok;
        if !b {
            return false;
        }
        self.results
            .lock()
            .await
            .get(id)
            .map(|r| r.ok)
            .unwrap_or(false)
    }

    pub async fn snapshot(&self) -> Value {
        let b = self.build.lock().await.clone();
        let results = self.results.lock().await.clone();
        let mut models = serde_json::Map::new();
        for (id, r) in results {
            let state = if b.ok {
                r.state.clone()
            } else if r.state == "verified" {
                "failed".into()
            } else {
                r.state.clone()
            };
            let reason = if b.ok {
                r.reason.clone()
            } else if !r.reason.is_empty() {
                r.reason.clone()
            } else {
                b.reason.clone()
            };
            models.insert(
                id,
                json!({
                    "ok": r.ok && b.ok,
                    "state": state,
                    "reason": reason,
                    "params": r.params,
                    "quant": r.quant,
                    "ctx": r.ctx,
                    "max_ctx": r.max_ctx,
                    "format": r.format,
                    "layers_hash": r.layers_hash,
                }),
            );
        }
        json!({
            "build": {
                "ok": b.ok,
                "state": b.state,
                "reason": b.reason,
                "method": b.method,
                "version": b.version,
                "kv": b.kv,
            },
            "models": models,
        })
    }

    async fn check_build(&self, force: bool) {
        let version = match self
            .client
            .get(format!("{OLLAMA}/api/version"))
            .timeout(Duration::from_secs(2))
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => r
                .json::<Value>()
                .await
                .ok()
                .and_then(|j| j.get("version").and_then(|v| v.as_str()).map(String::from))
                .unwrap_or_default(),
            _ => String::new(),
        };
        if version.is_empty() {
            *self.build.lock().await = BuildState {
                ok: false,
                state: "failed".into(),
                reason: "Ollama isn't running.".into(),
                checked_at: now_ms(),
                ..Default::default()
            };
            return;
        }
        let pid = listener_pid().await;
        {
            let cur = self.build.lock().await;
            if !force
                && cur.state != "checking"
                && pid > 0
                && pid == cur.pid
                && cur.version == version
                && now_ms().saturating_sub(cur.checked_at) < 10 * 60 * 1000
            {
                return;
            }
        }
        if pid == 0 {
            *self.build.lock().await = BuildState {
                ok: false,
                state: "failed".into(),
                reason: "Couldn't tell which program answers on port 11434.".into(),
                version,
                checked_at: now_ms(),
                ..Default::default()
            };
            return;
        }
        let (mut ok, mut reason, method) = if cfg!(target_os = "macos") {
            check_mac(pid).await
        } else if cfg!(target_os = "windows") {
            check_windows(pid).await
        } else {
            self.check_linux(pid, &version).await
        };
        let kv = process_kv_env(pid).await;
        if ok && !matches!(kv.as_str(), "f16" | "q8_0" | "") {
            ok = false;
            reason = format!("Ollama's KV cache is set to {kv}, which lowers answer quality. Remove OLLAMA_KV_CACHE_TYPE or set it to q8_0, then restart Ollama.");
        }
        *self.build.lock().await = BuildState {
            ok,
            state: if ok { "verified" } else { "failed" }.into(),
            reason: if ok { String::new() } else { reason },
            method,
            version,
            kv,
            pid,
            checked_at: now_ms(),
        };
    }

    async fn check_linux(&self, pid: u32, version: &str) -> (bool, String, String) {
        let exe = fs::read_link(format!("/proc/{pid}/exe"))
            .ok()
            .map(|p| p.to_string_lossy().to_string())
            .or_else(|| {
                fs::read_to_string(format!("/proc/{pid}/cmdline"))
                    .ok()
                    .and_then(|s| s.split('\0').next().map(String::from))
            })
            .unwrap_or_default();
        if exe.is_empty() {
            return (
                false,
                "Couldn't tell which program answers on port 11434. Install Ollama with the official script from ollama.com.".into(),
                String::new(),
            );
        }
        if exe != "/usr/local/bin/ollama" && exe != "/usr/bin/ollama" {
            return (
                false,
                format!("Ollama runs from {exe}. Only the official install (/usr/local/bin/ollama, from ollama.com's script) can share."),
                String::new(),
            );
        }
        let mut seen = self.release_seen.lock().await;
        if !seen.contains_key(version) {
            let url = format!("https://api.github.com/repos/ollama/ollama/releases/tags/v{version}");
            if let Ok(r) = self
                .client
                .get(&url)
                .header("Accept", "application/vnd.github+json")
                .header("User-Agent", "verxl-desktop")
                .timeout(Duration::from_secs(8))
                .send()
                .await
            {
                if r.status().is_success() {
                    seen.insert(version.to_string(), true);
                } else if r.status().as_u16() == 404 {
                    seen.insert(version.to_string(), false);
                } else {
                    return (true, String::new(), "path".into());
                }
            } else {
                return (true, String::new(), "path".into());
            }
        }
        if !seen.get(version).copied().unwrap_or(true) {
            return (
                false,
                format!("Ollama {version} isn't an official release. Install it with the script from ollama.com."),
                String::new(),
            );
        }
        (true, String::new(), "path".into())
    }

    async fn registry_manifests(&self, host: &str, repo: &str, reference: &str) -> Result<Vec<Value>, u16> {
        let key = format!("{host}/{repo}:{reference}");
        if let Some((at, list)) = self.registry_cache.lock().await.get(&key) {
            if now_ms().saturating_sub(*at) < 60 * 60 * 1000 {
                return Ok(list.clone());
            }
        }
        let base = if host == "hf.co" {
            format!("https://hf.co/v2/{repo}/manifests/")
        } else {
            format!("https://{host}/v2/{repo}/manifests/")
        };
        let r = self
            .client
            .get(format!("{base}{reference}"))
            .header("Accept", ACCEPT)
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .map_err(|_| 0u16)?;
        if !r.status().is_success() {
            return Err(r.status().as_u16());
        }
        let top: Value = r.json().await.map_err(|_| 0u16)?;
        let blobs = base.replace("manifests/", "blobs/");
        let mut out = Vec::new();
        if let Some(arr) = top.get("manifests").and_then(|v| v.as_array()) {
            for c in arr {
                if let Some(digest) = c.get("digest").and_then(|v| v.as_str()) {
                    if let Ok(br) = self
                        .client
                        .get(format!("{blobs}{digest}"))
                        .timeout(Duration::from_secs(20))
                        .send()
                        .await
                    {
                        if br.status().is_success() {
                            if let Ok(bytes) = br.bytes().await {
                                let mut h = Sha256::new();
                                h.update(&bytes);
                                if format!("sha256:{}", hex::encode(h.finalize())) == digest {
                                    if let Ok(v) = serde_json::from_slice::<Value>(&bytes) {
                                        out.push(v);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        } else {
            out.push(top);
        }
        self.registry_cache
            .lock()
            .await
            .insert(key, (now_ms(), out.clone()));
        Ok(out)
    }

    async fn verify_model(&self, s: SharedModel) -> ModelCheck {
        let mut base = ModelCheck {
            ctx: s.ctx,
            tag: s.tag.clone(),
            checked_at: now_ms(),
            ..Default::default()
        };
        let fail = |mut b: ModelCheck, reason: &str| {
            b.ok = false;
            b.state = "failed".into();
            b.reason = reason.into();
            b.checked_at = now_ms();
            b
        };
        let low = s.tag.to_lowercase();
        if low.ends_with(":cloud") || low.ends_with("-cloud") {
            return fail(base, "Ollama Cloud models run on Ollama's servers, not this computer, so they can't be shared.");
        }
        let show: Value = match self
            .client
            .post(format!("{OLLAMA}/api/show"))
            .json(&json!({ "model": s.tag }))
            .timeout(Duration::from_secs(10))
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => r.json().await.unwrap_or(json!({})),
            _ => return fail(base, "This model isn't downloaded."),
        };
        let d = show.get("details").cloned().unwrap_or(json!({}));
        let info = show.get("model_info").cloned().unwrap_or(json!({}));
        let max_ctx = info
            .as_object()
            .and_then(|o| {
                o.iter()
                    .find(|(k, _)| k.ends_with(".context_length"))
                    .and_then(|(_, v)| v.as_u64())
            })
            .or_else(|| d.get("context_length").and_then(|v| v.as_u64()))
            .unwrap_or(0) as u32;
        base.params = d
            .get("parameter_size")
            .and_then(|v| v.as_str())
            .map(String::from)
            .unwrap_or_default();
        base.quant = d
            .get("quantization_level")
            .and_then(|v| v.as_str())
            .map(String::from)
            .unwrap_or_default();
        base.format = d
            .get("format")
            .and_then(|v| v.as_str())
            .map(String::from)
            .unwrap_or_default();
        base.max_ctx = max_ctx;

        if show.get("remote_host").is_some() || show.get("remote_model").is_some() {
            return fail(base, "Ollama Cloud models run on Ollama's servers, not this computer, so they can't be shared.");
        }
        if let Some(pm) = d.get("parent_model").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            return fail(base, &format!("This is a copy made on this computer from {pm}. Share the original instead."));
        }
        if max_ctx > 0 && s.ctx > max_ctx {
            return fail(base, &format!("Context set to {}, but the model supports {max_ctx}.", s.ctx));
        }

        let (host, repo, reference) = parse_tag(&s.tag);
        let mut found: Option<(PathBuf, PathBuf)> = None;
        for m in model_dirs() {
            let mut f = m.join("manifests").join(&host);
            for seg in repo.split('/') {
                f = f.join(seg);
            }
            f = f.join(&reference);
            if f.exists() {
                found = Some((m, f));
                break;
            }
        }
        let Some((dir, file)) = found else {
            return fail(base, "Couldn't find this model's files on disk, so it can't be checked.");
        };
        let Ok(local) = fs::read_to_string(&file).and_then(|t| {
            serde_json::from_str::<Value>(&t)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))
        }) else {
            return fail(base, "This model's manifest is unreadable. Download it again.");
        };

        let published = match self.registry_manifests(&host, &repo, &reference).await {
            Ok(p) => p,
            Err(404) => return fail(base, "This model isn't published on ollama.com (it was made or renamed locally)."),
            Err(_) => return fail(base, "Couldn't reach ollama.com to check this model. Retrying."),
        };
        let mine = layer_key(&local);
        if !published.iter().any(|p| layer_key(p) == mine) {
            return fail(base, "This model differs from what ollama.com publishes for this tag (changed locally, or out of date). Download it again.");
        }

        for l in content_layers(&local) {
            let digest = l.get("digest").and_then(|v| v.as_str()).unwrap_or("");
            let size = l.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
            let media = l.get("mediaType").and_then(|v| v.as_str()).unwrap_or("");
            let blob = dir.join("blobs").join(digest.replace(':', "-"));
            let Ok(meta) = fs::metadata(&blob) else {
                return fail(base, "Some of this model's files are missing. Download it again.");
            };
            if meta.len() != size {
                return fail(base, "Some of this model's files changed. Download it again.");
            }
            if !(media.ends_with("image.model")
                || media.ends_with("image.tensor")
                || media.ends_with("image.projector")
                || media.ends_with("image.adapter"))
            {
                continue;
            }
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let ck = format!("{}|{}|{}", blob.to_string_lossy(), meta.len(), mtime);
            if self.hash_cache.lock().await.get(&ck).map(|v| v.as_str()) == Some(digest) {
                continue;
            }
            let blob_clone = blob.clone();
            let hashed = tokio::task::spawn_blocking(move || hash_file(&blob_clone))
                .await
                .ok()
                .and_then(|r| r.ok())
                .unwrap_or_default();
            if format!("sha256:{hashed}") != digest {
                return fail(base, "This model's weight files were modified. Download it again.");
            }
            self.hash_cache
                .lock()
                .await
                .insert(ck, digest.to_string());
        }
        self.save_hash_cache().await;

        let mut h = Sha256::new();
        h.update(mine.as_bytes());
        base.layers_hash = hex::encode(h.finalize())[..16].to_string();
        base.ok = true;
        base.state = "verified".into();
        base.reason = String::new();
        base.manifest = file.clone();
        base.mtime = fs::metadata(&file)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        base.checked_at = now_ms();
        base
    }

    pub async fn refresh(
        self: &Arc<Self>,
        shared: &[SharedModel],
        force: bool,
        on_update: Arc<dyn Fn() + Send + Sync>,
    ) -> Value {
        self.check_build(force).await;
        let ids: HashSet<&str> = shared.iter().map(|s| s.id.as_str()).collect();
        self.results.lock().await.retain(|k, _| ids.contains(k.as_str()));

        for s in shared {
            let need = {
                let res = self.results.lock().await;
                let inf = self.inflight.lock().await;
                if inf.contains(&s.id) {
                    false
                } else if !force {
                    res.get(&s.id).map(|r| !still_good(r, s)).unwrap_or(true)
                } else {
                    true
                }
            };
            if !need {
                continue;
            }
            {
                let mut res = self.results.lock().await;
                let existing_tag = res.get(&s.id).map(|r| r.tag.as_str());
                if existing_tag != Some(s.tag.as_str()) {
                    res.insert(
                        s.id.clone(),
                        ModelCheck {
                            ok: false,
                            state: "checking".into(),
                            reason: "Checking against ollama.com…".into(),
                            tag: s.tag.clone(),
                            ctx: s.ctx,
                            ..Default::default()
                        },
                    );
                }
            }
            self.inflight.lock().await.insert(s.id.clone());
            let me = Arc::clone(self);
            let s_clone = s.clone();
            let cb = Arc::clone(&on_update);
            tokio::spawn(async move {
                let r = me.verify_model(s_clone.clone()).await;
                me.results.lock().await.insert(s_clone.id.clone(), r);
                me.inflight.lock().await.remove(&s_clone.id);
                cb();
            });
        }
        self.snapshot().await
    }
}

fn still_good(r: &ModelCheck, s: &SharedModel) -> bool {
    if r.tag != s.tag || r.ctx != s.ctx {
        return false;
    }
    let max_age = if r.ok { 10 * 60 * 1000 } else { 60 * 1000 };
    if now_ms().saturating_sub(r.checked_at) > max_age {
        return false;
    }
    if r.ok {
        let cur_mtime = fs::metadata(&r.manifest)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        if cur_mtime != r.mtime {
            return false;
        }
    }
    true
}

fn parse_tag(tag: &str) -> (String, String, String) {
    let slash = tag.rfind('/').map(|i| i as isize).unwrap_or(-1);
    let colon = tag.rfind(':').map(|i| i as isize).unwrap_or(-1);
    let (name, reference) = if colon > slash {
        (&tag[..colon as usize], &tag[colon as usize + 1..])
    } else {
        (tag, "latest")
    };
    let mut parts: Vec<&str> = name.split('/').collect();
    let mut host = "registry.ollama.ai".to_string();
    if parts.len() > 1 && parts[0].contains('.') {
        host = parts.remove(0).to_string();
    }
    if parts.len() == 1 {
        parts.insert(0, "library");
    }
    (host, parts.join("/"), reference.to_string())
}

fn model_dirs() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(v) = std::env::var("OLLAMA_MODELS") {
        if !v.is_empty() {
            out.push(PathBuf::from(v));
        }
    }
    if let Some(h) = dirs::home_dir() {
        out.push(h.join(".ollama/models"));
    }
    out.push(PathBuf::from("/usr/share/ollama/.ollama/models"));
    out.push(PathBuf::from("/var/lib/ollama/.ollama/models"));
    out
}

fn content_layers(m: &Value) -> Vec<&Value> {
    m.get("layers")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter(|l| {
                    l.get("mediaType")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .starts_with("application/vnd.ollama.image.")
                })
                .collect()
        })
        .unwrap_or_default()
}

fn layer_key(m: &Value) -> String {
    let cfg = m
        .get("config")
        .and_then(|c| c.get("digest"))
        .and_then(|d| d.as_str())
        .unwrap_or("");
    let mut digs: Vec<&str> = content_layers(m)
        .into_iter()
        .filter_map(|l| l.get("digest").and_then(|v| v.as_str()))
        .collect();
    digs.sort_unstable();
    let mut all = vec![cfg];
    all.extend(digs);
    all.join(",")
}

fn hash_file(path: &Path) -> std::io::Result<String> {
    let mut f = fs::File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 4 * 1024 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(hex::encode(h.finalize()))
}

async fn listener_pid() -> u32 {
    if cfg!(target_os = "windows") {
        let (_, out, _) = run_cmd(
            "powershell",
            &[
                "-NoProfile",
                "-Command",
                "(Get-NetTCPConnection -LocalPort 11434 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess",
            ],
            5000,
        )
        .await;
        return out.trim().parse().unwrap_or(0);
    }
    let (_, out, _) = run_cmd("lsof", &["-nP", "-iTCP:11434", "-sTCP:LISTEN", "-Fp"], 5000).await;
    for line in out.lines() {
        if let Some(rest) = line.strip_prefix('p') {
            if let Ok(p) = rest.trim().parse::<u32>() {
                return p;
            }
        }
    }
    if cfg!(target_os = "linux") {
        let (_, out, _) = run_cmd("systemctl", &["show", "ollama", "-p", "MainPID", "--value"], 5000).await;
        return out.trim().parse().unwrap_or(0);
    }
    0
}

async fn process_kv_env(pid: u32) -> String {
    if cfg!(target_os = "linux") {
        if let Ok(raw) = fs::read_to_string(format!("/proc/{pid}/environ")) {
            for kv in raw.split('\0') {
                if let Some(v) = kv.strip_prefix("OLLAMA_KV_CACHE_TYPE=") {
                    return v.to_lowercase();
                }
            }
        }
        let (_, out, _) = run_cmd("systemctl", &["show", "ollama", "-p", "Environment", "--value"], 3000).await;
        for tok in out.split_whitespace() {
            if let Some(v) = tok.strip_prefix("OLLAMA_KV_CACHE_TYPE=") {
                return v.to_lowercase();
            }
        }
    } else if cfg!(target_os = "macos") {
        let (_, out, _) = run_cmd("ps", &["eww", "-o", "command=", "-p", &pid.to_string()], 3000).await;
        for tok in out.split_whitespace() {
            if let Some(v) = tok.strip_prefix("OLLAMA_KV_CACHE_TYPE=") {
                return v.to_lowercase();
            }
        }
        let (_, l, _) = run_cmd("launchctl", &["getenv", "OLLAMA_KV_CACHE_TYPE"], 3000).await;
        if !l.trim().is_empty() {
            return l.trim().to_lowercase();
        }
    } else if cfg!(target_os = "windows") {
        for scope in ["User", "Machine"] {
            let cmd = format!("[Environment]::GetEnvironmentVariable('OLLAMA_KV_CACHE_TYPE','{scope}')");
            let (_, out, _) = run_cmd("powershell", &["-NoProfile", "-Command", &cmd], 5000).await;
            if !out.trim().is_empty() {
                return out.trim().to_lowercase();
            }
        }
    }
    "f16".into()
}

async fn check_mac(pid: u32) -> (bool, String, String) {
    let (_, out, _) = run_cmd("ps", &["-o", "comm=", "-p", &pid.to_string()], 5000).await;
    let exe = out.trim();
    let Some(idx) = exe.find("/Ollama.app/") else {
        return (
            false,
            if exe.is_empty() {
                "Couldn't tell which program answers on port 11434.".into()
            } else {
                format!("Port 11434 is answered by {exe}, not the Ollama app. Install Ollama from ollama.com.")
            },
            String::new(),
        );
    };
    let app = &exe[..idx + "/Ollama.app".len()];
    let (ok, _, _) = run_cmd("codesign", &["--verify", "--strict", "--deep", app], 60_000).await;
    if !ok {
        return (
            false,
            "Ollama.app's signature doesn't check out (the app was modified). Reinstall Ollama from ollama.com.".into(),
            String::new(),
        );
    }
    let (_, dout, derr) = run_cmd("codesign", &["-dv", exe], 8000).await;
    if !format!("{dout}{derr}").contains(&format!("TeamIdentifier={APPLE_TEAM}")) {
        return (
            false,
            "The Ollama server isn't signed by Ollama. Reinstall Ollama from ollama.com.".into(),
            String::new(),
        );
    }
    (true, String::new(), "signature".into())
}

async fn check_windows(pid: u32) -> (bool, String, String) {
    let script = format!("$e=(Get-Process -Id {pid}).Path; $s=Get-AuthenticodeSignature -FilePath $e; \"$e|$($s.Status)|$($s.SignerCertificate.Subject)\"");
    let (_, out, _) = run_cmd("powershell", &["-NoProfile", "-Command", &script], 20_000).await;
    let parts: Vec<&str> = out.trim().split('|').collect();
    let exe = parts.first().copied().unwrap_or("");
    let status = parts.get(1).copied().unwrap_or("");
    let subject = parts.get(2).copied().unwrap_or("");
    if exe.is_empty() {
        return (false, "Couldn't tell which program answers on port 11434.".into(), String::new());
    }
    if !exe.to_lowercase().contains("ollama") {
        return (false, format!("Port 11434 is answered by {exe}, not Ollama. Install Ollama from ollama.com."), String::new());
    }
    if status != "Valid" {
        return (false, format!("Ollama's signature is {status} ({exe}). Reinstall Ollama from ollama.com."), String::new());
    }
    if !subject.to_lowercase().contains("ollama inc") {
        return (false, format!("Ollama is signed by \"{subject}\", not Ollama Inc. Reinstall Ollama from ollama.com."), String::new());
    }
    (true, String::new(), "signature".into())
}
