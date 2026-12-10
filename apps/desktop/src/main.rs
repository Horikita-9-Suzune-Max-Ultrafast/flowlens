#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex, MutexGuard,
};
use std::time::Duration;
use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Manager, RunEvent, WebviewWindowBuilder, WindowEvent,
};

const SERVER_PORT: u16 = 17920;
const LOCAL_TOKEN: &str = "flowlens-dev-local-token";
const TRAY_ID: &str = "flowlens-tray";
const DEFAULT_TOOLTIP: &str = "FlowLens — 本地流量走向与实时审计工作台";
const STARTING_TOOLTIP: &str = "FlowLens · 正在连接本地采集引擎...";
const TOOLTIP_POLL_INTERVAL: Duration = Duration::from_secs(4);
const MAX_HTTP_RESPONSE_BYTES: u64 = 64 * 1024;

#[cfg(windows)]
const RUN_SUBKEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
#[cfg(windows)]
const RUN_VALUE_NAME: &str = "FlowLens";
const ELEVATED_TASK_NAME: &str = "FlowLensElevatedCollector";

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopPrefs {
    #[serde(default = "default_true")]
    close_to_tray: bool,
    #[serde(default = "default_true")]
    tray_destroy_webview: bool,
    #[serde(default)]
    launch_at_startup: bool,
}

impl Default for DesktopPrefs {
    fn default() -> Self {
        Self {
            close_to_tray: true,
            tray_destroy_webview: true,
            launch_at_startup: false,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopStatus {
    is_tauri: bool,
    launch_at_startup: bool,
    close_to_tray: bool,
    tray_destroy_webview: bool,
    auto_elevate_task: bool,
    auto_elevate_task_path_mismatch: bool,
}

struct AppRuntimeState {
    prefs: Arc<Mutex<DesktopPrefs>>,
    explicit_quit: Arc<AtomicBool>,
    last_maximized: Arc<AtomicBool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HealthBrief {
    #[serde(default)]
    elevated: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeStatsBrief {
    #[serde(default)]
    total_rx_bytes: u64,
    #[serde(default)]
    total_tx_bytes: u64,
    #[serde(default)]
    global_rx_bps: u64,
    #[serde(default)]
    global_tx_bps: u64,
}

fn lock_prefs(prefs: &Mutex<DesktopPrefs>) -> MutexGuard<'_, DesktopPrefs> {
    prefs.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn server_addr() -> SocketAddr {
    SocketAddr::from(([127, 0, 0, 1], SERVER_PORT))
}

fn server_is_reachable() -> bool {
    TcpStream::connect_timeout(&server_addr(), Duration::from_millis(180)).is_ok()
}

/// Locates sibling `flowlens-server.exe` and its project root (`rules/` + `data/`).
fn resolve_server_and_root() -> Option<(PathBuf, PathBuf)> {
    let exe_path = std::env::current_exe().ok()?;
    let exe_dir = exe_path.parent()?.to_path_buf();

    // Case 1: Portable distribution directory (`dist/FlowLens/FlowLens.exe` + `flowlens-server.exe`)
    let sibling = exe_dir.join("flowlens-server.exe");
    if sibling.exists() {
        return Some((sibling, exe_dir));
    }

    // Case 2: Dev/Cargo target inside `apps/desktop/target/{release,debug}` -> workspace root
    if let Some(root) = exe_dir
        .ancestors()
        .find(|p| p.join("rules").join("builtin").exists())
    {
        let rel = root.join("target").join("release").join("flowlens-server.exe");
        if rel.exists() {
            return Some((rel, root.to_path_buf()));
        }
        let dbg = root.join("target").join("debug").join("flowlens-server.exe");
        if dbg.exists() {
            return Some((dbg, root.to_path_buf()));
        }
    }
    None
}

/// Resolves FlowLens root directory for reading `<root_dir>/data/settings.json`.
fn resolve_root_dir() -> Option<PathBuf> {
    if let Some((_, root)) = resolve_server_and_root() {
        return Some(root);
    }
    let exe_path = std::env::current_exe().ok()?;
    let exe_dir = exe_path.parent()?.to_path_buf();
    if let Some(root) = exe_dir
        .ancestors()
        .find(|p| p.join("rules").join("builtin").exists() || p.join("data").exists())
    {
        return Some(root.to_path_buf());
    }
    Some(exe_dir)
}

fn load_desktop_prefs() -> DesktopPrefs {
    let mut prefs = resolve_root_dir()
        .map(|root| root.join("data").join("settings.json"))
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|raw| serde_json::from_str::<DesktopPrefs>(&raw).ok())
        .unwrap_or_default();

    #[cfg(windows)]
    {
        prefs.launch_at_startup = is_autostart_enabled();
    }

    prefs
}

#[cfg(windows)]
fn trim_working_set() {
    use windows::Win32::System::Threading::{GetCurrentProcess, SetProcessWorkingSetSize};

    unsafe {
        let _ = SetProcessWorkingSetSize(GetCurrentProcess(), usize::MAX, usize::MAX);
    }
}

#[cfg(not(windows))]
fn trim_working_set() {}

#[cfg(windows)]
fn schedule_working_set_trim() {
    trim_working_set();
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_millis(300));
        trim_working_set();
    });
}

#[cfg(not(windows))]
fn schedule_working_set_trim() {}

#[cfg(windows)]
fn to_wide_str(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
fn to_wide_os(s: &std::ffi::OsStr) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    s.encode_wide().chain(std::iter::once(0)).collect()
}

#[cfg(windows)]
struct RegKeyGuard(windows::Win32::System::Registry::HKEY);

#[cfg(windows)]
impl Drop for RegKeyGuard {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = windows::Win32::System::Registry::RegCloseKey(self.0);
            }
        }
    }
}

#[cfg(windows)]
fn is_autostart_enabled() -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{
        RegOpenKeyExW, RegQueryValueExW, HKEY, HKEY_CURRENT_USER, KEY_READ, REG_VALUE_TYPE,
    };

    let subkey = to_wide_str(RUN_SUBKEY);
    let value_name = to_wide_str(RUN_VALUE_NAME);
    let mut hkey = HKEY::default();

    let open_status = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        )
    };
    if open_status != ERROR_SUCCESS {
        return false;
    }
    let _guard = RegKeyGuard(hkey);

    let mut reg_type = REG_VALUE_TYPE::default();
    let mut byte_len: u32 = 0;
    let query_status = unsafe {
        RegQueryValueExW(
            hkey,
            PCWSTR(value_name.as_ptr()),
            None,
            Some(&mut reg_type),
            None,
            Some(&mut byte_len),
        )
    };
    query_status == ERROR_SUCCESS && byte_len > 2
}

#[cfg(windows)]
fn set_autostart(enabled: bool) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
    use windows::Win32::System::Registry::{
        RegDeleteValueW, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE,
        REG_SZ,
    };

    let subkey = to_wide_str(RUN_SUBKEY);
    let value_name = to_wide_str(RUN_VALUE_NAME);
    let mut hkey = HKEY::default();

    let open_status = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_SET_VALUE,
            &mut hkey,
        )
    };
    if open_status != ERROR_SUCCESS {
        return Err(format!(
            "无法打开 Windows 启动项注册表键 (Win32 error {})",
            open_status.0
        ));
    }
    let _guard = RegKeyGuard(hkey);

    if enabled {
        let exe_path = std::env::current_exe()
            .map_err(|e| format!("无法获取 FlowLens 可执行文件路径: {e}"))?;
        let command = format!("\"{}\" --minimized", exe_path.to_string_lossy());
        let wide_val = to_wide_str(&command);
        let byte_data: Vec<u8> = wide_val.iter().flat_map(|u| u.to_le_bytes()).collect();

        let status = unsafe {
            RegSetValueExW(
                hkey,
                PCWSTR(value_name.as_ptr()),
                0,
                REG_SZ,
                Some(byte_data.as_slice()),
            )
        };
        if status != ERROR_SUCCESS {
            return Err(format!(
                "写入 Windows 开机自启注册表失败 (Win32 error {})",
                status.0
            ));
        }
    } else {
        let status = unsafe { RegDeleteValueW(hkey, PCWSTR(value_name.as_ptr())) };
        if status != ERROR_SUCCESS && status != ERROR_FILE_NOT_FOUND {
            return Err(format!(
                "移除 Windows 开机自启注册表失败 (Win32 error {})",
                status.0
            ));
        }
    }

    Ok(())
}

fn xml_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn xml_unescape(raw: &str) -> String {
    raw.replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

fn quote_cli_arg(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 2);
    out.push('"');
    let mut backslashes = 0usize;
    for ch in raw.chars() {
        match ch {
            '\\' => backslashes += 1,
            '"' => {
                for _ in 0..(backslashes * 2 + 1) {
                    out.push('\\');
                }
                out.push('"');
                backslashes = 0;
            }
            _ => {
                for _ in 0..backslashes {
                    out.push('\\');
                }
                out.push(ch);
                backslashes = 0;
            }
        }
    }
    for _ in 0..(backslashes * 2) {
        out.push('\\');
    }
    out.push('"');
    out
}

fn build_collector_args(root_dir: &Path) -> String {
    format!(
        "--root {} --mode live --port {} --token {}",
        quote_cli_arg(&root_dir.to_string_lossy()),
        SERVER_PORT,
        quote_cli_arg(LOCAL_TOKEN)
    )
}

fn build_elevated_task_xml(server_exe: &Path, root_dir: &Path, user_sid: Option<&str>) -> String {
    let exe_xml = xml_escape(&server_exe.to_string_lossy());
    let args_xml = xml_escape(&build_collector_args(root_dir));
    let dir_xml = xml_escape(&root_dir.to_string_lossy());

    let (trigger_user_xml, principal_user_xml, sddl) = match user_sid.filter(|s| s.starts_with("S-1-")) {
        Some(sid) => {
            let sid_xml = xml_escape(sid);
            (
                format!("\n      <UserId>{sid_xml}</UserId>"),
                format!("\n      <UserId>{sid_xml}</UserId>"),
                format!("D:(A;;FA;;;BA)(A;;FA;;;SY)(A;;FRFX;;;IU)(A;;FRFX;;;{sid_xml})"),
            )
        }
        None => (
            String::new(),
            String::new(),
            "D:(A;;FA;;;BA)(A;;FA;;;SY)(A;;FRFX;;;IU)".to_string(),
        ),
    };

    format!(
        r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Author>FlowLens</Author>
    <Description>FlowLens 高权限 ETW 本地网络采集引擎（免 UAC 自动提权）</Description>
    <SecurityDescriptor>{sddl}</SecurityDescriptor>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>{trigger_user_xml}
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">{principal_user_xml}
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>true</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>7</Priority>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>3</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>{exe_xml}</Command>
      <Arguments>{args_xml}</Arguments>
      <WorkingDirectory>{dir_xml}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
"#
    )
}

fn encode_utf16le_bom(text: &str) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(2 + text.len() * 2);
    bytes.extend_from_slice(&[0xFF, 0xFE]);
    for unit in text.encode_utf16() {
        bytes.extend_from_slice(&unit.to_le_bytes());
    }
    bytes
}

fn decode_schtasks_output(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xFF, 0xFE]) && bytes.len() >= 2 {
        let units: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    let nul_count = bytes.iter().filter(|&&b| b == 0).count();
    if bytes.len() >= 4 && bytes.len() % 2 == 0 && nul_count > bytes.len() / 4 {
        let units: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    String::from_utf8_lossy(bytes).into_owned()
}

fn extract_xml_tag_value(xml: &str, tag: &str) -> Option<String> {
    let lower = xml.to_ascii_lowercase();
    let open = format!("<{}>", tag.to_ascii_lowercase());
    let close = format!("</{}>", tag.to_ascii_lowercase());
    let start = lower.find(&open)? + open.len();
    let end = lower[start..].find(&close)? + start;
    Some(xml_unescape(xml[start..end].trim()))
}

fn parse_whoami_sid_csv(raw: &str) -> Option<String> {
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(sid_part) = trimmed.rsplit(',').next() {
            let cleaned = sid_part.trim().trim_matches('"').trim();
            if cleaned.starts_with("S-1-")
                && cleaned
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-')
            {
                return Some(cleaned.to_string());
            }
        }
    }
    None
}

fn paths_match_windows(a: &str, b: &Path) -> bool {
    let norm = |s: &str| {
        s.trim()
            .trim_matches('"')
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_ascii_lowercase()
    };
    norm(a) == norm(&b.to_string_lossy())
}

#[cfg(windows)]
fn current_user_sid() -> Option<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let output = Command::new("whoami")
        .args(["/user", "/fo", "csv", "/nh"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    parse_whoami_sid_csv(&text)
}

#[cfg(windows)]
fn inspect_elevated_task(expected_server_exe: Option<&Path>) -> (bool, bool) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let output = match Command::new("schtasks")
        .args(["/Query", "/TN", ELEVATED_TASK_NAME, "/XML"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        Ok(o) => o,
        Err(_) => return (false, false),
    };

    if !output.status.success() {
        return (false, false);
    }

    let xml = decode_schtasks_output(&output.stdout);
    let mismatch = match (expected_server_exe, extract_xml_tag_value(&xml, "Command")) {
        (Some(expected), Some(actual)) => !paths_match_windows(&actual, expected),
        _ => false,
    };
    (true, mismatch)
}

#[cfg(not(windows))]
fn inspect_elevated_task(_expected_server_exe: Option<&Path>) -> (bool, bool) {
    (false, false)
}

#[cfg(windows)]
fn trigger_elevated_task() -> bool {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    Command::new("schtasks")
        .args(["/Run", "/TN", ELEVATED_TASK_NAME])
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[cfg(windows)]
fn run_schtasks_elevated(args: &str) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_CANCELLED, HANDLE, WAIT_OBJECT_0,
    };
    use windows::Win32::System::Threading::{GetExitCodeProcess, WaitForSingleObject};
    use windows::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW};
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    let verb = to_wide_str("runas");
    let file = to_wide_str("schtasks.exe");
    let params = to_wide_str(args);

    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS,
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: PCWSTR(params.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };

    if unsafe { ShellExecuteExW(&mut info) }.is_err() {
        let err = unsafe { GetLastError() };
        if err == ERROR_CANCELLED {
            return Err("UAC 授权已取消，未更改 Windows 计划任务。".to_string());
        }
        return Err(format!(
            "无法以管理员身份调用 schtasks.exe (Win32 error {})",
            err.0
        ));
    }

    let hproc: HANDLE = info.hProcess;
    if hproc.is_invalid() {
        return Err("未能获取计划任务配置进程句柄。".to_string());
    }

    let wait_res = unsafe { WaitForSingleObject(hproc, 45_000) };
    let mut exit_code: u32 = 1;
    let got_code = unsafe { GetExitCodeProcess(hproc, &mut exit_code) }.is_ok();
    unsafe {
        let _ = CloseHandle(hproc);
    }

    if wait_res != WAIT_OBJECT_0 {
        return Err("等待 Windows 计划任务配置超时，请重试。".to_string());
    }
    if !got_code || exit_code != 0 {
        return Err(format!(
            "Windows 计划任务配置失败（schtasks 退出码 {}）。",
            exit_code
        ));
    }
    Ok(())
}

#[cfg(windows)]
fn install_elevated_task(server_exe: &Path, root_dir: &Path) -> Result<(), String> {
    let data_dir = root_dir.join("data");
    let _ = std::fs::create_dir_all(&data_dir);
    let xml_path = data_dir.join("flowlens-elevated-task.xml");

    let sid = current_user_sid();
    let xml = build_elevated_task_xml(server_exe, root_dir, sid.as_deref());
    std::fs::write(&xml_path, encode_utf16le_bom(&xml))
        .map_err(|e| format!("写入计划任务定义 XML 失败: {e}"))?;

    let args = format!(
        "/Create /TN {} /XML {} /F",
        quote_cli_arg(ELEVATED_TASK_NAME),
        quote_cli_arg(&xml_path.to_string_lossy())
    );
    let res = run_schtasks_elevated(&args);
    let _ = std::fs::remove_file(&xml_path);
    res
}

#[cfg(windows)]
fn uninstall_elevated_task() -> Result<(), String> {
    let (exists, _) = inspect_elevated_task(None);
    if !exists {
        return Ok(());
    }
    let args = format!("/Delete /TN {} /F", quote_cli_arg(ELEVATED_TASK_NAME));
    run_schtasks_elevated(&args)
}

fn fetch_collector_health() -> Option<bool> {
    let mut stream = TcpStream::connect_timeout(&server_addr(), Duration::from_millis(250)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(600)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(400)));

    let req = format!(
        "GET /api/v1/health HTTP/1.1\r\nHost: 127.0.0.1:{SERVER_PORT}\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).ok()?;

    let mut response = Vec::with_capacity(512);
    stream
        .take(MAX_HTTP_RESPONSE_BYTES)
        .read_to_end(&mut response)
        .ok()?;

    let header_end = response.windows(4).position(|w| w == b"\r\n\r\n")?;
    let headers = std::str::from_utf8(&response[..header_end]).ok()?;
    let status_line = headers.lines().next()?;
    if !status_line.contains(" 200") {
        return None;
    }

    let raw_body = &response[header_end + 4..];
    let is_chunked = headers.lines().any(|line| {
        line.to_ascii_lowercase()
            .starts_with("transfer-encoding:")
            && line.to_ascii_lowercase().contains("chunked")
    });

    let parsed = if is_chunked {
        let decoded = decode_chunked_body(raw_body)?;
        serde_json::from_slice::<HealthBrief>(&decoded).ok()?
    } else {
        serde_json::from_slice::<HealthBrief>(raw_body).ok()?
    };
    Some(parsed.elevated)
}

fn request_collector_shutdown() -> bool {
    let Ok(mut stream) = TcpStream::connect_timeout(&server_addr(), Duration::from_millis(250))
    else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(600)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(400)));

    let req = format!(
        "POST /api/v1/shutdown HTTP/1.1\r\nHost: 127.0.0.1:{SERVER_PORT}\r\nX-FlowLens-Token: {LOCAL_TOKEN}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(req.as_bytes()).is_err() {
        return false;
    }

    let mut response = Vec::with_capacity(256);
    let _ = stream.take(4096).read_to_end(&mut response);
    std::str::from_utf8(&response)
        .map(|s| s.lines().next().unwrap_or("").contains(" 200"))
        .unwrap_or(false)
}

fn wait_for_collector_ready(require_elevated: bool, timeout: Duration) -> bool {
    let deadline = std::time::Instant::now() + timeout;
    while std::time::Instant::now() < deadline {
        if let Some(elevated) = fetch_collector_health() {
            if !require_elevated || elevated {
                return true;
            }
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    false
}

/// Launches `flowlens-server.exe` silently.
/// If the user installed the high-privilege Windows Scheduled Task (`FlowLensElevatedCollector`),
/// FlowLens starts or upgrades the collector via `schtasks /Run` with zero UAC prompts even on
/// `--minimized` login boot. Otherwise, `silent_no_uac` skips UAC on login to avoid interrupting boot.
#[cfg(windows)]
fn ensure_collector_running(force_elevate: bool, silent_no_uac: bool) {
    let Some((server_exe, root_dir)) = resolve_server_and_root() else {
        return;
    };

    let (task_installed, task_mismatch) = inspect_elevated_task(Some(&server_exe));
    let can_use_task = task_installed && !task_mismatch;

    if !force_elevate {
        match fetch_collector_health() {
            Some(true) => return,
            Some(false) => {
                if !can_use_task {
                    return;
                }
                // Collector is running unprivileged while the elevated task is installed -> seamless upgrade.
                stop_existing_collector();
                if trigger_elevated_task()
                    && wait_for_collector_ready(true, Duration::from_secs(4))
                {
                    return;
                }
                if !server_is_reachable() {
                    launch_unprivileged_silent(&server_exe, &root_dir);
                }
                return;
            }
            None => {}
        }
    } else {
        stop_existing_collector();
    }

    std::env::set_var("FLOWLENS_ROOT", &root_dir);
    std::env::set_var("FLOWLENS_MODE", "live");
    std::env::set_var("FLOWLENS_PORT", SERVER_PORT.to_string());
    std::env::set_var("FLOWLENS_TOKEN", LOCAL_TOKEN);

    if can_use_task {
        if trigger_elevated_task() && wait_for_collector_ready(true, Duration::from_secs(4)) {
            return;
        }
    }

    if silent_no_uac && !force_elevate {
        launch_unprivileged_silent(&server_exe, &root_dir);
        return;
    }

    if !launch_elevated_native(&server_exe, &root_dir) {
        // User declined UAC or unavailable -> fallback to silent unprivileged collector so UI still works
        launch_unprivileged_silent(&server_exe, &root_dir);
    }
}

#[cfg(not(windows))]
fn ensure_collector_running(_force_elevate: bool, _silent_no_uac: bool) {}

#[cfg(windows)]
fn launch_elevated_native(server_exe: &Path, root_dir: &Path) -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    let verb = to_wide_str("runas");
    let file = to_wide_os(server_exe.as_os_str());
    let params_str = build_collector_args(root_dir);
    let params = to_wide_str(&params_str);
    let dir = to_wide_os(root_dir.as_os_str());

    let res = unsafe {
        ShellExecuteW(
            None,
            PCWSTR(verb.as_ptr()),
            PCWSTR(file.as_ptr()),
            PCWSTR(params.as_ptr()),
            PCWSTR(dir.as_ptr()),
            SW_HIDE,
        )
    };
    (res.0 as isize) > 32
}

#[cfg(windows)]
fn launch_unprivileged_silent(server_exe: &Path, root_dir: &Path) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let _ = Command::new(server_exe)
        .current_dir(root_dir)
        .env("FLOWLENS_ROOT", root_dir)
        .env("FLOWLENS_MODE", "live")
        .env("FLOWLENS_PORT", SERVER_PORT.to_string())
        .env("FLOWLENS_TOKEN", LOCAL_TOKEN)
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
}

#[cfg(windows)]
fn stop_existing_collector() {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    if request_collector_shutdown() {
        let deadline = std::time::Instant::now() + Duration::from_millis(1600);
        while std::time::Instant::now() < deadline {
            if !server_is_reachable() {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    if server_is_reachable() {
        let _ = Command::new("taskkill")
            .args(["/F", "/IM", "flowlens-server.exe"])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
        std::thread::sleep(Duration::from_millis(250));
    }
}

#[cfg(not(windows))]
fn stop_existing_collector() {
    let _ = request_collector_shutdown();
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        let _ = window.emit("flowlens://window-shown", ());
        return;
    }

    if let Some(win_cfg) = app.config().app.windows.first() {
        if let Ok(builder) = WebviewWindowBuilder::from_config(app, win_cfg) {
            if let Ok(window) = builder.visible(true).build() {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
                let _ = window.emit("flowlens://window-shown", ());
            }
        }
    }
}

fn decode_chunked_body(raw: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut pos = 0;
    while pos < raw.len() {
        let line_end = raw[pos..].windows(2).position(|w| w == b"\r\n")?;
        let size_str = std::str::from_utf8(&raw[pos..pos + line_end]).ok()?.trim();
        let hex_part = size_str.split(';').next()?.trim();
        let chunk_len = usize::from_str_radix(hex_part, 16).ok()?;
        pos += line_end + 2;
        if chunk_len == 0 {
            break;
        }
        if pos.checked_add(chunk_len)? > raw.len() {
            return None;
        }
        out.extend_from_slice(&raw[pos..pos + chunk_len]);
        pos += chunk_len;
        if raw.get(pos..pos + 2) == Some(b"\r\n") {
            pos += 2;
        }
    }
    Some(out)
}

fn poll_runtime_stats() -> Option<RuntimeStatsBrief> {
    let mut stream = TcpStream::connect_timeout(&server_addr(), Duration::from_millis(400)).ok()?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(800)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));

    let req = format!(
        "GET /api/v1/stats/runtime HTTP/1.1\r\nHost: 127.0.0.1:{SERVER_PORT}\r\nX-FlowLens-Token: {LOCAL_TOKEN}\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).ok()?;

    let mut response = Vec::with_capacity(1024);
    stream
        .take(MAX_HTTP_RESPONSE_BYTES)
        .read_to_end(&mut response)
        .ok()?;

    let header_end = response.windows(4).position(|w| w == b"\r\n\r\n")?;
    let headers = std::str::from_utf8(&response[..header_end]).ok()?;
    let status_line = headers.lines().next()?;
    if !status_line.contains(" 200") {
        return None;
    }

    let raw_body = &response[header_end + 4..];
    let is_chunked = headers.lines().any(|line| {
        line.to_ascii_lowercase()
            .starts_with("transfer-encoding:")
            && line.to_ascii_lowercase().contains("chunked")
    });

    if is_chunked {
        let decoded = decode_chunked_body(raw_body)?;
        serde_json::from_slice::<RuntimeStatsBrief>(&decoded).ok()
    } else {
        serde_json::from_slice::<RuntimeStatsBrief>(raw_body).ok()
    }
}

fn format_bytes_compact(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = KB * 1024.0;
    const GB: f64 = MB * 1024.0;
    let b = bytes as f64;
    if b < KB {
        format!("{bytes} B")
    } else if b < MB {
        format!("{:.1} KB", b / KB)
    } else if b < GB {
        let m = b / MB;
        if m >= 100.0 {
            format!("{m:.0} MB")
        } else {
            format!("{m:.1} MB")
        }
    } else {
        format!("{:.2} GB", b / GB)
    }
}

fn format_rate_compact(bps: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = KB * 1024.0;
    let b = bps as f64;
    if b < KB {
        format!("{bps} B/s")
    } else if b < MB {
        let k = b / KB;
        if k >= 100.0 {
            format!("{k:.0} KB/s")
        } else {
            format!("{k:.1} KB/s")
        }
    } else {
        format!("{:.2} MB/s", b / MB)
    }
}

fn spawn_tray_tooltip_updater(app_handle: tauri::AppHandle, explicit_quit: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        let mut last_tooltip = String::from(DEFAULT_TOOLTIP);
        let mut ever_connected = false;

        while !explicit_quit.load(Ordering::Relaxed) {
            let next_tooltip = match poll_runtime_stats() {
                Some(stats) => {
                    ever_connected = true;
                    let total = stats.total_rx_bytes.saturating_add(stats.total_tx_bytes);
                    format!(
                        "FlowLens · 今日已记录 {} · ↓ {} ↑ {}",
                        format_bytes_compact(total),
                        format_rate_compact(stats.global_rx_bps),
                        format_rate_compact(stats.global_tx_bps),
                    )
                }
                None => {
                    if ever_connected {
                        String::from(DEFAULT_TOOLTIP)
                    } else {
                        String::from(STARTING_TOOLTIP)
                    }
                }
            };

            if next_tooltip != last_tooltip {
                if let Some(tray) = app_handle.tray_by_id(TRAY_ID) {
                    let _ = tray.set_tooltip(Some(next_tooltip.as_str()));
                }
                last_tooltip = next_tooltip;
            }

            std::thread::sleep(TOOLTIP_POLL_INTERVAL);
        }
    });
}

fn snapshot_desktop_status(prefs_mutex: &Mutex<DesktopPrefs>) -> DesktopStatus {
    let mut prefs = lock_prefs(prefs_mutex).clone();
    #[cfg(windows)]
    {
        prefs.launch_at_startup = is_autostart_enabled();
    }
    let expected_exe = resolve_server_and_root().map(|(exe, _)| exe);
    let (auto_elevate_task, auto_elevate_task_path_mismatch) =
        inspect_elevated_task(expected_exe.as_deref());
    DesktopStatus {
        is_tauri: true,
        launch_at_startup: prefs.launch_at_startup,
        close_to_tray: prefs.close_to_tray,
        tray_destroy_webview: prefs.tray_destroy_webview,
        auto_elevate_task,
        auto_elevate_task_path_mismatch,
    }
}

#[tauri::command]
fn get_desktop_status(state: tauri::State<'_, AppRuntimeState>) -> DesktopStatus {
    snapshot_desktop_status(&state.prefs)
}

#[tauri::command]
fn apply_desktop_prefs(
    state: tauri::State<'_, AppRuntimeState>,
    launch_at_startup: bool,
    close_to_tray: bool,
    tray_destroy_webview: bool,
) -> Result<(), String> {
    #[cfg(windows)]
    set_autostart(launch_at_startup)?;

    let mut prefs = lock_prefs(&state.prefs);
    prefs.launch_at_startup = launch_at_startup;
    prefs.close_to_tray = close_to_tray;
    prefs.tray_destroy_webview = tray_destroy_webview;
    Ok(())
}

#[cfg(windows)]
fn set_auto_elevate_task_blocking(enabled: bool) -> Result<(), String> {
    if enabled {
        let Some((server_exe, root_dir)) = resolve_server_and_root() else {
            return Err("无法定位 flowlens-server.exe 可执行文件".to_string());
        };
        install_elevated_task(&server_exe, &root_dir)?;

        // Immediately upgrade the running collector to elevated ETW mode without another UAC prompt.
        if fetch_collector_health() != Some(true) {
            stop_existing_collector();
            if !(trigger_elevated_task()
                && wait_for_collector_ready(true, Duration::from_secs(4)))
            {
                // Fallback so the UI stays connected even if policy blocks on-demand task run
                if !server_is_reachable() {
                    launch_unprivileged_silent(&server_exe, &root_dir);
                }
            }
        }
        Ok(())
    } else {
        uninstall_elevated_task()
    }
}

#[cfg(not(windows))]
fn set_auto_elevate_task_blocking(_enabled: bool) -> Result<(), String> {
    Err("仅 Windows 支持计划任务免 UAC 自动提权".to_string())
}

#[tauri::command]
async fn set_auto_elevate_task(
    state: tauri::State<'_, AppRuntimeState>,
    enabled: bool,
) -> Result<DesktopStatus, String> {
    tauri::async_runtime::spawn_blocking(move || set_auto_elevate_task_blocking(enabled))
        .await
        .map_err(|e| format!("计划任务配置任务异常: {e}"))??;
    Ok(snapshot_desktop_status(&state.prefs))
}

#[cfg(windows)]
fn elevate_collector_blocking() -> Result<bool, String> {
    if fetch_collector_health() == Some(true) {
        return Ok(true);
    }

    let Some((server_exe, root_dir)) = resolve_server_and_root() else {
        return Err("无法定位 flowlens-server.exe 可执行文件".to_string());
    };

    let (task_installed, task_mismatch) = inspect_elevated_task(Some(&server_exe));
    stop_existing_collector();

    if task_installed && !task_mismatch {
        if trigger_elevated_task() && wait_for_collector_ready(true, Duration::from_secs(4)) {
            return Ok(true);
        }
    }

    if launch_elevated_native(&server_exe, &root_dir) {
        Ok(true)
    } else {
        // User declined UAC -> restore unprivileged collector so UI keeps working
        launch_unprivileged_silent(&server_exe, &root_dir);
        Err("UAC 提权请求被取消，已恢复普通用户态采集引擎。".to_string())
    }
}

#[cfg(not(windows))]
fn elevate_collector_blocking() -> Result<bool, String> {
    Err("仅 Windows 支持 UAC 提权".to_string())
}

#[tauri::command]
async fn elevate_collector() -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(elevate_collector_blocking)
        .await
        .map_err(|e| format!("提权启动任务异常: {e}"))?
}

#[tauri::command]
fn window_minimize(window: tauri::WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|e| e.to_string())
}

#[tauri::command]
fn window_toggle_maximize(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppRuntimeState>,
) -> Result<bool, String> {
    let currently_max = window.is_maximized().unwrap_or(false);
    if currently_max {
        window.unmaximize().map_err(|e| e.to_string())?;
    } else {
        window.maximize().map_err(|e| e.to_string())?;
    }
    let next_max = window.is_maximized().unwrap_or(!currently_max);
    state.last_maximized.store(next_max, Ordering::Relaxed);
    let _ = window.emit("flowlens://window-maximized", next_max);
    Ok(next_max)
}

#[tauri::command]
fn window_close(window: tauri::WebviewWindow) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
fn window_is_maximized(window: tauri::WebviewWindow) -> bool {
    window.is_maximized().unwrap_or(false)
}

#[tauri::command]
fn window_start_dragging(window: tauri::WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|e| e.to_string())
}

fn main() {
    let start_minimized = std::env::args().any(|arg| arg == "--minimized");

    // Start or attach to local headless Rust collector in background thread so startup stays non-blocking.
    std::thread::spawn(move || {
        ensure_collector_running(false, start_minimized);
    });

    let initial_prefs = load_desktop_prefs();
    let runtime_state = AppRuntimeState {
        prefs: Arc::new(Mutex::new(initial_prefs)),
        explicit_quit: Arc::new(AtomicBool::new(false)),
        last_maximized: Arc::new(AtomicBool::new(false)),
    };

    let app = match tauri::Builder::default()
        .manage(runtime_state)
        .invoke_handler(tauri::generate_handler![
            get_desktop_status,
            apply_desktop_prefs,
            set_auto_elevate_task,
            elevate_collector,
            window_minimize,
            window_toggle_maximize,
            window_close,
            window_is_maximized,
            window_start_dragging
        ])
        .setup(move |app| {
            let show_i = MenuItem::with_id(app, "show", "显示 FlowLens 主窗口", true, None::<&str>)?;
            let elevate_i = MenuItem::with_id(
                app,
                "elevate",
                "提权重启采集引擎 (ETW)",
                true,
                None::<&str>,
            )?;
            let quit_i = MenuItem::with_id(app, "quit", "退出 FlowLens", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &elevate_i, &quit_i])?;

            let tray_icon = Image::from_bytes(include_bytes!("../icons/icon.png"))?;
            let _tray = TrayIconBuilder::with_id(TRAY_ID)
                .icon(tray_icon)
                .tooltip(DEFAULT_TOOLTIP)
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main_window(app),
                    "elevate" => {
                        std::thread::spawn(|| ensure_collector_running(true, false));
                    }
                    "quit" => {
                        let state = app.state::<AppRuntimeState>();
                        state.explicit_quit.store(true, Ordering::SeqCst);
                        stop_existing_collector();
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main_window(tray.app_handle());
                    }
                })
                .build(app)?;

            let state = app.state::<AppRuntimeState>();
            let prefs_snapshot = lock_prefs(&state.prefs).clone();

            if start_minimized {
                if let Some(window) = app.get_webview_window("main") {
                    if prefs_snapshot.tray_destroy_webview {
                        let _ = window.destroy();
                    } else {
                        let _ = window.hide();
                        let _ = window.emit("flowlens://window-hidden", ());
                    }
                }
                schedule_working_set_trim();
            } else if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }

            spawn_tray_tooltip_updater(app.handle().clone(), Arc::clone(&state.explicit_quit));

            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                let app = window.app_handle();
                let state = app.state::<AppRuntimeState>();
                let prefs = lock_prefs(&state.prefs).clone();

                if !prefs.close_to_tray {
                    state.explicit_quit.store(true, Ordering::SeqCst);
                    stop_existing_collector();
                    app.exit(0);
                    return;
                }

                if prefs.tray_destroy_webview {
                    // Allow WebView window destruction; RunEvent::ExitRequested keeps the tray shell alive
                    // and WindowEvent::Destroyed triggers working-set trimming once teardown finishes.
                } else {
                    api.prevent_close();
                    let _ = window.emit("flowlens://window-hidden", ());
                    let _ = window.hide();
                    schedule_working_set_trim();
                }
            }
            WindowEvent::Resized(_) => {
                if let Ok(is_max) = window.is_maximized() {
                    let app = window.app_handle();
                    let state = app.state::<AppRuntimeState>();
                    let prev = state.last_maximized.swap(is_max, Ordering::Relaxed);
                    if prev != is_max {
                        let _ = window.emit("flowlens://window-maximized", is_max);
                    }
                }
            }
            WindowEvent::Destroyed => {
                schedule_working_set_trim();
            }
            _ => {}
        })
        .build(tauri::generate_context!())
    {
        Ok(app) => app,
        Err(err) => {
            eprintln!("[FlowLens] failed to initialize desktop shell: {err}");
            return;
        }
    };

    app.run(|app_handle, event| {
        if let RunEvent::ExitRequested { api, .. } = event {
            let state = app_handle.state::<AppRuntimeState>();
            if !state.explicit_quit.load(Ordering::SeqCst) {
                api.prevent_exit();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_prefs_parses_partial_settings_json() {
        let raw = r#"{"theme":"light","closeToTray":false,"trayDestroyWebview":true}"#;
        let parsed: DesktopPrefs = serde_json::from_str(raw).expect("valid settings json");
        assert!(!parsed.close_to_tray);
        assert!(parsed.tray_destroy_webview);
        assert!(!parsed.launch_at_startup);
    }

    #[test]
    fn desktop_prefs_defaults_when_fields_missing() {
        let parsed: DesktopPrefs = serde_json::from_str("{}").expect("empty object");
        assert!(parsed.close_to_tray);
        assert!(parsed.tray_destroy_webview);
        assert!(!parsed.launch_at_startup);
    }

    #[test]
    fn chunked_body_decoding_works() {
        let raw = b"5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n";
        let decoded = decode_chunked_body(raw).expect("chunked decode");
        assert_eq!(decoded, b"hello world");
    }

    #[test]
    fn compact_formatters_render_cleanly() {
        assert_eq!(format_bytes_compact(512), "512 B");
        assert_eq!(format_bytes_compact(1536), "1.5 KB");
        assert_eq!(format_bytes_compact(25 * 1024 * 1024), "25.0 MB");
        assert_eq!(format_bytes_compact(250 * 1024 * 1024), "250 MB");
        assert_eq!(format_rate_compact(0), "0 B/s");
        assert_eq!(format_rate_compact(12 * 1024), "12.0 KB/s");
        assert_eq!(format_rate_compact(2 * 1024 * 1024), "2.00 MB/s");
    }

    #[test]
    fn elevated_task_xml_escapes_paths_and_roundtrips_utf16le() {
        let exe = Path::new(r"F:\My Apps & Tools\FlowLens\flowlens-server.exe");
        let root = Path::new(r"F:\My Apps & Tools\FlowLens");
        let xml = build_elevated_task_xml(exe, root, Some("S-1-5-21-1000-2000-3000-1001"));

        assert!(xml.contains("<RunLevel>HighestAvailable</RunLevel>"));
        assert!(xml.contains("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>"));
        assert!(xml.contains("<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>"));
        assert!(xml.contains("<LogonTrigger>"));
        assert!(xml.contains("D:(A;;FA;;;BA)(A;;FA;;;SY)(A;;FRFX;;;IU)(A;;FRFX;;;S-1-5-21-1000-2000-3000-1001)"));
        assert!(xml.contains("F:\\My Apps &amp; Tools\\FlowLens\\flowlens-server.exe"));

        let encoded = encode_utf16le_bom(&xml);
        assert_eq!(&encoded[..2], &[0xFF, 0xFE]);
        let decoded = decode_schtasks_output(&encoded);
        let cmd = extract_xml_tag_value(&decoded, "Command").expect("command tag");
        assert!(paths_match_windows(&cmd, exe));
    }

    #[test]
    fn parses_whoami_sid_csv_cleanly() {
        let sample = "\"DESKTOP-TEST\\FlowLensUser\",\"S-1-5-21-123456789-987654321-111111-1001\"\r\n";
        assert_eq!(
            parse_whoami_sid_csv(sample).as_deref(),
            Some("S-1-5-21-123456789-987654321-111111-1001")
        );
        assert_eq!(parse_whoami_sid_csv("invalid output"), None);
    }
}
