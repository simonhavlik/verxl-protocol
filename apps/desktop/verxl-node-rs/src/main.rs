// Headless Verxl Rust server node:
//  - Passive idle footprint: ~4-6 MB RAM (zero Chromium, zero Node, zero GUI)
//  - Carries routes (VERXL_ROUTES=1, default) OR code/scheduler-only (VERXL_ROUTES=0 or --no-routes for cloud VMs)
//  - Spawns yannelli/pi-rust strictly ON-DEMAND when a user picks this machine or a scheduled task is due,
//    and automatically unloads pi after 15 minutes of idle time.
//  - Syncs Memory (Honcho/custom), MCP servers, and Scheduled Tasks directly from your Verxl account (/api/settings).

#[path = "../../src-tauri/src/config.rs"]
mod config;
#[path = "../../src-tauri/src/egress.rs"]
mod egress;
#[path = "../../src-tauri/src/memory.rs"]
mod memory;
#[path = "../../src-tauri/src/hw.rs"]
mod hw;
#[path = "../../src-tauri/src/scheduler.rs"]
mod scheduler;

mod provider {
    pub async fn run_cmd(cmd: &str, args: &[&str], timeout_ms: u64) -> (bool, String, String) {
        let mut c = tokio::process::Command::new(cmd);
        c.args(args);
        match tokio::time::timeout(std::time::Duration::from_millis(timeout_ms), c.output()).await {
            Ok(Ok(out)) => (
                out.status.success(),
                String::from_utf8_lossy(&out.stdout).to_string(),
                String::from_utf8_lossy(&out.stderr).to_string(),
            ),
            _ => (false, String::new(), String::new()),
        }
    }
}

#[path = "../../src-tauri/src/agent.rs"]
mod agent;

use agent::{list_sessions, AgentHost};
use config::{device_id, load_settings, node_platform, save_settings, Settings, VERXL_API};
use egress::EgressRunner;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, Mutex};
use tokio_tungstenite::tungstenite::Message;

fn env_bool(name: &str, default: bool) -> bool {
    match std::env::var(name) {
        Ok(v) => matches!(v.trim().to_lowercase().as_str(), "1" | "true" | "yes" | "on"),
        Err(_) => default,
    }
}

async fn login_with_key(http: &reqwest::Client, base: &str, api_key: &str) -> Result<String, String> {
    let r = http
        .post(format!("{base}/api/auth/login-key"))
        .json(&json!({ "api_key": api_key }))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| format!("sign-in failed: {e}"))?;
    let status = r.status().as_u16();
    let j: Value = r.json().await.unwrap_or(json!({}));
    if status >= 400 {
        return Err(format!("sign-in failed ({status}): {}", j.get("error").and_then(|v| v.as_str()).unwrap_or("")));
    }
    j.get("token")
        .and_then(|v| v.as_str())
        .map(String::from)
        .ok_or_else(|| "missing token".to_string())
}

async fn sync_remote_settings(http: &reqwest::Client, base: &str, token: &str, data_dir: &PathBuf, settings: &Mutex<Settings>) {
    let Ok(r) = http
        .get(format!("{base}/api/settings"))
        .header("Authorization", format!("Bearer {token}"))
        .timeout(Duration::from_secs(10))
        .send()
        .await
    else {
        return;
    };
    if !r.status().is_success() {
        return;
    }
    let Ok(j) = r.json::<Value>().await else {
        return;
    };
    let Some(remote) = j.get("settings") else {
        return;
    };
    let mut s = settings.lock().await;
    if let Some(mem) = remote.get("memory") {
        if let Ok(parsed) = serde_json::from_value(mem.clone()) {
            s.memory = parsed;
        }
    }
    if let Some(mcps) = remote.get("mcpConnections").and_then(|v| v.as_array()) {
        s.mcp_servers.clear();
        for c in mcps {
            if let Some(url) = c.get("url").and_then(|v| v.as_str()) {
                let raw_name = c.get("name").and_then(|v| v.as_str()).unwrap_or(url);
                let key: String = raw_name
                    .chars()
                    .map(|ch| if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' { ch } else { '_' })
                    .take(48)
                    .collect();
                s.mcp_servers.insert(if key.is_empty() { "mcp".into() } else { key }, json!({ "url": url }));
            }
        }
    }
    save_settings(data_dir, &s);
    if let Some(sched) = remote.get("schedules").and_then(|v| v.as_array()) {
        if let Ok(txt) = serde_json::to_string_pretty(sched) {
            let _ = fs::write(scheduler::schedules_file(data_dir), txt);
        }
    }
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().collect();
    let no_routes_flag = args.iter().any(|a| a == "--no-routes");
    let base = std::env::var("VERXL_BASE").unwrap_or_else(|_| VERXL_API.to_string());
    let api_key = std::env::var("VERXL_API_KEY")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            std::env::var("VERXL_API_KEY_FILE")
                .ok()
                .and_then(|p| fs::read_to_string(p).ok())
        })
        .unwrap_or_default()
        .trim()
        .to_string();

    if !api_key.starts_with("vrxl_live_") {
        eprintln!("Set VERXL_API_KEY (or VERXL_API_KEY_FILE) to a vrxl_live_... API key.");
        std::process::exit(2);
    }

    let routes_enabled = !no_routes_flag && env_bool("VERXL_ROUTES", true);
    let allow_local = env_bool("VERXL_ALLOW_LOCAL", false);
    let code_enabled = env_bool("VERXL_CODE", true);
    let data_dir = std::env::var("VERXL_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            dirs::home_dir()
                .unwrap_or_else(|| PathBuf::from("."))
                .join(".verxl-node")
        });
    let _ = fs::create_dir_all(&data_dir);
    let code_cwd = std::env::var("VERXL_CODE_CWD")
        .unwrap_or_else(|_| dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")).to_string_lossy().to_string());
    let name: String = std::env::var("VERXL_NODE_NAME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            hostname::get()
                .ok()
                .and_then(|h| h.into_string().ok())
                .unwrap_or_else(|| "verxl-node".into())
        })
        .trim_end_matches(".local")
        .chars()
        .take(60)
        .collect();

    let did = device_id(&data_dir);
    let version = env!("CARGO_PKG_VERSION").to_string();
    let http = reqwest::Client::builder()
        .user_agent(format!("verxl-node/{version}"))
        .build()
        .expect("http client");

    let settings = Arc::new(Mutex::new(load_settings(&data_dir)));
    let egress = Arc::new(EgressRunner::new());
    let agent = Arc::new(AgentHost::new());
    let current_token = Arc::new(Mutex::new(String::new()));

    // Background scheduler + 15-min idle pi auto-unload + periodic settings sync
    {
        let http_bg = http.clone();
        let dir_bg = data_dir.clone();
        let agent_bg = Arc::clone(&agent);
        let tok_bg = Arc::clone(&current_token);
        let set_bg = Arc::clone(&settings);
        let base_bg = base.clone();
        tokio::spawn(async move {
            scheduler::ensure_schedules_file(&dir_bg);
            let mut ticks = 0u64;
            loop {
                tokio::time::sleep(Duration::from_secs(30)).await;
                ticks += 1;
                agent_bg.stop_if_idle(15 * 60 * 1000).await;
                let tok = tok_bg.lock().await.clone();
                if !tok.is_empty() {
                    if ticks % 10 == 1 {
                        sync_remote_settings(&http_bg, &base_bg, &tok, &dir_bg, &set_bg).await;
                    }
                    scheduler::tick_schedules(&http_bg, &dir_bg, &tok).await;
                }
            }
        });
    }

    let mut delay = 5u64;
    loop {
        let token = match login_with_key(&http, &base, &api_key).await {
            Ok(t) => t,
            Err(e) => {
                eprintln!("{e}; retry in {delay}s");
                tokio::time::sleep(Duration::from_secs(delay)).await;
                delay = (delay * 2).min(300);
                continue;
            }
        };
        *current_token.lock().await = token.clone();
        sync_remote_settings(&http, &base, &token, &data_dir, &settings).await;

        let relay_url = match http
            .get(format!("{base}/api/agent/relay"))
            .header("Authorization", format!("Bearer {token}"))
            .timeout(Duration::from_secs(15))
            .send()
            .await
            .ok()
        {
            Some(r) if r.status().is_success() => r
                .json::<Value>()
                .await
                .ok()
                .and_then(|j| j.get("url").and_then(|v| v.as_str()).map(String::from)),
            _ => None,
        };
        let Some(ws_url) = relay_url else {
            eprintln!("no relay url; retry in {delay}s");
            tokio::time::sleep(Duration::from_secs(delay)).await;
            delay = (delay * 2).min(300);
            continue;
        };

        match tokio_tungstenite::connect_async(&ws_url).await {
            Err(e) => {
                eprintln!("ws connect failed: {e}; retry in {delay}s");
                tokio::time::sleep(Duration::from_secs(delay)).await;
                delay = (delay * 2).min(300);
            }
            Ok((ws, _)) => {
                let opened = Instant::now();
                let (mut write, mut read) = ws.split();
                let (tx, mut rx) = mpsc::unbounded_channel::<Value>();
                let _ = tx.send(json!({
                    "type": "hello",
                    "role": "host",
                    "token": token,
                    "device": did.raw,
                    "name": name,
                    "platform": format!("{}-node", node_platform()),
                    "version": version,
                    "node": routes_enabled,
                    "allow_local": allow_local,
                    "code": code_enabled,
                }));
                println!(
                    "connected as {name} (v{version}, routes: {}, local: {}, code: {})",
                    if routes_enabled { "on" } else { "off" },
                    if allow_local { "on" } else { "off" },
                    if code_enabled { "on" } else { "off" }
                );

                let writer = tokio::spawn(async move {
                    while let Some(v) = rx.recv().await {
                        if write.send(Message::Text(v.to_string().into())).await.is_err() {
                            break;
                        }
                    }
                });

                let renew_at = Instant::now() + Duration::from_secs(24 * 3600);
                while let Ok(Some(frame)) = tokio::time::timeout_at(tokio::time::Instant::from_std(renew_at), read.next()).await {
                    let Ok(Message::Text(txt)) = frame else {
                        if matches!(frame, Ok(Message::Close(_)) | Err(_)) {
                            break;
                        }
                        continue;
                    };
                    let Ok(m) = serde_json::from_str::<Value>(&txt) else {
                        continue;
                    };
                    if m.get("type").and_then(|v| v.as_str()) == Some("relay_error") {
                        eprintln!("relay error: {}", m.get("error").and_then(|v| v.as_str()).unwrap_or(""));
                        break;
                    }
                    if let Some(eg) = m.get("egress") {
                        let et = eg.get("type").and_then(|v| v.as_str()).unwrap_or("");
                        let id = eg.get("id").and_then(|v| v.as_str()).unwrap_or("");
                        if et == "egress_abort" {
                            egress.abort(id).await;
                        } else if routes_enabled {
                            egress.spawn_egress(http.clone(), eg.clone(), allow_local, tx.clone(), Arc::new(|| {}));
                        } else {
                            let _ = tx.send(json!({ "egress": { "type": "egress_fail", "id": id, "error": "routes disabled on this server node" } }));
                        }
                        continue;
                    }
                    if !code_enabled {
                        continue;
                    }
                    if let Some(msg) = m.get("msg") {
                        let from = m.get("from").cloned().unwrap_or(Value::Null);
                        let mtype = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
                        if mtype == "remote_stats" {
                            let (busy, cur_cwd) = agent.status().await;
                            let st = hw::stats(&cur_cwd.unwrap_or_else(|| code_cwd.clone()), busy).await;
                            let _ = tx.send(json!({ "to": from, "msg": st }));
                            continue;
                        }
                        if mtype == "remote_hello" {
                            sync_remote_settings(&http, &base, &token, &data_dir, &settings).await;
                            let s_snap = settings.lock().await.clone();
                            let tx_rec = tx.clone();
                            match agent
                                .start(
                                    &http,
                                    &data_dir,
                                    &s_snap,
                                    code_cwd.clone(),
                                    token.clone(),
                                    None,
                                    false,
                                    Arc::new(move |line| {
                                        if let Ok(v) = serde_json::from_str::<Value>(&line) {
                                            let _ = tx_rec.send(json!({ "msg": v }));
                                        }
                                    }),
                                )
                                .await
                            {
                                Ok((cwd, _)) => {
                                    let _ = tx.send(json!({ "to": from, "msg": { "type": "host_ready", "cwd": cwd } }));
                                }
                                Err(e) => {
                                    let _ = tx.send(json!({ "to": from, "msg": { "type": "host_error", "error": e } }));
                                }
                            }
                            continue;
                        }
                        if mtype == "remote_sessions" {
                            let (_, cur_cwd) = agent.status().await;
                            let cwd_s = cur_cwd.unwrap_or_else(|| code_cwd.clone());
                            let sessions = list_sessions(&data_dir.join("pi-agent"), &cwd_s);
                            let _ = tx.send(json!({ "to": from, "msg": { "type": "host_sessions", "cwd": cwd_s, "sessions": sessions } }));
                            continue;
                        }
                        let s_snap = settings.lock().await.clone();
                        agent.send(&http, &s_snap, &msg.to_string()).await;
                    }
                }
                writer.abort();
                if opened.elapsed() > Duration::from_secs(60) {
                    delay = 5;
                }
                eprintln!("disconnected; retry in {delay}s");
                tokio::time::sleep(Duration::from_secs(delay)).await;
                delay = (delay * 2).min(300);
            }
        }
    }
}
