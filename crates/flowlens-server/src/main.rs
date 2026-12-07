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
use chrono::Utc;
use flowlens_collectors::{
    ip_helper::WindowsLiveCollector,
    is_process_elevated,
    proxy_clash::{diff_clash_connections, parse_clash_log_line, ClashConnectionsSnapshot, ClashLogMessage},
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
use std::collections::{HashMap, VecDeque};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tokio::sync::{broadcast, RwLock};
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    services::{ServeDir, ServeFile},
};

#[derive(Clone)]
struct AppState {
    token: String,
    port: u16,
    root_dir: PathBuf,
    is_elevated: bool,
    mode: Arc<RwLock<String>>, // "live" | "replay"
    proxy_config: Arc<RwLock<ProxyConfigState>>,
    proxy_status: Arc<RwLock<ProxyAdapterStatus>>,
    proxy_live_events: Arc<Mutex<Vec<RawFlowEvent>>>,
    proxy_log_queue: Arc<Mutex<VecDeque<RawFlowEvent>>>,
    latest_frame: Arc<RwLock<Option<FlowSnapshotFrame>>>,
    recent_flows_index: Arc<RwLock<HashMap<String, TrafficLogEntry>>>,
    timeline_history: Arc<RwLock<Vec<TimelineBucket>>>,
    rules_catalog: Arc<Vec<SemanticRuleInfo>>,
    log_store: Arc<TrafficLogStore>,
    firewall: Arc<FirewallManager>,
    frame_tx: broadcast::Sender<String>,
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
        .route("/api/v1/logs", get(handle_logs_query))
        .route("/api/v1/logs/export", get(handle_logs_export))
        .route("/api/v1/rules", get(handle_rules))
        .route("/api/v1/mode", post(handle_set_mode))
        .route("/api/v1/elevate", post(handle_elevate))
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

async fn handle_snapshot(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(auth): Query<AuthQuery>,
) -> Response {
    if let Err(e) = check_auth(&headers, auth.token.as_deref(), &state.token) {
        return e.into_response();
    }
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
            resp_headers.insert(header::CONTENT_TYPE, content_type.parse().unwrap());
            resp_headers.insert(
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"flowlens-audit.{}\"", ext)
                    .parse()
                    .unwrap(),
            );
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
    Json(serde_json::json!({ "mode": next })).into_response()
}

/// Launches an elevated copy of `flowlens-server.exe` via Windows UAC (`RunAs`) on the same port & token,
/// then gracefully exits this unprivileged process so the elevated collector seamlessly takes over.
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
            return (StatusCode::INTERNAL_SERVER_ERROR, "无法定位 flowlens-server 可执行文件路径")
                .into_response();
        };
        let exe_str = exe_path.to_string_lossy().replace('\'', "''");
        let root_str = state.root_dir.to_string_lossy().replace('\'', "''");
        let token_str = state.token.replace('\'', "''");
        let port = state.port;

        // Write an explicit launcher script with diagnostic log redirection (zero quoting/expansion bugs)
        let data_dir = state.root_dir.join("data");
        let _ = std::fs::create_dir_all(&data_dir);
        let script_path = data_dir.join("launch-elevated.ps1");
        let log_path = data_dir.join("elevated-server.log");
        let log_str = log_path.to_string_lossy().replace('\'', "''");
        let script_content = format!(
            "Start-Sleep -Milliseconds 500\r\n\
             $env:FLOWLENS_ROOT = '{}'\r\n\
             $env:FLOWLENS_MODE = 'live'\r\n\
             $env:FLOWLENS_PORT = '{}'\r\n\
             $env:FLOWLENS_TOKEN = '{}'\r\n\
             Set-Location '{}'\r\n\
             & '{}' *>> '{}'\r\n",
            root_str, port, token_str, root_str, exe_str, log_str
        );
        if let Err(err) = std::fs::write(&script_path, script_content) {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("写入提权启动脚本失败：{}", err),
            )
                .into_response();
        }
        let script_str = script_path.to_string_lossy().replace('\'', "''");
        let launcher_arg = format!(
            "Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Minimized -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File','{}')",
            script_str
        );

        let spawn_res = std::process::Command::new("powershell")
            .args(["-NoProfile", "-Command", &launcher_arg])
            .status();

        match spawn_res {
            Ok(st) if st.success() => {
                // Hand off port to the elevated instance after HTTP response flushes.
                tokio::spawn(async {
                    tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                    std::process::exit(0);
                });
                Json(serde_json::json!({
                    "elevating": true,
                    "message": "已触发 Windows UAC 授权，确认后约 1.5 秒自动无缝重连至提权采集引擎。"
                }))
                .into_response()
            }
            _ => (
                StatusCode::BAD_REQUEST,
                "UAC 提权请求被取消或无法拉起管理员进程。",
            )
                .into_response(),
        }
    }

    #[cfg(not(windows))]
    {
        (StatusCode::NOT_IMPLEMENTED, "仅 Windows 支持 UAC 提权").into_response()
    }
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
            // Record audit action in persistent log center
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
                human_summary: format!("已为 {} 写入可逆防火墙阻断规则 {}", rule.process_name, rule.rule_name),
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
        Ok(removed) => Json(serde_json::json!({ "removed": removed, "ruleName": rule_name })).into_response(),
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
    // Send latest cached snapshot immediately so the client renders with zero cold wait.
    if let Some(frame) = state.latest_frame.read().await.clone() {
        if let Ok(json) = serde_json::to_string(&frame) {
            let _ = socket.send(Message::Text(json.into())).await;
        }
    }

    let mut rx = state.frame_tx.subscribe();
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

/// Spawns dual-channel Clash Verge / Mihomo listener (`WS /logs` + `WS /connections`).
fn spawn_proxy_watcher(state: AppState) {
    tokio::spawn(async move {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(2))
            .build()
            .unwrap();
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

                // Spawn `/logs` WS reader to catch instant REJECT & match rule decisions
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
                    if let Ok((mut ws_stream, _)) = tokio_tungstenite::connect_async(&ws_logs_url).await {
                        while let Some(Ok(msg)) = ws_stream.next().await {
                            if let tokio_tungstenite::tungstenite::Message::Text(txt) = msg {
                                if let Ok(parsed) = serde_json::from_str::<ClashLogMessage>(&txt) {
                                    if let Some(ev) = parse_clash_log_line(
                                        &parsed.payload,
                                        Utc::now().timestamp_millis(),
                                    ) {
                                        let mut q = log_queue.lock().unwrap();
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

                // Poll `/connections` every 500ms for live Rx/Tx byte deltas
                let conn_url = format!("{}/connections", ep);
                loop {
                    let mut req = client.get(&conn_url);
                    if let Some(secret) = cfg.secret.as_deref().filter(|s| !s.is_empty()) {
                        req = req.bearer_auth(secret);
                    }
                    match req.send().await {
                        Ok(resp) if resp.status().is_success() => {
                            if let Ok(snap) = resp.json::<ClashConnectionsSnapshot>().await {
                                let events = diff_clash_connections(&snap, &mut prev_bytes, 0.5);
                                let count = events.len() as u32;
                                {
                                    let mut guard = state.proxy_live_events.lock().unwrap();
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
                    // Check if user changed endpoint
                    let new_ep = state.proxy_config.read().await.endpoint.clone();
                    if !new_ep.is_empty() && new_ep != ep {
                        logs_task.abort();
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                }
            } else {
                {
                    let mut st = state.proxy_status.write().await;
                    st.connected = false;
                    st.active_proxied_flows = 0;
                    st.last_error = Some("未检测到本地代理控制面（可在代理设置中手动指定地址与密钥）".to_string());
                }
                state.proxy_live_events.lock().unwrap().clear();
                tokio::time::sleep(std::time::Duration::from_secs(4)).await;
            }
        }
    });
}

/// Spawns 250ms core collector, enrichment, persistent logger, and Sankey broadcast loop.
fn spawn_collector_loop(state: AppState, rules_dir: PathBuf) {
    tokio::spawn(async move {
        let mut pipeline = EnrichmentPipeline::new(&rules_dir);
        let mut aggregator = FlowAggregator::new();
        let mut simulator = ReplaySimulator::new();
        let mut win_live = WindowsLiveCollector::new(state.is_elevated);
        let mut tick_count: u64 = 0;
        let mut seen_live_ids: HashMap<String, i64> = HashMap::new();
        let mut recent_ring: VecDeque<TrafficLogEntry> = VecDeque::with_capacity(120);
        let self_pid = std::process::id();
        let self_port = state.port;

        // Load today's persisted cumulative traffic totals so restart never zeroes daily accounting.
        let ((mut live_total_rx, mut live_total_tx), mut live_app_totals) =
            state.log_store.load_today_totals();
        let mut replay_total_rx: u64 = 0;
        let mut replay_total_tx: u64 = 0;
        let mut replay_app_totals: HashMap<String, (u64, u64)> = HashMap::new();
        let mut last_mode = state.mode.read().await.clone();

        loop {
            tick_count += 1;
            let now_ms = Utc::now().timestamp_millis();
            if tick_count % 8 == 1 {
                pipeline.refresh_processes();
            }

            let mode_str = state.mode.read().await.clone();
            if mode_str != last_mode {
                // Flush ring on mode switch so demo rows don't mix with real local flows.
                recent_ring.clear();
                last_mode = mode_str.clone();
            }
            let (collector_mode, raw_events, persist_candidates) = if mode_str == "replay" {
                let batch = simulator.next_batch();
                // Persist REJECT/DNS bursts every tick + flow snapshots every 8 ticks to keep DB lively without bloat
                let to_persist: Vec<RawFlowEvent> = batch
                    .iter()
                    .filter(|e| {
                        e.kind != LogEventKind::FlowEvent
                            || e.status == FlowStatus::Rejected
                            || tick_count % 8 == 1
                    })
                    .cloned()
                    .collect();
                (CollectorMode::ReplayMock, batch, to_persist)
            } else {
                // Live mode: merge Windows IP Helper sockets + Clash Verge `/connections` + Clash `/logs`
                let mut combined = Vec::new();
                let mut persist = Vec::new();

                // 1. Drain instant Clash `/logs` events (captures REJECT & match rules immediately!)
                {
                    let mut q = state.proxy_log_queue.lock().unwrap();
                    while let Some(ev) = q.pop_front() {
                        persist.push(ev.clone());
                        combined.push(ev);
                    }
                }

                // 2. Include active Clash `/connections` with exact Rx/Tx bytes
                let proxy_conns = state.proxy_live_events.lock().unwrap().clone();
                let mut proxied_ports = std::collections::HashSet::new();
                for pc in proxy_conns {
                    if pc.local_port > 0 {
                        proxied_ports.insert(pc.local_port);
                    }
                    let is_new = !seen_live_ids.contains_key(&pc.id);
                    seen_live_ids.insert(pc.id.clone(), now_ms);
                    if is_new || (tick_count % 20 == 1 && (pc.rx_bps + pc.tx_bps) > 10_000) {
                        persist.push(pc.clone());
                    }
                    combined.push(pc);
                }

                // 3. Include Windows live sockets + ETW + TCP EStats bytes + DNS domains
                // Strictly exclude FlowLens's own PID & loopback listening port (prevents observer-effect inflation!)
                let sockets = win_live.snapshot(0.5);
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
                    let is_new = !seen_live_ids.contains_key(&sock.id);
                    seen_live_ids.insert(sock.id.clone(), now_ms);
                    if is_new || (tick_count % 20 == 1 && (sock.rx_bps + sock.tx_bps) > 10_000) {
                        persist.push(sock.clone());
                    }
                    combined.push(sock);
                }

                // Prune stale seen_live_ids every 40 ticks
                if tick_count % 40 == 0 {
                    seen_live_ids.retain(|_, ts| now_ms - *ts < 120_000);
                }

                let c_mode = if state.is_elevated || win_live.etw_active() {
                    CollectorMode::EtwElevated
                } else {
                    CollectorMode::IpHelperFallback
                };
                (c_mode, combined, persist)
            };

            let enriched: Vec<TrafficLogEntry> = raw_events
                .into_iter()
                .map(|raw| pipeline.enrich_event(raw))
                .collect();

            let enriched_persist: Vec<TrafficLogEntry> = persist_candidates
                .into_iter()
                .map(|raw| pipeline.enrich_event(raw))
                .collect();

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

            // Update fast inspector lookup map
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

            // Accumulate true global & per-app byte totals (tick interval = 0.5s)
            let dt_ratio = 2u64; // 500ms tick -> bytes = bps / 2
            let (total_rx_bytes, total_tx_bytes, active_app_totals) = if mode_str == "replay" {
                replay_total_rx = replay_total_rx.saturating_add(timeline_point.rx_bps / dt_ratio);
                replay_total_tx = replay_total_tx.saturating_add(timeline_point.tx_bps / dt_ratio);
                for e in &enriched {
                    let key = e.process.name.to_ascii_lowercase();
                    let acc = replay_app_totals.entry(key).or_insert((0, 0));
                    acc.0 = acc.0.saturating_add(e.rx_bps / dt_ratio);
                    acc.1 = acc.1.saturating_add(e.tx_bps / dt_ratio);
                }
                (replay_total_rx, replay_total_tx, &replay_app_totals)
            } else {
                live_total_rx = live_total_rx.saturating_add(timeline_point.rx_bps / dt_ratio);
                live_total_tx = live_total_tx.saturating_add(timeline_point.tx_bps / dt_ratio);
                for e in &enriched {
                    let key = e.process.name.to_ascii_lowercase();
                    let acc = live_app_totals.entry(key).or_insert((0, 0));
                    acc.0 = acc.0.saturating_add(e.rx_bps / dt_ratio);
                    acc.1 = acc.1.saturating_add(e.tx_bps / dt_ratio);
                }
                if tick_count % 10 == 0 {
                    let _ = state
                        .log_store
                        .save_today_totals(live_total_rx, live_total_tx, &live_app_totals);
                }
                (live_total_rx, live_total_tx, &live_app_totals)
            };

            // Build exact per-application ranking table directly from all active flows + cumulative ledger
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
                entry.rx_bytes = entry.rx_bytes.max(e.rx_bytes);
                entry.tx_bytes = entry.tx_bytes.max(e.tx_bytes);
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
            let mut app_rankings: Vec<AppTrafficSummary> = app_map.into_values().collect();
            app_rankings.sort_by(|a, b| {
                (b.rx_bps + b.tx_bps)
                    .cmp(&(a.rx_bps + a.tx_bps))
                    .then_with(|| (b.rx_bytes + b.tx_bytes).cmp(&(a.rx_bytes + a.tx_bytes)))
                    .then_with(|| b.active_flows.cmp(&a.active_flows))
            });

            let proxy_status = state.proxy_status.read().await.clone();
            let rejected_last_min = recent_ring
                .iter()
                .filter(|e| e.policy_action == PolicyAction::Reject && now_ms - e.timestamp_ms <= 60_000)
                .count() as u32;

            // Keep payload lean (45 newest entries) to minimize internal localhost bandwidth.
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

            if let Ok(json) = serde_json::to_string(&frame) {
                let _ = state.frame_tx.send(json);
            }

            if tick_count % 1200 == 0 {
                let _ = state.log_store.prune_old();
            }

            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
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
    };

    let root_dir = arg_val("--root")
        .or_else(|| std::env::var("FLOWLENS_ROOT").ok())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            // Prefer directory next to flowlens-server.exe when packaged as a portable app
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

    let pipeline_boot = EnrichmentPipeline::new(&rules_dir);
    let rules_catalog = Arc::new(pipeline_boot.rules.list_rules().to_vec());
    let log_store = Arc::new(TrafficLogStore::open(&db_path, &logs_dir, 14)?);
    let firewall = Arc::new(FirewallManager::open(&fw_state_path));
    let (frame_tx, _) = broadcast::channel::<String>(32);

    let state = AppState {
        token: token.clone(),
        port,
        root_dir: root_dir.clone(),
        is_elevated: is_process_elevated(),
        mode: Arc::new(RwLock::new(initial_mode.clone())),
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
        rules_catalog,
        log_store,
        firewall,
        frame_tx,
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
    println!("FLOWLENS_READY http://{}?token={}", addr, token);

    // Retry bind up to 12x250ms (3s) so elevated handoff smoothly acquires the port as the prior server exits.
    let mut listener = None;
    let mut last_err = None;
    for _ in 0..12 {
        match tokio::net::TcpListener::bind(addr).await {
            Ok(l) => {
                listener = Some(l);
                break;
            }
            Err(e) => {
                last_err = Some(e);
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            }
        }
    }
    let listener = match listener {
        Some(l) => l,
        None => return Err(last_err.unwrap().into()),
    };
    axum::serve(listener, app).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
