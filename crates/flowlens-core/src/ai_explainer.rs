use anyhow::Result;
use flowlens_proto::{AiExplainRequest, AiExplainResponse, RiskLevel, TrafficLogEntry};
use serde_json::json;

/// Opt-in, on-demand scrubbed AI traffic explainer.
/// Strictly NEVER runs automatically; strips local file paths and sends only scrubbed metadata
/// when explicitly invoked by the user.
pub async fn explain_flow(
    entry: &TrafficLogEntry,
    req: &AiExplainRequest,
) -> Result<AiExplainResponse> {
    if req.provider == "ollama" {
        let endpoint = req
            .endpoint
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or("http://127.0.0.1:11434/api/generate");
        let model = req
            .model
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or("qwen2.5:7b");
        let prompt = build_scrubbed_prompt(entry);
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(20))
            .build()?;
        if let Ok(resp) = client
            .post(endpoint)
            .json(&json!({
                "model": model,
                "prompt": prompt,
                "stream": false
            }))
            .send()
            .await
        {
            if resp.status().is_success() {
                if let Ok(body) = resp.json::<serde_json::Value>().await {
                    if let Some(text) = body.get("response").and_then(|v| v.as_str()) {
                        return Ok(AiExplainResponse {
                            flow_id: entry.id.clone(),
                            mode: format!("本地 Ollama ({})", model),
                            verdict: verdict_label(entry.risk_level).to_string(),
                            summary: text.trim().to_string(),
                            details: build_offline_details(entry),
                            recommendation: recommendation_for(entry),
                        });
                    }
                }
            }
        }
    }

    // Default or fallback: rich deterministic offline diagnostic synthesis (zero external calls).
    Ok(AiExplainResponse {
        flow_id: entry.id.clone(),
        mode: "离线启发式深度研判（零外联）".to_string(),
        verdict: verdict_label(entry.risk_level).to_string(),
        summary: format!(
            "{}。该连接由 {}（签名：{}）发起，当前走「{}」通道，目标归属 {}。",
            entry.human_summary,
            entry.process.name,
            entry.process.signer.as_deref().unwrap_or("未检测到有效签名"),
            entry.route_channel,
            entry.geo.country_name
        ),
        details: build_offline_details(entry),
        recommendation: recommendation_for(entry),
    })
}

fn build_scrubbed_prompt(entry: &TrafficLogEntry) -> String {
    format!(
        "你是 Windows 网络安全分析助手。请用 3 句简洁中文解释以下已脱敏的本地流量元数据并给出风险判断（不含本地路径与隐私内容）：\n\
         进程名: {}\n签名发布者: {}\n协议: {:?}\n目标域名: {}:{}\n去向策略: {}\n命中规则: {}\n下行速率: {} B/s\n上行速率: {} B/s\n地区: {}\n系统已标记风险: {:?}",
        entry.process.name,
        entry.process.signer.as_deref().unwrap_or("无签名"),
        entry.protocol,
        entry.remote_host,
        entry.remote_port,
        entry.route_channel,
        entry.matched_rule_summary.as_deref().unwrap_or("无"),
        entry.rx_bps,
        entry.tx_bps,
        entry.geo.country_name,
        entry.risk_reasons
    )
}

fn verdict_label(risk: RiskLevel) -> &'static str {
    match risk {
        RiskLevel::High => "高风险需立即核查",
        RiskLevel::Medium => "中度异常建议关注",
        RiskLevel::Low => "轻度遥测或常规上报",
        RiskLevel::Normal => "可信常规流量",
    }
}

fn build_offline_details(entry: &TrafficLogEntry) -> Vec<String> {
    let mut list = vec![
        format!(
            "身份核验：{}（PID {}，{}）",
            entry.process.display_name,
            entry.process.pid,
            if entry.process.signed {
                "已验证常见发行商"
            } else {
                "未验证数字签名"
            }
        ),
        format!(
            "路由路径：{} -> {}:{}（{}）",
            entry.route_channel, entry.remote_host, entry.remote_port, entry.geo.country_name
        ),
    ];
    if let Some(rule) = &entry.matched_rule {
        list.push(format!("命中规则原文：{}", rule));
    }
    if !entry.risk_reasons.is_empty() {
        list.push(format!("触发启发式项：{}", entry.risk_reasons.join("；")));
    }
    list
}

fn recommendation_for(entry: &TrafficLogEntry) -> String {
    match entry.risk_level {
        RiskLevel::High => "建议立即核对进程来源目录；如非本人主动同步或上传任务，可直接点击「阻止此进程出站」写入可逆防火墙规则。".to_string(),
        RiskLevel::Medium => "建议在日志中心按该进程筛选近 24 小时外联记录，确认是否为已知开发工具或新装软件。".to_string(),
        RiskLevel::Low => "属于常见软件遥测或日志上报，如介意隐私可在代理规则中针对该域名配置 REJECT。".to_string(),
        RiskLevel::Normal => "流量行为与签名特征正常，无需额外干预。".to_string(),
    }
}
