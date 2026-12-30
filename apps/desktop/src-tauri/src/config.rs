use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

pub const APP_URL: &str = "https://verxl.com/chat?app=1";
pub const ALLOWED_ORIGIN: &str = "https://verxl.com";
pub const VERXL_API: &str = "https://verxl.com";

pub fn node_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "darwin"
    } else if cfg!(target_os = "windows") {
        "win32"
    } else {
        "linux"
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedModel {
    pub id: String,
    pub tag: String,
    #[serde(default = "default_ctx")]
    pub ctx: u32,
}

fn default_ctx() -> u32 {
    8192
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareSettings {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub idle_only: bool,
    #[serde(default = "default_true")]
    pub optimise: bool,
    #[serde(default)]
    pub models: Vec<SharedModel>,
}

impl Default for ShareSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            idle_only: true,
            optimise: true,
            models: Vec::new(),
        }
    }
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_memory_provider")]
    pub provider: String,
    #[serde(default)]
    pub urls: Vec<String>,
    #[serde(default = "default_mem_ws")]
    pub workspace: String,
    #[serde(default = "default_mem_peer")]
    pub peer: String,
    #[serde(default = "default_mem_ai")]
    pub ai_peer: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default = "default_true")]
    pub auto_recall: bool,
    #[serde(default = "default_true")]
    pub auto_capture: bool,
    #[serde(default = "default_true")]
    pub include_profile: bool,
    #[serde(default = "default_mem_budget")]
    pub context_budget: String,
    #[serde(default = "default_top_k")]
    pub top_k: usize,
    #[serde(default)]
    pub dialectic: bool,
    #[serde(default)]
    pub capture_url: String,
}

fn default_memory_provider() -> String { "honcho".into() }
fn default_mem_ws() -> String { "default".into() }
fn default_mem_peer() -> String { "user".into() }
fn default_mem_ai() -> String { "assistant".into() }
fn default_mem_budget() -> String { "auto".into() }
fn default_top_k() -> usize { 5 }

impl Default for MemoryConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            provider: default_memory_provider(),
            urls: Vec::new(),
            workspace: default_mem_ws(),
            peer: default_mem_peer(),
            ai_peer: default_mem_ai(),
            api_key: String::new(),
            auto_recall: true,
            auto_capture: true,
            include_profile: true,
            context_budget: default_mem_budget(),
            top_k: default_top_k(),
            dialectic: false,
            capture_url: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default = "default_true")]
    pub autostart: bool,
    #[serde(default = "default_true")]
    pub background: bool,
    #[serde(default = "default_true")]
    pub node: bool,
    #[serde(default)]
    pub local_models: bool,
    #[serde(default)]
    pub cwd: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default)]
    pub share: ShareSettings,
    #[serde(default)]
    pub memory: MemoryConfig,
    #[serde(default)]
    pub mcp_servers: HashMap<String, Value>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            autostart: true,
            background: true,
            node: true,
            local_models: false,
            cwd: String::new(),
            name: None,
            share: ShareSettings::default(),
            memory: MemoryConfig::default(),
            mcp_servers: HashMap::new(),
        }
    }
}

pub fn default_cwd() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Verxl Code")
}

pub fn load_settings(data_dir: &Path) -> Settings {
    let p = data_dir.join("settings.json");
    fs::read_to_string(p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_settings(data_dir: &Path, s: &Settings) {
    let _ = fs::create_dir_all(data_dir);
    if let Ok(json) = serde_json::to_string_pretty(s) {
        let _ = fs::write(data_dir.join("settings.json"), json);
    }
}

pub fn save_token(data_dir: &Path, token: &str) {
    let _ = fs::create_dir_all(data_dir);
    let f = data_dir.join("token");
    if fs::write(&f, token).is_ok() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&f, fs::Permissions::from_mode(0o600));
        }
    }
}

pub fn load_token(data_dir: &Path) -> String {
    if let Ok(s) = fs::read_to_string(data_dir.join("token")) {
        let t = s.trim().to_string();
        if !t.is_empty() {
            return t;
        }
    }
    // Seamless one-time migration from legacy Electron app data dir
    if let Some(parent) = data_dir.parent() {
        for legacy in ["verxl-desktop", "Verxl"] {
            if let Ok(s) = fs::read_to_string(parent.join(legacy).join("token")) {
                let t = s.trim().to_string();
                if t.starts_with("vtok_") {
                    save_token(data_dir, &t);
                    return t;
                }
            }
        }
    }
    String::new()
}

pub fn save_chat_sig(data_dir: &Path, key_id: &str, sig: &str) {
    let _ = fs::create_dir_all(data_dir);
    let f = data_dir.join("chat-sigs.json");
    let mut map: HashMap<String, String> = fs::read_to_string(&f)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    map.insert(key_id.to_string(), sig.to_string());
    if let Ok(txt) = serde_json::to_string(&map) {
        if fs::write(&f, txt).is_ok() {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(&f, fs::Permissions::from_mode(0o600));
            }
        }
    }
}

pub fn load_chat_sig(data_dir: &Path, key_id: &str) -> String {
    let f = data_dir.join("chat-sigs.json");
    fs::read_to_string(&f)
        .ok()
        .and_then(|s| serde_json::from_str::<HashMap<String, String>>(&s).ok())
        .and_then(|m| m.get(key_id).cloned())
        .unwrap_or_default()
}

pub fn clear_chat_sigs(data_dir: &Path) {
    let _ = fs::remove_file(data_dir.join("chat-sigs.json"));
}

pub struct DeviceId {
    pub raw: String,
    pub short: String,
}

pub fn device_id(data_dir: &Path) -> DeviceId {
    let _ = fs::create_dir_all(data_dir);
    let f = data_dir.join("device-id");
    let raw = fs::read_to_string(&f)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            let id = uuid::Uuid::new_v4().to_string();
            let _ = fs::write(&f, &id);
            id
        });
    let mut hasher = Sha256::new();
    hasher.update(raw.as_bytes());
    let short = hex::encode(hasher.finalize())[..12].to_string();
    DeviceId { raw, short }
}

pub fn device_name(settings: &Settings) -> String {
    if let Some(ref n) = settings.name {
        let t = n.trim();
        if !t.is_empty() {
            return t.chars().take(60).collect();
        }
    }
    let host = hostname::get()
        .ok()
        .and_then(|h| h.into_string().ok())
        .unwrap_or_else(|| "verxl-device".to_string());
    host.trim_end_matches(".local").chars().take(60).collect()
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
