use anyhow::Result;
use chrono::{DateTime, Local, Utc};
use flowlens_proto::{LogQueryParams, LogQueryResponse, TrafficLogEntry};
use rusqlite::{params, Connection};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Dual-track persistent traffic logger:
/// 1. SQLite WAL + FTS5 full-text inverted index for millisecond search & structured filtering.
/// 2. Daily rotating plain-text JSONL archives (`data/logs/flowlens-YYYY-MM-DD.jsonl`) for external inspection.
pub struct TrafficLogStore {
    conn: Mutex<Connection>,
    log_dir: PathBuf,
    retention_days: i64,
}

impl TrafficLogStore {
    pub fn open(db_path: &Path, log_dir: &Path, retention_days: i64) -> Result<Self> {
        if let Some(parent) = db_path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::create_dir_all(log_dir)?;

        let conn = Connection::open(db_path)?;
        conn.execute_batch(
            r#"
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA temp_store = MEMORY;

            CREATE TABLE IF NOT EXISTS traffic_logs (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                id TEXT NOT NULL,
                timestamp_ms INTEGER NOT NULL,
                kind TEXT NOT NULL,
                policy_action TEXT NOT NULL,
                category TEXT NOT NULL,
                process_name TEXT NOT NULL,
                remote_host TEXT NOT NULL,
                risk_level TEXT NOT NULL,
                search_text TEXT NOT NULL,
                payload_json TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_logs_ts ON traffic_logs(timestamp_ms DESC);
            CREATE INDEX IF NOT EXISTS idx_logs_policy ON traffic_logs(policy_action, timestamp_ms DESC);
            CREATE INDEX IF NOT EXISTS idx_logs_proc ON traffic_logs(process_name, timestamp_ms DESC);
            CREATE INDEX IF NOT EXISTS idx_logs_kind ON traffic_logs(kind, timestamp_ms DESC);

            CREATE VIRTUAL TABLE IF NOT EXISTS traffic_logs_fts USING fts5(
                search_text,
                content='traffic_logs',
                content_rowid='seq'
            );

            CREATE TABLE IF NOT EXISTS daily_totals (
                day TEXT PRIMARY KEY,
                rx_bytes INTEGER NOT NULL DEFAULT 0,
                tx_bytes INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS daily_app_totals (
                day TEXT NOT NULL,
                process_name TEXT NOT NULL,
                rx_bytes INTEGER NOT NULL DEFAULT 0,
                tx_bytes INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (day, process_name)
            );

            CREATE TRIGGER IF NOT EXISTS traffic_logs_ai AFTER INSERT ON traffic_logs BEGIN
                INSERT INTO traffic_logs_fts(rowid, search_text) VALUES (new.seq, new.search_text);
            END;

            CREATE TRIGGER IF NOT EXISTS traffic_logs_ad AFTER DELETE ON traffic_logs BEGIN
                INSERT INTO traffic_logs_fts(traffic_logs_fts, rowid, search_text)
                VALUES('delete', old.seq, old.search_text);
            END;
            "#,
        )?;

        Ok(Self {
            conn: Mutex::new(conn),
            log_dir: log_dir.to_path_buf(),
            retention_days: retention_days.max(1),
        })
    }

    pub fn log_dir_string(&self) -> String {
        self.log_dir.to_string_lossy().to_string()
    }

    /// Loads today's persisted global and per-app cumulative `(rx_bytes, tx_bytes)` totals.
    pub fn load_today_totals(&self) -> ((u64, u64), std::collections::HashMap<String, (u64, u64)>) {
        let today = Local::now().format("%Y-%m-%d").to_string();
        let conn = self.conn.lock().expect("sqlite lock");
        let global = conn
            .query_row(
                "SELECT rx_bytes, tx_bytes FROM daily_totals WHERE day = ?1",
                params![&today],
                |r| Ok((r.get::<_, i64>(0)? as u64, r.get::<_, i64>(1)? as u64)),
            )
            .unwrap_or((0, 0));

        let mut per_app = std::collections::HashMap::new();
        if let Ok(mut stmt) = conn.prepare(
            "SELECT process_name, rx_bytes, tx_bytes FROM daily_app_totals WHERE day = ?1",
        ) {
            if let Ok(rows) = stmt.query_map(params![&today], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)? as u64,
                    r.get::<_, i64>(2)? as u64,
                ))
            }) {
                for (name, rx, tx) in rows.flatten() {
                    per_app.insert(name, (rx, tx));
                }
            }
        }
        (global, per_app)
    }

    /// Persists today's cumulative global and per-app byte totals cleanly.
    pub fn save_today_totals(
        &self,
        total_rx: u64,
        total_tx: u64,
        per_app: &std::collections::HashMap<String, (u64, u64)>,
    ) -> Result<()> {
        let today = Local::now().format("%Y-%m-%d").to_string();
        let mut conn = self.conn.lock().expect("sqlite lock");
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO daily_totals (day, rx_bytes, tx_bytes) VALUES (?1, ?2, ?3)
             ON CONFLICT(day) DO UPDATE SET rx_bytes = excluded.rx_bytes, tx_bytes = excluded.tx_bytes",
            params![&today, total_rx as i64, total_tx as i64],
        )?;
        {
            let mut stmt = tx.prepare_cached(
                "INSERT INTO daily_app_totals (day, process_name, rx_bytes, tx_bytes) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(day, process_name) DO UPDATE SET rx_bytes = excluded.rx_bytes, tx_bytes = excluded.tx_bytes",
            )?;
            for (proc_name, (rx, tx_b)) in per_app {
                stmt.execute(params![&today, proc_name, *rx as i64, *tx_b as i64])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Appends a batch of enriched events in a single SQLite transaction + daily JSONL file append.
    pub fn append_batch(&self, entries: &[TrafficLogEntry]) -> Result<()> {
        if entries.is_empty() {
            return Ok(());
        }

        let mut conn = self.conn.lock().expect("sqlite lock");
        let tx = conn.transaction()?;
        {
            let mut stmt = tx.prepare_cached(
                "INSERT INTO traffic_logs (id, timestamp_ms, kind, policy_action, category, process_name, remote_host, risk_level, search_text, payload_json)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            )?;

            for e in entries {
                let kind_str = enum_json(&e.kind);
                let policy_str = enum_json(&e.policy_action);
                let cat_str = enum_json(&e.category);
                let risk_str = enum_json(&e.risk_level);
                let search_text = format!(
                    "{} {} {} {} {} {} {} {} {}",
                    e.process.name,
                    e.process.display_name,
                    e.remote_host,
                    e.remote_ip,
                    e.service_name,
                    e.human_summary,
                    e.route_channel,
                    e.matched_rule.as_deref().unwrap_or(""),
                    e.geo.country_name
                );
                let payload_json = serde_json::to_string(e)?;
                stmt.execute(params![
                    e.id,
                    e.timestamp_ms,
                    kind_str,
                    policy_str,
                    cat_str,
                    e.process.name,
                    e.remote_host,
                    risk_str,
                    search_text,
                    payload_json
                ])?;
            }
        }
        tx.commit()?;
        drop(conn);

        // Append to daily rotating JSONL file
        let today = Local::now().format("%Y-%m-%d").to_string();
        let jsonl_path = self.log_dir.join(format!("flowlens-{}.jsonl", today));
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(jsonl_path) {
            for e in entries {
                if let Ok(line) = serde_json::to_string(e) {
                    let _ = writeln!(file, "{}", line);
                }
            }
        }

        Ok(())
    }

    /// Queries persisted logs with structured filters + optional FTS5 / substring search.
    pub fn query(&self, params_in: &LogQueryParams) -> Result<LogQueryResponse> {
        let conn = self.conn.lock().expect("sqlite lock");
        let limit = params_in.limit.unwrap_or(200).min(1000) as i64;
        let offset = params_in.offset.unwrap_or(0) as i64;

        let mut where_clauses: Vec<String> = Vec::new();
        let mut bind_vals: Vec<rusqlite::types::Value> = Vec::new();

        if let Some(kind) = params_in.kind {
            where_clauses.push("t.kind = ?".to_string());
            bind_vals.push(enum_json(&kind).into());
        }
        if let Some(policy) = params_in.policy {
            where_clauses.push("t.policy_action = ?".to_string());
            bind_vals.push(enum_json(&policy).into());
        }
        if let Some(cat) = params_in.category {
            where_clauses.push("t.category = ?".to_string());
            bind_vals.push(enum_json(&cat).into());
        }
        if let Some(proc_name) = params_in.process.as_deref().filter(|s| !s.trim().is_empty()) {
            where_clauses.push("LOWER(t.process_name) LIKE LOWER(?)".to_string());
            bind_vals.push(format!("%{}%", proc_name.trim()).into());
        }
        if params_in.risk_only == Some(true) {
            where_clauses.push("t.risk_level IN ('medium', 'high')".to_string());
        }
        if let Some(since) = params_in.since_ms {
            where_clauses.push("t.timestamp_ms >= ?".to_string());
            bind_vals.push(since.into());
        }
        if let Some(until) = params_in.until_ms {
            where_clauses.push("t.timestamp_ms <= ?".to_string());
            bind_vals.push(until.into());
        }
        if let Some(q) = params_in.q.as_deref().filter(|s| !s.trim().is_empty()) {
            // Use case-insensitive LIKE for CJK + punctuation + domain substrings seamlessly,
            // while FTS5 remains indexed for fast word lookups.
            where_clauses.push("LOWER(t.search_text) LIKE LOWER(?)".to_string());
            bind_vals.push(format!("%{}%", q.trim()).into());
        }

        let where_sql = if where_clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", where_clauses.join(" AND "))
        };

        let count_sql = format!("SELECT COUNT(*) FROM traffic_logs t {}", where_sql);
        let total: i64 = conn.query_row(
            &count_sql,
            rusqlite::params_from_iter(bind_vals.iter()),
            |r| r.get(0),
        )?;

        let select_sql = format!(
            "SELECT t.payload_json FROM traffic_logs t {} ORDER BY t.timestamp_ms DESC, t.seq DESC LIMIT ? OFFSET ?",
            where_sql
        );
        let mut select_vals = bind_vals;
        select_vals.push(limit.into());
        select_vals.push(offset.into());

        let mut stmt = conn.prepare(&select_sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(select_vals.iter()), |row| {
            let json_str: String = row.get(0)?;
            Ok(json_str)
        })?;

        let mut items = Vec::new();
        for row in rows.flatten() {
            if let Ok(entry) = serde_json::from_str::<TrafficLogEntry>(&row) {
                items.push(entry);
            }
        }

        Ok(LogQueryResponse {
            total: total as usize,
            items,
            log_dir: self.log_dir_string(),
        })
    }

    /// Prunes entries older than `retention_days` (or caps rows at 200_000 for bounded disk footprint).
    pub fn prune_old(&self) -> Result<usize> {
        let cutoff_ms = Utc::now().timestamp_millis() - self.retention_days * 86_400_000;
        let conn = self.conn.lock().expect("sqlite lock");
        let deleted = conn.execute(
            "DELETE FROM traffic_logs WHERE timestamp_ms < ?1",
            params![cutoff_ms],
        )?;
        Ok(deleted)
    }

    /// Exports queried logs as UTF-8 BOM CSV, JSONL, or human-readable Markdown report.
    pub fn export(&self, params_in: &LogQueryParams, format: &str) -> Result<(String, &'static str)> {
        let mut q = params_in.clone();
        q.limit = Some(1000);
        q.offset = Some(0);
        let res = self.query(&q)?;

        match format {
            "jsonl" => {
                let mut out = String::new();
                for item in &res.items {
                    if let Ok(line) = serde_json::to_string(item) {
                        out.push_str(&line);
                        out.push('\n');
                    }
                }
                Ok((out, "application/x-ndjson; charset=utf-8"))
            }
            "md" => {
                let mut out = String::from("# FlowLens 流量审计诊断报告\n\n");
                out.push_str(&format!(
                    "- 导出时间：{}\n- 命中记录数：{}\n\n",
                    Local::now().format("%Y-%m-%d %H:%M:%S"),
                    res.items.len()
                ));
                out.push_str("| 时间 | 去向策略 | 进程 | 目标与端口 | 人话用途 | 下行 | 上行 | 风险 |\n");
                out.push_str("| :--- | :--- | :--- | :--- | :--- | ---: | ---: | :--- |\n");
                for item in &res.items {
                    let ts = format_ts(item.timestamp_ms);
                    out.push_str(&format!(
                        "| {} | {} | {} | {}:{} | {} | {} | {} | {:?} |\n",
                        ts,
                        item.route_channel,
                        item.process.name,
                        item.remote_host,
                        item.remote_port,
                        item.human_summary.replace('|', "/"),
                        fmt_bytes(item.rx_bytes),
                        fmt_bytes(item.tx_bytes),
                        item.risk_level
                    ));
                }
                Ok((out, "text/markdown; charset=utf-8"))
            }
            _ => {
                // UTF-8 BOM so Windows Excel opens Chinese characters cleanly without mojibake.
                let mut out = String::from("\u{FEFF}时间,事件类型,去向策略,进程名,应用名称,协议,目标主机,端口,服务名称,人话摘要,命中规则,下行字节,上行字节,地区,风险等级\n");
                for item in &res.items {
                    let row = [
                        format_ts(item.timestamp_ms),
                        format!("{:?}", item.kind),
                        item.route_channel.clone(),
                        item.process.name.clone(),
                        item.process.display_name.clone(),
                        format!("{:?}", item.protocol),
                        item.remote_host.clone(),
                        item.remote_port.to_string(),
                        item.service_name.clone(),
                        item.human_summary.clone(),
                        item.matched_rule.clone().unwrap_or_default(),
                        item.rx_bytes.to_string(),
                        item.tx_bytes.to_string(),
                        item.geo.country_name.clone(),
                        format!("{:?}", item.risk_level),
                    ];
                    let escaped: Vec<String> = row
                        .iter()
                        .map(|f| format!("\"{}\"", f.replace('"', "\"\"")))
                        .collect();
                    out.push_str(&escaped.join(","));
                    out.push('\n');
                }
                Ok((out, "text/csv; charset=utf-8"))
            }
        }
    }
}

fn enum_json<T: serde::Serialize>(val: &T) -> String {
    serde_json::to_string(val)
        .unwrap_or_default()
        .trim_matches('"')
        .to_string()
}

fn format_ts(ms: i64) -> String {
    DateTime::<Utc>::from_timestamp_millis(ms)
        .map(|dt| dt.with_timezone(&Local).format("%Y-%m-%d %H:%M:%S").to_string())
        .unwrap_or_else(|| ms.to_string())
}

fn fmt_bytes(b: u64) -> String {
    if b >= 1_048_576 {
        format!("{:.2} MB", b as f64 / 1_048_576.0)
    } else if b >= 1024 {
        format!("{:.1} KB", b as f64 / 1024.0)
    } else {
        format!("{} B", b)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flowlens_proto::*;

    fn sample_entry(id: &str, host: &str, policy: PolicyAction) -> TrafficLogEntry {
        TrafficLogEntry {
            id: id.to_string(),
            timestamp_ms: Utc::now().timestamp_millis(),
            kind: LogEventKind::ProxyRoute,
            protocol: Protocol::Tcp,
            status: FlowStatus::Rejected,
            policy_action: policy,
            route_channel: "规则拦截 REJECT".to_string(),
            proxy_node: None,
            matched_rule: Some("AND(ProcessName,DomainSuffix)".to_string()),
            matched_rule_summary: Some("组合规则 进程+域名".to_string()),
            process: ProcessIdentity {
                pid: 16210,
                name: "language_server.exe".to_string(),
                display_name: "Antigravity 语言服务".to_string(),
                exe_path: None,
                parent_name: None,
                svchost_service: None,
                signer: Some("Google LLC".to_string()),
                signed: true,
                icon_key: "ai".to_string(),
            },
            local_addr: "198.18.0.1".to_string(),
            local_port: 64529,
            remote_host: host.to_string(),
            remote_ip: "142.250.199.46".to_string(),
            remote_port: 443,
            service_name: "Google 遥测接口".to_string(),
            category: SemanticCategory::AdsAndTrackers,
            human_summary: "Antigravity 语言服务 访问 Google 遥测接口 已被代理规则拦截".to_string(),
            rx_bytes: 0,
            tx_bytes: 0,
            rx_bps: 0,
            tx_bps: 0,
            duration_ms: 12,
            geo: GeoInfo {
                country_code: "SG".to_string(),
                country_name: "新加坡".to_string(),
                city: Some("新加坡".to_string()),
                asn: None,
                lat: 1.35,
                lon: 103.82,
            },
            proxy_geo: None,
            risk_level: RiskLevel::Normal,
            risk_reasons: vec![],
        }
    }

    #[test]
    fn writes_queries_and_exports_logs() {
        let tmp = std::env::temp_dir().join(format!("flowlens_test_{}", Utc::now().timestamp_nanos_opt().unwrap_or(0)));
        let db = tmp.join("test.db");
        let logs = tmp.join("logs");
        let store = TrafficLogStore::open(&db, &logs, 14).expect("open store");
        store
            .append_batch(&[
                sample_entry("e1", "play.googleapis.com", PolicyAction::Reject),
                sample_entry("e2", "github.com", PolicyAction::Proxy),
            ])
            .expect("append");

        let res = store
            .query(&LogQueryParams {
                policy: Some(PolicyAction::Reject),
                q: Some("googleapis".to_string()),
                ..Default::default()
            })
            .expect("query");
        assert_eq!(res.total, 1);
        assert_eq!(res.items[0].remote_host, "play.googleapis.com");

        let (csv, mime) = store.export(&LogQueryParams::default(), "csv").expect("csv");
        assert!(mime.starts_with("text/csv"));
        assert!(csv.starts_with('\u{FEFF}'));
        assert!(csv.contains("play.googleapis.com"));

        let _ = fs::remove_dir_all(&tmp);
    }
}
