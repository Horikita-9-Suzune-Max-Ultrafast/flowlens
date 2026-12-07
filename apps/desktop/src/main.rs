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
}

struct AppRuntimeState {
    prefs: Arc<Mutex<DesktopPrefs>>,
    explicit_quit: Arc<AtomicBool>,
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

/// Launches `flowlens-server.exe` silently.
/// When `silent_no_uac` is true (e.g. `--minimized` startup at Windows login), skips UAC elevation
/// to avoid interrupting silent tray boot; users can still elevate anytime from the tray menu.
#[cfg(windows)]
fn ensure_collector_running(force_elevate: bool, silent_no_uac: bool) {
    if !force_elevate && server_is_reachable() {
        return;
    }
    let Some((server_exe, root_dir)) = resolve_server_and_root() else {
        return;
    };

    if force_elevate {
        stop_existing_collector();
        std::thread::sleep(Duration::from_millis(250));
    }

    std::env::set_var("FLOWLENS_ROOT", &root_dir);
    std::env::set_var("FLOWLENS_MODE", "live");
    std::env::set_var("FLOWLENS_PORT", SERVER_PORT.to_string());
    std::env::set_var("FLOWLENS_TOKEN", LOCAL_TOKEN);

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
    let params_str = format!(
        "--root \"{}\" --mode live --port {} --token {}",
        root_dir.to_string_lossy(),
        SERVER_PORT,
        LOCAL_TOKEN
    );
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
    let _ = Command::new("taskkill")
        .args(["/F", "/IM", "flowlens-server.exe"])
        .creation_flags(CREATE_NO_WINDOW)
        .status();
}

#[cfg(not(windows))]
fn stop_existing_collector() {}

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

#[tauri::command]
fn get_desktop_status(state: tauri::State<'_, AppRuntimeState>) -> DesktopStatus {
    let mut prefs = lock_prefs(&state.prefs).clone();
    #[cfg(windows)]
    {
        prefs.launch_at_startup = is_autostart_enabled();
    }
    DesktopStatus {
        is_tauri: true,
        launch_at_startup: prefs.launch_at_startup,
        close_to_tray: prefs.close_to_tray,
        tray_destroy_webview: prefs.tray_destroy_webview,
    }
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
    };

    let app = match tauri::Builder::default()
        .manage(runtime_state)
        .invoke_handler(tauri::generate_handler![
            get_desktop_status,
            apply_desktop_prefs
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
}
