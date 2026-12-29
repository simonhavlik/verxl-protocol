use crate::config::{now_ms, SharedModel};
use futures_util::StreamExt;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::sync::{mpsc, Mutex};
use tokio_util::sync::CancellationToken;

pub const OLLAMA: &str = "http://127.0.0.1:11434";

pub async fn run_cmd(cmd: &str, args: &[&str], timeout_ms: u64) -> (bool, String, String) {
    let mut c = Command::new(cmd);
    c.args(args);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let fut = c.output();
    match tokio::time::timeout(Duration::from_millis(timeout_ms), fut).await {
        Ok(Ok(out)) => (
            out.status.success(),
            String::from_utf8_lossy(&out.stdout).to_string(),
            String::from_utf8_lossy(&out.stderr).to_string(),
        ),
        _ => (false, String::new(), String::new()),
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareInfo {
    pub kind: String,
    pub gpu: String,
    pub mem_gb: f64,
    pub ram: u64,
}

pub async fn hardware() -> HardwareInfo {
    let mut sys = sysinfo::System::new();
    sys.refresh_memory();
    let ram = (sys.total_memory() as f64 / 1e9).round() as u64;

    if cfg!(target_os = "macos") {
        let (_, cpu, _) = run_cmd("sysctl", &["-n", "machdep.cpu.brand_string"], 5000).await;
        let cpu = cpu.trim().to_string();
        if cfg!(target_arch = "aarch64") || cpu.contains("Apple") {
            return HardwareInfo {
                kind: "apple".into(),
                gpu: if cpu.is_empty() { "Apple Silicon".into() } else { cpu },
                mem_gb: ram as f64,
                ram,
            };
        }
        return HardwareInfo {
            kind: "intel".into(),
            gpu: if cpu.is_empty() { "Intel Mac".into() } else { cpu },
            mem_gb: 0.0,
            ram,
        };
    }

    let (ok, nv, _) = run_cmd(
        "nvidia-smi",
        &["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
        5000,
    )
    .await;
    if ok && !nv.trim().is_empty() {
        let mut best: Option<(String, f64)> = None;
        for line in nv.trim().lines() {
            let mut parts = line.split(',');
            if let (Some(n), Some(m)) = (parts.next(), parts.next()) {
                let gb = m.trim().parse::<f64>().unwrap_or(0.0) / 1024.0;
                if best.as_ref().map(|b| gb > b.1).unwrap_or(true) {
                    best = Some((n.trim().to_string(), gb));
                }
            }
        }
        if let Some((gpu, gb)) = best {
            return HardwareInfo {
                kind: "nvidia".into(),
                gpu,
                mem_gb: (gb * 10.0).round() / 10.0,
                ram,
            };
        }
    }

    if cfg!(target_os = "linux") {
        if let Ok(entries) = std::fs::read_dir("/sys/class/drm") {
            for e in entries.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                if name.starts_with("card") && name[4..].chars().all(|c| c.is_ascii_digit()) {
                    let f = e.path().join("device/mem_info_vram_total");
                    if let Ok(txt) = std::fs::read_to_string(f) {
                        let gb = txt.trim().parse::<f64>().unwrap_or(0.0) / 1e9;
                        if gb >= 1.0 {
                            return HardwareInfo {
                                kind: "amd".into(),
                                gpu: "AMD Radeon".into(),
                                mem_gb: (gb * 10.0).round() / 10.0,
                                ram,
                            };
                        }
                    }
                }
            }
        }
    }

    if cfg!(target_os = "windows") {
        let (_, out, _) = run_cmd(
            "powershell",
            &[
                "-NoProfile",
                "-Command",
                "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name",
            ],
            8000,
        )
        .await;
        if let Some(line) = out.lines().find(|l| l.to_lowercase().contains("radeon")) {
            let (_, q, _) = run_cmd(
                "powershell",
                &[
                    "-NoProfile",
                    "-Command",
                    "(Get-ItemProperty 'HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue).'HardwareInformation.qwMemorySize' | Measure-Object -Maximum | Select-Object -ExpandProperty Maximum",
                ],
                8000,
            )
            .await;
            let gb = q.trim().parse::<f64>().unwrap_or(0.0) / 1e9;
            return HardwareInfo {
                kind: "amd".into(),
                gpu: line.trim().to_string(),
                mem_gb: (gb * 10.0).round() / 10.0,
                ram,
            };
        }
    }

    HardwareInfo {
        kind: "none".into(),
        gpu: String::new(),
        mem_gb: 0.0,
        ram,
    }
}

pub fn installed_ollama_path() -> Option<PathBuf> {
    let candidates: Vec<PathBuf> = if cfg!(target_os = "macos") {
        vec![
            PathBuf::from("/Applications/Ollama.app/Contents/Resources/ollama"),
            PathBuf::from("/usr/local/bin/ollama"),
            PathBuf::from("/opt/homebrew/bin/ollama"),
        ]
    } else if cfg!(target_os = "windows") {
        let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
        vec![PathBuf::from(local).join("Programs/Ollama/ollama.exe")]
    } else {
        let mut v = vec![
            PathBuf::from("/usr/local/bin/ollama"),
            PathBuf::from("/usr/bin/ollama"),
        ];
        if let Some(h) = dirs::home_dir() {
            v.push(h.join(".local/bin/ollama"));
        }
        v
    };
    candidates.into_iter().find(|p| p.exists())
}

#[derive(Debug, Clone, Serialize)]
pub struct OllamaStatus {
    pub installed: bool,
    pub running: bool,
    pub version: String,
}

pub async fn status(client: &reqwest::Client) -> OllamaStatus {
    let version = match client
        .get(format!("{OLLAMA}/api/version"))
        .timeout(Duration::from_millis(1500))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r
            .json::<Value>()
            .await
            .ok()
            .and_then(|j| j.get("version").and_then(|v| v.as_str()).map(String::from))
            .unwrap_or_else(|| "?".into()),
        _ => String::new(),
    };
    OllamaStatus {
        installed: installed_ollama_path().is_some() || !version.is_empty(),
        running: !version.is_empty(),
        version,
    }
}

pub async fn start_ollama(client: &reqwest::Client, optimise: bool) -> Result<OllamaStatus, String> {
    if cfg!(target_os = "macos") && PathBuf::from("/Applications/Ollama.app").exists() {
        if optimise {
            let _ = run_cmd("launchctl", &["setenv", "OLLAMA_FLASH_ATTENTION", "1"], 5000).await;
            let _ = run_cmd("launchctl", &["setenv", "OLLAMA_KV_CACHE_TYPE", "q8_0"], 5000).await;
        }
        let _ = run_cmd("open", &["-g", "-a", "Ollama"], 5000).await;
    } else if cfg!(target_os = "windows") {
        let local = std::env::var("LOCALAPPDATA").unwrap_or_default();
        let app_exe = PathBuf::from(&local).join("Programs/Ollama/ollama app.exe");
        let has_app = app_exe.exists();
        let bin = if has_app {
            app_exe
        } else {
            installed_ollama_path().ok_or_else(|| "Ollama isn't installed.".to_string())?
        };
        let mut c = std::process::Command::new(bin);
        if !has_app {
            c.arg("serve");
        }
        c.env("OLLAMA_HOST", "127.0.0.1:11434");
        if optimise {
            c.env("OLLAMA_FLASH_ATTENTION", "1");
            c.env("OLLAMA_KV_CACHE_TYPE", "q8_0");
        }
        let _ = c.spawn();
    } else {
        let bin = installed_ollama_path().ok_or_else(|| "Ollama isn't installed.".to_string())?;
        let mut c = std::process::Command::new(bin);
        c.arg("serve").env("OLLAMA_HOST", "127.0.0.1:11434");
        if optimise {
            c.env("OLLAMA_FLASH_ATTENTION", "1");
            c.env("OLLAMA_KV_CACHE_TYPE", "q8_0");
        }
        let _ = c.spawn();
    }

    for _ in 0..20 {
        tokio::time::sleep(Duration::from_millis(750)).await;
        let st = status(client).await;
        if st.running {
            return Ok(st);
        }
    }
    Err("Ollama didn't start. Open it once yourself, then try again.".into())
}

pub async fn install_ollama(
    client: &reqwest::Client,
    on_progress: impl Fn(Value) + Send + Sync,
) -> Result<Value, String> {
    if cfg!(target_os = "linux") {
        return Ok(json!({ "manual": "curl -fsSL https://ollama.com/install.sh | sh" }));
    }
    let (url, fname) = if cfg!(target_os = "macos") {
        ("https://ollama.com/download/Ollama-darwin.zip", "Ollama-darwin.zip")
    } else {
        ("https://ollama.com/download/OllamaSetup.exe", "OllamaSetup.exe")
    };
    let dest = std::env::temp_dir().join(fname);
    let res = client
        .get(url)
        .timeout(Duration::from_secs(600))
        .send()
        .await
        .map_err(|e| format!("Download failed: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("Download failed ({})", res.status().as_u16()));
    }
    let total = res.content_length().unwrap_or(0);
    let mut f = tokio::fs::File::create(&dest)
        .await
        .map_err(|e| e.to_string())?;
    let mut stream = res.bytes_stream();
    let mut got: u64 = 0;
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| e.to_string())?;
        f.write_all(&bytes).await.map_err(|e| e.to_string())?;
        got += bytes.len() as u64;
        on_progress(json!({ "stage": "download", "completed": got, "total": total }));
    }
    f.flush().await.map_err(|e| e.to_string())?;
    drop(f);
    on_progress(json!({ "stage": "install" }));

    if cfg!(target_os = "macos") {
        let dest_str = dest.to_string_lossy().to_string();
        let _ = run_cmd("ditto", &["-x", "-k", &dest_str, "/Applications"], 120_000).await;
        if !PathBuf::from("/Applications/Ollama.app").exists() {
            return Err("Couldn't put Ollama in Applications.".into());
        }
    } else {
        let dest_str = dest.to_string_lossy().to_string();
        let (ok, _, err) = run_cmd(&dest_str, &["/SILENT"], 300_000).await;
        if !ok {
            return Err(format!("Installer failed: {err}"));
        }
    }
    let st = start_ollama(client, true).await?;
    Ok(serde_json::to_value(st).unwrap_or(json!({})))
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalModel {
    pub name: String,
    pub size: u64,
}

pub async fn local_models(client: &reqwest::Client) -> Vec<LocalModel> {
    let Ok(r) = client
        .get(format!("{OLLAMA}/api/tags"))
        .timeout(Duration::from_secs(3))
        .send()
        .await
    else {
        return Vec::new();
    };
    let Ok(j) = r.json::<Value>().await else {
        return Vec::new();
    };
    j.get("models")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|m| {
                    Some(LocalModel {
                        name: m.get("name")?.as_str()?.to_string(),
                        size: m.get("size").and_then(|s| s.as_u64()).unwrap_or(0),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

pub async fn remove_model(client: &reqwest::Client, tag: &str) {
    let _ = client
        .delete(format!("{OLLAMA}/api/delete"))
        .json(&json!({ "model": tag }))
        .send()
        .await;
}

pub struct PullManager {
    pulls: Mutex<HashMap<String, CancellationToken>>,
}

impl PullManager {
    pub fn new() -> Self {
        Self {
            pulls: Mutex::new(HashMap::new()),
        }
    }

    pub async fn cancel(&self, tag: &str) {
        if let Some(tok) = self.pulls.lock().await.get(tag) {
            tok.cancel();
        }
    }

    pub async fn pull(
        &self,
        client: &reqwest::Client,
        tag: String,
        on_progress: impl Fn(Value) + Send + Sync,
    ) -> Value {
        let cancel = {
            let mut map = self.pulls.lock().await;
            if map.contains_key(&tag) {
                return json!({ "already": true });
            }
            let c = CancellationToken::new();
            map.insert(tag.clone(), c.clone());
            c
        };

        let res = async {
            let r = tokio::select! {
                _ = cancel.cancelled() => return Err("cancelled".to_string()),
                r = client.post(format!("{OLLAMA}/api/pull")).json(&json!({ "model": tag, "stream": true })).send() => r.map_err(|e| e.to_string())?
            };
            if !r.status().is_success() {
                return Err(format!("Ollama said {}", r.status().as_u16()));
            }
            let mut layers: HashMap<String, (u64, u64)> = HashMap::new();
            let mut stream = r.bytes_stream();
            let mut buf = String::new();
            loop {
                let next = tokio::select! {
                    _ = cancel.cancelled() => return Err("cancelled".to_string()),
                    item = stream.next() => item
                };
                let Some(chunk) = next else { break };
                let bytes = chunk.map_err(|e| e.to_string())?;
                buf.push_str(&String::from_utf8_lossy(&bytes));
                while let Some(i) = buf.find('\n') {
                    let line = buf[..i].to_string();
                    buf = buf[i + 1..].to_string();
                    let Ok(e) = serde_json::from_str::<Value>(&line) else {
                        continue;
                    };
                    if let Some(err) = e.get("error").and_then(|v| v.as_str()) {
                        return Err(err.to_string());
                    }
                    if let (Some(d), Some(t)) = (
                        e.get("digest").and_then(|v| v.as_str()),
                        e.get("total").and_then(|v| v.as_u64()),
                    ) {
                        if t > 0 {
                            let c = e.get("completed").and_then(|v| v.as_u64()).unwrap_or(0);
                            layers.insert(d.to_string(), (t, c));
                        }
                    }
                    let total: u64 = layers.values().map(|(t, _)| *t).sum();
                    let completed: u64 = layers.values().map(|(_, c)| *c).sum();
                    let st = e.get("status").and_then(|v| v.as_str()).unwrap_or("");
                    on_progress(json!({ "tag": tag, "status": st, "total": total, "completed": completed }));
                }
            }
            Ok(())
        }
        .await;

        self.pulls.lock().await.remove(&tag);
        match res {
            Ok(()) => {
                on_progress(json!({ "tag": tag, "status": "success", "done": true }));
                json!({ "ok": true })
            }
            Err(err) => {
                let status_str = if cancel.is_cancelled() { "cancelled" } else { "error" };
                on_progress(json!({ "tag": tag, "status": status_str, "error": err, "done": true }));
                json!({ "ok": false, "error": err })
            }
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ServedRecord {
    pub model: String,
    pub ms: u64,
    pub chars: usize,
    pub at: u64,
}

pub struct ServeRunner {
    running: Mutex<HashMap<String, CancellationToken>>,
    pub served: Mutex<Vec<ServedRecord>>,
    pub last_serve_at: Mutex<u64>,
}

impl ServeRunner {
    pub fn new() -> Self {
        Self {
            running: Mutex::new(HashMap::new()),
            served: Mutex::new(Vec::new()),
            last_serve_at: Mutex::new(0),
        }
    }

    pub async fn abort(&self, id: &str) {
        if let Some(tok) = self.running.lock().await.get(id) {
            tok.cancel();
        }
    }

    pub async fn recent(&self, limit: usize) -> Vec<ServedRecord> {
        self.served.lock().await.iter().take(limit).cloned().collect()
    }

    pub fn spawn_serve(
        self: &Arc<Self>,
        client: reqwest::Client,
        msg: Value,
        shared: Vec<SharedModel>,
        tx: mpsc::UnboundedSender<Value>,
    ) {
        let Some(id) = msg.get("id").and_then(|v| v.as_str()).map(String::from) else {
            return;
        };
        let model_id = msg
            .get("model")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let body_str = msg
            .get("body")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let me = Arc::clone(self);
        tokio::spawn(async move {
            let send = |obj: Value| {
                let _ = tx.send(json!({ "egress": obj }));
            };
            let Some(s) = shared.into_iter().find(|x| x.id == model_id) else {
                send(json!({ "type": "egress_fail", "id": id, "error": "not shared here" }));
                return;
            };
            let Ok(body) = serde_json::from_str::<Value>(&body_str) else {
                send(json!({ "type": "egress_fail", "id": id, "error": "bad request" }));
                return;
            };
            let mut req = json!({
                "model": s.tag,
                "messages": body.get("messages").cloned().unwrap_or(json!([])),
                "stream": true,
                "stream_options": { "include_usage": true },
                "options": { "num_ctx": s.ctx }
            });
            if let Some(t) = body.get("temperature").and_then(|v| v.as_f64()) {
                req["temperature"] = json!(t);
            }
            if let Some(mt) = body.get("max_tokens").and_then(|v| v.as_u64()) {
                req["max_tokens"] = json!(mt.min(32768));
            }
            if let Some(tools) = body.get("tools").filter(|v| v.is_array()) {
                req["tools"] = tools.clone();
            }
            if let Some(re) = body.get("reasoning_effort").and_then(|v| v.as_str()) {
                req["reasoning_effort"] = json!(re);
            }

            let cancel = CancellationToken::new();
            me.running.lock().await.insert(id.clone(), cancel.clone());
            let t0 = Instant::now();
            let resp = tokio::select! {
                _ = cancel.cancelled() => {
                    send(json!({ "type": "egress_fail", "id": id, "error": "stopped" }));
                    me.running.lock().await.remove(&id);
                    return;
                }
                r = client.post(format!("{OLLAMA}/v1/chat/completions")).json(&req).send() => r
            };
            match resp {
                Err(e) => {
                    let msg_err = format!("ollama: {e}");
                    send(json!({ "type": "egress_fail", "id": id, "error": msg_err.chars().take(80).collect::<String>() }));
                }
                Ok(r) => {
                    let status = r.status().as_u16();
                    let ct = r
                        .headers()
                        .get(reqwest::header::CONTENT_TYPE)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("text/event-stream")
                        .to_string();
                    send(json!({ "type": "egress_head", "id": id, "status": status, "content_type": ct }));
                    let mut stream = r.bytes_stream();
                    let mut buf = String::new();
                    let mut last = Instant::now();
                    let mut all = 0usize;
                    loop {
                        let next = tokio::select! {
                            _ = cancel.cancelled() => {
                                send(json!({ "type": "egress_fail", "id": id, "error": "stopped" }));
                                me.running.lock().await.remove(&id);
                                return;
                            }
                            item = stream.next() => item
                        };
                        match next {
                            Some(Ok(bytes)) => {
                                let t = String::from_utf8_lossy(&bytes);
                                all += t.len();
                                buf.push_str(&t);
                                if buf.len() > 8192 || last.elapsed() > Duration::from_millis(40) {
                                    send(json!({ "type": "egress_chunk", "id": id, "data": std::mem::take(&mut buf) }));
                                    last = Instant::now();
                                }
                            }
                            Some(Err(e)) => {
                                let msg_err = format!("ollama: {e}");
                                send(json!({ "type": "egress_fail", "id": id, "error": msg_err.chars().take(80).collect::<String>() }));
                                me.running.lock().await.remove(&id);
                                return;
                            }
                            None => break,
                        }
                    }
                    if !buf.is_empty() {
                        send(json!({ "type": "egress_chunk", "id": id, "data": buf }));
                    }
                    send(json!({ "type": "egress_end", "id": id }));
                    let now = now_ms();
                    *me.last_serve_at.lock().await = now;
                    let mut list = me.served.lock().await;
                    list.insert(
                        0,
                        ServedRecord {
                            model: s.id,
                            ms: t0.elapsed().as_millis() as u64,
                            chars: all,
                            at: now,
                        },
                    );
                    list.truncate(50);
                }
            }
            me.running.lock().await.remove(&id);
        });
    }
}

pub async fn system_idle_secs() -> u64 {
    if cfg!(target_os = "macos") {
        let (ok, out, _) = run_cmd("ioreg", &["-c", "IOHIDSystem"], 2000).await;
        if ok {
            for line in out.lines() {
                if line.contains("HIDIdleTime") {
                    if let Some(num) = line.split('=').nth(1) {
                        if let Ok(ns) = num.trim().parse::<u64>() {
                            return ns / 1_000_000_000;
                        }
                    }
                }
            }
        }
    }
    300
}
