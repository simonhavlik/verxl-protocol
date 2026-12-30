// Free memory and disk on this machine, read only when another device asks (Code's "fluid continue" picks the
// machine with the most room). No background polling, no extra crates.
use serde_json::{json, Value};
use std::process::Stdio;
use std::time::Duration;

#[allow(dead_code)]
async fn out(cmd: &str, args: &[&str]) -> String {
    let mut c = tokio::process::Command::new(cmd);
    c.args(args).stdin(Stdio::null()).stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        c.creation_flags(0x08000000);
    }
    match tokio::time::timeout(Duration::from_secs(5), c.output()).await {
        Ok(Ok(o)) => String::from_utf8_lossy(&o.stdout).to_string(),
        _ => String::new(),
    }
}

/// (total MB, available MB)
#[allow(unreachable_code)]
async fn ram_mb() -> (u64, u64) {
    #[cfg(target_os = "linux")]
    {
        let txt = std::fs::read_to_string("/proc/meminfo").unwrap_or_default();
        let get = |k: &str| {
            txt.lines()
                .find(|l| l.starts_with(k))
                .and_then(|l| l.split_whitespace().nth(1))
                .and_then(|v| v.parse::<u64>().ok())
                .unwrap_or(0)
                / 1024
        };
        return (get("MemTotal:"), get("MemAvailable:"));
    }
    #[cfg(target_os = "macos")]
    {
        let total = out("sysctl", &["-n", "hw.memsize"]).await.trim().parse::<u64>().unwrap_or(0) / 1_048_576;
        let vm = out("vm_stat", &[]).await;
        let page = vm
            .lines()
            .next()
            .and_then(|l| l.split("page size of ").nth(1))
            .and_then(|s| s.split_whitespace().next())
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(16384);
        let pages = |k: &str| {
            vm.lines()
                .find(|l| l.starts_with(k))
                .and_then(|l| l.split(':').nth(1))
                .map(|s| s.trim().trim_end_matches('.').parse::<u64>().unwrap_or(0))
                .unwrap_or(0)
        };
        let avail = (pages("Pages free") + pages("Pages inactive") + pages("Pages speculative") + pages("Pages purgeable")) * page / 1_048_576;
        return (total, avail);
    }
    #[cfg(target_os = "windows")]
    {
        let s = out(
            "powershell",
            &["-NoProfile", "-Command", "$o=Get-CimInstance Win32_OperatingSystem; \"$($o.TotalVisibleMemorySize) $($o.FreePhysicalMemory)\""],
        )
        .await;
        let mut it = s.split_whitespace().map(|v| v.parse::<u64>().unwrap_or(0) / 1024);
        return (it.next().unwrap_or(0), it.next().unwrap_or(0));
    }
    (0, 0)
}

/// free GB on the disk holding `path`
async fn disk_free_gb(path: &str) -> f64 {
    #[cfg(not(target_os = "windows"))]
    {
        let s = out("df", &["-Pk", path]).await;
        return s
            .lines()
            .nth(1)
            .and_then(|l| l.split_whitespace().nth(3))
            .and_then(|v| v.parse::<f64>().ok())
            .map(|kb| (kb / 1_048_576.0 * 10.0).round() / 10.0)
            .unwrap_or(0.0);
    }
    #[cfg(target_os = "windows")]
    {
        let drive = path.chars().next().filter(|c| c.is_ascii_alphabetic()).unwrap_or('C');
        let s = out("powershell", &["-NoProfile", "-Command", &format!("(Get-PSDrive {drive}).Free")]).await;
        return s.trim().parse::<f64>().map(|b| (b / 1e9 * 10.0).round() / 10.0).unwrap_or(0.0);
    }
}

pub async fn stats(path: &str, busy: bool) -> Value {
    let (total, avail) = ram_mb().await;
    let disk = disk_free_gb(if path.is_empty() { "." } else { path }).await;
    let cpus = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
    json!({ "type": "host_stats", "ram_total_mb": total, "ram_free_mb": avail, "disk_free_gb": disk, "cpus": cpus, "busy": busy })
}
