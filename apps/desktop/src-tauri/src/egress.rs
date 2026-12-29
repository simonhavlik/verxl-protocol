use futures_util::StreamExt;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, Mutex};
use tokio_util::sync::CancellationToken;
use url::Url;

pub const MAX_BODY: usize = 8 * 1024 * 1024;

pub static KNOWN_HOSTS: Lazy<HashSet<&'static str>> = Lazy::new(|| {
    [
        "chatgpt.com",
        "api.kilo.ai",
        "openrouter.ai",
        "api.deepseek.com",
        "api.openai.com",
        "api.groq.com",
        "api.mistral.ai",
        "api.together.xyz",
        "generativelanguage.googleapis.com",
        "api.literouter.com",
        "api.x.ai",
        "api.moonshot.ai",
        "token-plan-ams.xiaomimimo.com",
        "token-plan.ap-southeast-1.maas.aliyuncs.com",
    ]
    .into_iter()
    .collect()
});

fn is_local_host(h: &str) -> bool {
    matches!(h, "127.0.0.1" | "localhost" | "::1" | "[::1]")
}

fn is_local_llm_path(p: &str) -> bool {
    let p = p.trim_end_matches('/').to_lowercase();
    p.ends_with("/models")
        || p.ends_with("/chat/completions")
        || p.ends_with("/completions")
        || p.ends_with("/embeddings")
}

pub fn allowed(raw: &str, allow_local: bool) -> Result<Url, String> {
    let u = Url::parse(raw).map_err(|_| "bad address".to_string())?;
    if !u.username().is_empty() || u.password().is_some() {
        return Err("no credentials in URL".into());
    }
    let h = u.host_str().unwrap_or("").to_lowercase();
    if is_local_host(&h) {
        if u.scheme() != "http" && u.scheme() != "https" {
            return Err("only http or https".into());
        }
        if !allow_local {
            return Err("self-hosted models are off on this device".into());
        }
        if !is_local_llm_path(u.path()) {
            return Err("only OpenAI-compatible model endpoints on localhost".into());
        }
        return Ok(u);
    }
    if u.scheme() != "https" {
        return Err("only https".into());
    }
    if KNOWN_HOSTS.contains(h.as_str()) {
        return Ok(u);
    }
    if h.chars().all(|c| c.is_ascii_digit() || c == '.') || h.contains(':') || h.starts_with('[') {
        return Err("no IP addresses".into());
    }
    if !h.contains('.') {
        return Err("no local names".into());
    }
    for bad in [
        "localhost",
        "local",
        "lan",
        "home",
        "internal",
        "intranet",
        "corp",
        "home.arpa",
    ] {
        if h == bad || h.ends_with(&format!(".{bad}")) {
            return Err("no local names".into());
        }
    }
    Ok(u)
}

#[derive(Debug, Deserialize)]
pub struct ProviderReq {
    pub url: String,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub body: String,
}

#[derive(Debug, Serialize)]
pub struct ProviderResp {
    pub status: u16,
    pub text: String,
}

pub async fn provider_request(
    client: &reqwest::Client,
    req: ProviderReq,
    allow_local: bool,
) -> Result<ProviderResp, String> {
    let u = Url::parse(&req.url).map_err(|_| "bad url".to_string())?;
    let h = u.host_str().unwrap_or("").to_lowercase();
    let ok_preset = u.scheme() == "https" && KNOWN_HOSTS.contains(h.as_str());
    let ok_local = allow_local && allowed(&req.url, true).is_ok();
    if !ok_preset && !ok_local {
        return Err("destination not allowed".into());
    }
    if req.body.len() > MAX_BODY {
        return Err("request too large".into());
    }
    let mut builder = client
        .post(u.as_str())
        .timeout(Duration::from_secs(180))
        .body(req.body);
    for (k, v) in req.headers {
        builder = builder.header(&k, &v);
    }
    let res = builder.send().await.map_err(|e| e.to_string())?;
    let status = res.status().as_u16();
    let text = res.text().await.unwrap_or_default();
    let truncated = if text.len() > MAX_BODY {
        text[..text.floor_char_boundary(MAX_BODY)].to_string()
    } else {
        text
    };
    Ok(ProviderResp {
        status,
        text: truncated,
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct NodeUse {
    pub host: String,
    pub status: u16,
    pub at: u64,
}

pub struct EgressRunner {
    running: Mutex<HashMap<String, CancellationToken>>,
    pub log: Mutex<Vec<NodeUse>>,
}

impl EgressRunner {
    pub fn new() -> Self {
        Self {
            running: Mutex::new(HashMap::new()),
            log: Mutex::new(Vec::new()),
        }
    }

    pub async fn busy(&self) -> usize {
        self.running.lock().await.len()
    }

    pub async fn recent(&self, limit: usize) -> Vec<NodeUse> {
        self.log.lock().await.iter().take(limit).cloned().collect()
    }

    pub async fn abort(&self, id: &str) {
        if let Some(tok) = self.running.lock().await.get(id) {
            tok.cancel();
        }
    }

    pub fn spawn_egress(
        self: &Arc<Self>,
        client: reqwest::Client,
        msg: Value,
        allow_local: bool,
        tx: mpsc::UnboundedSender<Value>,
        on_tray_update: Arc<dyn Fn() + Send + Sync>,
    ) {
        let Some(id) = msg.get("id").and_then(|v| v.as_str()).map(String::from) else {
            return;
        };
        let url_str = msg
            .get("url")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let method = msg
            .get("method")
            .and_then(|v| v.as_str())
            .unwrap_or("POST")
            .to_string();
        let body = msg
            .get("body")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let headers_map: HashMap<String, String> = msg
            .get("headers")
            .and_then(|v| v.as_object())
            .map(|o| {
                o.iter()
                    .filter(|(k, _)| {
                        !matches!(
                            k.to_lowercase().as_str(),
                            "host" | "content-length" | "connection" | "cookie"
                        )
                    })
                    .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                    .collect()
            })
            .unwrap_or_default();

        let me = Arc::clone(self);
        tokio::spawn(async move {
            let send = |obj: Value| {
                let _ = tx.send(json!({ "egress": obj }));
            };
            let parsed = match allowed(&url_str, allow_local) {
                Ok(u) => u,
                Err(why) => {
                    send(json!({ "type": "egress_fail", "id": id, "error": format!("refused: {why}") }));
                    return;
                }
            };
            if body.len() > MAX_BODY {
                send(json!({ "type": "egress_fail", "id": id, "error": "request too large" }));
                return;
            }
            let cancel = CancellationToken::new();
            me.running.lock().await.insert(id.clone(), cancel.clone());

            let req_builder = if method.eq_ignore_ascii_case("GET") {
                client.get(parsed.as_str())
            } else {
                client.post(parsed.as_str()).body(body)
            };
            let mut req_builder = req_builder.timeout(Duration::from_secs(30 * 60));
            for (k, v) in headers_map {
                req_builder = req_builder.header(&k, &v);
            }

            let res = tokio::select! {
                _ = cancel.cancelled() => {
                    send(json!({ "type": "egress_fail", "id": id, "error": "stopped" }));
                    me.running.lock().await.remove(&id);
                    return;
                }
                r = req_builder.send() => r
            };

            match res {
                Err(e) => {
                    let msg_err = format!("network: {}", e);
                    send(json!({ "type": "egress_fail", "id": id, "error": msg_err.chars().take(80).collect::<String>() }));
                }
                Ok(resp) => {
                    let status = resp.status().as_u16();
                    let ct = resp
                        .headers()
                        .get(reqwest::header::CONTENT_TYPE)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    if let Some(host) = parsed.host_str() {
                        let mut l = me.log.lock().await;
                        l.insert(
                            0,
                            NodeUse {
                                host: host.to_string(),
                                status,
                                at: crate::config::now_ms(),
                            },
                        );
                        l.truncate(20);
                        drop(l);
                        on_tray_update();
                    }
                    if status >= 400 {
                        let txt = resp.text().await.unwrap_or_default();
                        let cut: String = txt.chars().take(64 * 1024).collect();
                        send(json!({ "type": "egress_head", "id": id, "status": status, "content_type": ct }));
                        if !cut.is_empty() {
                            send(json!({ "type": "egress_chunk", "id": id, "data": cut }));
                        }
                        send(json!({ "type": "egress_end", "id": id }));
                    } else {
                        send(json!({ "type": "egress_head", "id": id, "status": status, "content_type": ct }));
                        let mut stream = resp.bytes_stream();
                        let mut buf = String::new();
                        let mut last = Instant::now();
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
                                    buf.push_str(&String::from_utf8_lossy(&bytes));
                                    if buf.len() > 16384 || last.elapsed() > Duration::from_millis(40) {
                                        send(json!({ "type": "egress_chunk", "id": id, "data": std::mem::take(&mut buf) }));
                                        last = Instant::now();
                                    }
                                }
                                Some(Err(e)) => {
                                    let msg_err = format!("network: {}", e);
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
                    }
                }
            }
            me.running.lock().await.remove(&id);
        });
    }
}
