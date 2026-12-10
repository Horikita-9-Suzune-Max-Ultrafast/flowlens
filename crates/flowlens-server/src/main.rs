#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Path, Query, State,
    },
    http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use chrono::{Local, Utc};
use flowlens_collectors::{
    ip_helper::WindowsLiveCollector,
    is_process_elevated,
    proxy_clash::{
        diff_clash_connections, parse_clash_log_line, ClashConnectionsSnapshot, ClashLogMessage,
    },
    replay_mock::ReplaySimulator,
    RawFlowEvent,
};
use flowlens_core::{
    actions_firewall::FirewallManager, ai_explainer::explain_flow, flow_graph::FlowAggregator,
};
use flowlens_enrich::EnrichmentPipeline;
use flowlens_logger::TrafficLogStore;
use flowlens_proto::*;
use futures_util::StreamExt;
use rand::Rng;
use serde::Deserialize;
use std::collections::{HashMap, HashSet, VecDeque};
use std::net::SocketAddr;
use std::path::{Path as FsPath, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::sync::{broadcast, Notify, RwLock};
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    services::{ServeDir, ServeFile},
};

const MAX_APP_RANKINGS: usize = 40;
const ACTIVE_CHECKPOINT_INTERVAL_MS: i64 = 60_000;
const ANOMALY_PERSIST_COOLDOWN_MS: i64 = 30_000;
const MAINTENANCE_MAX_ROWS: usize = 50_000;

fn lock_or_recover<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(windows)]
mod win_mem {
    use std::ffi::c_void;

    #[repr(C)]
    #[allow(non_snake_case)]
    struct ProcessMemoryCounters {
        cb: u32,
        PageFaultCount: u32,
        PeakWorkingSetSize: usize,
        WorkingSetSize: usize,
        QuotaPeakPagedPoolUsage: usize,
        QuotaPagedPoolUsage: usize,
        QuotaPeakNonPagedPoolUsage: usize,
        QuotaNonPagedPoolUsage: usize,
        PagefileUsage: usize,
        PeakPagefileUsage: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn SetProcessWorkingSetSize(
            h_process: *mut c_void,
            dw_minimum_working_set_size: usize,
            dw_maximum_working_set_size: usize,
        ) -> i32;
        fn K32GetProcessMemoryInfo(
            process: *mut c_void,
            ppsmem_counters: *mut ProcessMemoryCounters,
            cb: u32,
        ) -> i32;
    }

    /// Asks Windows to trim unused working-set pages when FlowLens enters idle background mode.
    pub fn trim_working_set() {
        unsafe {
            let _ = SetProcessWorkingSetSize(GetCurrentProcess(), usize::MAX, usize::MAX);
        }
    }

    /// Returns this process's current working set size (RSS) in MiB.
    pub fn current_rss_mb() -> f64 {
        unsafe {
            let mut counters: ProcessMemoryCounters = std::mem::zeroed();
            counters.cb = std::mem::size_of::<ProcessMemoryCounters>() as u32;
            let ok = K32GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, counters.cb);
            if ok != 0 {
                (counters.WorkingSetSize as f64 / 1_048_576.0 * 100.0).round() / 100.0
            } else {
                0.0
            }
        }
    }
}

#[cfg(windows)]
mod win_elevate {
    use std::ffi::{c_void, OsStr};
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    const SW_HIDE: i32 = 0;
    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const COINIT_DISABLE_OLE1DDE: u32 = 0x4;

    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(pv_reserved: *mut c_void, dw_co_init: u32) -> i32;
        fn CoUninitialize();
    }

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: *mut c_void,
            lp_operation: *const u16,
            lp_file: *const u16,
            lp_parameters: *const u16,
            lp_directory: *const u16,
            n_show_cmd: i32,
        ) -> isize;
    }

    struct ComInitGuard(bool);

    impl Drop for ComInitGuard {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    fn to_wide_str(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn to_wide_os(s: &OsStr) -> Vec<u16> {
        s.encode_wide().chain(std::iter::once(0)).collect()
    }

    /// Launches `exe_path` directly via Win32 `ShellExecuteW("runas", ..., SW_HIDE)`,
    /// avoiding intermediate PowerShell scripts, console flashes, and pipe BrokenPipe crashes.
    pub fn launch_elevated_native(
        exe_path: &Path,
        root_dir: &Path,
        params_str: &str,
    ) -> Result<(), isize> {
        let hr = unsafe {
            CoInitializeEx(
                std::ptr::null_mut(),
                COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE,
            )
        };
        let _com_guard = ComInitGuard(hr >= 0);

        let verb = to_wide_str("runas");
        let file = to_wide_os(exe_path.as_os_str());
        let params = to_wide_str(params_str);
        let dir = to_wide_os(root_dir.as_os_str());

        let code = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                file.as_ptr(),
                params.as_ptr(),
                dir.as_ptr(),
                SW_HIDE,
            )
        };
        if code > 32 {
            Ok(())
        } else {
            Err(code)
        }
    }
}

/// Formats a Windows-safe quoted CLI argument (escaping trailing backslashes before closing quote).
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

fn build_elevated_args(root_dir: &FsPath, port: u16, token: &str) -> String {
    format!(
        "--root {} --mode live --port {} --token {}",
        quote_cli_arg(&root_dir.to_string_lossy()),
        port,
        quote_cli_arg(token)
    )
}

fn append_startup_error_log(root_dir: &FsPath, msg: &str) {
    let data_dir = root_dir.join("data");
    let _ = std::fs::create_dir_all(&data_dir);
    let log_path = data_dir.join("server-error.log");
    if let Ok(mut file) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
    {
        use std::io::Write;
        let _ = writeln!(
            file,
            "[{}] {}",
            Local::now().format("%Y-%m-%d %H:%M:%S"),
            msg
        );
    }
}

#[cfg(not(windows))]
mod win_mem {
    pub fn trim_working_set() {}
    pub fn current_rss_mb() -> f64 {
        0.0
    }
}

#[derive(Clone, Debug)]
struct AppMetaCache {
    process_name: String,
    display_name: String,
    icon_key: String,
    signer: Option<String>,
    signed: bool,
    svchost_service: Option<String>,
}

/// Honest daily traffic ledger tracking strictly observed byte deltas while FlowLens is running,
/// with automatic local-midnight rollover and clean manual reset.
#[derive(Clone, Debug)]
struct DailyLedger {
    day: String,
    total_rx: u64,
    total_tx: u64,
    recorded_secs_f64: f64,
    recording_since_ms: i64,
    per_app: HashMap<String, (u64, u64)>,
    app_meta: HashMap<String, AppMetaCache>,
}

impl DailyLedger {
    fn new_empty(day: String, now_ms: i64) -> Self {
        Self {
            day,
            total_rx: 0,
            total_tx: 0,
            recorded_secs_f64: 0.0,
            recording_since_ms: now_ms,
            per_app: HashMap::new(),
            app_meta: HashMap::new(),
        }
    }

    fn from_store(store: &TrafficLogStore, now_ms: i64) -> Self {
        let loaded = store.load_today_totals();
        let recording_since_ms = if loaded.recording_since_ms > 0 {
            loaded.recording_since_ms
        } else {
            now_ms
        };
        Self {
            day: loaded.day,
            total_rx: loaded.rx_bytes,
            total_tx: loaded.tx_bytes,
            recorded_secs_f64: loaded.recorded_secs as f64,
            recording_since_ms,
            per_app: loaded.per_app,
            app_meta: HashMap::new(),
        }
    }

    fn recorded_secs(&self) -> u64 {
        self.recorded_secs_f64.floor().max(0.0) as u64
    }

    /// Detects local date rollover across 00:00, flushes the completed day, and resets cleanly.
    fn check_midnight_rollover(
        &mut self,
        current_day: &str,
        now_ms: i64,
        store: Option<&TrafficLogStore>,
    ) -> bool {
        if self.day == current_day {
            return false;
        }
        if let Some(s) = store {
            let _ = s.save_totals_for_day(
                &self.day,
                self.total_rx,
                self.total_tx,
                self.recorded_secs(),
                self.recording_since_ms,
                &self.per_app,
            );
        }
        self.day = current_day.to_string();
        self.total_rx = 0;
        self.total_tx = 0;
        self.recorded_secs_f64 = 0.0;
        self.recording_since_ms = now_ms;
        self.per_app.clear();
        if let Some(s) = store {
            let _ = s.save_totals_for_day(
                &self.day,
                0,
                0,
                0,
                self.recording_since_ms,
                &self.per_app,
            );
        }
        true
    }

    /// Accumulates observed byte deltas for one tick using exact elapsed `dt_secs`.
    fn accumulate_tick(&mut self, entries: &[TrafficLogEntry], dt_secs: f64) -> (u64, u64) {
        let mut tick_app_bps: HashMap<String, (u64, u64)> = HashMap::new();
        let mut global_rx_bps = 0u64;
        let mut global_tx_bps = 0u64;

        for e in entries {
            global_rx_bps = global_rx_bps.saturating_add(e.rx_bps);
            global_tx_bps = global_tx_bps.saturating_add(e.tx_bps);
            let key = e.process.name.to_ascii_lowercase();
            let bps_entry = tick_app_bps.entry(key.clone()).or_insert((0, 0));
            bps_entry.0 = bps_entry.0.saturating_add(e.rx_bps);
            bps_entry.1 = bps_entry.1.saturating_add(e.tx_bps);

            self.app_meta.entry(key).or_insert_with(|| AppMetaCache {
                process_name: e.process.name.clone(),
                display_name: e.process.display_name.clone(),
                icon_key: e.process.icon_key.clone(),
                signer: e.process.signer.clone(),
                signed: e.process.signed,
                svchost_service: e.process.svchost_service.clone(),
            });
        }

        for (key, (rx_bps, tx_bps)) in tick_app_bps {
            let drx = (rx_bps as f64 * dt_secs).round() as u64;
            let dtx = (tx_bps as f64 * dt_secs).round() as u64;
            if drx > 0 || dtx > 0 {
                let acc = self.per_app.entry(key).or_insert((0, 0));
                acc.0 = acc.0.saturating_add(drx);
                acc.1 = acc.1.saturating_add(dtx);
                self.total_rx = self.total_rx.saturating_add(drx);
                self.total_tx = self.total_tx.saturating_add(dtx);
            }
        }

        self.recorded_secs_f64 += dt_secs;
        (global_rx_bps, global_tx_bps)
    }

    fn reset(&mut self, current_day: &str, now_ms: i64) {
        self.day = current_day.to_string();
        self.total_rx = 0;
        self.total_tx = 0;
        self.recorded_secs_f64 = 0.0;
        self.recording_since_ms = now_ms;
        self.per_app.clear();
    }
}

#[derive(Clone, Debug, Default)]
struct RuntimeTelemetryState {
    is_background_mode: bool,
    effective_interval_ms: u64,
    global_rx_bps: u64,
    global_tx_bps: u64,
}

#[derive(Clone)]
struct AppState {
    token: String,
    port: u16,
    root_dir: PathBuf,
    settings_path: PathBuf,
    is_elevated: bool,
    mode: Arc<RwLock<String>>, // "live" | "replay"
    settings: Arc<RwLock<AppSettings>>,
    proxy_config: Arc<RwLock<ProxyConfigState>>,
    proxy_status: Arc<RwLock<ProxyAdapterStatus>>,
    proxy_live_events: Arc<Mutex<Vec<RawFlowEvent>>>,
    proxy_log_queue: Arc<Mutex<VecDeque<RawFlowEvent>>>,
    latest_frame: Arc<RwLock<Option<FlowSnapshotFrame>>>,
    recent_flows_index: Arc<RwLock<HashMap<String, TrafficLogEntry>>>,
    timeline_history: Arc<RwLock<Vec<TimelineBucket>>>,
    live_ledger: Arc<Mutex<DailyLedger>>,
    replay_ledger: Arc<Mutex<DailyLedger>>,
    runtime_telemetry: Arc<Mutex<RuntimeTelemetryState>>,
    rules_catalog: Arc<Vec<SemanticRuleInfo>>,
    log_store: Arc<TrafficLogStore>,
    firewall: Arc<FirewallManager>,
    frame_tx: broadcast::Sender<String>,
    wake_collector: Arc<Notify>,
}

#[derive(Clone, Debug)]
struct ProxyConfigState {
    endpoint: String,
    secret: Option<String>,
}

#[derive(Deserialize)]
struct AuthQuery {
    token: Option<String>,
}

#[derive(Deserialize)]
struct ExportQuery {
    format: Option<String>,
    q: Option<String>,
    policy: Option<PolicyAction>,
    kind: Option<LogEventKind>,
    process: Option<String>,
    risk_only: Option<bool>,
    token: Option<String>,
}

#[derive(Deserialize)]
struct ModeRequest {
    mode: String, // "live" | "replay"
}

fn load_settings(path: &FsPath) -> AppSettings {
    let mut settings = std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<AppSettings>(&raw).ok())
        .unwrap_or_default();
    settings.sanitize();
    settings
}

fn save_settings(path: &FsPath, settings: &AppSettings) -> anyhow::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(settings)?;
    std::fs::write(path, json)?;
    Ok(())
}

fn generate_boot_token() -> String {
    if let Ok(t) = std::env::var("FLOWLENS_TOKEN") {
        if !t.trim().is_empty() {
            return t.trim().to_string();
        }
    }
    let mut rng = rand::thread_rng();
    let bytes: [u8; 16] = rng.gen();
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

fn is_allowed_origin(headers: &HeaderMap) -> bool {
    let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()) else {
        return true;
    };
    is_allowed_origin_str(origin)
}

fn is_allowed_origin_str(origin: &str) -> bool {
    origin.starts_with("http://127.0.0.1")
        || origin.starts_with("http://localhost")
        || origin.starts_with("https://127.0.0.1")
        || origin.starts_with("https://localhost")
        || origin.starts_with("http://tauri.localhost")
        || origin.starts_with("https://tauri.localhost")
        || origin.starts_with("tauri://localhost")
}

fn check_auth(
    headers: &HeaderMap,
    query_token: Option<&str>,
    expected_token: &str,
) -> Result<(), (StatusCode, String)> {
    if !is_allowed_origin(headers) {
        return Err((
            StatusCode::FORBIDDEN,
            "Origin not allowed by FlowLens local security policy".to_string(),
        ));
    }
    let header_token = headers
        .get("x-flowlens-token")
        .and_then(|v| v.to_str().ok())
        .or_else(|| {
            headers
                .get(header::AUTHORIZATION)
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.strip_prefix("Bearer "))
        });
    let provided = header_token.or(query_token).unwrap_or("");
    if provided != expected_token {
        return Err((
            StatusCode::UNAUTHORIZED,
            "Invalid or missing FlowLens local token".to_string(),
        ));
    }
    Ok(())
}

fn build_router(state: AppState, static_dir: Option<PathBuf>) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(|origin: &HeaderValue, _| {
            origin.to_str().map(is_allowed_origin_str).unwrap_or(false)
        }))
        .allow_methods([Method::GET, Method::POST, Method::DELETE, Method::OPTIONS])
        .allow_headers([
            header::CONTENT_TYPE,
            header::AUTHORIZATION,
            HeaderName::from_static("x-flowlens-token"),
        ]);

    let api = Router::new()
        .route("/api/v1/health", get(handle_health))
        .route("/api/v1/snapshot", get(handle_snapshot))
        .route("/api/v1/timeline", get(handle_timeline))
        .route("/api/v1/settings", get(handle_get_settings).post(handle_save_settings))
        .route("/api/v1/stats/runtime", get(handle_runtime_stats))
        .route("/api/v1/totals/reset", post(handle_reset_totals))
        .route("/api/v1/logs", get(handle_logs_query))
        .route("/api/v1/logs/export", get(handle_logs_export))
        .route("/api/v1/logs/maintenance", post(handle_logs_maintenance))
        .route("/api/v1/rules", get(handle_rules))
        .route("/api/v1/mode", post(handle_set_mode))
        .route("/api/v1/elevate", post(handle_elevate))
        .route("/api/v1/shutdown", post(handle_shutdown))
        .route("/api/v1/proxy/config", post(handle_proxy_config))
        .route("/api/v1/firewall", get(handle_firewall_list))
        .route("/api/v1/firewall/block", post(handle_firewall_block))
        .route("/api/v1/firewall/{rule_name}", delete(handle_firewall_unblock))
        .route("/api/v1/ai/explain", post(handle_ai_explain))
        .route("/ws/stream", get(handle_ws_stream))
        .layer(cors)
        .with_state(state);

    if let Some(dir) = static_dir {
        if dir.exists() {
            let index = dir.join("index.html");
            return api.fallback_service(ServeDir::new(dir).fallback(ServeFile::new(index)));
        }
    }
    api
}

async fn handle_health(State(state): State<AppState>) -> impl IntoResponse {
    let mode = state.mode.read().await.clone();
    let proxy = state.proxy_status.read().await.clone();
    Json(serde_json::json!({
        "status": "ok",
        "service": "flowlens-server",
        "elevated": state.is_elevated,
        "mode": mode,
        "proxyConnected": proxy.connected,
        "proxyEndpoint": proxy.endpoint,
    }))
}

async fn handle_get_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(auth): Query<AuthQuery>,
) -> Response {
    if let Err(e) = check_auth(&headers, auth.token.as_deref(), &state.token) {
        return e.into_response();
    }
    let current = state.settings.read().await.clone();
    Json(current).into_response()
}

async fn handle_save_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(mut req): Json<AppSettings>,
) -> Response {
    if let Err(e) = check_auth(&headers, None, &state.token) {
        return e.into_response();
    }
    req.sanitize();
    if let Err(err) = save_settings(&state.settings_path, &req) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("保存设置失败: {}", err),
        )
            .into_response();
    }
    state.log_store.set_retention_days(req.log_retention_days);
    state
        .log_store
        .set_jsonl_archive_enabled(req.jsonl_archive_enabled);
    *state.settings.write().await = req.clone();
    state.wake_collector.notify_one();
    Json(req).into_response()
}

async fn handle_runtime_stats(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(auth): Query<AuthQuery>,
) -> Response {
    if let Err(e) = check_auth(&headers, auth.token.as_deref(), &state.token) {
        return e.into_response();
    }
    let mode = state.mode.read().await.clone();
    let (today_day, total_rx_bytes, total_tx_bytes, today_recorded_secs, recording_since_ms) =
        if mode == "replay" {
            let l = lock_or_recover(&state.replay_ledger);
            (
                l.day.clone(),
                l.total_rx,
                l.total_tx,
                l.recorded_secs(),
                l.recording_since_ms,
            )
        } else {
            let l = lock_or_recover(&state.live_ledger);
            (
                l.day.clone(),
                l.total_rx,
                l.total_tx,
                l.recorded_secs(),
                l.recording_since_ms,
            )
        };
    let tele = lock_or_recover(&state.runtime_telemetry).clone();
    let metrics = RuntimeMetrics {
        server_rss_mb: win_mem::current_rss_mb(),
        ui_clients: state.frame_tx.receiver_count(),
        is_background_mode: tele.is_background_mode,
        effective_interval_ms: tele.effective_interval_ms,
        today_recorded_secs,
        recording_since_ms,
        today_day,
        total_rx_bytes,
        total_tx_bytes,
        global_rx_bps: tele.global_rx_bps,
        global_tx_bps: tele.global_tx_bps,
        db_size_mb: state.log_store.db_size_mb(),
        log_row_count: state.log_store.log_row_count(),
    };
    Json(metrics).into_response()
}

async fn handle_reset_totals(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Err(e) = check_auth(&headers, None, &state.token) {
        return e.into_response();
    }
    let now_ms = Utc::now().timestamp_millis();
    let day = match state.log_store.reset_today_totals(now_ms) {
        Ok(d) => d,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("重置今日流量账本失败: {}", err),
            )
                .into_response();
        }
    };
    {
        let mut live = lock_or_recover(&state.live_ledger);
        live.reset(&day, now_ms);
    }
    {
        let mut replay = lock_or_recover(&state.replay_ledger);
        replay.reset(&day, now_ms);
    }
    if let Some(frame) = state.latest_frame.write().await.as_mut() {
        frame.total_rx_bytes = 0;
        frame.total_tx_bytes = 0;
        frame.today_recorded_secs = 0;
        frame.recording_since_ms = now_ms;
        for app in &mut frame.app_rankings {
            app.rx_bytes = 0;
            app.tx_bytes = 0;
        }
    }
    state.wake_collector.notify_one();
    Json(ResetTodayResponse {
        ok: true,
        today_day: day,
        recording_since_ms: now_ms,
        message: "已清零今日流量账本与各应用累计值，历史日期数据保持完整。".to_string(),
    })
    .into_response()
}

async fn handle_logs_maintenance(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Err(e) = check_auth(&headers, None, &state.token) {
        return e.into_response();
    }
    let retention_days = state.settings.read().await.log_retention_days;
    let store = state.log_store.clone();
    let task_res = tokio::task::spawn_blocking(move || {
        store.compact_and_prune(retention_days, MAINTENANCE_MAX_ROWS)
    })
    .await;

    match task_res {
        Ok(Ok(report)) => Json(report).into_response(),
        Ok(Err(err)) => (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
    }
}

async fn handle_snapshot(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(auth): Query<AuthQuery>,
) -> Response {
    if let Err(e) = check_auth(&headers, auth.token.as_deref(), &state.token) {
        return e.into_response();
    }
    state.wake_collector.notify_one();
    match state.latest_frame.read().await.clone() {
        Some(frame) => Json(frame).into_response(),
        None => (StatusCode::SERVICE_UNAVAILABLE, "Collector warming up").into_response(),
    }
}

async fn handle_timeline(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(auth): Query<AuthQuery>,
) -> Response {
    if let Err(e) = check_auth(&headers, auth.token.as_deref(), &state.token) {
        return e.into_response();
    }
    let list = state.timeline_history.read().await.clone();
    Json(list).into_response()
}

async fn handle_logs_query(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(params): Query<LogQueryParams>,
    Query(auth): Query<AuthQuery>,
) -> Response {
    if let Err(e) = check_auth(&headers, auth.token.as_deref(), &state.token) {
        return e.into_response();
    }
    match state.log_store.query(&params) {
        Ok(res) => Json(res).into_response(),
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
    }
}

async fn handle_logs_export(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<ExportQuery>,
) -> Response {
    if let Err(e) = check_auth(&headers, q.token.as_deref(), &state.token) {
        return e.into_response();
    }
    let fmt = q.format.as_deref().unwrap_or("csv");
    let query = LogQueryParams {
        q: q.q,
        policy: q.policy,
        kind: q.kind,
        process: q.process,
        risk_only: q.risk_only,
        ..Default::default()
    };
    match state.log_store.export(&query, fmt) {
        Ok((body, content_type)) => {
            let ext = match fmt {
                "jsonl" => "jsonl",
                "md" => "md",
                _ => "csv",
            };
            let mut resp_headers = HeaderMap::new();
            if let Ok(ct) = HeaderValue::from_str(content_type) {
                resp_headers.insert(header::CONTENT_TYPE, ct);
            }
            if let Ok(cd) =
                HeaderValue::from_str(&format!("attachment; filename=\"flowlens-audit.{}\"", ext))
            {
                resp_headers.insert(header::CONTENT_DISPOSITION, cd);
            }
            (resp_headers, body).into_response()
        }
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
    }
}

async fn handle_rules(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(auth): Query<AuthQuery>,
) -> Response {
    if let Err(e) = check_auth(&headers, auth.token.as_deref(), &state.token) {
        return e.into_response();
    }
    Json(state.rules_catalog.as_ref()).into_response()
}

async fn handle_set_mode(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<ModeRequest>,
) -> Response {
    if let Err(e) = check_auth(&headers, None, &state.token) {
        return e.into_response();
    }
    let next = if req.mode == "replay" {
        "replay".to_string()
    } else {
        "live".to_string()
    };
    *state.mode.write().await = next.clone();
    state.wake_collector.notify_one();
    Json(serde_json::json!({ "mode": next })).into_response()
}

/// Launches an elevated copy of `flowlens-server.exe` directly via Win32 `ShellExecuteW("runas")`
/// on the same port & token, then gracefully exits this unprivileged process so the elevated
/// collector seamlessly takes over without any PowerShell wrapper or redirected stdout pipe.
async fn handle_elevate(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Err(e) = check_auth(&headers, None, &state.token) {
        return e.into_response();
    }
    if state.is_elevated {
        return Json(serde_json::json!({ "alreadyElevated": true })).into_response();
    }

    #[cfg(windows)]
    {
        let Ok(exe_path) = std::env::current_exe() else {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                "无法定位 flowlens-server 可执行文件路径",
            )
                .into_response();
        };
        let root_dir = state.root_dir.clone();
        let params = build_elevated_args(&root_dir, state.port, &state.token);

        let spawn_res = tokio::task::spawn_blocking(move || {
            win_elevate::launch_elevated_native(&exe_path, &root_dir, &params)
        })
        .await;

        match spawn_res {
            Ok(Ok(())) => {
                tokio::spawn(async {
                    tokio::time::sleep(Duration::from_millis(350)).await;
                    std::process::exit(0);
                });
                Json(serde_json::json!({
                    "elevating": true,
                    "message": "已触发 Windows UAC 授权，确认后约 1.5 秒自动无缝重连至提权采集引擎。"
                }))
                .into_response()
            }
            Ok(Err(code)) => (
                StatusCode::BAD_REQUEST,
                format!(
                    "UAC 提权请求被取消或无法拉起管理员进程（错误码 {}）。",
                    code
                ),
            )
                .into_response(),
            Err(_) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                "提权启动任务异常中止，请重试。",
            )
                .into_response(),
        }
    }

    #[cfg(not(windows))]
    {
        (StatusCode::NOT_IMPLEMENTED, "仅 Windows 支持 UAC 提权").into_response()
    }
}

/// Gracefully flushes today's traffic ledger to SQLite and exits the collector process.
/// Allows the unprivileged desktop shell to cleanly stop or restart an elevated collector
/// without relying on `taskkill` (which fails with Access Denied across privilege levels).
async fn handle_shutdown(State(state): State<AppState>, headers: HeaderMap) -> Response {
    if let Err(e) = check_auth(&headers, None, &state.token) {
        return e.into_response();
    }
    {
        let live = lock_or_recover(&state.live_ledger);
        let _ = state.log_store.save_totals_for_day(
            &live.day,
            live.total_rx,
            live.total_tx,
            live.recorded_secs(),
            live.recording_since_ms,
            &live.per_app,
        );
    }
    tokio::spawn(async {
        tokio::time::sleep(Duration::from_millis(120)).await;
        std::process::exit(0);
    });
    Json(serde_json::json!({ "shuttingDown": true })).into_response()
}

async fn handle_proxy_config(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<ProxyConfigRequest>,
) -> Response {
    if let Err(e) = check_auth(&headers, None, &state.token) {
        return e.into_response();
    }
    let endpoint = req.endpoint.trim().trim_end_matches('/').to_string();
    {
        let mut cfg = state.proxy_config.write().await;
        cfg.endpoint = endpoint.clone();
        cfg.secret = req.secret.clone();
    }
    Json(serde_json::json!({ "updated": true, "endpoint": endpoint })).into_response()
}

async fn handle_firewall_list(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(auth): Query<AuthQuery>,
) -> Response {
    if let Err(e) = check_auth(&headers, auth.token.as_deref(), &state.token) {
        return e.into_response();
    }
    Json(state.firewall.list_rules()).into_response()
}

async fn handle_firewall_block(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<BlockProcessRequest>,
) -> Response {
    if let Err(e) = check_auth(&headers, None, &state.token) {
        return e.into_response();
    }
    match state.firewall.block_process(&req) {
        Ok(rule) => {
            let audit = TrafficLogEntry {
                id: format!("audit-block-{}", Utc::now().timestamp_millis()),
                timestamp_ms: Utc::now().timestamp_millis(),
                kind: LogEventKind::Action,
                protocol: Protocol::Tcp,
                status: FlowStatus::Rejected,
                policy_action: PolicyAction::Reject,
                route_channel: "系统防火墙阻断".to_string(),
                proxy_node: None,
                matched_rule: Some(rule.rule_name.clone()),
                matched_rule_summary: Some("可逆出站阻断规则".to_string()),
                process: ProcessIdentity {
                    pid: 0,
                    name: rule.process_name.clone(),
                    display_name: rule.process_name.clone(),
                    exe_path: Some(rule.exe_path.clone()),
                    parent_name: None,
                    svchost_service: None,
                    signer: None,
                    signed: false,
                    icon_key: "shield".to_string(),
                },
                local_addr: "127.0.0.1".to_string(),
                local_port: 0,
                remote_host: "ALL_OUTBOUND".to_string(),
                remote_ip: "0.0.0.0".to_string(),
                remote_port: 0,
                service_name: "防火墙出站阻断".to_string(),
                category: SemanticCategory::SystemTelemetry,
                human_summary: format!(
                    "已为 {} 写入可逆防火墙阻断规则 {}",
                    rule.process_name, rule.rule_name
                ),
                rx_bytes: 0,
                tx_bytes: 0,
                rx_bps: 0,
                tx_bps: 0,
                duration_ms: 0,
                geo: GeoInfo {
                    country_code: "LAN".to_string(),
                    country_name: "本机防护".to_string(),
                    city: None,
                    asn: None,
                    lat: 31.23,
                    lon: 121.47,
                },
                proxy_geo: None,
                risk_level: RiskLevel::Normal,
                risk_reasons: vec![],
            };
            let _ = state.log_store.append_batch(&[audit]);
            Json(rule).into_response()
        }
        Err(err) => (StatusCode::BAD_REQUEST, err.to_string()).into_response(),
    }
}

async fn handle_firewall_unblock(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(rule_name): Path<String>,
) -> Response {
    if let Err(e) = check_auth(&headers, None, &state.token) {
        return e.into_response();
    }
    match state.firewall.unblock_rule(&rule_name) {
        Ok(removed) => Json(serde_json::json!({ "removed": removed, "ruleName": rule_name }))
            .into_response(),
        Err(err) => (StatusCode::BAD_REQUEST, err.to_string()).into_response(),
    }
}

async fn handle_ai_explain(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<AiExplainRequest>,
) -> Response {
    if let Err(e) = check_auth(&headers, None, &state.token) {
        return e.into_response();
    }
    let entry_opt = state.recent_flows_index.read().await.get(&req.flow_id).cloned();
    let Some(entry) = entry_opt else {
        return (StatusCode::NOT_FOUND, "Flow record not found in active index").into_response();
    };
    match explain_flow(&entry, &req).await {
        Ok(resp) => Json(resp).into_response(),
        Err(err) => (StatusCode::INTERNAL_SERVER_ERROR, err.to_string()).into_response(),
    }
}

async fn handle_ws_stream(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(auth): Query<AuthQuery>,
) -> Response {
    if let Err(e) = check_auth(&headers, auth.token.as_deref(), &state.token) {
        return e.into_response();
    }
    ws.on_upgrade(move |socket| ws_client_loop(socket, state))
}

async fn ws_client_loop(mut socket: WebSocket, state: AppState) {
    let mut rx = state.frame_tx.subscribe();
    // Immediately wake collector out of background sleep when a UI client attaches.
    state.wake_collector.notify_one();

    if let Some(frame) = state.latest_frame.read().await.clone() {
        if let Ok(json) = serde_json::to_string(&frame) {
            let _ = socket.send(Message::Text(json.into())).await;
        }
    }

    loop {
        tokio::select! {
            msg = rx.recv() => {
                match msg {
                    Ok(json) => {
                        if socket.send(Message::Text(json.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(_) => break,
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(Message::Ping(p))) => {
                        let _ = socket.send(Message::Pong(p)).await;
                    }
                    _ => {}
                }
            }
        }
    }
}

/// Spawns dual-channel Clash Verge / Mihomo listener (`WS /logs` + adaptive `/connections`).
fn spawn_proxy_watcher(state: AppState) {
    tokio::spawn(async move {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        let mut prev_bytes: HashMap<String, (u64, u64)> = HashMap::new();
        let candidates = [
            "http://127.0.0.1:9097",
            "http://127.0.0.1:9090",
            "http://127.0.0.1:9091",
        ];

        loop {
            let cfg = state.proxy_config.read().await.clone();
            let mut active_endpoint: Option<String> = None;

            let probe_list: Vec<String> = if !cfg.endpoint.is_empty() {
                vec![cfg.endpoint.clone()]
            } else {
                candidates.iter().map(|s| s.to_string()).collect()
            };

            for ep in probe_list {
                let url = format!("{}/version", ep);
                let mut req = client.get(&url);
                if let Some(secret) = cfg.secret.as_deref().filter(|s| !s.is_empty()) {
                    req = req.bearer_auth(secret);
                }
                if let Ok(resp) = req.send().await {
                    if resp.status().is_success() {
                        active_endpoint = Some(ep);
                        break;
                    }
                }
            }

            if let Some(ep) = active_endpoint {
                {
                    let mut st = state.proxy_status.write().await;
                    st.connected = true;
                    st.provider = "Clash Verge / Mihomo".to_string();
                    st.endpoint = ep.clone();
                    st.last_error = None;
                }

                let ws_logs_url = format!(
                    "{}/logs?level=info{}",
                    ep.replacen("http://", "ws://", 1),
                    cfg.secret
                        .as_deref()
                        .filter(|s| !s.is_empty())
                        .map(|s| format!("&token={}", s))
                        .unwrap_or_default()
                );
                let log_queue = state.proxy_log_queue.clone();
                let logs_task = tokio::spawn(async move {
                    if let Ok((mut ws_stream, _)) =
                        tokio_tungstenite::connect_async(&ws_logs_url).await
                    {
                        while let Some(Ok(msg)) = ws_stream.next().await {
                            if let tokio_tungstenite::tungstenite::Message::Text(txt) = msg {
                                if let Ok(parsed) = serde_json::from_str::<ClashLogMessage>(&txt) {
                                    if let Some(ev) = parse_clash_log_line(
                                        &parsed.payload,
                                        Utc::now().timestamp_millis(),
                                    ) {
                                        let mut q = lock_or_recover(&log_queue);
                                        q.push_back(ev);
                                        while q.len() > 200 {
                                            q.pop_front();
                                        }
                                    }
                                }
                            }
                        }
                    }
                });

                let conn_url = format!("{}/connections", ep);
                let mut last_poll = Instant::now();
                loop {
                    let poll_dt = last_poll.elapsed().as_secs_f64().clamp(0.15, 15.0);
                    last_poll = Instant::now();
                    let mut req = client.get(&conn_url);
                    if let Some(secret) = cfg.secret.as_deref().filter(|s| !s.is_empty()) {
                        req = req.bearer_auth(secret);
                    }
                    match req.send().await {
                        Ok(resp) if resp.status().is_success() => {
                            if let Ok(snap) = resp.json::<ClashConnectionsSnapshot>().await {
                                let events =
                                    diff_clash_connections(&snap, &mut prev_bytes, poll_dt);
                                let count = events.len() as u32;
                                {
                                    let mut guard = lock_or_recover(&state.proxy_live_events);
                                    *guard = events;
                                }
                                state.proxy_status.write().await.active_proxied_flows = count;
                            }
                        }
                        _ => {
                            logs_task.abort();
                            break;
                        }
                    }
                    let new_ep = state.proxy_config.read().await.endpoint.clone();
                    if !new_ep.is_empty() && new_ep != ep {
                        logs_task.abort();
                        break;
                    }
                    let poll_ms = {
                        let s = state.settings.read().await;
                        if state.frame_tx.receiver_count() > 0 {
                            s.active_interval_ms
                        } else {
                            s.background_interval_ms
                        }
                    };
                    tokio::time::sleep(Duration::from_millis(poll_ms)).await;
                }
            } else {
                {
                    let mut st = state.proxy_status.write().await;
                    st.connected = false;
                    st.active_proxied_flows = 0;
                    st.last_error = Some(
                        "未检测到本地代理控制面（可在代理设置中手动指定地址与密钥）".to_string(),
                    );
                }
                lock_or_recover(&state.proxy_live_events).clear();
                tokio::time::sleep(Duration::from_secs(6)).await;
            }
        }
    });
}

/// Spawns adaptive collector, enrichment, honest daily ledger, throttled logger, and broadcast loop.
fn spawn_collector_loop(state: AppState, rules_dir: PathBuf) {
    tokio::spawn(async move {
        let mut pipeline = EnrichmentPipeline::new(&rules_dir);
        let mut aggregator = FlowAggregator::new();
        let mut simulator = ReplaySimulator::new();
        let mut win_live = WindowsLiveCollector::new(state.is_elevated);
        let mut tick_count: u64 = 0;
        // Maps flow_id -> (last_seen_ms, last_persisted_ms)
        let mut seen_live_ids: HashMap<String, (i64, i64)> = HashMap::new();
        let mut anomaly_persist_ms: HashMap<String, i64> = HashMap::new();
        let mut recent_ring: VecDeque<TrafficLogEntry> = VecDeque::with_capacity(120);
        let self_pid = std::process::id();
        let self_port = state.port;

        let mut last_mode = state.mode.read().await.clone();
        let mut last_tick = Instant::now();
        let mut last_db_flush = Instant::now();
        let mut last_prune = Instant::now();
        let mut was_background = false;

        loop {
            tick_count += 1;
            let now_inst = Instant::now();
            let dt_secs = if tick_count == 1 {
                0.5
            } else {
                now_inst.duration_since(last_tick).as_secs_f64().clamp(0.1, 15.0)
            };
            last_tick = now_inst;
            let now_ms = Utc::now().timestamp_millis();
            let today_str = Local::now().format("%Y-%m-%d").to_string();

            let settings_snap = state.settings.read().await.clone();
            let ui_clients = state.frame_tx.receiver_count();
            let is_background = tick_count > 1 && ui_clients == 0;
            let effective_interval_ms = if is_background {
                settings_snap.background_interval_ms
            } else {
                settings_snap.active_interval_ms
            };

            // Transitioning into idle background mode -> flush ledger + trim Windows working set once.
            if !was_background && is_background {
                {
                    let live = lock_or_recover(&state.live_ledger);
                    let _ = state.log_store.save_totals_for_day(
                        &live.day,
                        live.total_rx,
                        live.total_tx,
                        live.recorded_secs(),
                        live.recording_since_ms,
                        &live.per_app,
                    );
                }
                last_db_flush = Instant::now();
                win_mem::trim_working_set();
            }
            was_background = is_background;

            let mode_str = state.mode.read().await.clone();
            if mode_str != last_mode {
                recent_ring.clear();
                last_mode = mode_str.clone();
            }

            // Collect raw events and mark which ones should be persisted (throttled checkpoint = 60s).
            let (collector_mode, tagged_raw): (CollectorMode, Vec<(RawFlowEvent, bool)>) =
                if mode_str == "replay" {
                    let batch = simulator.next_batch();
                    let tagged = batch
                        .into_iter()
                        .map(|ev| {
                            let prev = seen_live_ids.get(&ev.id).copied();
                            let is_new = prev.is_none();
                            let last_persisted = prev.map(|p| p.1).unwrap_or(0);
                            let should_persist = is_new
                                || ev.kind != LogEventKind::FlowEvent
                                || ev.status == FlowStatus::Rejected
                                || (now_ms - last_persisted >= ACTIVE_CHECKPOINT_INTERVAL_MS
                                    && (ev.rx_bps + ev.tx_bps) > 25_000);
                            let next_persisted = if should_persist {
                                now_ms
                            } else {
                                last_persisted
                            };
                            seen_live_ids.insert(ev.id.clone(), (now_ms, next_persisted));
                            (ev, should_persist)
                        })
                        .collect();
                    (CollectorMode::ReplayMock, tagged)
                } else {
                    let mut combined: Vec<(RawFlowEvent, bool)> = Vec::new();

                    // 1. Drain instant Clash `/logs` events (captures REJECT & match rules immediately!)
                    {
                        let mut q = lock_or_recover(&state.proxy_log_queue);
                        while let Some(ev) = q.pop_front() {
                            combined.push((ev, true));
                        }
                    }

                    // 2. Include active Clash `/connections` with exact Rx/Tx bytes
                    let proxy_conns = lock_or_recover(&state.proxy_live_events).clone();
                    let mut proxied_ports = HashSet::new();
                    for pc in proxy_conns {
                        if pc.local_port > 0 {
                            proxied_ports.insert(pc.local_port);
                        }
                        let prev = seen_live_ids.get(&pc.id).copied();
                        let is_new = prev.is_none();
                        let last_persisted = prev.map(|p| p.1).unwrap_or(0);
                        let is_rejected = pc.status == FlowStatus::Rejected
                            || pc.policy_action == Some(PolicyAction::Reject);
                        let should_persist = is_new
                            || is_rejected
                            || (now_ms - last_persisted >= ACTIVE_CHECKPOINT_INTERVAL_MS
                                && (pc.rx_bps + pc.tx_bps) > 25_000);
                        let next_persisted = if should_persist {
                            now_ms
                        } else {
                            last_persisted
                        };
                        seen_live_ids.insert(pc.id.clone(), (now_ms, next_persisted));
                        combined.push((pc, should_persist));
                    }

                    // 3. Include Windows live sockets + ETW + TCP EStats bytes + Win32 DNS cache
                    let sockets = win_live.snapshot(dt_secs);
                    for sock in sockets {
                        if sock.pid == self_pid {
                            continue;
                        }
                        let is_self_loopback = (sock.local_addr == "127.0.0.1"
                            || sock.remote_ip == "127.0.0.1")
                            && (sock.local_port == self_port || sock.remote_port == self_port);
                        if is_self_loopback {
                            continue;
                        }
                        if sock.local_port > 0 && proxied_ports.contains(&sock.local_port) {
                            continue;
                        }
                        let prev = seen_live_ids.get(&sock.id).copied();
                        let is_new = prev.is_none();
                        let last_persisted = prev.map(|p| p.1).unwrap_or(0);
                        let should_persist = is_new
                            || (now_ms - last_persisted >= ACTIVE_CHECKPOINT_INTERVAL_MS
                                && (sock.rx_bps + sock.tx_bps) > 25_000);
                        let next_persisted = if should_persist {
                            now_ms
                        } else {
                            last_persisted
                        };
                        seen_live_ids.insert(sock.id.clone(), (now_ms, next_persisted));
                        combined.push((sock, should_persist));
                    }

                    if tick_count % 30 == 0 {
                        seen_live_ids.retain(|_, (ts, _)| now_ms - *ts < 120_000);
                        anomaly_persist_ms.retain(|_, ts| now_ms - *ts < 120_000);
                    }

                    let c_mode = if state.is_elevated || win_live.etw_active() {
                        CollectorMode::EtwElevated
                    } else {
                        CollectorMode::IpHelperFallback
                    };
                    (c_mode, combined)
                };

            // Demand-driven process table refresh: only queries unknown PIDs immediately, full scan every 30s.
            let raw_pids: Vec<u32> = tagged_raw.iter().map(|(raw, _)| raw.pid).collect();
            pipeline.inspector.refresh_for_pids(&raw_pids);

            // Enrich each raw event ONCE and select persistence candidates (including throttled anomalies).
            let mut enriched: Vec<TrafficLogEntry> = Vec::with_capacity(tagged_raw.len());
            let mut enriched_persist: Vec<TrafficLogEntry> = Vec::new();
            for (raw, base_persist) in tagged_raw {
                let entry = pipeline.enrich_event(raw);
                let mut should_persist = base_persist;
                if !should_persist && entry.risk_level >= RiskLevel::High {
                    let last_anom = anomaly_persist_ms.get(&entry.id).copied().unwrap_or(0);
                    if now_ms - last_anom >= ANOMALY_PERSIST_COOLDOWN_MS {
                        should_persist = true;
                        anomaly_persist_ms.insert(entry.id.clone(), now_ms);
                    }
                }
                if should_persist {
                    enriched_persist.push(entry.clone());
                }
                enriched.push(entry);
            }

            if !enriched_persist.is_empty() {
                if let Err(err) = state.log_store.append_batch(&enriched_persist) {
                    tracing::warn!("failed to append traffic logs: {}", err);
                }
                for item in &enriched_persist {
                    recent_ring.push_front(item.clone());
                    while recent_ring.len() > 120 {
                        recent_ring.pop_back();
                    }
                }
            }

            // Honest daily ledger update (exact dt_secs + automatic local midnight rollover).
            let (
                global_rx_bps,
                global_tx_bps,
                total_rx_bytes,
                total_tx_bytes,
                today_recorded_secs,
                recording_since_ms,
                active_app_totals,
                active_app_meta,
            ) = if mode_str == "replay" {
                let mut replay = lock_or_recover(&state.replay_ledger);
                replay.check_midnight_rollover(&today_str, now_ms, None);
                let (grx, gtx) = replay.accumulate_tick(&enriched, dt_secs);
                (
                    grx,
                    gtx,
                    replay.total_rx,
                    replay.total_tx,
                    replay.recorded_secs(),
                    replay.recording_since_ms,
                    if is_background {
                        HashMap::new()
                    } else {
                        replay.per_app.clone()
                    },
                    if is_background {
                        HashMap::new()
                    } else {
                        replay.app_meta.clone()
                    },
                )
            } else {
                let mut live = lock_or_recover(&state.live_ledger);
                live.check_midnight_rollover(&today_str, now_ms, Some(&state.log_store));
                let (grx, gtx) = live.accumulate_tick(&enriched, dt_secs);

                let flush_every = if is_background {
                    Duration::from_secs(15)
                } else {
                    Duration::from_secs(5)
                };
                if last_db_flush.elapsed() >= flush_every {
                    let _ = state.log_store.save_totals_for_day(
                        &live.day,
                        live.total_rx,
                        live.total_tx,
                        live.recorded_secs(),
                        live.recording_since_ms,
                        &live.per_app,
                    );
                    last_db_flush = Instant::now();
                }

                (
                    grx,
                    gtx,
                    live.total_rx,
                    live.total_tx,
                    live.recorded_secs(),
                    live.recording_since_ms,
                    if is_background {
                        HashMap::new()
                    } else {
                        live.per_app.clone()
                    },
                    if is_background {
                        HashMap::new()
                    } else {
                        live.app_meta.clone()
                    },
                )
            };

            // Update lightweight runtime telemetry for `/api/v1/stats/runtime` & tray tooltip.
            {
                let mut tele = lock_or_recover(&state.runtime_telemetry);
                tele.is_background_mode = is_background;
                tele.effective_interval_ms = effective_interval_ms;
                tele.global_rx_bps = global_rx_bps;
                tele.global_tx_bps = global_tx_bps;
            }

            // Periodic background DB pruning (~every 15 minutes).
            if last_prune.elapsed() >= Duration::from_secs(900) {
                let _ = state.log_store.prune_old();
                last_prune = Instant::now();
            }

            // Ultra-lightweight background mode: skip Sankey/Globe/Rankings/JSON serialization completely!
            if !is_background {
                {
                    let mut index = state.recent_flows_index.write().await;
                    for item in &enriched {
                        index.insert(item.id.clone(), item.clone());
                    }
                    for item in &enriched_persist {
                        index.insert(item.id.clone(), item.clone());
                    }
                    if index.len() > 1500 {
                        index.clear();
                        for item in &enriched {
                            index.insert(item.id.clone(), item.clone());
                        }
                    }
                }

                let (sankey, timeline_point, globe_arcs) =
                    aggregator.build_frame_components(now_ms, &enriched);

                // Build honest per-application ranking table strictly from today's observed totals
                // (NO historical socket `max(e.rx_bytes)` leak!) + merge today's idle apps!
                let mut app_map: HashMap<String, AppTrafficSummary> = HashMap::new();
                for e in &enriched {
                    let key = e.process.name.to_ascii_lowercase();
                    let (cum_rx, cum_tx) = active_app_totals.get(&key).copied().unwrap_or((0, 0));
                    let entry = app_map.entry(key).or_insert_with(|| AppTrafficSummary {
                        process_name: e.process.name.clone(),
                        display_name: e.process.display_name.clone(),
                        icon_key: e.process.icon_key.clone(),
                        signer: e.process.signer.clone(),
                        signed: e.process.signed,
                        svchost_service: e.process.svchost_service.clone(),
                        rx_bps: 0,
                        tx_bps: 0,
                        rx_bytes: cum_rx,
                        tx_bytes: cum_tx,
                        active_flows: 0,
                        proxy_count: 0,
                        direct_count: 0,
                        reject_count: 0,
                        high_risk: false,
                    });
                    entry.rx_bps = entry.rx_bps.saturating_add(e.rx_bps);
                    entry.tx_bps = entry.tx_bps.saturating_add(e.tx_bps);
                    entry.active_flows += 1;
                    match e.policy_action {
                        PolicyAction::Proxy => entry.proxy_count += 1,
                        PolicyAction::Direct => entry.direct_count += 1,
                        PolicyAction::Reject => entry.reject_count += 1,
                        PolicyAction::Local => {}
                    }
                    if e.risk_level == RiskLevel::High {
                        entry.high_risk = true;
                    }
                }

                // Merge idle apps from today's ledger so closed apps remain visible in cumulative rankings.
                for (key, &(cum_rx, cum_tx)) in &active_app_totals {
                    if app_map.contains_key(key) || (cum_rx == 0 && cum_tx == 0) {
                        continue;
                    }
                    let summary = if let Some(meta) = active_app_meta.get(key) {
                        AppTrafficSummary {
                            process_name: meta.process_name.clone(),
                            display_name: meta.display_name.clone(),
                            icon_key: meta.icon_key.clone(),
                            signer: meta.signer.clone(),
                            signed: meta.signed,
                            svchost_service: meta.svchost_service.clone(),
                            rx_bps: 0,
                            tx_bps: 0,
                            rx_bytes: cum_rx,
                            tx_bytes: cum_tx,
                            active_flows: 0,
                            proxy_count: 0,
                            direct_count: 0,
                            reject_count: 0,
                            high_risk: false,
                        }
                    } else {
                        let synth = pipeline.inspector.inspect_by_name(key);
                        AppTrafficSummary {
                            process_name: synth.name,
                            display_name: synth.display_name,
                            icon_key: synth.icon_key,
                            signer: synth.signer,
                            signed: synth.signed,
                            svchost_service: synth.svchost_service,
                            rx_bps: 0,
                            tx_bps: 0,
                            rx_bytes: cum_rx,
                            tx_bytes: cum_tx,
                            active_flows: 0,
                            proxy_count: 0,
                            direct_count: 0,
                            reject_count: 0,
                            high_risk: false,
                        }
                    };
                    app_map.insert(key.clone(), summary);
                }

                let mut app_rankings: Vec<AppTrafficSummary> = app_map.into_values().collect();
                app_rankings.sort_by(|a, b| {
                    (b.rx_bps + b.tx_bps)
                        .cmp(&(a.rx_bps + a.tx_bps))
                        .then_with(|| (b.rx_bytes + b.tx_bytes).cmp(&(a.rx_bytes + a.tx_bytes)))
                        .then_with(|| b.active_flows.cmp(&a.active_flows))
                });
                app_rankings.truncate(MAX_APP_RANKINGS);

                let proxy_status = state.proxy_status.read().await.clone();
                let rejected_last_min = recent_ring
                    .iter()
                    .filter(|e| {
                        e.policy_action == PolicyAction::Reject
                            && now_ms - e.timestamp_ms <= 60_000
                    })
                    .count() as u32;

                let recent_logs: Vec<TrafficLogEntry> = if recent_ring.is_empty() {
                    enriched.iter().take(45).cloned().collect()
                } else {
                    recent_ring.iter().take(45).cloned().collect()
                };

                let frame = FlowSnapshotFrame {
                    timestamp_ms: now_ms,
                    mode: collector_mode,
                    is_elevated: state.is_elevated,
                    proxy_status,
                    global_rx_bps: timeline_point.rx_bps,
                    global_tx_bps: timeline_point.tx_bps,
                    total_rx_bytes,
                    total_tx_bytes,
                    today_recorded_secs,
                    recording_since_ms,
                    is_background_optimized: true,
                    active_connections: enriched.len() as u32,
                    active_anomalies: timeline_point.anomaly_count,
                    rejected_last_min,
                    app_rankings,
                    sankey,
                    timeline_point,
                    globe_arcs,
                    recent_logs,
                };

                *state.timeline_history.write().await = aggregator.timeline_history.clone();
                *state.latest_frame.write().await = Some(frame.clone());

                if ui_clients > 0 {
                    if let Ok(json) = serde_json::to_string(&frame) {
                        let _ = state.frame_tx.send(json);
                    }
                }
            }

            tokio::select! {
                _ = tokio::time::sleep(Duration::from_millis(effective_interval_ms)) => {}
                _ = state.wake_collector.notified() => {}
            }
        }
    });
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "flowlens_server=info".into()),
        )
        .init();

    let args: Vec<String> = std::env::args().collect();
    let arg_val = |flag: &str| -> Option<String> {
        args.windows(2)
            .find(|w| w[0] == flag)
            .map(|w| w[1].clone())
            .filter(|v| !v.trim().is_empty())
    };

    let root_dir = arg_val("--root")
        .or_else(|| std::env::var("FLOWLENS_ROOT").ok())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            if let Ok(exe) = std::env::current_exe() {
                if let Some(dir) = exe.parent() {
                    if dir.join("rules").join("builtin").exists() {
                        return dir.to_path_buf();
                    }
                }
            }
            std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
        });

    let rules_dir = root_dir.join("rules").join("builtin");
    let data_dir = root_dir.join("data");
    let db_path = data_dir.join("flowlens.db");
    let logs_dir = data_dir.join("logs");
    let settings_path = data_dir.join("settings.json");
    let fw_state_path = data_dir.join("firewall-rules.json");
    let static_dir = root_dir.join("apps").join("web").join("dist");

    let initial_mode = arg_val("--mode")
        .or_else(|| std::env::var("FLOWLENS_MODE").ok())
        .unwrap_or_else(|| "live".to_string());
    let token = arg_val("--token").unwrap_or_else(generate_boot_token);
    let port: u16 = arg_val("--port")
        .or_else(|| std::env::var("FLOWLENS_PORT").ok())
        .and_then(|s| s.parse().ok())
        .unwrap_or(17920);

    let initial_settings = load_settings(&settings_path);
    let pipeline_boot = EnrichmentPipeline::new(&rules_dir);
    let rules_catalog = Arc::new(pipeline_boot.rules.list_rules().to_vec());
    let log_store = Arc::new(
        match TrafficLogStore::open(&db_path, &logs_dir, initial_settings.log_retention_days) {
            Ok(store) => store,
            Err(err) => {
                append_startup_error_log(
                    &root_dir,
                    &format!("TrafficLogStore::open failed: {err:#}"),
                );
                return Err(err);
            }
        },
    );
    log_store.set_jsonl_archive_enabled(initial_settings.jsonl_archive_enabled);

    let now_ms = Utc::now().timestamp_millis();
    let today_str = Local::now().format("%Y-%m-%d").to_string();
    let live_ledger = Arc::new(Mutex::new(DailyLedger::from_store(&log_store, now_ms)));
    let replay_ledger = Arc::new(Mutex::new(DailyLedger::new_empty(today_str, now_ms)));
    let runtime_telemetry = Arc::new(Mutex::new(RuntimeTelemetryState {
        is_background_mode: false,
        effective_interval_ms: initial_settings.active_interval_ms,
        global_rx_bps: 0,
        global_tx_bps: 0,
    }));

    let firewall = Arc::new(FirewallManager::open(&fw_state_path));
    let (frame_tx, _) = broadcast::channel::<String>(32);

    let state = AppState {
        token: token.clone(),
        port,
        root_dir: root_dir.clone(),
        settings_path,
        is_elevated: is_process_elevated(),
        mode: Arc::new(RwLock::new(initial_mode.clone())),
        settings: Arc::new(RwLock::new(initial_settings)),
        proxy_config: Arc::new(RwLock::new(ProxyConfigState {
            endpoint: std::env::var("FLOWLENS_PROXY_ENDPOINT").unwrap_or_default(),
            secret: std::env::var("FLOWLENS_PROXY_SECRET").ok(),
        })),
        proxy_status: Arc::new(RwLock::new(ProxyAdapterStatus {
            connected: false,
            provider: "Clash Verge / Mihomo".to_string(),
            endpoint: "auto".to_string(),
            active_proxied_flows: 0,
            last_error: None,
        })),
        proxy_live_events: Arc::new(Mutex::new(Vec::new())),
        proxy_log_queue: Arc::new(Mutex::new(VecDeque::new())),
        latest_frame: Arc::new(RwLock::new(None)),
        recent_flows_index: Arc::new(RwLock::new(HashMap::new())),
        timeline_history: Arc::new(RwLock::new(Vec::new())),
        live_ledger,
        replay_ledger,
        runtime_telemetry,
        rules_catalog,
        log_store,
        firewall,
        frame_tx,
        wake_collector: Arc::new(Notify::new()),
    };

    spawn_proxy_watcher(state.clone());
    spawn_collector_loop(state.clone(), rules_dir);

    let app = build_router(state, Some(static_dir));
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    tracing::info!(
        "FlowLens local server listening on http://{} (mode={}, elevated={}, token={})",
        addr,
        initial_mode,
        is_process_elevated(),
        token
    );
    {
        use std::io::Write;
        let _ = writeln!(std::io::stdout(), "FLOWLENS_READY http://{}?token={}", addr, token);
    }

    let mut listener = None;
    let mut last_err = None;
    for _ in 0..24 {
        match tokio::net::TcpListener::bind(addr).await {
            Ok(l) => {
                listener = Some(l);
                break;
            }
            Err(e) => {
                last_err = Some(e);
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        }
    }
    let listener = match listener {
        Some(l) => l,
        None => {
            let err = last_err
                .map(anyhow::Error::from)
                .unwrap_or_else(|| anyhow::anyhow!("Failed to bind local address {}", addr));
            append_startup_error_log(&root_dir, &format!("TcpListener::bind({addr}) failed: {err:#}"));
            return Err(err);
        }
    };
    if let Err(err) = axum::serve(listener, app).await {
        append_startup_error_log(&root_dir, &format!("axum::serve failed: {err:#}"));
        return Err(err.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_entry(proc_name: &str, rx_bps: u64, tx_bps: u64) -> TrafficLogEntry {
        TrafficLogEntry {
            id: format!("t-{}", proc_name),
            timestamp_ms: 1_700_000_000_000,
            kind: LogEventKind::FlowEvent,
            protocol: Protocol::Tcp,
            status: FlowStatus::Active,
            policy_action: PolicyAction::Direct,
            route_channel: "直连网卡".to_string(),
            proxy_node: None,
            matched_rule: None,
            matched_rule_summary: None,
            process: ProcessIdentity {
                pid: 100,
                name: proc_name.to_string(),
                display_name: proc_name.to_string(),
                exe_path: None,
                parent_name: None,
                svchost_service: None,
                signer: Some("Test".to_string()),
                signed: true,
                icon_key: "app".to_string(),
            },
            local_addr: "127.0.0.1".to_string(),
            local_port: 50000,
            remote_host: "example.com".to_string(),
            remote_ip: "93.184.216.34".to_string(),
            remote_port: 443,
            service_name: "Example".to_string(),
            category: SemanticCategory::WebBrowsing,
            human_summary: "test".to_string(),
            rx_bytes: 999_999_999, // simulated historical socket total that must NOT leak
            tx_bytes: 888_888_888,
            rx_bps,
            tx_bps,
            duration_ms: 1000,
            geo: GeoInfo {
                country_code: "US".to_string(),
                country_name: "美国".to_string(),
                city: None,
                asn: None,
                lat: 37.7,
                lon: -122.4,
            },
            proxy_geo: None,
            risk_level: RiskLevel::Normal,
            risk_reasons: vec![],
        }
    }

    #[test]
    fn rejects_invalid_token_and_foreign_origin() {
        let mut bad_origin = HeaderMap::new();
        bad_origin.insert(header::ORIGIN, "https://evil.example.com".parse().unwrap());
        let err = check_auth(&bad_origin, Some("secret123"), "secret123").unwrap_err();
        assert_eq!(err.0, StatusCode::FORBIDDEN);

        let good_origin = HeaderMap::new();
        let err2 = check_auth(&good_origin, Some("wrong"), "secret123").unwrap_err();
        assert_eq!(err2.0, StatusCode::UNAUTHORIZED);

        assert!(check_auth(&good_origin, Some("secret123"), "secret123").is_ok());
    }

    #[test]
    fn settings_persistence_and_sanitization_roundtrip() {
        let tmp = std::env::temp_dir().join(format!(
            "flowlens_settings_test_{}",
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let path = tmp.join("settings.json");

        // Missing file yields canonical Precision White defaults.
        let defaults = load_settings(&path);
        assert_eq!(defaults, AppSettings::default());
        assert_eq!(defaults.theme, "light");
        assert_eq!(defaults.active_interval_ms, 1000);
        assert_eq!(defaults.background_interval_ms, 2000);
        assert!(!defaults.jsonl_archive_enabled);

        let mut custom = AppSettings {
            theme: "invalid-theme".to_string(),
            rate_unit: "bits".to_string(),
            motion_mode: "minimal".to_string(),
            ecg_smoothing: "calm".to_string(),
            active_interval_ms: 50, // clamped to 250
            background_interval_ms: 5000,
            close_to_tray: true,
            tray_destroy_webview: false,
            launch_at_startup: true,
            log_retention_days: 999, // clamped to 90
            jsonl_archive_enabled: true,
        };
        custom.sanitize();
        save_settings(&path, &custom).expect("save settings");

        let loaded = load_settings(&path);
        assert_eq!(loaded.theme, "light");
        assert_eq!(loaded.rate_unit, "bits");
        assert_eq!(loaded.motion_mode, "minimal");
        assert_eq!(loaded.ecg_smoothing, "calm");
        assert_eq!(loaded.active_interval_ms, 250);
        assert_eq!(loaded.background_interval_ms, 5000);
        assert_eq!(loaded.log_retention_days, 90);
        assert!(loaded.jsonl_archive_enabled);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn daily_ledger_accumulates_dt_rolls_over_at_midnight_and_resets() {
        let tmp = std::env::temp_dir().join(format!(
            "flowlens_ledger_test_{}",
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let store = TrafficLogStore::open(&tmp.join("ledger.db"), &tmp.join("logs"), 7)
            .expect("open store");

        let mut ledger = DailyLedger::new_empty("2026-12-07".to_string(), 1_700_000_000_000);
        let flows = vec![mk_entry("chrome.exe", 200_000, 50_000)];
        // Exact dt = 1.5s -> 300,000 rx, 75,000 tx (must NOT leak 999,999,999 historical bytes!)
        ledger.accumulate_tick(&flows, 1.5);
        assert_eq!(ledger.total_rx, 300_000);
        assert_eq!(ledger.total_tx, 75_000);
        assert_eq!(ledger.recorded_secs(), 1);
        assert_eq!(ledger.per_app.get("chrome.exe"), Some(&(300_000, 75_000)));

        // Roll over to next local day -> previous day persisted, in-memory zeroed
        let rolled =
            ledger.check_midnight_rollover("2026-12-08", 1_700_086_400_000, Some(&store));
        assert!(rolled);
        assert_eq!(ledger.day, "2026-12-08");
        assert_eq!(ledger.total_rx, 0);
        assert_eq!(ledger.total_tx, 0);
        assert_eq!(ledger.recorded_secs(), 0);
        assert_eq!(ledger.recording_since_ms, 1_700_086_400_000);
        assert!(ledger.per_app.is_empty());

        let prev_saved = store.load_totals_for_day("2026-12-07");
        assert_eq!(prev_saved.rx_bytes, 300_000);
        assert_eq!(prev_saved.tx_bytes, 75_000);
        assert_eq!(prev_saved.recorded_secs, 1);

        // Accumulate on new day then manually reset
        ledger.accumulate_tick(&flows, 2.0);
        assert_eq!(ledger.total_rx, 400_000);
        ledger.reset("2026-12-08", 1_700_086_500_000);
        assert_eq!(ledger.total_rx, 0);
        assert_eq!(ledger.recording_since_ms, 1_700_086_500_000);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(windows)]
    #[test]
    fn runtime_rss_measurement_reports_positive_memory() {
        let rss = win_mem::current_rss_mb();
        assert!(rss > 0.0, "expected positive RSS MB on Windows, got {}", rss);
    }

    #[test]
    fn quote_cli_arg_handles_spaces_trailing_slashes_and_quotes() {
        assert_eq!(
            quote_cli_arg(r"F:\antigravity-workspaces\flowlens\dist\FlowLens"),
            r#""F:\antigravity-workspaces\flowlens\dist\FlowLens""#
        );
        assert_eq!(
            quote_cli_arg(r"C:\Program Files\FlowLens\"),
            r#""C:\Program Files\FlowLens\\""#
        );
        assert_eq!(
            build_elevated_args(
                FsPath::new(r"F:\my apps\FlowLens"),
                17920,
                "flowlens-dev-local-token"
            ),
            r#"--root "F:\my apps\FlowLens" --mode live --port 17920 --token "flowlens-dev-local-token""#
        );
    }
}
