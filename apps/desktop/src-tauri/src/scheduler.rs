use crate::agent::ensure_pi_binary;
use crate::config::now_ms;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use tokio::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScheduledJob {
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub every_mins: u64,
    #[serde(default)]
    pub cwd: String,
    pub prompt: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub last_run_ms: u64,
}

fn default_true() -> bool {
    true
}

pub fn schedules_file(data_dir: &Path) -> PathBuf {
    data_dir.join("schedules.json")
}

pub fn ensure_schedules_file(data_dir: &Path) {
    let p = schedules_file(data_dir);
    if !p.exists() {
        let _ = fs::create_dir_all(data_dir);
        let _ = fs::write(&p, "[]\n");
    }
}

pub async fn tick_schedules(client: &reqwest::Client, data_dir: &Path, token: &str) {
    if token.is_empty() {
        return;
    }
    let path = schedules_file(data_dir);
    let Ok(raw) = fs::read_to_string(&path) else {
        return;
    };
    let Ok(mut jobs) = serde_json::from_str::<Vec<ScheduledJob>>(&raw) else {
        return;
    };
    let now = now_ms();
    let mut due_indices = Vec::new();
    for (i, j) in jobs.iter().enumerate() {
        if !j.enabled || j.every_mins == 0 || j.prompt.trim().is_empty() {
            continue;
        }
        let interval_ms = j.every_mins.saturating_mul(60_000);
        if now.saturating_sub(j.last_run_ms) >= interval_ms {
            due_indices.push(i);
        }
    }
    if due_indices.is_empty() {
        return;
    }

    for i in &due_indices {
        jobs[*i].last_run_ms = now;
    }
    if let Ok(updated) = serde_json::to_string_pretty(&jobs) {
        let _ = fs::write(&path, updated);
    }

    let Ok(pi_bin) = ensure_pi_binary(client, data_dir).await else {
        return;
    };
    let agent_dir = data_dir.join("pi-agent");
    let log_dir = data_dir.join("schedule-logs");
    let _ = fs::create_dir_all(&log_dir);

    for i in due_indices {
        let job = jobs[i].clone();
        let pi_c = pi_bin.clone();
        let agent_dir_c = agent_dir.clone();
        let log_dir_c = log_dir.clone();
        let tok_c = token.to_string();
        tokio::spawn(async move {
            let cwd = if job.cwd.trim().is_empty() {
                crate::config::default_cwd()
            } else {
                PathBuf::from(&job.cwd)
            };
            let _ = fs::create_dir_all(&cwd);
            let mut cmd = Command::new(&pi_c);
            cmd.arg("-p").arg(&job.prompt);
            if let Some(ref m) = job.model {
                if !m.is_empty() {
                    cmd.arg("--model").arg(m);
                }
            }
            cmd.current_dir(&cwd)
                .env("VERXL_TOKEN", &tok_c)
                .env("PI_CODING_AGENT_DIR", &agent_dir_c)
                .env("PI_SKIP_VERSION_CHECK", "1")
                .env("PI_TELEMETRY", "0");
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x08000000);
            }
            let out = tokio::time::timeout(std::time::Duration::from_secs(600), cmd.output()).await;
            let safe_id: String = job
                .id
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
                .collect();
            let log_path = log_dir_c.join(format!("{safe_id}.log"));
            let entry = match out {
                Ok(Ok(o)) => format!(
                    "=== {} (exit {:?}) ===\n{}\n{}\n",
                    now_ms(),
                    o.status.code(),
                    String::from_utf8_lossy(&o.stdout),
                    String::from_utf8_lossy(&o.stderr)
                ),
                Ok(Err(e)) => format!("=== {} (spawn error) ===\n{e}\n", now_ms()),
                Err(_) => format!("=== {} (timeout 600s) ===\n", now_ms()),
            };
            let _ = fs::write(log_path, entry);
        });
    }
}
