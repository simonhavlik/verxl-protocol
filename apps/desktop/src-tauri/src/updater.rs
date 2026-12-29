use crate::config::now_ms;
use crate::provider::run_cmd;
use futures_util::StreamExt;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;

const REPO: &str = "simonhavlik/verxl-protocol";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateState {
    pub current: String,
    pub latest: Option<String>,
    pub stage: String,
    pub error: String,
    pub checked_at: u64,
    pub progress: u8,
}

pub fn is_newer(a: &str, b: &str) -> bool {
    let parse = |v: &str| -> [u32; 3] {
        let mut out = [0u32; 3];
        for (i, seg) in v.trim_start_matches('v').split('.').take(3).enumerate() {
            out[i] = seg
                .chars()
                .take_while(|c| c.is_ascii_digit())
                .collect::<String>()
                .parse()
                .unwrap_or(0);
        }
        out
    };
    let x = parse(a);
    let y = parse(b);
    for i in 0..3 {
        if x[i] != y[i] {
            return x[i] > y[i];
        }
    }
    false
}

fn asset_name(version: &str) -> Option<String> {
    if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        Some(format!("Verxl-{version}-mac-arm64.dmg"))
    } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        Some(format!("Verxl-{version}-win-x64.exe"))
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64"))
        && std::env::var("APPIMAGE").is_ok()
    {
        Some(format!("Verxl-{version}-linux-x86_64.AppImage"))
    } else {
        None
    }
}

pub struct Updater {
    client: reqwest::Client,
    version: String,
    state: Mutex<UpdateState>,
    running: Mutex<bool>,
}

impl Updater {
    pub fn new(client: reqwest::Client, version: String) -> Self {
        Self {
            client,
            version: version.clone(),
            state: Mutex::new(UpdateState {
                current: version,
                latest: None,
                stage: "idle".into(),
                error: String::new(),
                checked_at: 0,
                progress: 0,
            }),
            running: Mutex::new(false),
        }
    }

    pub async fn snapshot(&self) -> UpdateState {
        self.state.lock().await.clone()
    }

    async fn emit(&self, patch: impl FnOnce(&mut UpdateState), on_state: &Arc<dyn Fn(UpdateState) + Send + Sync>) {
        let snap = {
            let mut st = self.state.lock().await;
            patch(&mut st);
            st.clone()
        };
        on_state(snap);
    }

    pub async fn check<F, Fut>(
        self: &Arc<Self>,
        force: bool,
        is_busy: F,
        on_state: Arc<dyn Fn(UpdateState) + Send + Sync>,
        on_relaunch: Arc<dyn Fn() + Send + Sync>,
    ) -> UpdateState
    where
        F: Fn() -> Fut + Send + Sync,
        Fut: std::future::Future<Output = bool> + Send,
    {
        {
            let mut r = self.running.lock().await;
            if *r || (!force && cfg!(debug_assertions)) {
                return self.snapshot().await;
            }
            *r = true;
        }

        let res: Result<(), String> = async {
            self.emit(
                |s| {
                    s.stage = "checking".into();
                    s.error.clear();
                    s.progress = 0;
                },
                &on_state,
            )
            .await;

            let resp = self
                .client
                .get(format!("https://api.github.com/repos/{REPO}/releases/latest"))
                .header("Accept", "application/vnd.github+json")
                .header("User-Agent", "verxl-desktop")
                .timeout(Duration::from_secs(20))
                .send()
                .await
                .map_err(|e| format!("release check failed: {e}"))?;
            if !resp.status().is_success() {
                return Err(format!("release check failed ({})", resp.status().as_u16()));
            }
            let rel: Value = resp.json().await.map_err(|e| e.to_string())?;
            let latest = rel
                .get("tag_name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim_start_matches('v')
                .to_string();
            self.emit(
                |s| {
                    s.latest = Some(latest.clone());
                    s.checked_at = now_ms();
                },
                &on_state,
            )
            .await;

            if latest.is_empty() || !is_newer(&latest, &self.version) {
                self.emit(|s| s.stage = "current".into(), &on_state).await;
                return Ok(());
            }

            let Some(name) = asset_name(&latest) else {
                self.emit(|s| s.stage = "manual".into(), &on_state).await;
                return Ok(());
            };
            let assets = rel.get("assets").and_then(|v| v.as_array()).cloned().unwrap_or_default();
            let asset_url = assets
                .iter()
                .find(|a| a.get("name").and_then(|v| v.as_str()) == Some(name.as_str()))
                .and_then(|a| a.get("browser_download_url").and_then(|v| v.as_str()))
                .map(String::from);
            let sums_url = assets
                .iter()
                .find(|a| a.get("name").and_then(|v| v.as_str()) == Some("SHA256SUMS"))
                .and_then(|a| a.get("browser_download_url").and_then(|v| v.as_str()))
                .map(String::from);
            let (Some(asset_url), Some(sums_url)) = (asset_url, sums_url) else {
                self.emit(|s| s.stage = "manual".into(), &on_state).await;
                return Ok(());
            };

            let sums_txt = self
                .client
                .get(&sums_url)
                .header("User-Agent", "verxl-desktop")
                .send()
                .await
                .map_err(|e| e.to_string())?
                .text()
                .await
                .map_err(|e| e.to_string())?;
            let want_hash = sums_txt
                .lines()
                .filter_map(|l| {
                    let mut p = l.split_whitespace();
                    let h = p.next()?;
                    let n = p.next()?;
                    if n == name { Some(h.to_lowercase()) } else { None }
                })
                .next()
                .ok_or_else(|| "no checksum published for this build".to_string())?;

            let file = std::env::temp_dir().join(&name);
            self.emit(|s| s.stage = "downloading".into(), &on_state).await;
            let dl = self
                .client
                .get(&asset_url)
                .header("User-Agent", "verxl-desktop")
                .timeout(Duration::from_secs(600))
                .send()
                .await
                .map_err(|e| e.to_string())?;
            if !dl.status().is_success() {
                return Err(format!("download failed ({})", dl.status().as_u16()));
            }
            let total = dl.content_length().unwrap_or(0);
            let mut f = tokio::fs::File::create(&file).await.map_err(|e| e.to_string())?;
            let mut hasher = Sha256::new();
            let mut stream = dl.bytes_stream();
            let mut done: u64 = 0;
            while let Some(chunk) = stream.next().await {
                let bytes = chunk.map_err(|e| e.to_string())?;
                hasher.update(&bytes);
                f.write_all(&bytes).await.map_err(|e| e.to_string())?;
                done += bytes.len() as u64;
                if total > 0 {
                    let pct = ((done * 100) / total).min(100) as u8;
                    self.emit(|s| s.progress = pct, &on_state).await;
                }
            }
            f.flush().await.map_err(|e| e.to_string())?;
            drop(f);

            let got_hash = hex::encode(hasher.finalize());
            if got_hash != want_hash {
                let _ = std::fs::remove_file(&file);
                return Err("checksum mismatch, update skipped".into());
            }

            self.emit(|s| s.stage = "ready".into(), &on_state).await;
            let mut waited = 0u64;
            while is_busy().await && waited < 24 * 3600 {
                tokio::time::sleep(Duration::from_secs(30)).await;
                waited += 30;
            }
            self.emit(|s| s.stage = "installing".into(), &on_state).await;
            install_file(&file, &on_relaunch).await?;
            Ok(())
        }
        .await;

        if let Err(e) = res {
            self.emit(
                |s| {
                    s.stage = "error".into();
                    s.error = e;
                },
                &on_state,
            )
            .await;
        }
        *self.running.lock().await = false;
        self.snapshot().await
    }
}

async fn install_file(file: &PathBuf, on_relaunch: &Arc<dyn Fn() + Send + Sync>) -> Result<(), String> {
    if cfg!(target_os = "macos") {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let bundle = exe
            .parent()
            .and_then(|p| p.parent())
            .and_then(|p| p.parent())
            .ok_or_else(|| "not running from an app bundle".to_string())?;
        if bundle.extension().and_then(|e| e.to_str()) != Some("app") {
            return Err("not running from an app bundle".into());
        }
        let mount = std::env::temp_dir().join(format!("verxl-mnt-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&mount).map_err(|e| e.to_string())?;
        let mount_s = mount.to_string_lossy().to_string();
        let file_s = file.to_string_lossy().to_string();
        let (ok, _, err) = run_cmd(
            "hdiutil",
            &["attach", "-nobrowse", "-readonly", "-mountpoint", &mount_s, &file_s],
            120_000,
        )
        .await;
        if !ok {
            return Err(format!("mount failed: {err}"));
        }
        let staged = PathBuf::from(format!("{}.new", bundle.to_string_lossy()));
        let old = PathBuf::from(format!("{}.old", bundle.to_string_lossy()));
        let _ = std::fs::remove_dir_all(&staged);
        let _ = std::fs::remove_dir_all(&old);
        let src = mount.join("Verxl.app");
        let (ok2, _, err2) = run_cmd(
            "ditto",
            &[&src.to_string_lossy(), &staged.to_string_lossy()],
            300_000,
        )
        .await;
        let _ = run_cmd("hdiutil", &["detach", &mount_s, "-quiet"], 30_000).await;
        if !ok2 {
            return Err(format!("copy failed: {err2}"));
        }
        std::fs::rename(bundle, &old).map_err(|e| e.to_string())?;
        std::fs::rename(&staged, bundle).map_err(|e| e.to_string())?;
        let _ = std::fs::remove_dir_all(&old);
        on_relaunch();
        return Ok(());
    }

    if cfg!(target_os = "windows") {
        let _ = std::process::Command::new(file)
            .args(["/S"])
            .spawn();
        tokio::time::sleep(Duration::from_millis(1200)).await;
        std::process::exit(0);
    }

    if let Ok(target) = std::env::var("APPIMAGE") {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o755));
        }
        let tmp = format!("{target}.new");
        std::fs::copy(file, &tmp).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755));
        }
        std::fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
        let _ = std::process::Command::new(&target).spawn();
        tokio::time::sleep(Duration::from_millis(500)).await;
        std::process::exit(0);
    }
    Ok(())
}
