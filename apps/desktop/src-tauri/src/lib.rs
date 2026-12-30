mod agent;
mod compliance;
mod config;
mod egress;
mod hw;
mod memory;
mod provider;
mod relay;
mod scheduler;
mod updater;

use agent::{list_sessions, AgentHost};
use compliance::Compliance;
use config::{
    clear_chat_sigs, default_cwd, device_id, device_name, load_chat_sig, load_settings, load_token,
    node_platform, now_ms, save_chat_sig, save_settings, save_token, Settings, SharedModel,
    ALLOWED_ORIGIN, APP_URL,
};
use egress::{provider_request, EgressRunner, ProviderReq, ProviderResp};
use provider::{
    hardware, install_ollama, local_models, remove_model, start_ollama, status as ollama_status,
    system_idle_secs, PullManager, ServeRunner,
};
use relay::RelayManager;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt as AutostartExt};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tokio::sync::Mutex;
use updater::{UpdateState, Updater};
use url::Url;

const BRIDGE_JS: &str = include_str!("bridge.js");

pub struct AppState {
    pub app: AppHandle,
    pub data_dir: PathBuf,
    pub version: String,
    pub http: reqwest::Client,
    pub settings: Mutex<Settings>,
    pub egress: Arc<EgressRunner>,
    pub pulls: Arc<PullManager>,
    pub serve: Arc<ServeRunner>,
    pub compliance: Arc<Compliance>,
    pub agent: Arc<AgentHost>,
    pub relay: Arc<RelayManager>,
    pub updater: Arc<Updater>,
    pub ollama_up: Mutex<bool>,
    pub last_provider_state: Mutex<String>,
    pub quitting: Mutex<bool>,
}

impl AppState {
    pub async fn shared_models(&self) -> Vec<SharedModel> {
        let s = self.settings.lock().await;
        if s.share.enabled {
            s.share.models.clone()
        } else {
            Vec::new()
        }
    }

    pub async fn provider_state(&self) -> Value {
        let sh = self.settings.lock().await.share.clone();
        let ollama_up = *self.ollama_up.lock().await;
        let idle = system_idle_secs().await >= 180;
        let chosen: Vec<SharedModel> = if sh.enabled { sh.models.clone() } else { Vec::new() };
        let snap = self.compliance.snapshot().await;
        let mut models = Vec::new();
        let mut verified = serde_json::Map::new();
        for m in &chosen {
            if self.compliance.passes(&m.id).await {
                models.push(m.id.clone());
            }
            if let Some(v) = snap.get("models").and_then(|o| o.get(&m.id)) {
                verified.insert(m.id.clone(), v.clone());
            }
        }
        let ollama_ok = snap
            .get("build")
            .and_then(|b| b.get("ok"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let build_reason = if ollama_ok {
            String::new()
        } else {
            snap.get("build")
                .and_then(|b| b.get("reason"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        };
        let available = sh.enabled && ollama_up && !models.is_empty() && (!sh.idle_only || idle);
        json!({
            "serves": models,
            "available": available,
            "verified": verified,
            "ollama_ok": ollama_ok,
            "enabled": sh.enabled,
            "idle_only": sh.idle_only,
            "idle": idle,
            "ollama_running": ollama_up,
            "chosen": chosen.iter().map(|m| m.id.clone()).collect::<Vec<_>>(),
            "build_reason": build_reason,
        })
    }

    pub async fn run_compliance(self: &Arc<Self>, force: bool) -> Value {
        let shared = self.shared_models().await;
        let me = Arc::clone(self);
        let snap = self
            .compliance
            .refresh(
                &shared,
                force,
                Arc::new(move || {
                    let st = Arc::clone(&me);
                    tauri::async_runtime::spawn(async move {
                        *st.last_provider_state.lock().await = String::new();
                        st.push_provider_status().await;
                        let s = st.compliance.snapshot().await;
                        let _ = st.app.emit("verxl:provider-progress", json!({ "ch": "compliance", "compliance": s }));
                    });
                }),
            )
            .await;
        let _ = self.app.emit(
            "verxl:provider-progress",
            json!({ "ch": "compliance", "compliance": snap }),
        );
        snap
    }

    pub async fn push_provider_status(self: &Arc<Self>) {
        let st_ol = ollama_status(&self.http).await;
        *self.ollama_up.lock().await = st_ol.running;
        let pst = self.provider_state().await;
        let key = pst.to_string();
        let changed = {
            let mut last = self.last_provider_state.lock().await;
            if *last != key {
                *last = key;
                true
            } else {
                false
            }
        };
        if changed {
            self.relay.send(json!({ "provider_status": pst })).await;
            self.update_tray();
        }
    }

    pub async fn provider_tick(self: &Arc<Self>, skip_check: bool) {
        let st_ol = ollama_status(&self.http).await;
        *self.ollama_up.lock().await = st_ol.running;
        if !skip_check && st_ol.running {
            let _ = self.run_compliance(false).await;
        }
        self.push_provider_status().await;
    }

    pub fn update_tray(self: &Arc<Self>) {
        let me = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            let on = me.settings.lock().await.node;
            let connected = me.relay.is_connected().await;
            let tip = if on {
                if connected {
                    "Verxl — this device carries your routes"
                } else {
                    "Verxl — connecting…"
                }
            } else {
                "Verxl — routes off on this device"
            };
            if let Some(tray) = me.app.tray_by_id("main-tray") {
                let _ = tray.set_tooltip(Some(tip));
            }
        });
    }

    pub async fn is_busy(&self) -> bool {
        let now = now_ms();
        let eg_busy = self.egress.busy().await > 0;
        let serve_recent = now.saturating_sub(*self.serve.last_serve_at.lock().await) < 60_000;
        let agent_recent = now.saturating_sub(*self.agent.last_agent_at.lock().await) < 120_000;
        eg_busy || serve_recent || agent_recent
    }

    pub async fn start_agent_internal(
        self: &Arc<Self>,
        cwd_opt: Option<String>,
        token: String,
        model: Option<String>,
        restart: bool,
    ) -> Result<(String, bool), String> {
        let cwd = match cwd_opt.filter(|s| !s.is_empty()) {
            Some(c) => c,
            None => {
                let cur = self.settings.lock().await.cwd.clone();
                if cur.is_empty() {
                    default_cwd().to_string_lossy().to_string()
                } else {
                    cur
                }
            }
        };
        let settings_snap = self.settings.lock().await.clone();
        let me = Arc::clone(self);
        let (final_cwd, reused) = self
            .agent
            .start(
                &self.http,
                &self.data_dir,
                &settings_snap,
                cwd,
                token.clone(),
                model,
                restart,
                Arc::new(move |line| {
                    let _ = me.app.emit("verxl:agent-record", &line);
                    let me2 = Arc::clone(&me);
                    tauri::async_runtime::spawn(async move {
                        if let Ok(v) = serde_json::from_str::<Value>(&line) {
                            me2.relay.send(json!({ "msg": v })).await;
                        }
                    });
                }),
            )
            .await?;

        if !reused {
            let mut s = self.settings.lock().await;
            s.cwd = final_cwd.clone();
            save_settings(&self.data_dir, &s);
            drop(s);
            save_token(&self.data_dir, &token);
        }
        Ok((final_cwd, reused))
    }

    pub async fn run_update_check(self: &Arc<Self>, force: bool) -> UpdateState {
        let me_busy = Arc::clone(self);
        let me_emit = Arc::clone(self);
        let app_relaunch = self.app.clone();
        self.updater
            .check(
                force,
                move || {
                    let st = Arc::clone(&me_busy);
                    async move { st.is_busy().await }
                },
                Arc::new(move |st| {
                    me_emit.update_tray();
                    let _ = me_emit.app.emit("verxl:update-state", &st);
                }),
                Arc::new(move || {
                    app_relaunch.restart();
                }),
            )
            .await
    }
}

fn guard_window(window: &WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|_| "not allowed from this page".to_string())?;
    let origin = format!(
        "{}://{}{}",
        url.scheme(),
        url.host_str().unwrap_or(""),
        url.port().map(|p| format!(":{p}")).unwrap_or_default()
    );
    if origin != ALLOWED_ORIGIN {
        return Err("not allowed from this page".into());
    }
    Ok(())
}

fn show_or_create_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let init_script = BRIDGE_JS.replace("__VERXL_PLATFORM__", node_platform());
    let parsed_url: Url = APP_URL.parse().expect("valid APP_URL");
    let app_for_nav = app.clone();
    let app_for_new = app.clone();

    let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed_url))
        .title("Verxl")
        .inner_size(1280.0, 820.0)
        .min_inner_size(960.0, 620.0)
        .initialization_script(&init_script)
        .on_navigation(move |url| {
            let origin = format!(
                "{}://{}{}",
                url.scheme(),
                url.host_str().unwrap_or(""),
                url.port().map(|p| format!(":{p}")).unwrap_or_default()
            );
            if origin == ALLOWED_ORIGIN {
                return true;
            }
            let _ = app_for_nav.opener().open_url(url.as_str(), None::<&str>);
            false
        })
        .on_new_window(move |url, _features| {
            let origin = format!(
                "{}://{}{}",
                url.scheme(),
                url.host_str().unwrap_or(""),
                url.port().map(|p| format!(":{p}")).unwrap_or_default()
            );
            if origin == ALLOWED_ORIGIN {
                return tauri::webview::NewWindowResponse::Allow;
            }
            let _ = app_for_new.opener().open_url(url.as_str(), None::<&str>);
            tauri::webview::NewWindowResponse::Deny
        });

    if let Ok(win) = builder.build() {
        let app_c = app.clone();
        win.on_window_event(move |ev| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = ev {
                let st = app_c.state::<Arc<AppState>>();
                let keep_bg = tauri::async_runtime::block_on(async {
                    !*st.quitting.lock().await && st.settings.lock().await.background
                });
                if keep_bg {
                    api.prevent_close();
                    if let Some(w) = app_c.get_webview_window("main") {
                        let _ = w.hide();
                    }
                }
            }
        });
    }
}

// ------------------------------------------------------------------ IPC Commands
#[tauri::command]
async fn verxl_provider_request(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    req: ProviderReq,
) -> Result<ProviderResp, String> {
    guard_window(&window)?;
    let allow_local = state.settings.lock().await.local_models;
    provider_request(&state.http, req, allow_local).await
}

#[tauri::command]
async fn verxl_update_info(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<UpdateState, String> {
    guard_window(&window)?;
    Ok(state.updater.snapshot().await)
}

#[tauri::command]
async fn verxl_update_check(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<UpdateState, String> {
    guard_window(&window)?;
    Ok(state.run_update_check(true).await)
}

#[tauri::command]
async fn verxl_node_signin(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    token: String,
) -> Result<Value, String> {
    guard_window(&window)?;
    if !token.starts_with("vtok_") {
        return Ok(json!({ "ok": false }));
    }
    if token != load_token(&state.data_dir) {
        save_token(&state.data_dir, &token);
    }
    state.relay.clear_dead_if_different(&token).await;
    state.relay.ensure_started(Arc::clone(&*state), token).await;
    Ok(json!({ "ok": true }))
}

#[tauri::command]
async fn verxl_node_signout(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<bool, String> {
    guard_window(&window)?;
    let _ = std::fs::remove_file(state.data_dir.join("token"));
    clear_chat_sigs(&state.data_dir);
    Ok(true)
}

#[tauri::command]
async fn verxl_node_saved_token(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<String, String> {
    guard_window(&window)?;
    Ok(load_token(&state.data_dir))
}

#[tauri::command]
async fn verxl_chat_sig_save(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    key_id: String,
    sig: String,
) -> Result<bool, String> {
    guard_window(&window)?;
    if !key_id.is_empty() && sig.starts_with("0x") {
        save_chat_sig(&state.data_dir, &key_id, &sig);
    }
    Ok(true)
}

#[tauri::command]
async fn verxl_chat_sig_load(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    key_id: String,
) -> Result<String, String> {
    guard_window(&window)?;
    Ok(load_chat_sig(&state.data_dir, &key_id))
}

#[tauri::command]
async fn verxl_chat_sig_clear(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<bool, String> {
    guard_window(&window)?;
    clear_chat_sigs(&state.data_dir);
    Ok(true)
}

#[tauri::command]
async fn verxl_node_info(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<Value, String> {
    guard_window(&window)?;
    let s = state.settings.lock().await.clone();
    let did = device_id(&state.data_dir);
    Ok(json!({
        "deviceId": did.short,
        "name": device_name(&s),
        "node": s.node,
        "localModels": s.local_models,
        "connected": state.relay.is_connected().await,
        "busy": state.egress.busy().await,
        "recent": state.egress.recent(10).await,
    }))
}

#[tauri::command]
async fn verxl_provider_info(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<Value, String> {
    guard_window(&window)?;
    let (hw, st, local) = tokio::join!(
        hardware(),
        ollama_status(&state.http),
        local_models(&state.http)
    );
    *state.ollama_up.lock().await = st.running;
    if st.running {
        let _ = state.run_compliance(false).await;
    }
    let share = state.settings.lock().await.share.clone();
    Ok(json!({
        "hardware": hw,
        "ollama": st,
        "local": local,
        "share": share,
        "state": state.provider_state().await,
        "compliance": state.compliance.snapshot().await,
        "served": state.serve.recent(20).await,
        "platform": node_platform(),
    }))
}

#[tauri::command]
async fn verxl_provider_recheck(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<Value, String> {
    guard_window(&window)?;
    let snap = state.run_compliance(true).await;
    *state.last_provider_state.lock().await = String::new();
    state.provider_tick(true).await;
    Ok(snap)
}

#[tauri::command]
async fn verxl_provider_start(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<Value, String> {
    guard_window(&window)?;
    let opt = state.settings.lock().await.share.optimise;
    let r = start_ollama(&state.http, opt).await?;
    let st = Arc::clone(&*state);
    tauri::async_runtime::spawn(async move { st.provider_tick(false).await; });
    Ok(serde_json::to_value(r).unwrap_or(json!({})))
}

#[tauri::command]
async fn verxl_provider_install(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<Value, String> {
    guard_window(&window)?;
    let app = state.app.clone();
    let r = install_ollama(&state.http, move |p| {
        let mut obj = p.as_object().cloned().unwrap_or_default();
        obj.insert("ch".into(), json!("install"));
        let _ = app.emit("verxl:provider-progress", Value::Object(obj));
    })
    .await?;
    let st = Arc::clone(&*state);
    tauri::async_runtime::spawn(async move { st.provider_tick(false).await; });
    Ok(r)
}

#[tauri::command]
async fn verxl_provider_pull(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    tag: String,
) -> Result<Value, String> {
    guard_window(&window)?;
    let app = state.app.clone();
    Ok(state
        .pulls
        .pull(&state.http, tag, move |p| {
            let mut obj = p.as_object().cloned().unwrap_or_default();
            obj.insert("ch".into(), json!("pull"));
            let _ = app.emit("verxl:provider-progress", Value::Object(obj));
        })
        .await)
}

#[tauri::command]
async fn verxl_provider_cancel(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    tag: String,
) -> Result<bool, String> {
    guard_window(&window)?;
    state.pulls.cancel(&tag).await;
    Ok(true)
}

#[tauri::command]
async fn verxl_provider_remove(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    tag: String,
) -> Result<Value, String> {
    guard_window(&window)?;
    remove_model(&state.http, &tag).await;
    Ok(serde_json::to_value(local_models(&state.http).await).unwrap_or(json!([])))
}

#[tauri::command]
async fn verxl_provider_share(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    patch: Value,
) -> Result<Value, String> {
    guard_window(&window)?;
    let next = {
        let mut s = state.settings.lock().await;
        if let Some(b) = patch.get("enabled").and_then(|v| v.as_bool()) {
            s.share.enabled = b;
        }
        if let Some(b) = patch.get("idleOnly").and_then(|v| v.as_bool()) {
            s.share.idle_only = b;
        }
        if let Some(b) = patch.get("optimise").and_then(|v| v.as_bool()) {
            s.share.optimise = b;
        }
        if let Some(arr) = patch.get("models").and_then(|v| v.as_array()) {
            s.share.models = arr
                .iter()
                .filter_map(|m| {
                    let id = m.get("id")?.as_str()?;
                    let tag = m.get("tag")?.as_str()?;
                    let ctx = m.get("ctx").and_then(|v| v.as_u64()).unwrap_or(8192).clamp(2048, 262_144) as u32;
                    Some(SharedModel {
                        id: id.chars().take(64).collect(),
                        tag: tag.chars().take(200).collect(),
                        ctx,
                    })
                })
                .take(12)
                .collect();
        }
        save_settings(&state.data_dir, &s);
        s.share.clone()
    };
    *state.last_provider_state.lock().await = String::new();
    state.provider_tick(false).await;
    Ok(json!({
        "share": next,
        "state": state.provider_state().await,
        "compliance": state.compliance.snapshot().await,
    }))
}

#[tauri::command]
async fn verxl_agent_info(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<Value, String> {
    guard_window(&window)?;
    let did = device_id(&state.data_dir);
    let s = state.settings.lock().await.clone();
    let (running, active_cwd) = state.agent.status().await;
    let def_cwd = default_cwd().to_string_lossy().to_string();
    let cwd = active_cwd.unwrap_or_else(|| if s.cwd.is_empty() { def_cwd.clone() } else { s.cwd.clone() });
    Ok(json!({
        "deviceId": did.short,
        "defaultCwd": def_cwd,
        "cwd": cwd,
        "running": running,
        "settings": s,
    }))
}

#[tauri::command]
async fn verxl_agent_settings(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    patch: Value,
) -> Result<Settings, String> {
    guard_window(&window)?;
    let mut node_changed = false;
    let mut name_changed = false;
    let mut autostart_changed: Option<bool> = None;
    let out = {
        let mut s = state.settings.lock().await;
        if let Some(b) = patch.get("autostart").and_then(|v| v.as_bool()) {
            s.autostart = b;
            autostart_changed = Some(b);
        }
        if let Some(b) = patch.get("background").and_then(|v| v.as_bool()) {
            s.background = b;
        }
        if let Some(b) = patch.get("node").and_then(|v| v.as_bool()) {
            s.node = b;
            node_changed = true;
        }
        if let Some(b) = patch.get("localModels").and_then(|v| v.as_bool()) {
            s.local_models = b;
            node_changed = true;
        }
        if let Some(n) = patch.get("name").and_then(|v| v.as_str()) {
            let trimmed: String = n.trim().chars().take(60).collect();
            s.name = if trimmed.is_empty() { None } else { Some(trimmed) };
            name_changed = true;
        }
        if let Some(mem) = patch.get("memory") {
            if let Ok(parsed) = serde_json::from_value(mem.clone()) {
                s.memory = parsed;
            }
        }
        if let Some(mcp) = patch.get("mcpServers").and_then(|v| v.as_object()) {
            s.mcp_servers = mcp.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
        }
        if let Some(sched) = patch.get("schedules").and_then(|v| v.as_array()) {
            if let Ok(txt) = serde_json::to_string_pretty(sched) {
                let _ = std::fs::write(scheduler::schedules_file(&state.data_dir), txt);
            }
        }
        save_settings(&state.data_dir, &s);
        s.clone()
    };
    if let Some(auto) = autostart_changed {
        let mgr = state.app.autolaunch();
        if auto {
            let _ = mgr.enable();
        } else {
            let _ = mgr.disable();
        }
    }
    if node_changed {
        state
            .relay
            .send(json!({ "node_status": { "node": out.node, "allow_local": out.local_models } }))
            .await;
    }
    if name_changed {
        let tok = load_token(&state.data_dir);
        if !tok.is_empty() {
            state.relay.force_reconnect(Arc::clone(&*state), tok).await;
        }
    }
    state.update_tray();
    Ok(out)
}

#[tauri::command]
async fn verxl_agent_pick_folder(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<Option<String>, String> {
    guard_window(&window)?;
    let (_, active_cwd) = state.agent.status().await;
    let start_dir = active_cwd
        .map(PathBuf::from)
        .unwrap_or_else(default_cwd);
    let (tx, rx) = tokio::sync::oneshot::channel();
    state
        .app
        .dialog()
        .file()
        .set_title("Where Code works")
        .set_directory(start_dir)
        .pick_folder(move |folder| {
            let _ = tx.send(folder.and_then(|f| f.into_path().ok()).map(|p| p.to_string_lossy().to_string()));
        });
    Ok(rx.await.ok().flatten())
}

#[derive(Debug, Deserialize)]
struct StartAgentOpts {
    #[serde(default)]
    token: String,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    restart: bool,
}

#[tauri::command]
async fn verxl_agent_start(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    opts: StartAgentOpts,
) -> Result<Value, String> {
    guard_window(&window)?;
    if opts.token.is_empty() {
        return Err("Sign in first.".into());
    }
    if let Some(ref c) = opts.cwd {
        let p = PathBuf::from(c);
        if p.exists() && !p.is_dir() {
            return Err("That isn't a folder.".into());
        }
    }
    let tok = opts.token.clone();
    let (cwd, reused) = state
        .start_agent_internal(opts.cwd, opts.token, opts.model, opts.restart)
        .await?;
    state.relay.ensure_started(Arc::clone(&*state), tok).await;
    Ok(json!({ "cwd": cwd, "where": "local", "reused": reused }))
}

#[tauri::command]
async fn verxl_agent_send(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    line: String,
) -> Result<(), String> {
    guard_window(&window)?;
    let s = state.settings.lock().await.clone();
    state.agent.send(&state.http, &s, &line).await;
    Ok(())
}

#[tauri::command]
async fn verxl_agent_stop(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
) -> Result<bool, String> {
    guard_window(&window)?;
    state.agent.stop().await;
    Ok(true)
}

#[tauri::command]
async fn verxl_agent_sessions(
    window: WebviewWindow,
    state: State<'_, Arc<AppState>>,
    cwd: String,
) -> Result<Value, String> {
    guard_window(&window)?;
    let list = list_sessions(&state.data_dir.join("pi-agent"), &cwd);
    Ok(serde_json::to_value(list).unwrap_or(json!([])))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--hidden"]),
        ))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            verxl_provider_request,
            verxl_update_info,
            verxl_update_check,
            verxl_node_signin,
            verxl_node_signout,
            verxl_node_saved_token,
            verxl_chat_sig_save,
            verxl_chat_sig_load,
            verxl_chat_sig_clear,
            verxl_node_info,
            verxl_provider_info,
            verxl_provider_recheck,
            verxl_provider_start,
            verxl_provider_install,
            verxl_provider_pull,
            verxl_provider_cancel,
            verxl_provider_remove,
            verxl_provider_share,
            verxl_agent_info,
            verxl_agent_settings,
            verxl_agent_pick_folder,
            verxl_agent_start,
            verxl_agent_send,
            verxl_agent_stop,
            verxl_agent_sessions,
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let data_dir = handle
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from("."));
            let _ = std::fs::create_dir_all(&data_dir);
            let version = handle.package_info().version.to_string();
            let http = reqwest::Client::builder()
                .user_agent(format!("verxl-desktop/{version}"))
                .build()
                .expect("reqwest client");
            let settings = load_settings(&data_dir);

            let state = Arc::new(AppState {
                app: handle.clone(),
                data_dir: data_dir.clone(),
                version: version.clone(),
                http: http.clone(),
                settings: Mutex::new(settings.clone()),
                egress: Arc::new(EgressRunner::new()),
                pulls: Arc::new(PullManager::new()),
                serve: Arc::new(ServeRunner::new()),
                compliance: Arc::new(Compliance::new(http.clone(), data_dir.clone())),
                agent: Arc::new(AgentHost::new()),
                relay: Arc::new(RelayManager::new()),
                updater: Arc::new(Updater::new(http, version.clone())),
                ollama_up: Mutex::new(false),
                last_provider_state: Mutex::new(String::new()),
                quitting: Mutex::new(false),
            });
            app.manage(Arc::clone(&state));

            // System tray
            let open_item = MenuItemBuilder::with_id("open", "Open Verxl").build(app)?;
            let ver_item = MenuItemBuilder::with_id("version", format!("Version {version}"))
                .enabled(false)
                .build(app)?;
            let upd_item = MenuItemBuilder::with_id("update", "Check for updates").build(app)?;
            let quit_item = MenuItemBuilder::with_id("quit", "Quit").build(app)?;
            let menu = MenuBuilder::new(app)
                .items(&[&open_item, &ver_item, &upd_item, &quit_item])
                .build()?;

            let icon = app.default_window_icon().cloned();
            let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                .menu(&menu)
                .tooltip("Verxl")
                .on_menu_event(|app, ev| match ev.id().as_ref() {
                    "open" => show_or_create_window(app),
                    "update" => {
                        let st = Arc::clone(&*app.state::<Arc<AppState>>());
                        tauri::async_runtime::spawn(async move {
                            let _ = st.run_update_check(true).await;
                        });
                    }
                    "quit" => {
                        let st = Arc::clone(&*app.state::<Arc<AppState>>());
                        let app_q = app.clone();
                        tauri::async_runtime::spawn(async move {
                            *st.quitting.lock().await = true;
                            st.agent.stop().await;
                            app_q.exit(0);
                        });
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, ev| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = ev
                    {
                        show_or_create_window(tray.app_handle());
                    }
                });
            if let Some(ic) = icon {
                tray_builder = tray_builder.icon(ic);
            }
            let _ = tray_builder.build(app);

            // Autostart sync in release builds
            if !cfg!(debug_assertions) {
                let mgr = handle.autolaunch();
                if settings.autostart {
                    let _ = mgr.enable();
                } else {
                    let _ = mgr.disable();
                }
            }

            // Background relay + periodic ticks + auto-updater
            let hidden = std::env::args().any(|a| a == "--hidden");
            let token = load_token(&data_dir);
            if !token.is_empty() {
                let st_r = Arc::clone(&state);
                let tok = token.clone();
                tauri::async_runtime::spawn(async move {
                    st_r.relay.ensure_started(Arc::clone(&st_r), tok).await;
                });
            }
            if token.is_empty() || !hidden {
                show_or_create_window(&handle);
            }

            // Provider + compliance tick every 20s
            let st_tick = Arc::clone(&state);
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(20)).await;
                    st_tick.provider_tick(false).await;
                }
            });

            // Idle-only sharing fast check every 4s
            let st_idle = Arc::clone(&state);
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(4)).await;
                    let sh = st_idle.settings.lock().await.share.clone();
                    if sh.enabled && sh.idle_only {
                        st_idle.provider_tick(true).await;
                    }
                }
            });

            // Periodic self-update check (60s after start, then every 6h)
            let st_upd = Arc::clone(&state);
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(60)).await;
                loop {
                    let _ = st_upd.run_update_check(false).await;
                    tokio::time::sleep(Duration::from_secs(6 * 3600)).await;
                }
            });

            // Scheduled tasks (every 30s) + auto-unload idle pi after 15 min to keep passive RAM <10 MB
            let st_sched = Arc::clone(&state);
            tauri::async_runtime::spawn(async move {
                scheduler::ensure_schedules_file(&st_sched.data_dir);
                loop {
                    tokio::time::sleep(Duration::from_secs(30)).await;
                    st_sched.agent.stop_if_idle(15 * 60 * 1000).await;
                    let tok = load_token(&st_sched.data_dir);
                    if !tok.is_empty() {
                        scheduler::tick_schedules(&st_sched.http, &st_sched.data_dir, &tok).await;
                    }
                }
            });

            Ok(())
        });

    let app = builder
        .build(tauri::generate_context!())
        .expect("error building Verxl desktop");

    app.run(|handle, event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen {
            has_visible_windows,
            ..
        } = event
        {
            if !has_visible_windows {
                show_or_create_window(handle);
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (handle, event);
    });
}
