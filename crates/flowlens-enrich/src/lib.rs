pub mod anomaly_engine;
pub mod geo_asn;
pub mod proc_inspector;
pub mod semantic_rules;

use flowlens_collectors::proxy_clash::summarize_rule;
use flowlens_collectors::RawFlowEvent;
use flowlens_proto::{LogEventKind, PolicyAction, TrafficLogEntry};
use proc_inspector::ProcessInspector;
use semantic_rules::SemanticRuleEngine;
use std::path::Path;

/// End-to-end offline enrichment pipeline converting raw collector events into
/// human-readable `TrafficLogEntry` records.
pub struct EnrichmentPipeline {
    pub inspector: ProcessInspector,
    pub rules: SemanticRuleEngine,
}

impl EnrichmentPipeline {
    pub fn new(rules_dir: &Path) -> Self {
        Self {
            inspector: ProcessInspector::new(),
            rules: SemanticRuleEngine::load_from_dir(rules_dir),
        }
    }

    pub fn refresh_processes(&mut self) {
        self.inspector.refresh();
    }

    pub fn enrich_event(&self, raw: RawFlowEvent) -> TrafficLogEntry {
        let process = self
            .inspector
            .inspect(raw.pid, raw.process_name_hint.as_deref());

        let remote_host = raw
            .remote_host
            .clone()
            .filter(|h| !h.is_empty())
            .unwrap_or_else(|| raw.remote_ip.clone());

        let is_local = geo_asn::is_local_or_private(&raw.remote_ip, &remote_host);
        let is_fake_tun = geo_asn::is_fake_ip(&raw.remote_ip);
        let geo = geo_asn::resolve_geo(&raw.remote_ip, &remote_host);

        let policy_action = raw.policy_action.unwrap_or_else(|| {
            if is_local {
                PolicyAction::Local
            } else if is_fake_tun {
                PolicyAction::Proxy
            } else {
                PolicyAction::Direct
            }
        });

        let proxy_node = raw.proxy_node.or_else(|| {
            if is_fake_tun && policy_action == PolicyAction::Proxy {
                Some("TUN 虚拟隧道".to_string())
            } else {
                None
            }
        });

        let route_channel = match policy_action {
            PolicyAction::Proxy => format!(
                "代理 {}",
                proxy_node.as_deref().unwrap_or("默认节点")
            ),
            PolicyAction::Direct => "直连网卡".to_string(),
            PolicyAction::Reject => "规则拦截 REJECT".to_string(),
            PolicyAction::Local => "本机环回与局域网".to_string(),
        };

        let proxy_geo = proxy_node
            .as_deref()
            .map(geo_asn::resolve_proxy_node_geo);

        let sem = self
            .rules
            .classify(&process.name, &remote_host, raw.remote_port, is_local);

        let (risk_level, risk_reasons) = anomaly_engine::evaluate_risk(
            &process,
            sem.category,
            policy_action,
            raw.remote_port,
            raw.rx_bps,
            raw.tx_bps,
            sem.is_tracker,
            is_local,
        );

        let matched_rule_summary = raw.matched_rule.as_deref().map(summarize_rule);

        let human_summary = build_human_summary(
            raw.kind,
            &process.display_name,
            policy_action,
            proxy_node.as_deref(),
            &sem.service_name,
            &sem.description,
        );

        TrafficLogEntry {
            id: raw.id,
            timestamp_ms: raw.timestamp_ms,
            kind: raw.kind,
            protocol: raw.protocol,
            status: raw.status,
            policy_action,
            route_channel,
            proxy_node,
            matched_rule: raw.matched_rule,
            matched_rule_summary,
            process,
            local_addr: raw.local_addr,
            local_port: raw.local_port,
            remote_host,
            remote_ip: raw.remote_ip,
            remote_port: raw.remote_port,
            service_name: sem.service_name,
            category: sem.category,
            human_summary,
            rx_bytes: raw.rx_bytes,
            tx_bytes: raw.tx_bytes,
            rx_bps: raw.rx_bps,
            tx_bps: raw.tx_bps,
            duration_ms: raw.duration_ms,
            geo,
            proxy_geo,
            risk_level,
            risk_reasons,
        }
    }
}

fn build_human_summary(
    kind: LogEventKind,
    app: &str,
    policy: PolicyAction,
    proxy_node: Option<&str>,
    service_name: &str,
    description: &str,
) -> String {
    if kind == LogEventKind::DnsQuery {
        return format!("{} 发起域名解析查询 {}", app, service_name);
    }
    match policy {
        PolicyAction::Reject => format!("{} 访问 {} 已被代理规则拦截", app, service_name),
        PolicyAction::Proxy => format!(
            "{} 经代理 {} 访问 {}（{}）",
            app,
            proxy_node.unwrap_or("节点"),
            service_name,
            description
        ),
        PolicyAction::Local => format!("{} 进行本机或局域网内部通信（{}）", app, service_name),
        PolicyAction::Direct => format!("{} 直连 {}（{}）", app, service_name, description),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flowlens_collectors::replay_mock::ReplaySimulator;
    use flowlens_proto::RiskLevel;
    use std::path::PathBuf;

    #[test]
    fn enriches_rules_and_flags_high_upload_anomaly() {
        let rules_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .join("rules")
            .join("builtin");
        let pipeline = EnrichmentPipeline::new(&rules_dir);
        let mut sim = ReplaySimulator::new();
        let batch = sim.next_batch();
        let enriched: Vec<_> = batch.into_iter().map(|e| pipeline.enrich_event(e)).collect();

        let github = enriched
            .iter()
            .find(|e| e.remote_host == "github.com")
            .expect("github flow");
        assert_eq!(github.service_name, "GitHub 代码托管");
        assert_eq!(github.policy_action, PolicyAction::Proxy);

        let suspicious = enriched
            .iter()
            .find(|e| e.process.name == "telemetry_sync_helper.exe")
            .expect("suspicious uploader");
        assert_eq!(suspicious.risk_level, RiskLevel::High);
        assert!(!suspicious.risk_reasons.is_empty());
    }
}
