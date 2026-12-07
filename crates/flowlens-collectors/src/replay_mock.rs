use crate::RawFlowEvent;
use chrono::Utc;
use flowlens_proto::{FlowStatus, LogEventKind, PolicyAction, Protocol};

/// Deterministic high-fidelity scenario simulator covering direct, multi-node proxy,
/// REJECT burst (mirroring real Clash Verge traffic), svchost Windows Update, and high-upload anomaly.
pub struct ReplaySimulator {
    tick: u64,
    accumulated: Vec<(u64, u64)>,
}

struct ScenarioDef {
    id: &'static str,
    pid: u32,
    process: &'static str,
    protocol: Protocol,
    local_addr: &'static str,
    local_port: u16,
    remote_host: &'static str,
    remote_ip: &'static str,
    remote_port: u16,
    policy: PolicyAction,
    proxy_node: Option<&'static str>,
    matched_rule: &'static str,
    base_rx_bps: u64,
    base_tx_bps: u64,
    status: FlowStatus,
}

const SCENARIOS: &[ScenarioDef] = &[
    ScenarioDef {
        id: "sim-chrome-github",
        pid: 14820,
        process: "chrome.exe",
        protocol: Protocol::Tcp,
        local_addr: "198.18.0.1",
        local_port: 54102,
        remote_host: "github.com",
        remote_ip: "140.82.114.4",
        remote_port: 443,
        policy: PolicyAction::Proxy,
        proxy_node: Some("VPS[clash-pc-2]"),
        matched_rule: "DOMAIN-SUFFIX(github.com)",
        base_rx_bps: 4_350_000,
        base_tx_bps: 195_000,
        status: FlowStatus::Active,
    },
    ScenarioDef {
        id: "sim-svchost-winupdate",
        pid: 2844,
        process: "svchost.exe",
        protocol: Protocol::Tcp,
        local_addr: "192.168.1.102",
        local_port: 51204,
        remote_host: "dl.delivery.mp.microsoft.com",
        remote_ip: "20.190.159.68",
        remote_port: 443,
        policy: PolicyAction::Direct,
        proxy_node: None,
        matched_rule: "GEOSITE(microsoft@cn)",
        base_rx_bps: 6_200_000,
        base_tx_bps: 48_000,
        status: FlowStatus::Active,
    },
    ScenarioDef {
        id: "sim-steam-cdn",
        pid: 19304,
        process: "steam.exe",
        protocol: Protocol::Tcp,
        local_addr: "192.168.1.102",
        local_port: 52890,
        remote_host: "cache1-hkg1.steamcontent.com",
        remote_ip: "103.10.124.18",
        remote_port: 443,
        policy: PolicyAction::Direct,
        proxy_node: None,
        matched_rule: "GEOSITE(steam@cn)",
        base_rx_bps: 3_150_000,
        base_tx_bps: 72_000,
        status: FlowStatus::Active,
    },
    ScenarioDef {
        id: "sim-chrome-bilibili",
        pid: 14820,
        process: "chrome.exe",
        protocol: Protocol::Quic,
        local_addr: "192.168.1.102",
        local_port: 54218,
        remote_host: "upos-sz-mirrorcos.bilivideo.com",
        remote_ip: "119.29.29.88",
        remote_port: 443,
        policy: PolicyAction::Direct,
        proxy_node: None,
        matched_rule: "DOMAIN-SUFFIX(bilivideo.com)",
        base_rx_bps: 2_680_000,
        base_tx_bps: 34_000,
        status: FlowStatus::Active,
    },
    ScenarioDef {
        id: "sim-nvidia-opt",
        pid: 7420,
        process: "NVIDIA Overlay.exe",
        protocol: Protocol::Udp,
        local_addr: "198.18.0.1",
        local_port: 53616,
        remote_host: "optimizationguide-pa.googleapis.com",
        remote_ip: "142.250.199.74",
        remote_port: 443,
        policy: PolicyAction::Proxy,
        proxy_node: Some("VPS[clash-pc-2]"),
        matched_rule: "Match",
        base_rx_bps: 186_000,
        base_tx_bps: 24_500,
        status: FlowStatus::Active,
    },
    ScenarioDef {
        id: "sim-antigravity-ai",
        pid: 16210,
        process: "language_server.exe",
        protocol: Protocol::Tcp,
        local_addr: "198.18.0.1",
        local_port: 61882,
        remote_host: "generativelanguage.googleapis.com",
        remote_ip: "142.250.71.10",
        remote_port: 443,
        policy: PolicyAction::Proxy,
        proxy_node: Some("HK-01"),
        matched_rule: "DOMAIN-SUFFIX(googleapis.com)",
        base_rx_bps: 620_000,
        base_tx_bps: 210_000,
        status: FlowStatus::Active,
    },
    ScenarioDef {
        id: "sim-cloudmusic-log",
        pid: 11240,
        process: "cloudmusic.exe",
        protocol: Protocol::Tcp,
        local_addr: "198.18.0.1",
        local_port: 53713,
        remote_host: "clientlog3.music.163.com",
        remote_ip: "59.111.181.38",
        remote_port: 443,
        policy: PolicyAction::Direct,
        proxy_node: None,
        matched_rule: r"ProcessPathRegex((?i)^D:\CloudMusic\.*\.exe$)",
        base_rx_bps: 4_800,
        base_tx_bps: 38_400,
        status: FlowStatus::Active,
    },
    ScenarioDef {
        id: "sim-clash-ipcheck",
        pid: 5120,
        process: "clash-verge.exe",
        protocol: Protocol::Tcp,
        local_addr: "198.18.0.1",
        local_port: 53704,
        remote_host: "ip.api.skk.moe",
        remote_ip: "104.21.48.202",
        remote_port: 443,
        policy: PolicyAction::Proxy,
        proxy_node: Some("VPS[clash-pc-2]"),
        matched_rule: "Match",
        base_rx_bps: 12_400,
        base_tx_bps: 2_100,
        status: FlowStatus::Active,
    },
    ScenarioDef {
        id: "sim-wechat-msg",
        pid: 9812,
        process: "WeChat.exe",
        protocol: Protocol::Tcp,
        local_addr: "192.168.1.102",
        local_port: 50311,
        remote_host: "szshort.weixin.qq.com",
        remote_ip: "183.3.226.35",
        remote_port: 443,
        policy: PolicyAction::Direct,
        proxy_node: None,
        matched_rule: "GEOIP(CN)",
        base_rx_bps: 145_000,
        base_tx_bps: 64_000,
        status: FlowStatus::Active,
    },
    ScenarioDef {
        id: "sim-local-vite",
        pid: 22014,
        process: "node.exe",
        protocol: Protocol::Tcp,
        local_addr: "127.0.0.1",
        local_port: 58901,
        remote_host: "127.0.0.1",
        remote_ip: "127.0.0.1",
        remote_port: 5173,
        policy: PolicyAction::Local,
        proxy_node: None,
        matched_rule: "LOCALHOST",
        base_rx_bps: 96_000,
        base_tx_bps: 82_000,
        status: FlowStatus::Active,
    },
    ScenarioDef {
        id: "sim-suspicious-uploader",
        pid: 27410,
        process: "telemetry_sync_helper.exe",
        protocol: Protocol::Tcp,
        local_addr: "192.168.1.102",
        local_port: 63914,
        remote_host: "185.220.101.42",
        remote_ip: "185.220.101.42",
        remote_port: 8443,
        policy: PolicyAction::Direct,
        proxy_node: None,
        matched_rule: "BYPASS(Direct)",
        base_rx_bps: 28_000,
        base_tx_bps: 1_580_000,
        status: FlowStatus::Active,
    },
];

impl ReplaySimulator {
    pub fn new() -> Self {
        Self {
            tick: 0,
            accumulated: vec![(1_200_000, 180_000); SCENARIOS.len()],
        }
    }

    pub fn next_batch(&mut self) -> Vec<RawFlowEvent> {
        self.tick += 1;
        let now_ms = Utc::now().timestamp_millis();
        let mut events = Vec::with_capacity(SCENARIOS.len() + 3);

        for (idx, s) in SCENARIOS.iter().enumerate() {
            // Smooth sinusoidal bandwidth modulation so charts and Sankey feel alive without jitter.
            let phase = (self.tick as f64 * 0.28 + idx as f64 * 1.15).sin();
            let factor = 0.65 + 0.45 * (phase * 0.5 + 0.5);
            let rx_bps = (s.base_rx_bps as f64 * factor) as u64;
            let tx_bps = (s.base_tx_bps as f64 * (1.2 - 0.3 * factor)) as u64;
            self.accumulated[idx].0 = self.accumulated[idx].0.saturating_add(rx_bps / 4);
            self.accumulated[idx].1 = self.accumulated[idx].1.saturating_add(tx_bps / 4);

            events.push(RawFlowEvent {
                id: s.id.to_string(),
                timestamp_ms: now_ms,
                kind: LogEventKind::FlowEvent,
                protocol: s.protocol,
                status: s.status,
                pid: s.pid,
                process_name_hint: Some(s.process.to_string()),
                local_addr: s.local_addr.to_string(),
                local_port: s.local_port,
                remote_host: Some(s.remote_host.to_string()),
                remote_ip: s.remote_ip.to_string(),
                remote_port: s.remote_port,
                rx_bytes: self.accumulated[idx].0,
                tx_bytes: self.accumulated[idx].1,
                rx_bps,
                tx_bps,
                duration_ms: 4_000 + self.tick * 250 + (idx as u64 * 7_300),
                policy_action: Some(s.policy),
                proxy_node: s.proxy_node.map(|v| v.to_string()),
                matched_rule: Some(s.matched_rule.to_string()),
                source_tag: "replay_mock".to_string(),
            });
        }

        // Periodically emit REJECT bursts matching the user's Clash Verge log pattern
        // so Smart Collapse (×N) is immediately demonstrable.
        if self.tick % 4 == 1 {
            for offset in 0..3u16 {
                events.push(RawFlowEvent {
                    id: format!("sim-reject-{}-{}", self.tick, offset),
                    timestamp_ms: now_ms,
                    kind: LogEventKind::ProxyRoute,
                    protocol: Protocol::Tcp,
                    status: FlowStatus::Rejected,
                    pid: 16210,
                    process_name_hint: Some("language_server.exe".to_string()),
                    local_addr: "198.18.0.1".to_string(),
                    local_port: 64520 + (self.tick as u16 % 200) + offset,
                    remote_host: Some("play.googleapis.com".to_string()),
                    remote_ip: "142.250.199.46".to_string(),
                    remote_port: 443,
                    rx_bytes: 0,
                    tx_bytes: 0,
                    rx_bps: 0,
                    tx_bps: 0,
                    duration_ms: 12,
                    policy_action: Some(PolicyAction::Reject),
                    proxy_node: None,
                    matched_rule: Some(
                        "AND(((ProcessName,language_server.exe) && (DomainSuffix,play.googleapis.com)))"
                            .to_string(),
                    ),
                    source_tag: "replay_mock".to_string(),
                });
            }
        }

        // Emit occasional DNS query events for Log Center completeness.
        if self.tick % 6 == 2 {
            events.push(RawFlowEvent {
                id: format!("sim-dns-{}", self.tick),
                timestamp_ms: now_ms,
                kind: LogEventKind::DnsQuery,
                protocol: Protocol::Udp,
                status: FlowStatus::Closed,
                pid: 14820,
                process_name_hint: Some("chrome.exe".to_string()),
                local_addr: "192.168.1.102".to_string(),
                local_port: 59120 + (self.tick as u16 % 100),
                remote_host: Some("api.github.com".to_string()),
                remote_ip: "140.82.114.6".to_string(),
                remote_port: 53,
                rx_bytes: 280,
                tx_bytes: 74,
                rx_bps: 0,
                tx_bps: 0,
                duration_ms: 19,
                policy_action: Some(PolicyAction::Proxy),
                proxy_node: Some("VPS[clash-pc-2]".to_string()),
                matched_rule: Some("DNS-PROXY".to_string()),
                source_tag: "replay_mock".to_string(),
            });
        }

        events
    }
}

impl Default for ReplaySimulator {
    fn default() -> Self {
        Self::new()
    }
}
