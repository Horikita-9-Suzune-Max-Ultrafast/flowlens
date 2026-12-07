use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Active collector operating mode reported to the frontend.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CollectorMode {
    EtwElevated,
    IpHelperFallback,
    ReplayMock,
}

/// Transport protocol.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum Protocol {
    Tcp,
    Udp,
    Quic,
    Icmp,
}

/// High-level routing / policy outcome shown as the color rail in FlowLens.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PolicyAction {
    Direct,
    Proxy,
    Reject,
    Local,
}

/// Ten canonical human-readable traffic intent categories.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SemanticCategory {
    WebBrowsing,
    DevAndAi,
    SoftwareUpdate,
    MediaStreaming,
    MessagingSocial,
    CloudStorage,
    SystemTelemetry,
    LocalNetwork,
    AdsAndTrackers,
    UnknownOutbound,
}

impl SemanticCategory {
    pub fn label_zh(&self) -> &'static str {
        match self {
            Self::WebBrowsing => "网页浏览",
            Self::DevAndAi => "开发与 AI 服务",
            Self::SoftwareUpdate => "软件与游戏更新",
            Self::MediaStreaming => "音视频流媒体",
            Self::MessagingSocial => "即时通讯与社交",
            Self::CloudStorage => "云同步与网盘",
            Self::SystemTelemetry => "系统后台与遥测",
            Self::LocalNetwork => "局域网与本机环回",
            Self::AdsAndTrackers => "广告与追踪上报",
            Self::UnknownOutbound => "未知外联",
        }
    }
}

/// Deterministic risk classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RiskLevel {
    Normal,
    Low,
    Medium,
    High,
}

/// Five first-class structured log event kinds recorded by flowlens-logger.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LogEventKind {
    FlowEvent,
    DnsQuery,
    ProxyRoute,
    Anomaly,
    Action,
}

/// Live connection status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FlowStatus {
    Active,
    Closed,
    Rejected,
}

/// Process identity enriched by `proc_inspector` + `svchost_map`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessIdentity {
    pub pid: u32,
    pub name: String,
    pub display_name: String,
    pub exe_path: Option<String>,
    pub parent_name: Option<String>,
    pub svchost_service: Option<String>,
    pub signer: Option<String>,
    pub signed: bool,
    pub icon_key: String,
}

/// GeoIP & ASN destination metadata.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeoInfo {
    pub country_code: String,
    pub country_name: String,
    pub city: Option<String>,
    pub asn: Option<String>,
    pub lat: f64,
    pub lon: f64,
}

/// Complete enriched flow/log record shared by Live Flow Stream, Log Center, Inspector, and SQLite.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrafficLogEntry {
    pub id: String,
    pub timestamp_ms: i64,
    pub kind: LogEventKind,
    pub protocol: Protocol,
    pub status: FlowStatus,
    pub policy_action: PolicyAction,
    pub route_channel: String,
    pub proxy_node: Option<String>,
    pub matched_rule: Option<String>,
    pub matched_rule_summary: Option<String>,
    pub process: ProcessIdentity,
    pub local_addr: String,
    pub local_port: u16,
    pub remote_host: String,
    pub remote_ip: String,
    pub remote_port: u16,
    pub service_name: String,
    pub category: SemanticCategory,
    pub human_summary: String,
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    pub rx_bps: u64,
    pub tx_bps: u64,
    pub duration_ms: u64,
    pub geo: GeoInfo,
    pub proxy_geo: Option<GeoInfo>,
    pub risk_level: RiskLevel,
    pub risk_reasons: Vec<String>,
}

/// Column index in the 4-stage Sankey Flow River.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SankeyColumn {
    App,
    Channel,
    Service,
    Region,
}

/// Node in the 4-column Sankey graph.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SankeyNode {
    pub id: String,
    pub column: SankeyColumn,
    pub label: String,
    pub subtitle: Option<String>,
    pub icon_key: Option<String>,
    pub category: Option<SemanticCategory>,
    pub policy_action: Option<PolicyAction>,
    pub rx_bps: u64,
    pub tx_bps: u64,
    pub total_bytes: u64,
    pub active_flows: u32,
    pub risk_level: RiskLevel,
    pub is_other_bucket: bool,
    pub sample_flow_id: Option<String>,
}

/// Directed weighted edge between consecutive Sankey columns.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SankeyLink {
    pub id: String,
    pub source: String,
    pub target: String,
    pub rx_bps: u64,
    pub tx_bps: u64,
    pub total_bytes: u64,
    pub policy_action: PolicyAction,
    pub risk_level: RiskLevel,
    pub sample_flow_id: Option<String>,
}

/// Aggregated 4-stage Sankey frame.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SankeyGraph {
    pub nodes: Vec<SankeyNode>,
    pub links: Vec<SankeyLink>,
}

/// Time-series point for the top Timeline Scrubber and Swimlane ECG Lens.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineBucket {
    pub timestamp_ms: i64,
    pub rx_bps: u64,
    pub tx_bps: u64,
    pub active_flows: u32,
    pub anomaly_count: u32,
    pub rejected_count: u32,
    pub by_category: HashMap<String, u64>,
    pub by_app: HashMap<String, u64>,
}

/// 3D Global Flow Arc item for the lazy Three.js Globe lens.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobeArc {
    pub id: String,
    pub flow_id: String,
    pub app_name: String,
    pub target_host: String,
    pub service_name: String,
    pub policy_action: PolicyAction,
    pub proxy_node: Option<String>,
    pub origin_lat: f64,
    pub origin_lon: f64,
    pub proxy_lat: Option<f64>,
    pub proxy_lon: Option<f64>,
    pub target_lat: f64,
    pub target_lon: f64,
    pub target_country: String,
    pub rx_bps: u64,
    pub tx_bps: u64,
    pub risk_level: RiskLevel,
}

/// Proxy controller connection health shown in top status bar & settings.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyAdapterStatus {
    pub connected: bool,
    pub provider: String,
    pub endpoint: String,
    pub active_proxied_flows: u32,
    pub last_error: Option<String>,
}

/// Per-application live & cumulative traffic summary aggregated in Rust
/// (never loses cumulative bytes when short-lived connections close).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppTrafficSummary {
    pub process_name: String,
    pub display_name: String,
    pub icon_key: String,
    pub signer: Option<String>,
    pub signed: bool,
    pub svchost_service: Option<String>,
    pub rx_bps: u64,
    pub tx_bps: u64,
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    pub active_flows: u32,
    pub proxy_count: u32,
    pub direct_count: u32,
    pub reject_count: u32,
    pub high_risk: bool,
}

/// 250ms/500ms delta snapshot pushed over WS `/ws/stream`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlowSnapshotFrame {
    pub timestamp_ms: i64,
    pub mode: CollectorMode,
    pub is_elevated: bool,
    pub proxy_status: ProxyAdapterStatus,
    pub global_rx_bps: u64,
    pub global_tx_bps: u64,
    pub total_rx_bytes: u64,
    pub total_tx_bytes: u64,
    #[serde(default)]
    pub today_recorded_secs: u64,
    #[serde(default)]
    pub recording_since_ms: i64,
    #[serde(default)]
    pub is_background_optimized: bool,
    pub active_connections: u32,
    pub active_anomalies: u32,
    pub rejected_last_min: u32,
    pub app_rankings: Vec<AppTrafficSummary>,
    pub sankey: SankeyGraph,
    pub timeline_point: TimelineBucket,
    pub globe_arcs: Vec<GlobeArc>,
    pub recent_logs: Vec<TrafficLogEntry>,
}

/// Persistent user settings for appearance, motion, lightweight background operation, and storage.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub theme: String,                 // "light" | "dark" | "system" (default: "light")
    pub rate_unit: String,             // "bytes" | "bits" (default: "bytes")
    pub motion_mode: String,           // "smooth" | "minimal" (default: "smooth")
    pub ecg_smoothing: String,         // "balanced" | "calm" | "raw" (default: "balanced")
    pub active_interval_ms: u64,       // 500 | 1000 | 2000 (default: 1000)
    pub background_interval_ms: u64,   // 2000 | 5000 (default: 2000)
    pub close_to_tray: bool,           // default: true
    pub tray_destroy_webview: bool,    // default: true
    pub launch_at_startup: bool,       // default: false
    pub log_retention_days: i64,       // 3 | 7 | 14 | 30 (default: 7)
    pub jsonl_archive_enabled: bool,   // default: false
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "light".to_string(),
            rate_unit: "bytes".to_string(),
            motion_mode: "smooth".to_string(),
            ecg_smoothing: "balanced".to_string(),
            active_interval_ms: 1000,
            background_interval_ms: 2000,
            close_to_tray: true,
            tray_destroy_webview: true,
            launch_at_startup: false,
            log_retention_days: 7,
            jsonl_archive_enabled: false,
        }
    }
}

impl AppSettings {
    /// Clamps and normalizes user-supplied settings to safe canonical values.
    pub fn sanitize(&mut self) {
        if !matches!(self.theme.as_str(), "light" | "dark" | "system") {
            self.theme = "light".to_string();
        }
        if !matches!(self.rate_unit.as_str(), "bytes" | "bits") {
            self.rate_unit = "bytes".to_string();
        }
        if !matches!(self.motion_mode.as_str(), "smooth" | "minimal") {
            self.motion_mode = "smooth".to_string();
        }
        if !matches!(self.ecg_smoothing.as_str(), "balanced" | "calm" | "raw") {
            self.ecg_smoothing = "balanced".to_string();
        }
        self.active_interval_ms = self.active_interval_ms.clamp(250, 5000);
        self.background_interval_ms = self.background_interval_ms.clamp(1000, 30_000);
        self.log_retention_days = self.log_retention_days.clamp(1, 90);
    }
}

/// Real-time lightweight engine telemetry returned by `GET /api/v1/stats/runtime`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeMetrics {
    pub server_rss_mb: f64,
    pub ui_clients: usize,
    pub is_background_mode: bool,
    pub effective_interval_ms: u64,
    pub today_recorded_secs: u64,
    pub recording_since_ms: i64,
    pub today_day: String,
    pub total_rx_bytes: u64,
    pub total_tx_bytes: u64,
    pub global_rx_bps: u64,
    pub global_tx_bps: u64,
    pub db_size_mb: f64,
    pub log_row_count: usize,
}

/// Response returned by `POST /api/v1/totals/reset`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetTodayResponse {
    pub ok: bool,
    pub today_day: String,
    pub recording_since_ms: i64,
    pub message: String,
}

/// Response returned by `POST /api/v1/logs/maintenance`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaintenanceResponse {
    pub ok: bool,
    pub pruned_rows: usize,
    pub remaining_rows: usize,
    pub before_size_mb: f64,
    pub after_size_mb: f64,
    pub db_size_mb: f64,
    pub message: String,
}

/// Query filter for `GET /api/v1/logs`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogQueryParams {
    pub q: Option<String>,
    pub kind: Option<LogEventKind>,
    pub policy: Option<PolicyAction>,
    pub category: Option<SemanticCategory>,
    pub process: Option<String>,
    pub risk_only: Option<bool>,
    pub since_ms: Option<i64>,
    pub until_ms: Option<i64>,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

/// Paginated log query response.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogQueryResponse {
    pub total: usize,
    pub items: Vec<TrafficLogEntry>,
    pub log_dir: String,
}

/// Reversible firewall block rule managed under `FlowLens-Block-*`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FirewallRuleItem {
    pub rule_name: String,
    pub process_name: String,
    pub exe_path: String,
    pub created_at_ms: i64,
    pub reason: String,
}

/// Request to block a process via Windows Firewall.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockProcessRequest {
    pub process_name: String,
    pub exe_path: String,
    pub reason: Option<String>,
}

/// Request to configure proxy controller adapter.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyConfigRequest {
    pub endpoint: String,
    pub secret: Option<String>,
}

/// Opt-in on-demand scrubbed AI explanation request.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiExplainRequest {
    pub flow_id: String,
    pub provider: String, // "ollama" | "openai-compatible" | "offline-heuristic"
    pub endpoint: Option<String>,
    pub model: Option<String>,
    pub api_key: Option<String>,
}

/// AI explanation response.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiExplainResponse {
    pub flow_id: String,
    pub mode: String,
    pub verdict: String,
    pub summary: String,
    pub details: Vec<String>,
    pub recommendation: String,
}

/// Rule summary item exposed to the Rules & Guard view.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticRuleInfo {
    pub id: String,
    pub service_name: String,
    pub category: SemanticCategory,
    pub description: String,
    pub domain_patterns: Vec<String>,
    pub process_patterns: Vec<String>,
    pub is_tracker: bool,
}
