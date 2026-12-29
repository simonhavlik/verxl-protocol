use crate::config::{MemoryConfig, Settings};
use serde_json::{json, Value};
use std::time::Duration;

/// Fetch context from the configured Hermes-compatible memory provider (Honcho or custom HTTP).
/// Never blocks startup for long (3s per URL fallback); returns empty string if disabled or unreachable.
pub async fn fetch_memory_context(client: &reqwest::Client, cfg: &MemoryConfig) -> String {
    if !cfg.enabled {
        return String::new();
    }
    match cfg.provider.as_str() {
        "honcho" => fetch_honcho_context(client, cfg).await,
        "custom" => fetch_custom_context(client, cfg).await,
        _ => String::new(),
    }
}

async fn fetch_honcho_context(client: &reqwest::Client, cfg: &MemoryConfig) -> String {
    let urls = if cfg.urls.is_empty() {
        vec![
            "http://diglett.home.arpa:8000".to_string(),
            "http://100.64.0.8:8000".to_string(),
        ]
    } else {
        cfg.urls.clone()
    };
    let ws = if cfg.workspace.is_empty() { "hermes" } else { &cfg.workspace };
    let peer = if cfg.peer.is_empty() { "simon" } else { &cfg.peer };

    for base in urls {
        let base = base.trim_end_matches('/');
        let url = format!("{base}/v3/workspaces/{ws}/conclusions/list");
        let mut req = client
            .post(&url)
            .timeout(Duration::from_secs(3))
            .json(&json!({
                "filters": { "observer_id": peer },
                "size": 25
            }));
        if !cfg.api_key.is_empty() {
            req = req.header("Authorization", format!("Bearer {}", cfg.api_key));
        }
        if let Ok(r) = req.send().await {
            if r.status().is_success() {
                if let Ok(j) = r.json::<Value>().await {
                    let items = j
                        .get("items")
                        .or_else(|| j.get("conclusions"))
                        .and_then(|v| v.as_array())
                        .cloned()
                        .unwrap_or_default();
                    let lines: Vec<String> = items
                        .iter()
                        .filter_map(|c| {
                            c.get("content")
                                .or_else(|| c.get("text"))
                                .and_then(|v| v.as_str())
                                .map(|s| format!("- {}", s.trim()))
                        })
                        .take(25)
                        .collect();
                    if !lines.is_empty() {
                        return format!(
                            "## Memory (Honcho · workspace `{ws}`, peer `{peer}`)\n{}\n",
                            lines.join("\n")
                        );
                    }
                }
            }
        }
        // Fallback: peer representation endpoint
        let rep_url = format!("{base}/v3/workspaces/{ws}/peers/{peer}/representation");
        let mut r2 = client.post(&rep_url).timeout(Duration::from_secs(3)).json(&json!({}));
        if !cfg.api_key.is_empty() {
            r2 = r2.header("Authorization", format!("Bearer {}", cfg.api_key));
        }
        if let Ok(resp) = r2.send().await {
            if resp.status().is_success() {
                if let Ok(j) = resp.json::<Value>().await {
                    if let Some(rep) = j.get("representation").and_then(|v| v.as_str()) {
                        if !rep.trim().is_empty() {
                            return format!(
                                "## Memory (Honcho · workspace `{ws}`, peer `{peer}`)\n{}\n",
                                rep.trim().chars().take(4000).collect::<String>()
                            );
                        }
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
                        txt.trim().chars().take(4000).collect::<String>()
                    );
                }
            }
        }
    }
    String::new()
}

/// Fire-and-forget write of a completed turn to Honcho (skipped for scheduled/cron runs).
pub fn log_turn_async(client: reqwest::Client, cfg: MemoryConfig, session_id: String, role: String, content: String) {
    if !cfg.enabled || cfg.provider != "honcho" || content.trim().is_empty() {
        return;
    }
    tokio::spawn(async move {
        let urls = if cfg.urls.is_empty() {
            vec![
                "http://diglett.home.arpa:8000".to_string(),
                "http://100.64.0.8:8000".to_string(),
            ]
        } else {
            cfg.urls
        };
        let ws = if cfg.workspace.is_empty() { "hermes" } else { &cfg.workspace };
        let peer_id = if role == "user" {
            if cfg.peer.is_empty() { "simon" } else { &cfg.peer }
        } else {
            if cfg.ai_peer.is_empty() { "opencode" } else { &cfg.ai_peer }
        };
        for base in urls {
            let url = format!(
                "{}/v3/workspaces/{ws}/sessions/{session_id}/messages",
                base.trim_end_matches('/')
            );
            let mut req = client
                .post(&url)
                .timeout(Duration::from_secs(4))
                .json(&json!({
                    "messages": [{ "peer_id": peer_id, "content": content }]
                }));
            if !cfg.api_key.is_empty() {
                req = req.header("Authorization", format!("Bearer {}", cfg.api_key));
            }
            if let Ok(r) = req.send().await {
                if r.status().is_success() {
                    return;
                }
            }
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
