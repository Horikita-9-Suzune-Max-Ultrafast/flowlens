use flowlens_proto::{PolicyAction, ProcessIdentity, RiskLevel, SemanticCategory};

const COMMON_PORTS: &[u16] = &[
    22, 53, 80, 123, 443, 465, 587, 853, 993, 995, 3478, 5222, 5228, 8080,
];

fn is_known_suspicious_process(process: &ProcessIdentity) -> bool {
    if process.icon_key == "alert" {
        return true;
    }
    let lower = process.name.to_ascii_lowercase();
    lower.contains("telemetry_sync_helper")
        || lower.contains("xmrig")
        || lower.contains("cryptominer")
        || lower.contains("keylogger")
        || lower.contains("backdoor")
        || lower.contains("trojan")
}

/// Evaluates deterministic local heuristics to flag genuine suspicious outbound traffic
/// without cloud calls or false-positive alarms on everyday local user applications.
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

    // 1. Sustained high outbound upload dominance (potential background seeding or exfiltration)
    if tx_bps >= 500_000 && tx_bps > rx_bps.saturating_mul(3) {
        level = level.max(RiskLevel::High);
        reasons.push(format!(
            "异常高上行外发（上行 {:.1} MB/s 远高于下行）",
            tx_bps as f64 / 1_048_576.0
        ));
    }

    // 2. Known-suspicious unsigned process communicating on a non-standard port
    if !process.signed
        && is_known_suspicious_process(process)
        && !COMMON_PORTS.contains(&remote_port)
    {
        level = level.max(RiskLevel::High);
        reasons.push(format!("可疑未签名进程访问非常规外部端口 :{}", remote_port));
    }

    // 3. Informational low-level notices (never trigger ECG anomaly spikes)
    if is_tracker && level == RiskLevel::Normal {
        level = RiskLevel::Low;
        reasons.push("命中已知遥测或日志上报域名".to_string());
    } else if !process.signed
        && category == SemanticCategory::UnknownOutbound
        && !COMMON_PORTS.contains(&remote_port)
        && level == RiskLevel::Normal
    {
        level = RiskLevel::Low;
        reasons.push(format!("未签名本地进程使用非常规外部端口 :{}", remote_port));
    }

    (level, reasons)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_proc(name: &str, signed: bool, icon_key: &str) -> ProcessIdentity {
        ProcessIdentity {
            pid: 4200,
            name: name.to_string(),
            display_name: name.to_string(),
            exe_path: Some(format!(r"D:\Apps\{}", name)),
            parent_name: None,
            svchost_service: None,
            signer: if signed { Some("Vendor".to_string()) } else { None },
            signed,
            icon_key: icon_key.to_string(),
        }
    }

    #[test]
    fn everyday_unsigned_local_apps_stay_calm_normal() {
        let user_app = mk_proc("my_local_tool.exe", false, "app");
        let (lvl, reasons) = evaluate_risk(
            &user_app,
            SemanticCategory::WebBrowsing,
            PolicyAction::Direct,
            443,
            120_000,
            18_000,
            false,
            false,
        );
        assert_eq!(lvl, RiskLevel::Normal);
        assert!(reasons.is_empty());

        // Even UnknownOutbound on standard HTTPS port 443 must not raise Medium/High alarm.
        let (lvl2, _) = evaluate_risk(
            &user_app,
            SemanticCategory::UnknownOutbound,
            PolicyAction::Direct,
            443,
            40_000,
            12_000,
            false,
            false,
        );
        assert_eq!(lvl2, RiskLevel::Normal);

        // Non-standard port on ordinary unsigned app is informational Low (< Medium, no ECG alarm).
        let (lvl3, _) = evaluate_risk(
            &user_app,
            SemanticCategory::UnknownOutbound,
            PolicyAction::Direct,
            27015,
            50_000,
            10_000,
            false,
            false,
        );
        assert_eq!(lvl3, RiskLevel::Low);
    }

    #[test]
    fn real_anomalies_still_trigger_high_risk() {
        let normal_app = mk_proc("chrome.exe", true, "chrome");
        let (lvl_up, reasons_up) = evaluate_risk(
            &normal_app,
            SemanticCategory::WebBrowsing,
            PolicyAction::Direct,
            443,
            20_000,
            900_000,
            false,
            false,
        );
        assert_eq!(lvl_up, RiskLevel::High);
        assert!(!reasons_up.is_empty());

        let suspect = mk_proc("telemetry_sync_helper.exe", false, "alert");
        let (lvl_sus, _) = evaluate_risk(
            &suspect,
            SemanticCategory::UnknownOutbound,
            PolicyAction::Direct,
            8443,
            10_000,
            10_000,
            false,
            false,
        );
        assert_eq!(lvl_sus, RiskLevel::High);
    }
}
