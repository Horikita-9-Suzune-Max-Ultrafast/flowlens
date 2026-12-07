#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;
use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager, WindowEvent,
};

const SERVER_PORT: u16 = 17920;
const LOCAL_TOKEN: &str = "flowlens-dev-local-token";

fn server_is_reachable() -> bool {
    TcpStream::connect_timeout(
        &format!("127.0.0.1:{}", SERVER_PORT).parse().unwrap(),
        Duration::from_millis(180),
    )
    .is_ok()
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

    // Case 2: Dev/Cargo target inside `apps/desktop/target/release` -> workspace root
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

/// Launches `flowlens-server.exe` silently with Windows UAC (`runas`, `SW_HIDE`) so ETW + TCP EStats
/// run elevated with ZERO console window; if user declines UAC, falls back cleanly to unprivileged mode.
#[cfg(windows)]
fn ensure_collector_running(force_elevate: bool) {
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

    // Set environment variables inherited by fallback or written into tiny batch-free cmdline?
    // Since `ShellExecuteW("runas")` inherits current process env on Windows when spawning a child,
    // set FLOWLENS_* in our env first!
    std::env::set_var("FLOWLENS_ROOT", &root_dir);
    std::env::set_var("FLOWLENS_MODE", "live");
    std::env::set_var("FLOWLENS_PORT", SERVER_PORT.to_string());
    std::env::set_var("FLOWLENS_TOKEN", LOCAL_TOKEN);

    if !launch_elevated_native(&server_exe, &root_dir) {
        // User declined UAC or unavailable -> fallback to silent unprivileged collector so UI still works
        launch_unprivileged_silent(&server_exe, &root_dir);
    }
}

#[cfg(not(windows))]
fn ensure_collector_running(_force_elevate: bool) {}

#[cfg(windows)]
fn launch_elevated_native(server_exe: &Path, root_dir: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    fn to_wide(s: &std::ffi::OsStr) -> Vec<u16> {
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    let verb = to_wide(std::ffi::OsStr::new("runas"));
    let file = to_wide(server_exe.as_os_str());
    let params_str = format!(
        "--root \"{}\" --mode live --port {} --token {}",
        root_dir.to_string_lossy(),
        SERVER_PORT,
        LOCAL_TOKEN
    );
    let params = to_wide(std::ffi::OsStr::new(&params_str));
    let dir = to_wide(root_dir.as_os_str());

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
    }
}

fn main() {
    // Start or attach to local headless Rust collector in background thread so UI window opens instantaneously.
    std::thread::spawn(|| {
        ensure_collector_running(false);
    });

    tauri::Builder::default()
        .setup(|app| {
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
            let _tray = TrayIconBuilder::with_id("flowlens-tray")
                .icon(tray_icon)
                .tooltip("FlowLens — 本地流量走向与实时审计工作台")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => show_main_window(app),
                    "elevate" => {
                        std::thread::spawn(|| ensure_collector_running(true));
                    }
                    "quit" => {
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

            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the main window minimizes quietly to System Tray so daily traffic logging continues
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running FlowLens desktop application");
}
