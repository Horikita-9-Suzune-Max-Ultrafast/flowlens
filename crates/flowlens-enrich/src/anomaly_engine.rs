use flowlens_proto::{PolicyAction, ProcessIdentity, RiskLevel, SemanticCategory};

/// Evaluates deterministic local heuristics to flag suspicious outbound traffic without cloud calls.
pub fn evaluate_risk(
    process: &ProcessIdentity,
    category: SemanticCategory,
    policy: PolicyAction,
    remote_port: u16,
    rx_bps: u64,
    tx_bps: u64,
    is_tracker: bool,
    is_local: bool,
) -> (RiskLevel, Vec<String>) {
    if is_local || policy == PolicyAction::Reject {
        return (RiskLevel::Normal, Vec::new());
    }

    let mut level = RiskLevel::Normal;
    let mut reasons = Vec::new();

    // 1. High outbound upload dominance (potential background seeding or exfiltration)
    if tx_bps >= 500_000 && tx_bps > rx_bps.saturating_mul(3) {
        level = level.max(RiskLevel::High);
        reasons.push(format!(
            "异常高上行外发（上行 {:.1} MB/s 远高于下行）",
            tx_bps as f64 / 1_048_576.0
        ));
    }

    // 2. Unsigned process communicating externally
    if !process.signed {
        level = level.max(RiskLevel::Medium);
        reasons.push("来源进程缺少已验证数字签名".to_string());
    }

    // 3. Unusual non-standard outbound port on unknown service
    let common_ports = [53, 80, 443, 853, 8080, 22, 123];
    if category == SemanticCategory::UnknownOutbound && !common_ports.contains(&remote_port) {
        level = level.max(RiskLevel::Medium);
        reasons.push(format!("非常规外部端口 :{}", remote_port));
    }

    // 4. Known tracker / telemetry domain
    if is_tracker && level == RiskLevel::Normal {
        level = RiskLevel::Low;
        reasons.push("命中已知遥测或日志上报域名".to_string());
    }

    (level, reasons)
}
