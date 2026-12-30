use crate::config::{MemoryConfig, Settings};
use serde_json::{json, Value};
use std::time::Duration;

fn budget_limits(cfg: &MemoryConfig) -> (usize, usize, usize) {
    // (max_chars, repr_chars, card_max)
    match cfg.context_budget.as_str() {
        "compact" => (900, 450, 6),
        "full" => (4500, 2400, 18),
        _ => (2400, 1200, 12),
    }
}

fn urls_or(cfg: &MemoryConfig, fallback: &str) -> Vec<String> {
    let mut out: Vec<String> = cfg
        .urls
        .iter()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if out.is_empty() && !fallback.is_empty() {
        out.push(fallback.to_string());
    }
    out
}

/// Fetch session-start context from the configured Hermes-compatible memory provider
/// (Honcho v3, Mem0, Supermemory, Hindsight, or Custom HTTP).
pub async fn fetch_memory_context(client: &reqwest::Client, cfg: &MemoryConfig) -> String {
    if !cfg.enabled || (!cfg.include_profile && !cfg.auto_recall) {
        return String::new();
    }
    match cfg.provider.as_str() {
        "honcho" => fetch_honcho_context(client, cfg).await,
        "mem0" => fetch_mem0_context(client, cfg).await,
        "supermemory" => fetch_supermemory_context(client, cfg).await,
        "hindsight" => fetch_hindsight_context(client, cfg).await,
        "custom" => fetch_custom_context(client, cfg).await,
        _ => String::new(),
    }
}

async fn fetch_honcho_context(client: &reqwest::Client, cfg: &MemoryConfig) -> String {
    let urls = urls_or(cfg, "https://api.honcho.dev");
    let ws = if cfg.workspace.is_empty() { "default" } else { &cfg.workspace };
    let peer = if cfg.peer.is_empty() { "user" } else { &cfg.peer };
    let (max_chars, repr_chars, card_max) = budget_limits(cfg);

    for base in urls {
        // Primary v3 peer context (peer_card + representation, matches Hermes & Antigravity hooks)
        let url = format!("{base}/v3/workspaces/{ws}/peers/{peer}/context?target={peer}");
        let mut req = client.get(&url).timeout(Duration::from_secs(3));
        if !cfg.api_key.is_empty() {
            req = req.header("Authorization", format!("Bearer {}", cfg.api_key));
        }
        if let Ok(r) = req.send().await {
            if r.status().is_success() {
                if let Ok(j) = r.json::<Value>().await {
                    let mut lines = Vec::new();
                    if let Some(card) = j.get("peer_card").and_then(|v| v.as_array()) {
                        let items: Vec<String> = card
                            .iter()
                            .filter_map(|v| v.as_str().map(|s| format!("- {}", s.trim())))
                            .take(card_max)
                            .collect();
                        if !items.is_empty() {
                            lines.push(format!("Peer card:\n{}", items.join("\n")));
                        }
                    }
                    if let Some(rep) = j.get("representation").and_then(|v| v.as_str()) {
                        let trimmed = rep.trim();
                        if !trimmed.is_empty() {
                            let clipped: String = trimmed.chars().take(repr_chars).collect();
                            lines.push(format!("Recent representation:\n{clipped}"));
                        }
                    }
                    if !lines.is_empty() {
                        let body: String = lines.join("\n\n").chars().take(max_chars).collect();
                        return format!("## Memory (Honcho · `{ws}` / `{peer}`)\n{body}\n");
                    }
                }
            }
        }
    }
    String::new()
}

async fn fetch_mem0_context(client: &reqwest::Client, cfg: &MemoryConfig) -> String {
    let Some(base) = urls_or(cfg, "https://api.mem0.ai").into_iter().next() else {
        return String::new();
    };
    let user_id = if cfg.peer.is_empty() { "user" } else { &cfg.peer };
    let (max_chars, _, card_max) = budget_limits(cfg);
    let url = format!("{base}/v1/memories/?user_id={user_id}&limit={card_max}");
    let mut req = client.get(&url).timeout(Duration::from_secs(4));
    if !cfg.api_key.is_empty() {
        let h = if cfg.api_key.starts_with("Token ") || cfg.api_key.starts_with("Bearer ") {
            cfg.api_key.clone()
        } else {
            format!("Token {}", cfg.api_key)
        };
        req = req.header("Authorization", h);
    }
    if let Ok(r) = req.send().await {
        if r.status().is_success() {
            if let Ok(j) = r.json::<Value>().await {
                let arr = j.as_array().or_else(|| j.get("results").and_then(|v| v.as_array()));
                if let Some(items) = arr {
                    let lines: Vec<String> = items
                        .iter()
                        .filter_map(|it| {
                            it.get("memory")
                                .or_else(|| it.get("text"))
                                .and_then(|v| v.as_str())
                                .map(|s| format!("- {}", s.trim()))
                        })
                        .take(card_max)
                        .collect();
                    if !lines.is_empty() {
                        let body: String = lines.join("\n").chars().take(max_chars).collect();
                        return format!("## Memory (Mem0 · `{user_id}`)\n{body}\n");
                    }
                }
            }
        }
    }
    String::new()
}

async fn fetch_supermemory_context(client: &reqwest::Client, cfg: &MemoryConfig) -> String {
    let Some(base) = urls_or(cfg, "https://api.supermemory.ai").into_iter().next() else {
        return String::new();
    };
    let tag = if !cfg.workspace.is_empty() {
        &cfg.workspace
    } else if !cfg.peer.is_empty() {
        &cfg.peer
    } else {
        "default"
    };
    let (max_chars, _, card_max) = budget_limits(cfg);
    let mut req = client
        .post(format!("{base}/v3/search"))
        .timeout(Duration::from_secs(4))
        .json(&json!({ "q": "user preferences projects setup", "containerTags": [tag], "limit": card_max }));
    if !cfg.api_key.is_empty() {
        req = req.header("Authorization", format!("Bearer {}", cfg.api_key));
    }
    if let Ok(r) = req.send().await {
        if r.status().is_success() {
            if let Ok(j) = r.json::<Value>().await {
                if let Some(items) = j.get("results").and_then(|v| v.as_array()) {
                    let lines: Vec<String> = items
                        .iter()
                        .filter_map(|it| {
                            it.get("content")
                                .or_else(|| it.get("summary"))
                                .and_then(|v| v.as_str())
                                .map(|s| format!("- {}", s.trim().chars().take(350).collect::<String>()))
                        })
                        .take(card_max)
                        .collect();
                    if !lines.is_empty() {
                        let body: String = lines.join("\n").chars().take(max_chars).collect();
                        return format!("## Memory (Supermemory · `{tag}`)\n{body}\n");
                    }
                }
            }
        }
    }
    String::new()
}

async fn fetch_hindsight_context(client: &reqwest::Client, cfg: &MemoryConfig) -> String {
    let Some(base) = urls_or(cfg, "").into_iter().next() else {
        return String::new();
    };
    let bank = if !cfg.workspace.is_empty() { &cfg.workspace } else { "default" };
    let (max_chars, _, card_max) = budget_limits(cfg);
    let mut req = client
        .post(format!("{base}/v1/default/banks/{bank}/memories/recall"))
        .timeout(Duration::from_secs(4))
        .json(&json!({
            "query": "user preferences projects context",
            "budget": if cfg.dialectic { "high" } else { "mid" },
            "max_tokens": max_chars / 4
        }));
    if !cfg.api_key.is_empty() {
        req = req.header("Authorization", format!("Bearer {}", cfg.api_key));
    }
    if let Ok(r) = req.send().await {
        if r.status().is_success() {
            if let Ok(j) = r.json::<Value>().await {
                let arr = j
                    .get("results")
                    .or_else(|| j.get("memories"))
                    .and_then(|v| v.as_array());
                if let Some(items) = arr {
                    let lines: Vec<String> = items
                        .iter()
                        .filter_map(|it| {
                            it.get("text")
                                .or_else(|| it.get("content"))
                                .and_then(|v| v.as_str())
                                .map(|s| format!("- {}", s.trim()))
                        })
                        .take(card_max)
                        .collect();
                    if !lines.is_empty() {
                        let body: String = lines.join("\n").chars().take(max_chars).collect();
                        return format!("## Memory (Hindsight · `{bank}`)\n{body}\n");
                    }
                }
            }
        }
    }
    String::new()
}

async fn fetch_custom_context(client: &reqwest::Client, cfg: &MemoryConfig) -> String {
    let Some(base) = cfg.urls.first() else {
        return String::new();
    };
    let (max_chars, _, _) = budget_limits(cfg);
    let mut req = client.get(base).timeout(Duration::from_secs(3));
    if !cfg.api_key.is_empty() {
        req = req.header("Authorization", format!("Bearer {}", cfg.api_key));
    }
    if let Ok(r) = req.send().await {
        if r.status().is_success() {
            if let Ok(txt) = r.text().await {
                if !txt.trim().is_empty() {
                    return format!(
                        "## Memory\n{}\n",
                        txt.trim().chars().take(max_chars).collect::<String>()
                    );
                }
            }
        }
    }
    String::new()
}

/// Fire-and-forget capture of a completed user or assistant turn to the configured memory provider.
pub fn log_turn_async(client: reqwest::Client, cfg: MemoryConfig, session_id: String, role: String, content: String) {
    if !cfg.enabled || !cfg.auto_capture || content.trim().is_empty() {
        return;
    }
    tokio::spawn(async move {
        match cfg.provider.as_str() {
            "honcho" => {
                let urls = urls_or(&cfg, "https://api.honcho.dev");
                let ws = if cfg.workspace.is_empty() { "default" } else { &cfg.workspace };
                let user_peer = if cfg.peer.is_empty() { "user" } else { &cfg.peer };
                let ai_peer = if cfg.ai_peer.is_empty() { "assistant" } else { &cfg.ai_peer };
                let peer_id = if role == "user" { user_peer } else { ai_peer };
                let clipped: String = content.chars().take(16000).collect();
                let payload = json!({
                    "messages": [{
                        "peer_id": peer_id,
                        "content": clipped,
                        "metadata": { "host": "verxl-code", "role": role }
                    }]
                });
                for base in urls {
                    let msg_url = format!("{base}/v3/workspaces/{ws}/sessions/{session_id}/messages");
                    let mut req = client.post(&msg_url).timeout(Duration::from_secs(4)).json(&payload);
                    if !cfg.api_key.is_empty() {
                        req = req.header("Authorization", format!("Bearer {}", cfg.api_key));
                    }
                    if let Ok(r) = req.send().await {
                        if r.status().is_success() {
                            return;
                        }
                        if r.status().as_u16() == 404 {
                            // Create session with observe_me/observe_others, then retry
                            let sess_url = format!("{base}/v3/workspaces/{ws}/sessions");
                            let mut sreq = client.post(&sess_url).timeout(Duration::from_secs(4)).json(&json!({
                                "id": session_id,
                                "metadata": { "host": "verxl-code" },
                                "peers": {
                                    user_peer: { "observe_me": true, "observe_others": false },
                                    ai_peer: { "observe_me": true, "observe_others": true }
                                }
                            }));
                            if !cfg.api_key.is_empty() {
                                sreq = sreq.header("Authorization", format!("Bearer {}", cfg.api_key));
                            }
                            let _ = sreq.send().await;
                            let mut retry = client.post(&msg_url).timeout(Duration::from_secs(4)).json(&payload);
                            if !cfg.api_key.is_empty() {
                                retry = retry.header("Authorization", format!("Bearer {}", cfg.api_key));
                            }
                            if let Ok(r2) = retry.send().await {
                                if r2.status().is_success() {
                                    return;
                                }
                            }
                        }
                    }
                }
            }
            "mem0" => {
                if let Some(base) = urls_or(&cfg, "https://api.mem0.ai").into_iter().next() {
                    let user_id = if cfg.peer.is_empty() { "user" } else { &cfg.peer };
                    let mut req = client
                        .post(format!("{base}/v1/memories/"))
                        .timeout(Duration::from_secs(6))
                        .json(&json!({
                            "messages": [{ "role": role, "content": content.chars().take(12000).collect::<String>() }],
                            "user_id": user_id,
                            "metadata": { "source": "verxl-code", "session_id": session_id }
                        }));
                    if !cfg.api_key.is_empty() {
                        let h = if cfg.api_key.starts_with("Token ") || cfg.api_key.starts_with("Bearer ") {
                            cfg.api_key.clone()
                        } else {
                            format!("Token {}", cfg.api_key)
                        };
                        req = req.header("Authorization", h);
                    }
                    let _ = req.send().await;
                }
            }
            "supermemory" => {
                if let Some(base) = urls_or(&cfg, "https://api.supermemory.ai").into_iter().next() {
                    let tag = if !cfg.workspace.is_empty() { &cfg.workspace } else { &cfg.peer };
                    let mut req = client
                        .post(format!("{base}/v3/documents"))
                        .timeout(Duration::from_secs(6))
                        .json(&json!({
                            "content": format!("{role}: {}", content.chars().take(12000).collect::<String>()),
                            "containerTag": tag,
                            "metadata": { "source": "verxl-code", "sessionId": session_id, "role": role }
                        }));
                    if !cfg.api_key.is_empty() {
                        req = req.header("Authorization", format!("Bearer {}", cfg.api_key));
                    }
                    let _ = req.send().await;
                }
            }
            "hindsight" => {
                if let Some(base) = urls_or(&cfg, "").into_iter().next() {
                    let bank = if !cfg.workspace.is_empty() { &cfg.workspace } else { "default" };
                    let mut req = client
                        .post(format!("{base}/v1/default/banks/{bank}/memories"))
                        .timeout(Duration::from_secs(6))
                        .json(&json!({
                            "items": [{
                                "content": content.chars().take(12000).collect::<String>(),
                                "context": format!("verxl-code:{session_id}"),
                                "metadata": { "role": role }
                            }]
                        }));
                    if !cfg.api_key.is_empty() {
                        req = req.header("Authorization", format!("Bearer {}", cfg.api_key));
                    }
                    let _ = req.send().await;
                }
            }
            "custom" => {
                let target = cfg.capture_url.trim();
                if !target.is_empty() {
                    let mut req = client
                        .post(target)
                        .timeout(Duration::from_secs(5))
                        .json(&json!({
                            "session_id": session_id,
                            "peer": cfg.peer,
                            "workspace": cfg.workspace,
                            "role": role,
                            "content": content.chars().take(12000).collect::<String>()
                        }));
                    if !cfg.api_key.is_empty() {
                        req = req.header("Authorization", format!("Bearer {}", cfg.api_key));
                    }
                    let _ = req.send().await;
                }
            }
            _ => {}
        }
    });
}

/// Build the AGENTS.md content injected into pi-agent/: includes memory context + 2-sentence scheduler guide.
pub fn build_agents_md(schedules_path: &std::path::Path, memory_ctx: &str, settings: &Settings) -> String {
    let mut parts = Vec::new();
    if !memory_ctx.trim().is_empty() {
        parts.push(memory_ctx.trim().to_string());
    }
    parts.push(format!(
        "## Scheduled tasks\nTo schedule a recurring task on this machine, edit `{}` (JSON array of `{{\"id\",\"name\",\"every_mins\",\"cwd\",\"prompt\",\"enabled\"}}`). The Verxl host checks it every 30s, runs due tasks headlessly via `pi -p`, and saves output to `schedule-logs/<id>.log`.",
        schedules_path.to_string_lossy()
    ));
    if !settings.mcp_servers.is_empty() {
        let names: Vec<&String> = settings.mcp_servers.keys().collect();
        parts.push(format!(
            "## MCP servers\nConfigured MCP servers in `mcp.json`: {}.",
            names.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")
        ));
    }
    parts.join("\n\n") + "\n"
}
