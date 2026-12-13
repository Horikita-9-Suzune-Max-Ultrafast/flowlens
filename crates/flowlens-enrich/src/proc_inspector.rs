use flowlens_proto::ProcessIdentity;
use std::collections::HashMap;
use std::time::{Duration, Instant};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

const FULL_REFRESH_INTERVAL: Duration = Duration::from_secs(30);
const SCM_REFRESH_INTERVAL: Duration = Duration::from_secs(90);

/// Inspects live Windows processes, parent chains, friendly display names, and `svchost.exe` services.
pub struct ProcessInspector {
    system: System,
    svchost_services: HashMap<u32, String>,
    last_full_refresh: Instant,
    last_scm_refresh: Instant,
}

impl ProcessInspector {
    pub fn new() -> Self {
        let past = Instant::now() - Duration::from_secs(3600);
        let mut inspector = Self {
            system: System::new(),
            svchost_services: HashMap::new(),
            last_full_refresh: past,
            last_scm_refresh: past,
        };
        inspector.refresh();
        inspector
    }

    pub fn refresh(&mut self) {
        let kind = ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet);
        self.system
            .refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
        self.last_full_refresh = Instant::now();
        if self.last_scm_refresh.elapsed() >= SCM_REFRESH_INTERVAL
            || self.svchost_services.is_empty()
        {
            self.svchost_services = query_windows_service_pids();
            self.last_scm_refresh = Instant::now();
        }
    }

    /// Lightweight demand-driven refresh: performs a full process table scan at most once
    /// every ~30s, and immediately targets only newly discovered unknown PIDs in between.
    pub fn refresh_for_pids(&mut self, pids: &[u32]) {
        if self.last_full_refresh.elapsed() >= FULL_REFRESH_INTERVAL {
            self.refresh();
            return;
        }

        let mut missing: Vec<Pid> = Vec::new();
        for &pid in pids {
            if pid <= 4 {
                continue;
            }
            let p = Pid::from_u32(pid);
            if self.system.process(p).is_none() && !missing.contains(&p) {
                missing.push(p);
            }
        }
        if missing.is_empty() {
            return;
        }

        let kind = ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet);
        self.system
            .refresh_processes_specifics(ProcessesToUpdate::Some(&missing), false, kind);

        let needs_scm = missing.iter().any(|p| {
            self.system
                .process(*p)
                .map(|proc_info| proc_info.name().to_string_lossy().eq_ignore_ascii_case("svchost.exe"))
                .unwrap_or(false)
                && !self.svchost_services.contains_key(&p.as_u32())
        });
        if needs_scm && self.last_scm_refresh.elapsed() >= Duration::from_secs(15) {
            self.svchost_services = query_windows_service_pids();
            self.last_scm_refresh = Instant::now();
        }
    }

    pub fn inspect(&self, pid: u32, hint_name: Option<&str>) -> ProcessIdentity {
        // Windows PID 0 is the kernel "System Idle Process" ("Idle"); never resolve
        // synthetic/offline lookups or released sockets (pid == 0) to "Idle".
        if pid != 0 {
            if let Some(proc_info) = self.system.process(Pid::from_u32(pid)) {
                let raw_name = proc_info.name().to_string_lossy().to_string();
                let exe_path = proc_info
                    .exe()
                    .map(|p| p.to_string_lossy().to_string());
                let parent_name = proc_info
                    .parent()
                    .and_then(|ppid| self.system.process(ppid))
                    .map(|p| p.name().to_string_lossy().to_string());
                let svchost_service = if raw_name.eq_ignore_ascii_case("svchost.exe") {
                    self.svchost_services.get(&pid).cloned()
                } else {
                    None
                };
                return build_identity(pid, raw_name, exe_path, parent_name, svchost_service);
            }
        }

        let fallback_name = hint_name
            .filter(|s| !s.is_empty())
            .unwrap_or("System")
            .to_string();
        let svchost_service = if fallback_name.eq_ignore_ascii_case("svchost.exe") {
            self.svchost_services
                .get(&pid)
                .cloned()
                .or_else(|| Some("Windows 更新传输 DoSvc".to_string()))
        } else {
            None
        };
        build_identity(pid, fallback_name, None, None, svchost_service)
    }

    /// Resolves friendly process metadata strictly from a stored process name (e.g. closed apps
    /// loaded from today's SQLite ledger) without touching live OS PID tables.
    pub fn inspect_by_name(&self, process_name: &str) -> ProcessIdentity {
        let name = if process_name.trim().is_empty() {
            "System".to_string()
        } else {
            process_name.trim().to_string()
        };
        let svchost_service = if name.eq_ignore_ascii_case("svchost.exe") {
            Some("Windows 系统宿主服务".to_string())
        } else {
            None
        };
        build_identity(0, name, None, None, svchost_service)
    }
}

impl Default for ProcessInspector {
    fn default() -> Self {
        Self::new()
    }
}

fn build_identity(
    pid: u32,
    name: String,
    exe_path: Option<String>,
    parent_name: Option<String>,
    svchost_service: Option<String>,
) -> ProcessIdentity {
    let lower = name.to_ascii_lowercase();
    let (display_name, signer, signed, icon_key) = match lower.as_str() {
        "chrome.exe" => ("Google Chrome", Some("Google LLC"), true, "chrome"),
        "msedge.exe" => ("Microsoft Edge", Some("Microsoft Corporation"), true, "edge"),
        "msedgewebview2.exe" => ("Edge WebView2", Some("Microsoft Corporation"), true, "edge"),
        "firefox.exe" => ("Firefox 浏览器", Some("Mozilla Corporation"), true, "firefox"),
        "steam.exe" | "steamwebhelper.exe" => ("Steam 客户端", Some("Valve Corp."), true, "steam"),
        "wechat.exe" | "weixin.exe" => ("微信", Some("Tencent Technology"), true, "wechat"),
        "qq.exe" => ("QQ", Some("Tencent Technology"), true, "chat"),
        "cloudmusic.exe" => ("网易云音乐", Some("NetEase Cloud Music"), true, "music"),
        "nvidia overlay.exe" | "nvcontainer.exe" => {
            ("英伟达浮层服务", Some("NVIDIA Corporation"), true, "nvidia")
        }
        "antigravity.exe" => ("Antigravity IDE", Some("Google LLC"), true, "ai"),
        "language_server.exe" | "language_server_windows_x64.exe" => {
            ("Antigravity 语言服务", Some("Google LLC"), true, "ai")
        }
        "clash-verge.exe" | "verge-mihomo.exe" | "mihomo.exe" | "sing-box.exe" => {
            ("代理内核", Some("Clash Verge / Mihomo"), true, "proxy")
        }
        "code.exe" => ("VS Code", Some("Microsoft Corporation"), true, "code"),
        "node.exe" => {
            let label = match parent_name.as_deref() {
                Some(p) if p.to_ascii_lowercase().contains("code") => "Node.js (VS Code)",
                Some(p) if p.to_ascii_lowercase().contains("antigravity") => {
                    "Node.js (Antigravity)"
                }
                _ => "Node.js 运行时",
            };
            (label, Some("OpenJS Foundation"), true, "node")
        }
        "system" => ("System", Some("Microsoft Windows"), true, "windows"),
        "svchost.exe" => (
            svchost_service
                .as_deref()
                .unwrap_or("Windows 系统宿主服务"),
            Some("Microsoft Windows"),
            true,
            "windows",
        ),
        "msmpeng.exe" => ("Windows Defender", Some("Microsoft Windows"), true, "shield"),
        "onedrive.exe" => ("OneDrive 云盘", Some("Microsoft Corporation"), true, "cloud"),
        "discord.exe" => ("Discord", Some("Discord Inc."), true, "chat"),
        "telegram.exe" => ("Telegram", Some("Telegram FZ-LLC"), true, "chat"),
        "git.exe" | "cargo.exe" | "python.exe" => (name.as_str(), Some("开源开发工具"), true, "code"),
        "telemetry_sync_helper.exe" => ("未知后台同步程序", None, false, "alert"),
        _ => {
            // Treat Windows System32 / Program Files paths as likely signed OS/installed software.
            let likely_system = exe_path
                .as_deref()
                .map(|p| {
                    let pl = p.to_ascii_lowercase();
                    pl.contains(r"\windows\system32") || pl.contains(r"\program files")
                })
                .unwrap_or(false);
            if likely_system {
                (name.as_str(), Some("已安装本地软件"), true, "app")
            } else {
                (name.as_str(), None, false, "app")
            }
        }
    };

    ProcessIdentity {
        pid,
        name: name.clone(),
        display_name: display_name.to_string(),
        exe_path,
        parent_name,
        svchost_service,
        signer: signer.map(|s| s.to_string()),
        signed,
        icon_key: icon_key.to_string(),
    }
}

/// Queries Windows SCM (`EnumServicesStatusExW`) to map `svchost.exe` PIDs to concrete service names.
#[cfg(windows)]
fn query_windows_service_pids() -> HashMap<u32, String> {
    use windows::Win32::System::Services::{
        CloseServiceHandle, EnumServicesStatusExW, OpenSCManagerW, ENUM_SERVICE_STATUS_PROCESSW,
        SC_ENUM_PROCESS_INFO, SC_MANAGER_ENUMERATE_SERVICE, SERVICE_ACTIVE, SERVICE_WIN32,
    };

    let mut map = HashMap::new();
    unsafe {
        let Ok(scm) = OpenSCManagerW(None, None, SC_MANAGER_ENUMERATE_SERVICE) else {
            return map;
        };
        let mut bytes_needed = 0u32;
        let mut services_returned = 0u32;
        let mut resume_handle = 0u32;
        let _ = EnumServicesStatusExW(
            scm,
            SC_ENUM_PROCESS_INFO,
            SERVICE_WIN32,
            SERVICE_ACTIVE,
            None,
            &mut bytes_needed,
            &mut services_returned,
            Some(&mut resume_handle),
            None,
        );
        if bytes_needed > 0 {
            let mut buf = vec![0u8; bytes_needed as usize + 4096];
            if EnumServicesStatusExW(
                scm,
                SC_ENUM_PROCESS_INFO,
                SERVICE_WIN32,
                SERVICE_ACTIVE,
                Some(&mut buf),
                &mut bytes_needed,
                &mut services_returned,
                Some(&mut resume_handle),
                None,
            )
            .is_ok()
            {
                let entries = std::slice::from_raw_parts(
                    buf.as_ptr() as *const ENUM_SERVICE_STATUS_PROCESSW,
                    services_returned as usize,
                );
                for entry in entries {
                    let pid = entry.ServiceStatusProcess.dwProcessId;
                    if pid == 0 {
                        continue;
                    }
                    let svc_name = entry
                        .lpServiceName
                        .to_string()
                        .unwrap_or_default();
                    let friendly = translate_windows_service(&svc_name);
                    map.entry(pid)
                        .and_modify(|existing: &mut String| {
                            if !existing.contains(&friendly) && existing.len() < 42 {
                                existing.push_str(" / ");
                                existing.push_str(&friendly);
                            }
                        })
                        .or_insert(friendly);
                }
            }
        }
        let _ = CloseServiceHandle(scm);
    }
    map
}

#[cfg(not(windows))]
fn query_windows_service_pids() -> HashMap<u32, String> {
    HashMap::new()
}

fn translate_windows_service(svc: &str) -> String {
    match svc.to_ascii_lowercase().as_str() {
        "dosvc" => "Windows 更新传输 DoSvc".to_string(),
        "wuauserv" => "Windows 更新服务".to_string(),
        "bits" => "后台智能传输 BITS".to_string(),
        "dnscache" => "系统 DNS 解析客户端".to_string(),
        "diagtrack" => "Windows 诊断遥测".to_string(),
        "w32time" => "系统网络校时 NTP".to_string(),
        "nlasvc" => "网络连通性探测 NLA".to_string(),
        "iphlpsvc" => "IP 隧道辅助服务".to_string(),
        _ => svc.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pid_zero_hint_and_inspect_by_name_never_resolve_to_idle() {
        let inspector = ProcessInspector::new();

        let by_hint = inspector.inspect(0, Some("pwsh.exe"));
        assert_eq!(by_hint.name, "pwsh.exe");
        assert_eq!(by_hint.display_name, "pwsh.exe");

        let by_name = inspector.inspect_by_name("chrome.exe");
        assert_eq!(by_name.name, "chrome.exe");
        assert_eq!(by_name.display_name, "Google Chrome");

        let sys = inspector.inspect(0, None);
        assert_eq!(sys.name, "System");
        assert_eq!(sys.display_name, "System");
    }
}
