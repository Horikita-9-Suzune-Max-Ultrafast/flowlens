use flowlens_proto::{
    GlobeArc, PolicyAction, RiskLevel, SankeyColumn, SankeyGraph, SankeyLink, SankeyNode,
    SemanticCategory, TimelineBucket, TrafficLogEntry,
};
use std::collections::HashMap;

const MAX_NODES_PER_COLUMN: usize = 6;
const MAX_GLOBE_ARCS: usize = 36;
const ORIGIN_LAT: f64 = 31.23;
const ORIGIN_LON: f64 = 121.47;

/// Aggregates enriched traffic entries into the 4-stage Sankey Flow River,
/// 3D Globe arcs, and Timeline Scrubber buckets with long-tail bucketing.
#[derive(Default)]
pub struct FlowAggregator {
    pub timeline_history: Vec<TimelineBucket>,
    /// Damped weight memory per node id so visual ordering doesn't thrash on tiny oscillations.
    damped_weights: HashMap<String, f64>,
}

impl FlowAggregator {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn build_frame_components(
        &mut self,
        timestamp_ms: i64,
        entries: &[TrafficLogEntry],
    ) -> (SankeyGraph, TimelineBucket, Vec<GlobeArc>) {
        let mut by_category: HashMap<String, u64> = HashMap::new();
        let mut by_app: HashMap<String, u64> = HashMap::new();
        let mut global_rx_bps = 0u64;
        let mut global_tx_bps = 0u64;
        let mut anomaly_count = 0u32;
        let mut rejected_count = 0u32;

        // Deduplicate active flows by (process, channel, service, region) for Sankey & Globe
        let mut app_acc: HashMap<String, NodeAcc> = HashMap::new();
        let mut chan_acc: HashMap<String, NodeAcc> = HashMap::new();
        let mut svc_acc: HashMap<String, NodeAcc> = HashMap::new();
        let mut reg_acc: HashMap<String, NodeAcc> = HashMap::new();

        let mut raw_edges_1: HashMap<(String, String), EdgeAcc> = HashMap::new();
        let mut raw_edges_2: HashMap<(String, String), EdgeAcc> = HashMap::new();
        let mut raw_edges_3: HashMap<(String, String), EdgeAcc> = HashMap::new();

        let mut arc_acc: HashMap<String, (GlobeArc, u64, u64)> = HashMap::new();

        for e in entries {
            let throughput = e.rx_bps.saturating_add(e.tx_bps);
            global_rx_bps = global_rx_bps.saturating_add(e.rx_bps);
            global_tx_bps = global_tx_bps.saturating_add(e.tx_bps);

            if e.risk_level >= RiskLevel::Medium {
                anomaly_count += 1;
            }
            if e.policy_action == PolicyAction::Reject {
                rejected_count += 1;
            }

            let cat_key = serde_json::to_string(&e.category)
                .unwrap_or_default()
                .trim_matches('"')
                .to_string();
            *by_category.entry(cat_key).or_insert(0) += throughput;
            *by_app.entry(e.process.display_name.clone()).or_insert(0) += throughput;

            let app_id = format!("app:{}", e.process.name.to_ascii_lowercase());
            let chan_id = format!("chan:{}", e.route_channel);
            let svc_label = sankey_service_label(e);
            let svc_id = format!("svc:{}", svc_label);
            let reg_label = if e.risk_level == RiskLevel::High {
                format!("{} 异常外发", e.geo.country_name)
            } else {
                e.geo.country_name.clone()
            };
            let reg_id = format!("reg:{}", reg_label);

            accumulate_node(
                &mut app_acc,
                &app_id,
                SankeyColumn::App,
                &e.process.display_name,
                Some(e.process.name.clone()),
                Some(e.process.icon_key.clone()),
                Some(e.category),
                None,
                e,
            );
            accumulate_node(
                &mut chan_acc,
                &chan_id,
                SankeyColumn::Channel,
                &e.route_channel,
                e.proxy_node.clone(),
                None,
                None,
                Some(e.policy_action),
                e,
            );
            accumulate_node(
                &mut svc_acc,
                &svc_id,
                SankeyColumn::Service,
                &svc_label,
                Some(e.category.label_zh().to_string()),
                None,
                Some(e.category),
                None,
                e,
            );
            accumulate_node(
                &mut reg_acc,
                &reg_id,
                SankeyColumn::Region,
                &reg_label,
                e.geo.city.clone(),
                None,
                None,
                Some(e.policy_action),
                e,
            );

            accumulate_edge(&mut raw_edges_1, (&app_id, &chan_id), e);
            accumulate_edge(&mut raw_edges_2, (&chan_id, &svc_id), e);
            accumulate_edge(&mut raw_edges_3, (&svc_id, &reg_id), e);

            // Aggregate deduplicated 3D/2D globe arcs for non-local flows, summing parallel sockets
            if e.geo.country_code != "LAN" {
                let arc_key = format!(
                    "{}-{}-{}",
                    e.remote_host,
                    e.proxy_node.as_deref().unwrap_or("direct"),
                    e.geo.country_code
                );
                let total_bytes = e.rx_bytes.saturating_add(e.tx_bytes);
                match arc_acc.get_mut(&arc_key) {
                    Some((existing, best_rate, acc_bytes)) => {
                        existing.rx_bps = existing.rx_bps.saturating_add(e.rx_bps);
                        existing.tx_bps = existing.tx_bps.saturating_add(e.tx_bps);
                        existing.risk_level = existing.risk_level.max(e.risk_level);
                        *acc_bytes = acc_bytes.saturating_add(total_bytes);
                        if throughput > *best_rate {
                            *best_rate = throughput;
                            existing.flow_id = e.id.clone();
                            existing.app_name = e.process.display_name.clone();
                        }
                    }
                    None => {
                        arc_acc.insert(
                            arc_key,
                            (
                                GlobeArc {
                                    id: format!("arc-{}", e.id),
                                    flow_id: e.id.clone(),
                                    app_name: e.process.display_name.clone(),
                                    target_host: e.remote_host.clone(),
                                    service_name: e.service_name.clone(),
                                    policy_action: e.policy_action,
                                    proxy_node: e.proxy_node.clone(),
                                    origin_lat: ORIGIN_LAT,
                                    origin_lon: ORIGIN_LON,
                                    proxy_lat: e.proxy_geo.as_ref().map(|g| g.lat),
                                    proxy_lon: e.proxy_geo.as_ref().map(|g| g.lon),
                                    target_lat: e.geo.lat,
                                    target_lon: e.geo.lon,
                                    target_country: e.geo.country_name.clone(),
                                    rx_bps: e.rx_bps,
                                    tx_bps: e.tx_bps,
                                    risk_level: e.risk_level,
                                },
                                throughput,
                                total_bytes,
                            ),
                        );
                    }
                }
            }
        }

        // Prioritize high-risk and highest live-throughput routes so idle 0 B/s sockets never crowd out active traffic
        let mut sorted_arcs: Vec<(GlobeArc, u64)> = arc_acc
            .into_values()
            .map(|(arc, _, acc_bytes)| (arc, acc_bytes))
            .collect();
        sorted_arcs.sort_by(|(a, a_bytes), (b, b_bytes)| {
            let a_high = a.risk_level == RiskLevel::High || a.policy_action == PolicyAction::Reject;
            let b_high = b.risk_level == RiskLevel::High || b.policy_action == PolicyAction::Reject;
            b_high
                .cmp(&a_high)
                .then_with(|| {
                    b.rx_bps
                        .saturating_add(b.tx_bps)
                        .cmp(&a.rx_bps.saturating_add(a.tx_bps))
                })
                .then_with(|| b_bytes.cmp(a_bytes))
                .then_with(|| a.target_host.cmp(&b.target_host))
        });
        let globe_arcs: Vec<GlobeArc> = sorted_arcs
            .into_iter()
            .take(MAX_GLOBE_ARCS)
            .map(|(arc, _)| arc)
            .collect();

        // Collapse long-tail nodes in each column into an explicit "其他低流量" bucket
        let (app_nodes, app_remap) = self.finalize_column(app_acc, SankeyColumn::App, "其他低流量应用");
        let (chan_nodes, chan_remap) = self.finalize_column(chan_acc, SankeyColumn::Channel, "其他通道");
        let (svc_nodes, svc_remap) = self.finalize_column(svc_acc, SankeyColumn::Service, "其他服务");
        let (reg_nodes, reg_remap) = self.finalize_column(reg_acc, SankeyColumn::Region, "其他地区");

        let mut nodes = Vec::new();
        nodes.extend(app_nodes);
        nodes.extend(chan_nodes);
        nodes.extend(svc_nodes);
        nodes.extend(reg_nodes);

        let mut links = Vec::new();
        links.extend(remap_edges(raw_edges_1, &app_remap, &chan_remap));
        links.extend(remap_edges(raw_edges_2, &chan_remap, &svc_remap));
        links.extend(remap_edges(raw_edges_3, &svc_remap, &reg_remap));

        let bucket = TimelineBucket {
            timestamp_ms,
            rx_bps: global_rx_bps,
            tx_bps: global_tx_bps,
            active_flows: entries.len() as u32,
            anomaly_count,
            rejected_count,
            by_category,
            by_app,
        };

        self.timeline_history.push(bucket.clone());
        if self.timeline_history.len() > 180 {
            let drain = self.timeline_history.len() - 180;
            self.timeline_history.drain(0..drain);
        }

        (SankeyGraph { nodes, links }, bucket, globe_arcs)
    }

    fn finalize_column(
        &mut self,
        acc: HashMap<String, NodeAcc>,
        column: SankeyColumn,
        other_label: &str,
    ) -> (Vec<SankeyNode>, HashMap<String, String>) {
        let mut items: Vec<(String, NodeAcc, f64)> = acc
            .into_iter()
            .map(|(id, n)| {
                let raw_score = (n.rx_bps + n.tx_bps) as f64
                    + (n.total_bytes as f64 * 0.0005)
                    + if n.risk_level == RiskLevel::High {
                        10_000_000.0
                    } else {
                        0.0
                    }
                    + (n.active_flows as f64 * 500.0);
                // EMA damping prevents erratic rank hopping on small fluctuations.
                let prev = self.damped_weights.get(&id).copied().unwrap_or(raw_score);
                let damped = prev * 0.72 + raw_score * 0.28;
                self.damped_weights.insert(id.clone(), damped);
                (id, n, damped)
            })
            .collect();

        items.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));

        let mut nodes = Vec::new();
        let mut remap = HashMap::new();
        let other_id = format!("other:{:?}", column);
        let mut other_acc: Option<NodeAcc> = None;

        for (idx, (id, n, _)) in items.into_iter().enumerate() {
            if idx < MAX_NODES_PER_COLUMN {
                remap.insert(id.clone(), id.clone());
                nodes.push(SankeyNode {
                    id,
                    column,
                    label: n.label,
                    subtitle: n.subtitle,
                    icon_key: n.icon_key,
                    category: n.category,
                    policy_action: n.policy_action,
                    rx_bps: n.rx_bps,
                    tx_bps: n.tx_bps,
                    total_bytes: n.total_bytes,
                    active_flows: n.active_flows,
                    risk_level: n.risk_level,
                    is_other_bucket: false,
                    sample_flow_id: n.sample_flow_id,
                });
            } else {
                remap.insert(id, other_id.clone());
                let entry = other_acc.get_or_insert_with(|| NodeAcc {
                    label: other_label.to_string(),
                    subtitle: None,
                    icon_key: Some("other".to_string()),
                    category: None,
                    policy_action: None,
                    rx_bps: 0,
                    tx_bps: 0,
                    total_bytes: 0,
                    active_flows: 0,
                    risk_level: RiskLevel::Normal,
                    sample_flow_id: n.sample_flow_id.clone(),
                });
                entry.rx_bps = entry.rx_bps.saturating_add(n.rx_bps);
                entry.tx_bps = entry.tx_bps.saturating_add(n.tx_bps);
                entry.total_bytes = entry.total_bytes.saturating_add(n.total_bytes);
                entry.active_flows = entry.active_flows.saturating_add(n.active_flows);
                entry.risk_level = entry.risk_level.max(n.risk_level);
            }
        }

        if let Some(o) = other_acc {
            nodes.push(SankeyNode {
                id: other_id,
                column,
                label: o.label,
                subtitle: Some(format!("{} 条聚合连接", o.active_flows)),
                icon_key: o.icon_key,
                category: None,
                policy_action: None,
                rx_bps: o.rx_bps,
                tx_bps: o.tx_bps,
                total_bytes: o.total_bytes,
                active_flows: o.active_flows,
                risk_level: o.risk_level,
                is_other_bucket: true,
                sample_flow_id: o.sample_flow_id,
            });
        }

        (nodes, remap)
    }
}

fn sankey_service_label(e: &TrafficLogEntry) -> String {
    if e.category == SemanticCategory::LocalNetwork || e.service_name.starts_with("本机服务 :") {
        return match e.remote_port {
            7890 | 7897 | 1080 | 10808 | 10809 => "本地代理监听端口".to_string(),
            17920 => "FlowLens 本地引擎".to_string(),
            80 | 443 | 3000 | 5173 | 8000 | 8080 => e.service_name.clone(),
            _ => "本机环回与 IPC".to_string(),
        };
    }
    e.service_name.clone()
}

struct NodeAcc {
    label: String,
    subtitle: Option<String>,
    icon_key: Option<String>,
    category: Option<SemanticCategory>,
    policy_action: Option<PolicyAction>,
    rx_bps: u64,
    tx_bps: u64,
    total_bytes: u64,
    active_flows: u32,
    risk_level: RiskLevel,
    sample_flow_id: Option<String>,
}

struct EdgeAcc {
    rx_bps: u64,
    tx_bps: u64,
    total_bytes: u64,
    policy_action: PolicyAction,
    risk_level: RiskLevel,
    sample_flow_id: Option<String>,
}

#[allow(clippy::too_many_arguments)]
fn accumulate_node(
    map: &mut HashMap<String, NodeAcc>,
    id: &str,
    _col: SankeyColumn,
    label: &str,
    subtitle: Option<String>,
    icon_key: Option<String>,
    category: Option<SemanticCategory>,
    policy_action: Option<PolicyAction>,
    e: &TrafficLogEntry,
) {
    let entry = map.entry(id.to_string()).or_insert_with(|| NodeAcc {
        label: label.to_string(),
        subtitle,
        icon_key,
        category,
        policy_action,
        rx_bps: 0,
        tx_bps: 0,
        total_bytes: 0,
        active_flows: 0,
        risk_level: RiskLevel::Normal,
        sample_flow_id: Some(e.id.clone()),
    });
    entry.rx_bps = entry.rx_bps.saturating_add(e.rx_bps);
    entry.tx_bps = entry.tx_bps.saturating_add(e.tx_bps);
    entry.total_bytes = entry
        .total_bytes
        .saturating_add(e.rx_bytes.saturating_add(e.tx_bytes));
    entry.active_flows += 1;
    entry.risk_level = entry.risk_level.max(e.risk_level);
}

fn accumulate_edge(
    map: &mut HashMap<(String, String), EdgeAcc>,
    key: (&str, &str),
    e: &TrafficLogEntry,
) {
    let entry = map
        .entry((key.0.to_string(), key.1.to_string()))
        .or_insert_with(|| EdgeAcc {
            rx_bps: 0,
            tx_bps: 0,
            total_bytes: 0,
            policy_action: e.policy_action,
            risk_level: RiskLevel::Normal,
            sample_flow_id: Some(e.id.clone()),
        });
    entry.rx_bps = entry.rx_bps.saturating_add(e.rx_bps);
    entry.tx_bps = entry.tx_bps.saturating_add(e.tx_bps);
    entry.total_bytes = entry
        .total_bytes
        .saturating_add(e.rx_bytes.saturating_add(e.tx_bytes));
    entry.risk_level = entry.risk_level.max(e.risk_level);
}

fn remap_edges(
    raw: HashMap<(String, String), EdgeAcc>,
    src_map: &HashMap<String, String>,
    dst_map: &HashMap<String, String>,
) -> Vec<SankeyLink> {
    let mut merged: HashMap<(String, String), EdgeAcc> = HashMap::new();
    for ((s, t), acc) in raw {
        let Some(ns) = src_map.get(&s) else { continue };
        let Some(nt) = dst_map.get(&t) else { continue };
        let entry = merged
            .entry((ns.clone(), nt.clone()))
            .or_insert_with(|| EdgeAcc {
                rx_bps: 0,
                tx_bps: 0,
                total_bytes: 0,
                policy_action: acc.policy_action,
                risk_level: RiskLevel::Normal,
                sample_flow_id: acc.sample_flow_id.clone(),
            });
        entry.rx_bps = entry.rx_bps.saturating_add(acc.rx_bps);
        entry.tx_bps = entry.tx_bps.saturating_add(acc.tx_bps);
        entry.total_bytes = entry.total_bytes.saturating_add(acc.total_bytes);
        entry.risk_level = entry.risk_level.max(acc.risk_level);
    }

    merged
        .into_iter()
        .map(|((source, target), acc)| SankeyLink {
            id: format!("{}->{}", source, target),
            source,
            target,
            rx_bps: acc.rx_bps,
            tx_bps: acc.tx_bps,
            total_bytes: acc.total_bytes,
            policy_action: acc.policy_action,
            risk_level: acc.risk_level,
            sample_flow_id: acc.sample_flow_id,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use flowlens_proto::*;

    fn mk_flow(idx: usize, rx: u64, tx: u64) -> TrafficLogEntry {
        TrafficLogEntry {
            id: format!("f-{}", idx),
            timestamp_ms: 1700000000000,
            kind: LogEventKind::FlowEvent,
            protocol: Protocol::Tcp,
            status: FlowStatus::Active,
            policy_action: PolicyAction::Direct,
            route_channel: "直连网卡".to_string(),
            proxy_node: None,
            matched_rule: None,
            matched_rule_summary: None,
            process: ProcessIdentity {
                pid: 1000 + idx as u32,
                name: format!("app{}.exe", idx),
                display_name: format!("App {}", idx),
                exe_path: None,
                parent_name: None,
                svchost_service: None,
                signer: Some("Test".to_string()),
                signed: true,
                icon_key: "app".to_string(),
            },
            local_addr: "192.168.1.2".to_string(),
            local_port: 50000 + idx as u16,
            remote_host: format!("svc{}.example.com", idx),
            remote_ip: "1.1.1.1".to_string(),
            remote_port: 443,
            service_name: format!("Service {}", idx),
            category: SemanticCategory::WebBrowsing,
            human_summary: "test".to_string(),
            rx_bytes: rx,
            tx_bytes: tx,
            rx_bps: rx,
            tx_bps: tx,
            duration_ms: 1000,
            geo: GeoInfo {
                country_code: "JP".to_string(),
                country_name: "日本".to_string(),
                city: Some("东京".to_string()),
                asn: None,
                lat: 35.68,
                lon: 139.69,
            },
            proxy_geo: None,
            risk_level: RiskLevel::Normal,
            risk_reasons: vec![],
        }
    }

    #[test]
    fn folds_long_tail_apps_into_other_bucket() {
        let mut agg = FlowAggregator::new();
        let flows: Vec<_> = (0..10)
            .map(|i| mk_flow(i, (10 - i as u64) * 100_000, 1000))
            .collect();
        let (graph, bucket, _) = agg.build_frame_components(1700000000000, &flows);
        let app_nodes: Vec<_> = graph
            .nodes
            .iter()
            .filter(|n| n.column == SankeyColumn::App)
            .collect();
        assert_eq!(app_nodes.len(), MAX_NODES_PER_COLUMN + 1);
        assert!(app_nodes.iter().any(|n| n.is_other_bucket));
        assert_eq!(bucket.active_flows, 10);
    }

    #[test]
    fn prioritizes_active_high_throughput_globe_arcs_and_aggregates_duplicates() {
        let mut agg = FlowAggregator::new();
        let mut flows: Vec<_> = (0..45).map(|i| mk_flow(i, 0, 0)).collect();
        // Put high-throughput flow at the very end so unsorted truncation would have dropped it
        let mut hot = mk_flow(99, 2_500_000, 400_000);
        hot.remote_host = "api.github.com".to_string();
        let mut hot_dup = mk_flow(100, 500_000, 100_000);
        hot_dup.remote_host = "api.github.com".to_string();
        flows.push(hot);
        flows.push(hot_dup);

        let (_, _, arcs) = agg.build_frame_components(1700000000000, &flows);
        assert_eq!(arcs.len(), MAX_GLOBE_ARCS);
        assert_eq!(arcs[0].target_host, "api.github.com");
        assert_eq!(arcs[0].rx_bps, 3_000_000);
        assert_eq!(arcs[0].tx_bps, 500_000);
    }

    #[test]
    fn collapses_ephemeral_local_ipc_ports_in_sankey_service_column() {
        let mut agg = FlowAggregator::new();
        let mut f1 = mk_flow(1, 1200, 300);
        f1.category = SemanticCategory::LocalNetwork;
        f1.service_name = "本机服务 :55712".to_string();
        f1.remote_port = 55712;

        let mut f2 = mk_flow(2, 900, 100);
        f2.category = SemanticCategory::LocalNetwork;
        f2.service_name = "本机服务 :45960".to_string();
        f2.remote_port = 45960;

        let (graph, _, _) = agg.build_frame_components(1700000000000, &[f1, f2]);
        let svc_nodes: Vec<_> = graph
            .nodes
            .iter()
            .filter(|n| n.column == SankeyColumn::Service)
            .collect();
        assert_eq!(svc_nodes.len(), 1);
        assert_eq!(svc_nodes[0].label, "本机环回与 IPC");
        assert_eq!(svc_nodes[0].rx_bps, 2100);
    }
}
