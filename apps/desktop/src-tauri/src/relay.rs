use crate::config::{device_id, device_name, node_platform, Settings, VERXL_API};
use crate::agent::list_sessions;
use crate::AppState;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, Mutex};
use tokio_tungstenite::tungstenite::Message;

const MAX_DELAY_SECS: u64 = 600;

pub struct RelayManager {
    tx: Mutex<Option<mpsc::UnboundedSender<Value>>>,
    active_token: Mutex<String>,
    dead_token: Mutex<String>,
    relay_url: Mutex<Option<String>>,
    connected: Mutex<bool>,
    gen: Mutex<u64>,
}

impl RelayManager {
    pub fn new() -> Self {
        Self {
            tx: Mutex::new(None),
            active_token: Mutex::new(String::new()),
            dead_token: Mutex::new(String::new()),
            relay_url: Mutex::new(None),
            connected: Mutex::new(false),
            gen: Mutex::new(0),
        }
    }

    pub async fn is_connected(&self) -> bool {
        *self.connected.lock().await
    }

    pub async fn send(&self, val: Value) {
        if let Some(tx) = &*self.tx.lock().await {
            let _ = tx.send(val);
        }
    }

    pub async fn clear_dead_if_different(&self, token: &str) {
        let mut d = self.dead_token.lock().await;
        if !d.is_empty() && *d != token {
            d.clear();
        }
    }

    pub async fn force_reconnect(&self, state: Arc<AppState>, token: String) {
        *self.active_token.lock().await = String::new();
        self.ensure_started(state, token).await;
    }

    pub async fn ensure_started(&self, state: Arc<AppState>, token: String) {
        if token.is_empty() {
            return;
        }
        if *self.dead_token.lock().await == token {
            return;
        }
        {
            let cur = self.active_token.lock().await;
            if *cur == token && (*self.connected.lock().await || self.tx.lock().await.is_some()) {
                return;
            }
        }
        let my_gen = {
            let mut g = self.gen.lock().await;
            *g += 1;
            *g
        };
        *self.active_token.lock().await = token.clone();
        *self.tx.lock().await = None;
        *self.connected.lock().await = false;

        tokio::spawn(async move {
            let mut delay = 10u64;
            loop {
                if *state.relay.gen.lock().await != my_gen {
                    return;
                }
                if *state.relay.dead_token.lock().await == token {
                    return;
                }

                let url = {
                    let cached = state.relay.relay_url.lock().await.clone();
                    if let Some(u) = cached {
                        Some(u)
                    } else {
                        match state
                            .http
                            .get(format!("{VERXL_API}/api/agent/relay"))
                            .header("Authorization", format!("Bearer {token}"))
                            .timeout(Duration::from_secs(15))
                            .send()
                            .await
                        {
                            Ok(r) if r.status().as_u16() == 401 => {
                                *state.relay.dead_token.lock().await = token.clone();
                                return;
                            }
                            Ok(r) if r.status().is_success() => {
                                let u = r
                                    .json::<Value>()
                                    .await
                                    .ok()
                                    .and_then(|j| j.get("url").and_then(|v| v.as_str()).map(String::from));
                                if let Some(ref s) = u {
                                    *state.relay.relay_url.lock().await = Some(s.clone());
                                }
                                u
                            }
                            _ => None,
                        }
                    }
                };

                let Some(ws_url) = url else {
                    tokio::time::sleep(Duration::from_secs(delay)).await;
                    delay = (delay * 2).min(MAX_DELAY_SECS);
                    continue;
                };

                match tokio_tungstenite::connect_async(&ws_url).await {
                    Err(_) => {
                        tokio::time::sleep(Duration::from_secs(delay)).await;
                        delay = (delay * 2).min(MAX_DELAY_SECS);
                        continue;
                    }
                    Ok((ws_stream, _)) => {
                        let opened_at = Instant::now();
                        let (mut write, mut read) = ws_stream.split();
                        let (tx, mut rx) = mpsc::unbounded_channel::<Value>();
                        *state.relay.tx.lock().await = Some(tx.clone());
                        *state.relay.connected.lock().await = true;
                        state.update_tray();

                        let settings: Settings = state.settings.lock().await.clone();
                        let did = device_id(&state.data_dir);
                        let pstate = state.provider_state().await;
                        let mut hello = json!({
                            "type": "hello",
                            "role": "host",
                            "token": token,
                            "device": did.raw,
                            "name": device_name(&settings),
                            "platform": node_platform(),
                            "version": state.version,
                            "node": settings.node,
                            "allow_local": settings.local_models,
                        });
                        if let (Some(ho), Some(po)) = (hello.as_object_mut(), pstate.as_object()) {
                            for (k, v) in po {
                                ho.insert(k.clone(), v.clone());
                            }
                        }
                        let _ = tx.send(hello);

                        let writer = tokio::spawn(async move {
                            while let Some(v) = rx.recv().await {
                                if write.send(Message::Text(v.to_string().into())).await.is_err() {
                                    break;
                                }
                            }
                        });

                        let mut close_code: Option<u16> = None;
                        while let Some(frame) = read.next().await {
                            if *state.relay.gen.lock().await != my_gen {
                                break;
                            }
                            match frame {
                                Ok(Message::Text(txt)) => {
                                    let Ok(m) = serde_json::from_str::<Value>(&txt) else {
                                        continue;
                                    };
                                    if m.get("type").and_then(|v| v.as_str()) == Some("relay_error") {
                                        *state.relay.dead_token.lock().await = token.clone();
                                        break;
                                    }
                                    if let Some(serve) = m.get("serve") {
                                        let model = serve.get("model").and_then(|v| v.as_str()).unwrap_or("");
                                        let id = serve.get("id").and_then(|v| v.as_str()).unwrap_or("");
                                        let pst = state.provider_state().await;
                                        let avail = pst.get("available").and_then(|v| v.as_bool()).unwrap_or(false);
                                        if avail && state.compliance.passes(model).await {
                                            let sh = state.shared_models().await;
                                            state.serve.spawn_serve(state.http.clone(), serve.clone(), sh, tx.clone());
                                        } else {
                                            let _ = tx.send(json!({ "egress": { "type": "egress_fail", "id": id, "error": "not sharing right now" } }));
                                        }
                                        continue;
                                    }
                                    if let Some(eg) = m.get("egress") {
                                        let et = eg.get("type").and_then(|v| v.as_str()).unwrap_or("");
                                        let id = eg.get("id").and_then(|v| v.as_str()).unwrap_or("");
                                        if et == "egress_abort" {
                                            state.serve.abort(id).await;
                                            state.egress.abort(id).await;
                                            continue;
                                        }
                                        let s = state.settings.lock().await.clone();
                                        if s.node {
                                            let st_tray = Arc::clone(&state);
                                            state.egress.spawn_egress(
                                                state.http.clone(),
                                                eg.clone(),
                                                s.local_models,
                                                tx.clone(),
                                                Arc::new(move || st_tray.update_tray()),
                                            );
                                        } else {
                                            let _ = tx.send(json!({ "egress": { "type": "egress_fail", "id": id, "error": "this device is switched off for routes" } }));
                                        }
                                        continue;
                                    }
                                    if let Some(msg) = m.get("msg") {
                                        let from = m.get("from").cloned().unwrap_or(Value::Null);
                                        let mtype = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
                                        if mtype == "remote_hello" {
                                            match state.start_agent_internal(None, token.clone(), None, false).await {
                                                Ok((cwd, _)) => {
                                                    let _ = tx.send(json!({ "to": from, "msg": { "type": "host_ready", "cwd": cwd } }));
                                                }
                                                Err(e) => {
                                                    let _ = tx.send(json!({ "to": from, "msg": { "type": "host_error", "error": e } }));
                                                }
                                            }
                                            continue;
                                        }
                                        if mtype == "remote_stats" {
                                            let (busy, cur_cwd) = state.agent.status().await;
                                            let path = cur_cwd.unwrap_or_else(|| state.data_dir.to_string_lossy().to_string());
                                            let st = crate::hw::stats(&path, busy).await;
                                            let _ = tx.send(json!({ "to": from, "msg": st }));
                                            continue;
                                        }
                                        if mtype == "remote_sessions" {
                                            let (_, cur_cwd) = state.agent.status().await;
                                            let cwd_s = cur_cwd.unwrap_or_default();
                                            let sessions = if cwd_s.is_empty() {
                                                Vec::new()
                                            } else {
                                                list_sessions(&state.data_dir.join("pi-agent"), &cwd_s)
                                            };
                                            let _ = tx.send(json!({ "to": from, "msg": { "type": "host_sessions", "cwd": cwd_s, "sessions": sessions } }));
                                            continue;
                                        }
                                        let s_snap = state.settings.lock().await.clone();
                                        state.agent.send(&state.http, &s_snap, &msg.to_string()).await;
                                    }
                                }
                                Ok(Message::Close(cf)) => {
                                    close_code = cf.map(|f| f.code.into());
                                    break;
                                }
                                Err(_) => break,
                                _ => {}
                            }
                        }

                        writer.abort();
                        if *state.relay.gen.lock().await == my_gen {
                            *state.relay.tx.lock().await = None;
                            *state.relay.connected.lock().await = false;
                            state.update_tray();
                        }
                        if close_code == Some(4001) {
                            return;
                        }
                        if *state.relay.dead_token.lock().await == token {
                            return;
                        }
                        if opened_at.elapsed() > Duration::from_secs(60) {
                            delay = 10;
                        }
                        tokio::time::sleep(Duration::from_secs(delay)).await;
                        delay = (delay * 2).min(MAX_DELAY_SECS);
                    }
                }
            }
        });
    }
}
