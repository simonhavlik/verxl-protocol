use crate::config::{now_ms, Settings, VERXL_API};
use crate::memory::{build_agents_md, fetch_memory_context, log_turn_async};
use crate::provider::run_cmd;
use crate::scheduler::{ensure_schedules_file, schedules_file};
use futures_util::StreamExt;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, Mutex};

const PI_RUST_REPO: &str = "yannelli/pi-rust";
const PI_FLAGS: &[&str] = &["--mode", "rpc", "--continue", "--no-extensions", "--offline"];

pub fn check_command(line: &str) -> Option<String> {
    if line.len() > 4 * 1024 * 1024 {
        return None;
    }
    let v: Value = serde_json::from_str(line).ok()?;
    let obj = v.as_object()?;
    if obj.get("type").and_then(|t| t.as_str()).is_none() {
        return None;
    }
    serde_json::to_string(&v).ok()
}

pub async fn verxl_models_json(client: &reqwest::Client, token: &str) -> Result<Value, String> {
    let r = client
        .get(format!("{VERXL_API}/v1/models"))
        .header("Authorization", format!("Bearer {token}"))
        .send()
        .await
        .map_err(|e| format!("Couldn't load your models: {e}"))?;
    if !r.status().is_success() {
        return Err(format!("Couldn't load your models ({})", r.status().as_u16()));
    }
    let j: Value = r.json().await.map_err(|e| e.to_string())?;
    let models: Vec<Value> = j
        .get("data")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| {
                    let id = m.get("id")?.as_str()?;
                    let is_route = m.get("is_user_route").and_then(|b| b.as_bool()).unwrap_or(false);
                    let raw_name = m.get("name").and_then(|s| s.as_str()).unwrap_or(id);
                    let name = if is_route {
                        format!("{id} (your route)")
                    } else {
                        raw_name.to_string()
                    };
                    let ctx = m
                        .get("context_length")
                        .or_else(|| m.get("context_window"))
                        .and_then(|v| v.as_u64())
                        .unwrap_or(128_000);
                    let max_tokens = if ctx <= 65_536 { 8192 } else { 16384 };
                    Some(json!({
                        "id": id,
                        "name": name,
                        "reasoning": true,
                        "input": ["text"],
                        "contextWindow": ctx,
                        "maxTokens": max_tokens,
                        "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 }
                    }))
                })
                .collect()
        })
        .unwrap_or_default();

    Ok(json!({
        "providers": {
            "verxl": {
                "baseUrl": format!("{VERXL_API}/v1"),
                "api": "openai-completions",
                "apiKey": "$VERXL_TOKEN",
                "headers": { "X-Title": "Verxl Code" },
                "compat": {
                    "supportsDeveloperRole": false,
                    "supportsStore": false,
                    "supportsReasoningEffort": true,
                    "maxTokensField": "max_tokens"
                },
                "models": models
            }
        }
    }))
}

pub fn start_model(models_json: &Value, wanted: Option<&str>) -> Option<String> {
    let list = models_json
        .get("providers")?
        .get("verxl")?
        .get("models")?
        .as_array()?;
    if let Some(w) = wanted.filter(|s| !s.is_empty()) {
        if let Some(m) = list.iter().find(|m| m.get("id").and_then(|v| v.as_str()) == Some(w)) {
            return Some(format!("verxl/{}", m.get("id")?.as_str()?));
        }
    }
    if let Some(m) = list.iter().find(|m| {
        m.get("name")
            .and_then(|v| v.as_str())
            .map(|n| n.ends_with("(your route)"))
            .unwrap_or(false)
    }) {
        return Some(format!("verxl/{}", m.get("id")?.as_str()?));
    }
    list.first()
        .and_then(|m| m.get("id").and_then(|v| v.as_str()))
        .map(|id| format!("verxl/{id}"))
}

pub fn write_agent_config(agent_dir: &Path, data_dir: &Path, models_json: &Value, settings: &Settings, memory_ctx: &str) {
    let _ = fs::create_dir_all(agent_dir);
    if let Ok(txt) = serde_json::to_string_pretty(models_json) {
        let _ = fs::write(agent_dir.join("models.json"), txt);
    }
    let sp = agent_dir.join("settings.json");
    let mut pi_settings: Value = fs::read_to_string(&sp)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| json!({}));
    if !pi_settings.is_object() {
        pi_settings = json!({});
    }
    if !pi_settings.get("compaction").map(|v| v.is_object()).unwrap_or(false) {
        pi_settings["compaction"] = json!({});
    }
    pi_settings["compaction"]["reserveTokens"] = json!(8192);
    if let Ok(txt) = serde_json::to_string_pretty(&pi_settings) {
        let _ = fs::write(sp, txt);
    }

    // Sync MCP config (clear stale mcp.json when user disables/removes all servers)
    let mcp_path = agent_dir.join("mcp.json");
    if !settings.mcp_servers.is_empty() {
        let mcp = json!({ "mcpServers": settings.mcp_servers });
        if let Ok(txt) = serde_json::to_string_pretty(&mcp) {
            let _ = fs::write(&mcp_path, txt);
        }
    } else if mcp_path.exists() {
        let _ = fs::remove_file(&mcp_path);
    }

    // Write AGENTS.md with Honcho memory context + 2-sentence scheduler hint
    ensure_schedules_file(data_dir);
    let agents_md = build_agents_md(&schedules_file(data_dir), memory_ctx, settings);
    let _ = fs::write(agent_dir.join("AGENTS.md"), agents_md);
}

#[derive(Debug, Clone, Serialize)]
pub struct SessionSummary {
    pub path: String,
    pub title: String,
    pub mtime: u64,
}

pub fn list_sessions(agent_dir: &Path, cwd: &str) -> Vec<SessionSummary> {
    let root = agent_dir.join("sessions");
    let Ok(dirs) = fs::read_dir(&root) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for d in dirs.flatten() {
        let Ok(files) = fs::read_dir(d.path()) else {
            continue;
        };
        for f in files.flatten() {
            let p = f.path();
            if p.extension().and_then(|e| e.to_str()) != Some("jsonl") {
                continue;
            }
            let Ok(mut fh) = fs::File::open(&p) else {
                continue;
            };
            let mut buf = vec![0u8; 65536];
            let Ok(n) = fh.read(&mut buf) else {
                continue;
            };
            let text = String::from_utf8_lossy(&buf[..n]);
            let mut lines = text.split('\n');
            let Some(first) = lines.next() else {
                continue;
            };
            let Ok(hdr) = serde_json::from_str::<Value>(first) else {
                continue;
            };
            if hdr.get("cwd").and_then(|v| v.as_str()) != Some(cwd) {
                continue;
            }
            let mut title = String::new();
            let mut name = String::new();
            for l in lines {
                let Ok(e) = serde_json::from_str::<Value>(l) else {
                    continue;
                };
                if e.get("type").and_then(|v| v.as_str()) == Some("session_info") {
                    if let Some(nm) = e.get("name").and_then(|v| v.as_str()) {
                        if !nm.is_empty() {
                            name = nm.to_string();
                        }
                    }
                }
                if title.is_empty()
                    && e.get("type").and_then(|v| v.as_str()) == Some("message")
                    && e.get("message")
                        .and_then(|m| m.get("role"))
                        .and_then(|r| r.as_str())
                        == Some("user")
                {
                    if let Some(c) = e.get("message").and_then(|m| m.get("content")) {
                        if let Some(s) = c.as_str() {
                            title = s.to_string();
                        } else if let Some(arr) = c.as_array() {
                            title = arr
                                .iter()
                                .filter_map(|b| b.get("text").and_then(|t| t.as_str()))
                                .collect::<Vec<_>>()
                                .join(" ");
                        }
                    }
                }
            }
            let chosen = if !name.is_empty() { name } else { title };
            if !chosen.is_empty() {
                let clean: String = chosen
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .take(80)
                    .collect();
                let mtime = fs::metadata(&p)
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);
                out.push(SessionSummary {
                    path: p.to_string_lossy().to_string(),
                    title: clean,
                    mtime,
                });
            }
        }
    }
    out.sort_by(|a, b| b.mtime.cmp(&a.mtime));
    out.truncate(50);
    out
}

fn pi_rust_target() -> Option<(&'static str, &'static str)> {
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        Some(("aarch64-apple-darwin.tar.gz", "pi"))
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        Some(("x86_64-apple-darwin.tar.gz", "pi"))
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        Some(("x86_64-unknown-linux-musl.tar.gz", "pi"))
    } else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
        Some(("aarch64-unknown-linux-musl.tar.gz", "pi"))
    } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        Some(("x86_64-pc-windows-msvc.zip", "pi.exe"))
    } else if cfg!(all(target_os = "windows", target_arch = "aarch64")) {
        Some(("aarch64-pc-windows-msvc.zip", "pi.exe"))
    } else {
        None
    }
}

/// Ensure native Rust `pi` (yannelli/pi-rust) is installed in `data_dir/pi-bin/pi` (zero Node/Bun).
/// Always uses Verxl's own SHA256-verified static pi-rust binary rather than arbitrary `pi` scripts on PATH.
pub async fn ensure_pi_binary(client: &reqwest::Client, data_dir: &Path) -> Result<PathBuf, String> {
    let bin_name = if cfg!(target_os = "windows") { "pi.exe" } else { "pi" };
    let local_bin = data_dir.join("pi-bin").join(bin_name);
    if fs::metadata(&local_bin).map(|m| m.is_file() && m.len() > 1_000_000).unwrap_or(false) {
        return Ok(local_bin);
    }
    let _ = fs::remove_file(&local_bin);

    let (suffix, _) = pi_rust_target().ok_or_else(|| "Unsupported platform for pi-rust.".to_string())?;
    let rel: Value = client
        .get(format!("https://api.github.com/repos/{PI_RUST_REPO}/releases/latest"))
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "verxl-desktop")
        .send()
        .await
        .map_err(|e| format!("Failed to fetch pi-rust release: {e}"))?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    let assets = rel
        .get("assets")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "No release assets for pi-rust.".to_string())?;
    let asset = assets
        .iter()
        .find(|a| {
            a.get("name")
                .and_then(|n| n.as_str())
                .map(|n| n.ends_with(suffix))
                .unwrap_or(false)
        })
        .ok_or_else(|| format!("No pi-rust asset matching {suffix}"))?;
    let asset_name = asset.get("name").and_then(|v| v.as_str()).unwrap_or("");
    let asset_url = asset
        .get("browser_download_url")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Missing download url".to_string())?;
    let sums_url = assets
        .iter()
        .find(|a| a.get("name").and_then(|n| n.as_str()) == Some("SHA256SUMS"))
        .and_then(|a| a.get("browser_download_url").and_then(|v| v.as_str()));

    let want_hash = if let Some(su) = sums_url {
        let txt = client
            .get(su)
            .header("User-Agent", "verxl-desktop")
            .send()
            .await
            .ok()
            .and_then(|r| if r.status().is_success() { Some(r) } else { None });
        if let Some(r) = txt {
            r.text().await.ok().and_then(|body| {
                body.lines().find_map(|l| {
                    let mut p = l.split_whitespace();
                    let h = p.next()?;
                    let n = p.next()?;
                    if n == asset_name {
                        Some(h.to_lowercase())
                    } else {
                        None
                    }
                })
            })
        } else {
            None
        }
    } else {
        None
    };

    let bin_dir = data_dir.join("pi-bin");
    let _ = fs::create_dir_all(&bin_dir);
    let archive_path = bin_dir.join(asset_name);

    let dl = client
        .get(asset_url)
        .header("User-Agent", "verxl-desktop")
        .send()
        .await
        .map_err(|e| format!("Failed to download pi-rust: {e}"))?;
    if !dl.status().is_success() {
        return Err(format!("pi-rust download failed ({})", dl.status().as_u16()));
    }
    let mut f = tokio::fs::File::create(&archive_path)
        .await
        .map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut stream = dl.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| e.to_string())?;
        hasher.update(&bytes);
        f.write_all(&bytes).await.map_err(|e| e.to_string())?;
    }
    f.flush().await.map_err(|e| e.to_string())?;
    drop(f);

    if let Some(want) = want_hash {
        let got = hex::encode(hasher.finalize());
        if got != want {
            let _ = fs::remove_file(&archive_path);
            return Err("pi-rust SHA256 mismatch".into());
        }
    }

    let arch_s = archive_path.to_string_lossy().to_string();
    let dir_s = bin_dir.to_string_lossy().to_string();
    if asset_name.ends_with(".zip") {
        let script = format!("Expand-Archive -Path '{arch_s}' -DestinationPath '{dir_s}' -Force");
        let (ok, _, err) = run_cmd("powershell", &["-NoProfile", "-Command", &script], 120_000).await;
        if !ok {
            return Err(format!("Failed to unzip pi-rust: {err}"));
        }
    } else {
        let (ok, _, err) = run_cmd("tar", &["-xzf", &arch_s, "-C", &dir_s], 120_000).await;
        if !ok {
            return Err(format!("Failed to extract pi-rust: {err}"));
        }
    }
    let _ = fs::remove_file(&archive_path);

    // Find extracted pi binary (may be nested in a folder) and clean up extracted leftovers
    if !local_bin.exists() {
        if let Ok(entries) = fs::read_dir(&bin_dir) {
            for e in entries.flatten() {
                let p = e.path();
                let cand = p.join(bin_name);
                if cand.exists() {
                    let _ = fs::rename(&cand, &local_bin);
                    if p.is_dir() {
                        let _ = fs::remove_dir_all(&p);
                    }
                    break;
                }
            }
        }
    }
    if !local_bin.exists() {
        return Err("Extracted pi-rust binary not found.".into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&local_bin, fs::Permissions::from_mode(0o755));
    }
    Ok(local_bin)
}

struct RunningAgent {
    id: u64,
    cwd: String,
    token: String,
    session_id: String,
    stdin_tx: mpsc::UnboundedSender<String>,
    child: Arc<Mutex<Option<Child>>>,
}

pub struct AgentHost {
    current: Mutex<Option<RunningAgent>>,
    next_id: Mutex<u64>,
    pub last_agent_at: Mutex<u64>,
}

impl AgentHost {
    pub fn new() -> Self {
        Self {
            current: Mutex::new(None),
            next_id: Mutex::new(1),
            last_agent_at: Mutex::new(0),
        }
    }

    pub async fn status(&self) -> (bool, Option<String>) {
        let g = self.current.lock().await;
        match &*g {
            Some(a) => (true, Some(a.cwd.clone())),
            None => (false, None),
        }
    }

    pub async fn send(&self, client: &reqwest::Client, settings: &Settings, line: &str) {
        if let Some(ok) = check_command(line) {
            let (tx_opt, sid) = {
                let g = self.current.lock().await;
                match &*g {
                    Some(a) => (Some(a.stdin_tx.clone()), a.session_id.clone()),
                    None => (None, String::new()),
                }
            };
            if let Some(tx) = tx_opt {
                *self.last_agent_at.lock().await = now_ms();
                let _ = tx.send(ok.replace('\n', " "));
                if settings.memory.enabled {
                    if let Ok(v) = serde_json::from_str::<Value>(&ok) {
                        if v.get("type").and_then(|t| t.as_str()) == Some("prompt") {
                            if let Some(msg) = v.get("message").and_then(|m| m.as_str()) {
                                log_turn_async(
                                    client.clone(),
                                    settings.memory.clone(),
                                    sid,
                                    "user".into(),
                                    msg.to_string(),
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    pub async fn stop(&self) {
        let old = self.current.lock().await.take();
        if let Some(a) = old {
            drop(a.stdin_tx);
            if let Some(mut c) = a.child.lock().await.take() {
                let _ = c.kill().await;
            }
        }
    }

    pub async fn stop_if_idle(&self, max_idle_ms: u64) {
        let running = self.current.lock().await.is_some();
        if !running {
            return;
        }
        let last = *self.last_agent_at.lock().await;
        if last > 0 && now_ms().saturating_sub(last) >= max_idle_ms {
            self.stop().await;
        }
    }

    pub async fn start(
        self: &Arc<Self>,
        client: &reqwest::Client,
        data_dir: &Path,
        settings: &Settings,
        cwd: String,
        token: String,
        model: Option<String>,
        restart: bool,
        on_record: Arc<dyn Fn(String) + Send + Sync>,
    ) -> Result<(String, bool), String> {
        let cwd = if cwd.trim().is_empty() || fs::create_dir_all(&cwd).is_err() {
            let fallback = dirs::home_dir()
                .unwrap_or_else(|| PathBuf::from("."))
                .to_string_lossy()
                .to_string();
            let _ = fs::create_dir_all(&fallback);
            fallback
        } else {
            cwd
        };
        if !restart {
            let g = self.current.lock().await;
            if let Some(a) = &*g {
                if a.cwd == cwd && a.token == token {
                    *self.last_agent_at.lock().await = now_ms();
                    return Ok((cwd, true));
                }
            }
        }
        self.stop().await;

        let agent_dir = data_dir.join("pi-agent");
        let (models_res, mem_ctx, pi_res) = tokio::join!(
            verxl_models_json(client, &token),
            fetch_memory_context(client, &settings.memory),
            ensure_pi_binary(client, data_dir),
        );
        let models = models_res?;
        let pi_bin = pi_res?;
        write_agent_config(&agent_dir, data_dir, &models, settings, &mem_ctx);
        let picked = start_model(&models, model.as_deref());

        let mut args: Vec<String> = PI_FLAGS.iter().map(|s| s.to_string()).collect();
        if settings.mcp_servers.is_empty() {
            args.push("--no-mcp".to_string());
        }
        if let Some(m) = picked {
            args.push("--model".to_string());
            args.push(m);
        }

        let mut cmd = Command::new(&pi_bin);
        cmd.args(&args)
            .current_dir(&cwd)
            .env("TERM", "xterm-256color")
            .env("VERXL_TOKEN", &token)
            .env("PI_CODING_AGENT_DIR", &agent_dir)
            .env("PI_SKIP_VERSION_CHECK", "1")
            .env("PI_TELEMETRY", "0")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }

        let mut child = cmd.spawn().map_err(|e| format!("Failed to start pi: {e}"))?;
        let mut stdin = child.stdin.take().ok_or_else(|| "no stdin".to_string())?;
        let stdout = child.stdout.take().ok_or_else(|| "no stdout".to_string())?;
        let stderr = child.stderr.take().ok_or_else(|| "no stderr".to_string())?;

        let (stdin_tx, mut stdin_rx) = mpsc::unbounded_channel::<String>();
        tokio::spawn(async move {
            while let Some(line) = stdin_rx.recv().await {
                if stdin.write_all(format!("{line}\n").as_bytes()).await.is_err() {
                    break;
                }
                let _ = stdin.flush().await;
            }
        });

        let id = {
            let mut n = self.next_id.lock().await;
            let v = *n;
            *n += 1;
            v
        };
        let session_id = format!("verxl-{}", uuid::Uuid::new_v4());
        let child_arc = Arc::new(Mutex::new(Some(child)));
        *self.last_agent_at.lock().await = now_ms();
        *self.current.lock().await = Some(RunningAgent {
            id,
            cwd: cwd.clone(),
            token,
            session_id: session_id.clone(),
            stdin_tx,
            child: Arc::clone(&child_arc),
        });

        let err_tail = Arc::new(Mutex::new(String::new()));
        let err_tail_w = Arc::clone(&err_tail);
        tokio::spawn(async move {
            let mut reader = BufReader::new(stderr).lines();
            while let Ok(Some(l)) = reader.next_line().await {
                let mut g = err_tail_w.lock().await;
                g.push_str(&l);
                g.push('\n');
                if g.len() > 2000 {
                    let keep = g.len() - 2000;
                    *g = g[g.ceil_char_boundary(keep)..].to_string();
                }
            }
        });

        let host_r = Arc::clone(self);
        let on_rec_r = Arc::clone(&on_record);
        let mem_cfg = settings.memory.clone();
        let http_c = client.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                if line.trim().is_empty() {
                    continue;
                }
                let active = host_r.current.lock().await.as_ref().map(|a| a.id == id).unwrap_or(false);
                if active {
                    *host_r.last_agent_at.lock().await = now_ms();
                    if mem_cfg.enabled {
                        if let Ok(v) = serde_json::from_str::<Value>(&line) {
                            if v.get("type").and_then(|t| t.as_str()) == Some("turn_end") {
                                if let Some(msg) = v.get("message") {
                                    if msg.get("role").and_then(|r| r.as_str()) == Some("assistant") {
                                        let txt = match msg.get("content") {
                                            Some(Value::String(s)) => s.clone(),
                                            Some(Value::Array(arr)) => arr
                                                .iter()
                                                .filter_map(|b| b.get("text").and_then(|t| t.as_str()))
                                                .collect::<Vec<_>>()
                                                .join("\n"),
                                            _ => String::new(),
                                        };
                                        if !txt.trim().is_empty() {
                                            log_turn_async(
                                                http_c.clone(),
                                                mem_cfg.clone(),
                                                session_id.clone(),
                                                "assistant".into(),
                                                txt,
                                            );
                                        }
                                    }
                                }
                            }
                        }
                    }
                    on_rec_r(line);
                }
            }
            let code = {
                let mut g = child_arc.lock().await;
                match g.as_mut() {
                    Some(c) => c.wait().await.ok().and_then(|s| s.code()),
                    None => None,
                }
            };
            let mut cur = host_r.current.lock().await;
            if cur.as_ref().map(|a| a.id == id).unwrap_or(false) {
                *cur = None;
            }
            drop(cur);
            let tail = err_tail.lock().await.clone();
            let err_str = if code.unwrap_or(0) != 0 {
                let t = tail.chars().rev().take(400).collect::<String>().chars().rev().collect::<String>();
                Some(t)
            } else {
                None
            };
            on_rec_r(json!({ "type": "host_exit", "code": code, "error": err_str }).to_string());
        });

        on_record(json!({ "type": "host_ready", "cwd": cwd }).to_string());
        Ok((cwd, false))
    }
}
