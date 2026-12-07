use anyhow::{bail, Result};
use chrono::Utc;
use flowlens_proto::{BlockProcessRequest, FirewallRuleItem};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;

const PROTECTED_PROCESSES: &[&str] = &[
    "system",
    "lsass.exe",
    "csrss.exe",
    "smss.exe",
    "wininit.exe",
    "services.exe",
    "winlogon.exe",
    "explorer.exe",
    "svchost.exe",
];

/// Manages strictly reversible Windows Firewall outbound block rules under `FlowLens-Block-*`.
pub struct FirewallManager {
    state_path: PathBuf,
    rules: Mutex<Vec<FirewallRuleItem>>,
}

impl FirewallManager {
    pub fn open(state_path: &Path) -> Self {
        let loaded = fs::read_to_string(state_path)
            .ok()
            .and_then(|s| serde_json::from_str::<Vec<FirewallRuleItem>>(&s).ok())
            .unwrap_or_default();
        Self {
            state_path: state_path.to_path_buf(),
            rules: Mutex::new(loaded),
        }
    }

    pub fn list_rules(&self) -> Vec<FirewallRuleItem> {
        self.rules.lock().expect("fw lock").clone()
    }

    pub fn block_process(&self, req: &BlockProcessRequest) -> Result<FirewallRuleItem> {
        let lower = req.process_name.trim().to_ascii_lowercase();
        if PROTECTED_PROCESSES.contains(&lower.as_str()) {
            bail!(
                "安全护栏拦截：{} 属于 Windows 关键系统进程，禁止通过一键规则阻断。",
                req.process_name
            );
        }

        let safe_name: String = req
            .process_name
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-' || *c == '.')
            .collect();
        let short_id = &uuid::Uuid::new_v4().simple().to_string()[..6];
        let rule_name = format!("FlowLens-Block-{}-{}", safe_name, short_id);

        // Apply Windows Firewall outbound rule when executable path is valid and process is elevated.
        #[cfg(windows)]
        if !req.exe_path.trim().is_empty() && Path::new(&req.exe_path).exists() {
            let output = Command::new("netsh")
                .args([
                    "advfirewall",
                    "firewall",
                    "add",
                    "rule",
                    &format!("name={}", rule_name),
                    "dir=out",
                    "action=block",
                    &format!("program={}", req.exe_path),
                    "enable=yes",
                ])
                .output()?;
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr);
                let stdout = String::from_utf8_lossy(&output.stdout);
                bail!(
                    "写入 Windows 防火墙规则失败（请以管理员提权模式运行 FlowLens 核心服务）：{} {}",
                    stdout.trim(),
                    stderr.trim()
                );
            }
        }

        let item = FirewallRuleItem {
            rule_name,
            process_name: req.process_name.clone(),
            exe_path: req.exe_path.clone(),
            created_at_ms: Utc::now().timestamp_millis(),
            reason: req
                .reason
                .clone()
                .unwrap_or_else(|| "用户通过 FlowLens 手动阻断出站".to_string()),
        };

        let mut rules = self.rules.lock().expect("fw lock");
        rules.push(item.clone());
        self.persist(&rules);
        Ok(item)
    }

    pub fn unblock_rule(&self, rule_name: &str) -> Result<bool> {
        if !rule_name.starts_with("FlowLens-Block-") {
            bail!("安全校验失败：仅允许移除 FlowLens-Block-* 命名空间下的规则。");
        }

        #[cfg(windows)]
        {
            let _ = Command::new("netsh")
                .args([
                    "advfirewall",
                    "firewall",
                    "delete",
                    "rule",
                    &format!("name={}", rule_name),
                ])
                .output();
        }

        let mut rules = self.rules.lock().expect("fw lock");
        let before = rules.len();
        rules.retain(|r| r.rule_name != rule_name);
        let removed = rules.len() < before;
        self.persist(&rules);
        Ok(removed)
    }

    fn persist(&self, rules: &[FirewallRuleItem]) {
        if let Some(parent) = self.state_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(rules) {
            let _ = fs::write(&self.state_path, json);
        }
    }
}
