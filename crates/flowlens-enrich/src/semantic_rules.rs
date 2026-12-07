use flowlens_proto::{SemanticCategory, SemanticRuleInfo};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone)]
pub struct SemanticMatch {
    pub service_name: String,
    pub category: SemanticCategory,
    pub description: String,
    pub is_tracker: bool,
}

/// Offline semantic dictionary loaded from modular JSON rule packs in `rules/builtin/*.json`.
pub struct SemanticRuleEngine {
    rules: Vec<SemanticRuleInfo>,
}

impl SemanticRuleEngine {
    pub fn load_from_dir(rules_dir: &Path) -> Self {
        let mut rules = Vec::new();
        if let Ok(entries) = fs::read_dir(rules_dir) {
            let mut paths: Vec<_> = entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("json"))
                .collect();
            paths.sort();
            for path in paths {
                if let Ok(content) = fs::read_to_string(&path) {
                    if let Ok(mut parsed) = serde_json::from_str::<Vec<SemanticRuleInfo>>(&content) {
                        rules.append(&mut parsed);
                    }
                }
            }
        }
        Self { rules }
    }

    pub fn list_rules(&self) -> &[SemanticRuleInfo] {
        &self.rules
    }

    pub fn classify(
        &self,
        process_name: &str,
        remote_host: &str,
        remote_port: u16,
        is_local: bool,
    ) -> SemanticMatch {
        if is_local {
            return SemanticMatch {
                service_name: format!("本机服务 :{}", remote_port),
                category: SemanticCategory::LocalNetwork,
                description: "本机环回或局域网内部通信".to_string(),
                is_tracker: false,
            };
        }

        let host_l = remote_host.to_ascii_lowercase();
        let proc_l = process_name.to_ascii_lowercase();

        // Priority 1: Exact domain suffix match
        for rule in &self.rules {
            if rule
                .domain_patterns
                .iter()
                .any(|pat| host_l == *pat || host_l.ends_with(&format!(".{}", pat)))
            {
                return SemanticMatch {
                    service_name: rule.service_name.clone(),
                    category: rule.category,
                    description: rule.description.clone(),
                    is_tracker: rule.is_tracker,
                };
            }
        }

        // Priority 2: Known process identity fallback
        for rule in &self.rules {
            if !rule.process_patterns.is_empty()
                && rule.process_patterns.iter().any(|p| proc_l == *p)
            {
                return SemanticMatch {
                    service_name: rule.service_name.clone(),
                    category: rule.category,
                    description: rule.description.clone(),
                    is_tracker: rule.is_tracker,
                };
            }
        }

        // Priority 3: Standard web ports vs unknown outbound
        if remote_port == 443 || remote_port == 80 {
            let clean_host = if remote_host.is_empty() {
                "未知加密站点"
            } else {
                remote_host
            };
            SemanticMatch {
                service_name: clean_host.to_string(),
                category: SemanticCategory::WebBrowsing,
                description: "常规 HTTPS/HTTP 外部网络访问".to_string(),
                is_tracker: false,
            }
        } else if remote_port == 53 || remote_port == 853 {
            SemanticMatch {
                service_name: "域名解析 DNS".to_string(),
                category: SemanticCategory::SystemTelemetry,
                description: "域名解析查询服务".to_string(),
                is_tracker: false,
            }
        } else {
            SemanticMatch {
                service_name: format!("未知外部服务 :{}", remote_port),
                category: SemanticCategory::UnknownOutbound,
                description: "未收录指纹的非常规端口外部连接".to_string(),
                is_tracker: false,
            }
        }
    }
}
