use crate::RawFlowEvent;
use chrono::Utc;
use flowlens_proto::{FlowStatus, LogEventKind, PolicyAction, Protocol};
use regex::Regex;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::OnceLock;

/// Parsed Clash Verge / Mihomo `/logs` line payload.
#[derive(Debug, Clone, Deserialize)]
pub struct ClashLogMessage {
    #[serde(rename = "type")]
    pub level: String,
    pub payload: String,
}

/// Clash / Mihomo `/connections` snapshot payload.
#[derive(Debug, Clone, Deserialize)]
pub struct ClashConnectionsSnapshot {
    #[serde(default)]
    pub connections: Vec<ClashConnection>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ClashConnection {
    pub id: String,
    pub metadata: ClashConnMetadata,
    #[serde(default)]
    pub upload: u64,
    #[serde(default)]
    pub download: u64,
    #[serde(default)]
    pub chains: Vec<String>,
    #[serde(default)]
    pub rule: String,
    #[serde(rename = "rulePayload", default)]
    pub rule_payload: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ClashConnMetadata {
    #[serde(default)]
    pub network: String,
    #[serde(rename = "sourceIP", default)]
    pub source_ip: String,
    #[serde(rename = "sourcePort", default)]
    pub source_port: String,
    #[serde(rename = "destinationIP", default)]
    pub destination_ip: String,
    #[serde(rename = "destinationPort", default)]
    pub destination_port: String,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub process: String,
}

/// Compact human-readable summary of complex Clash Verge/Mihomo rules like:
/// `AND(((ProcessName,language_server.exe) && (DomainSuffix,play.googleapis.com)))`
/// or `ProcessPathRegex((?i)^D:\\CloudMusic\\.*\.exe$)`.
pub fn summarize_rule(raw_rule: &str) -> String {
    let trimmed = raw_rule.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("match") {
        return "兜底规则 Match".to_string();
    }
    if trimmed.starts_with("AND(") {
        let mut parts = Vec::new();
        if trimmed.contains("ProcessName") || trimmed.contains("ProcessPath") {
            parts.push("进程");
        }
        if trimmed.contains("Domain") {
            parts.push("域名");
        }
        if trimmed.contains("IP-CIDR") || trimmed.contains("GeoIP") {
            parts.push("IP/地区");
        }
        if parts.is_empty() {
            return "组合规则 AND(...)".to_string();
        }
        return format!("组合规则 {}", parts.join("+"));
    }
    if trimmed.starts_with("ProcessPathRegex") {
        return "进程路径正则".to_string();
    }
    if trimmed.len() > 36 {
        format!("{}...", &trimmed[..33])
    } else {
        trimmed.to_string()
    }
}

/// Classifies Clash/Mihomo `using <POLICY>` string into PolicyAction + optional proxy node name.
pub fn parse_policy(using_str: &str) -> (PolicyAction, Option<String>) {
    let clean = using_str.trim();
    let upper = clean.to_ascii_uppercase();
    if upper == "REJECT" || upper.starts_with("REJECT") {
        (PolicyAction::Reject, None)
    } else if upper == "DIRECT" {
        (PolicyAction::Direct, None)
    } else {
        (PolicyAction::Proxy, Some(clean.to_string()))
    }
}

/// Parses a Clash Verge / Mihomo log line like:
/// `[TCP] 198.18.0.1:64529(language_server.exe) --> play.googleapis.com:443 match AND(...) using REJECT`
pub fn parse_clash_log_line(payload: &str, now_ms: i64) -> Option<RawFlowEvent> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(
            r"^\[(TCP|UDP)\]\s+([^:\s]+):(\d+)(?:\(([^)]+)\))?\s+-->\s+([^:\s]+):(\d+)\s+match\s+(.+?)\s+using\s+(.+)$",
        )
        .expect("valid clash log regex")
    });

    let caps = re.captures(payload.trim())?;
    let protocol = match &caps[1] {
        "UDP" => Protocol::Udp,
        _ => Protocol::Tcp,
    };
    let local_addr = caps[2].to_string();
    let local_port: u16 = caps[3].parse().unwrap_or(0);
    let process_hint = caps.get(4).map(|m| m.as_str().to_string());
    let remote_target = caps[5].to_string();
    let remote_port: u16 = caps[6].parse().unwrap_or(0);
    let matched_rule = caps[7].trim().to_string();
    let using_policy = caps[8].trim().to_string();

    let (policy_action, proxy_node) = parse_policy(&using_policy);
    let status = if policy_action == PolicyAction::Reject {
        FlowStatus::Rejected
    } else {
        FlowStatus::Active
    };

    let (remote_host, remote_ip) = if remote_target.parse::<std::net::IpAddr>().is_ok() {
        (None, remote_target)
    } else {
        (Some(remote_target), String::new())
    };

    Some(RawFlowEvent {
        id: format!(
            "clash-log-{}-{}-{}",
            now_ms,
            local_port,
            uuid::Uuid::new_v4().simple()
        ),
        timestamp_ms: now_ms,
        kind: LogEventKind::ProxyRoute,
        protocol,
        status,
        pid: 0,
        process_name_hint: process_hint,
        local_addr,
        local_port,
        remote_host,
        remote_ip,
        remote_port,
        rx_bytes: 0,
        tx_bytes: 0,
        rx_bps: 0,
        tx_bps: 0,
        duration_ms: 0,
        policy_action: Some(policy_action),
        proxy_node,
        matched_rule: Some(matched_rule),
        source_tag: "clash_logs".to_string(),
    })
}

/// Converts Mihomo `/connections` snapshot into `RawFlowEvent` deltas using previous byte counters.
pub fn diff_clash_connections(
    snapshot: &ClashConnectionsSnapshot,
    prev_bytes: &mut HashMap<String, (u64, u64)>,
    interval_secs: f64,
) -> Vec<RawFlowEvent> {
    let now_ms = Utc::now().timestamp_millis();
    let dt = interval_secs.max(0.2);
    let mut active_ids = HashMap::with_capacity(snapshot.connections.len());
    let mut events = Vec::with_capacity(snapshot.connections.len());

    for conn in &snapshot.connections {
        let (prev_rx, prev_tx) = prev_bytes.get(&conn.id).copied().unwrap_or((0, 0));
        let delta_rx = conn.download.saturating_sub(prev_rx);
        let delta_tx = conn.upload.saturating_sub(prev_tx);
        active_ids.insert(conn.id.clone(), (conn.download, conn.upload));

        let using = if let Some(first) = conn.chains.first() {
            if conn.chains.len() > 1 {
                format!("{}[{}]", conn.chains.last().unwrap(), first)
            } else {
                first.clone()
            }
        } else {
            "DIRECT".to_string()
        };
        let (policy_action, proxy_node) = parse_policy(&using);
        let protocol = if conn.metadata.network.eq_ignore_ascii_case("udp") {
            Protocol::Udp
        } else {
            Protocol::Tcp
        };
        let matched_rule = if conn.rule_payload.is_empty() {
            conn.rule.clone()
        } else {
            format!("{}({})", conn.rule, conn.rule_payload)
        };

        events.push(RawFlowEvent {
            id: format!("clash-conn-{}", conn.id),
            timestamp_ms: now_ms,
            kind: LogEventKind::FlowEvent,
            protocol,
            status: FlowStatus::Active,
            pid: 0,
            process_name_hint: if conn.metadata.process.is_empty() {
                None
            } else {
                Some(conn.metadata.process.clone())
            },
            local_addr: conn.metadata.source_ip.clone(),
            local_port: conn.metadata.source_port.parse().unwrap_or(0),
            remote_host: if conn.metadata.host.is_empty() {
                None
            } else {
                Some(conn.metadata.host.clone())
            },
            remote_ip: conn.metadata.destination_ip.clone(),
            remote_port: conn.metadata.destination_port.parse().unwrap_or(0),
            rx_bytes: conn.download,
            tx_bytes: conn.upload,
            rx_bps: (delta_rx as f64 / dt) as u64,
            tx_bps: (delta_tx as f64 / dt) as u64,
            duration_ms: 0,
            policy_action: Some(policy_action),
            proxy_node,
            matched_rule: Some(matched_rule),
            source_tag: "clash_connections".to_string(),
        });
    }

    *prev_bytes = active_ids;
    events
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_real_clash_verge_reject_and_proxy_logs() {
        let reject_line = "[TCP] 198.18.0.1:64529(language_server.exe) --> play.googleapis.com:443 match AND(((ProcessName,language_server.exe) && (DomainSuffix,play.googleapis.com))) using REJECT";
        let ev = parse_clash_log_line(reject_line, 1700000000000).expect("must parse reject log");
        assert_eq!(ev.protocol, Protocol::Tcp);
        assert_eq!(ev.local_port, 64529);
        assert_eq!(ev.process_name_hint.as_deref(), Some("language_server.exe"));
        assert_eq!(ev.remote_host.as_deref(), Some("play.googleapis.com"));
        assert_eq!(ev.policy_action, Some(PolicyAction::Reject));
        assert_eq!(ev.status, FlowStatus::Rejected);

        let proxy_line = "[UDP] 198.18.0.1:53616(NVIDIA Overlay.exe) --> optimizationguide-pa.googleapis.com:443 match Match using VPS[clash-pc-2]";
        let ev2 = parse_clash_log_line(proxy_line, 1700000005000).expect("must parse proxy log");
        assert_eq!(ev2.protocol, Protocol::Udp);
        assert_eq!(ev2.process_name_hint.as_deref(), Some("NVIDIA Overlay.exe"));
        assert_eq!(ev2.policy_action, Some(PolicyAction::Proxy));
        assert_eq!(ev2.proxy_node.as_deref(), Some("VPS[clash-pc-2]"));

        let direct_line = r"[TCP] 198.18.0.1:53713(cloudmusic.exe) --> clientlog3.music.163.com:443 match ProcessPathRegex((?i)^D:\CloudMusic\.*\.exe$) using DIRECT";
        let ev3 = parse_clash_log_line(direct_line, 1700000009000).expect("must parse direct log");
        assert_eq!(ev3.policy_action, Some(PolicyAction::Direct));
        assert_eq!(
            summarize_rule(ev3.matched_rule.as_deref().unwrap()),
            "进程路径正则"
        );
    }
}
