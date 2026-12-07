use crate::dns_cache::DnsCacheResolver;
use crate::etw_net::{EtwFlowKey, EtwNetworkMonitor};
use crate::tcp_estats::{TcpEstatsTracker, TcpTupleKey};
use crate::RawFlowEvent;
use chrono::Utc;
use flowlens_proto::{FlowStatus, LogEventKind, Protocol};
use std::collections::{HashMap, HashSet};
use std::net::Ipv4Addr;

/// Stateful Windows native live socket & byte collector combining:
/// 1. `GetExtendedTcpTable` / `GetExtendedUdpTable` (socket <-> PID ground truth)
/// 2. `GetPerTcpConnectionEStats` (exact TCP per-connection bytes when elevated)
/// 3. Private ETW `FlowLens-NetTrace` (real-time TCP + UDP byte events when elevated)
/// 4. Local DNS resolver cache (`IP -> domain`)
pub struct WindowsLiveCollector {
    estats: TcpEstatsTracker,
    etw: EtwNetworkMonitor,
    dns: DnsCacheResolver,
    first_seen_ms: HashMap<String, i64>,
}

impl WindowsLiveCollector {
    pub fn new(is_elevated: bool) -> Self {
        Self {
            estats: TcpEstatsTracker::new(),
            etw: EtwNetworkMonitor::start_if_elevated(is_elevated),
            dns: DnsCacheResolver::new(),
            first_seen_ms: HashMap::new(),
        }
    }

    pub fn etw_active(&self) -> bool {
        self.etw.is_active()
    }

    pub fn snapshot(&mut self, interval_secs: f64) -> Vec<RawFlowEvent> {
        self.dns.maybe_refresh();
        let etw_rates = self.etw.drain_rates(interval_secs);
        let now_ms = Utc::now().timestamp_millis();

        let mut out = Vec::new();
        let mut seen_etw_keys = HashSet::new();

        #[cfg(windows)]
        self.collect_tcp_v4(now_ms, interval_secs, &etw_rates, &mut seen_etw_keys, &mut out);

        // Also surface real-time UDP & short-lived ETW flows (QUIC/Bilibili/YouTube/games/DNS)
        for (key, (rx_bytes, tx_bytes, rx_bps, tx_bps)) in &etw_rates {
            if seen_etw_keys.contains(key) || key.pid == 0 {
                continue;
            }
            if *rx_bps == 0 && *tx_bps == 0 && *rx_bytes < 1024 && *tx_bytes < 1024 {
                continue;
            }
            let proto = if key.is_udp {
                if key.remote_port == 443 {
                    Protocol::Quic
                } else {
                    Protocol::Udp
                }
            } else {
                Protocol::Tcp
            };
            let id = format!(
                "etw-{}-{}-{}-{}:{}",
                if key.is_udp { "udp" } else { "tcp" },
                key.pid,
                key.local_port,
                key.remote_ip,
                key.remote_port
            );
            let started = *self.first_seen_ms.entry(id.clone()).or_insert(now_ms);
            let remote_host = self.dns.lookup(&key.remote_ip).map(|s| s.to_string());

            out.push(RawFlowEvent {
                id,
                timestamp_ms: now_ms,
                kind: if key.remote_port == 53 {
                    LogEventKind::DnsQuery
                } else {
                    LogEventKind::FlowEvent
                },
                protocol: proto,
                status: FlowStatus::Active,
                pid: key.pid,
                process_name_hint: None,
                local_addr: "0.0.0.0".to_string(),
                local_port: key.local_port,
                remote_host,
                remote_ip: key.remote_ip.clone(),
                remote_port: key.remote_port,
                rx_bytes: *rx_bytes,
                tx_bytes: *tx_bytes,
                rx_bps: *rx_bps,
                tx_bps: *tx_bps,
                duration_ms: now_ms.saturating_sub(started) as u64,
                policy_action: None,
                proxy_node: None,
                matched_rule: None,
                source_tag: "etw_net".to_string(),
            });
        }

        if self.first_seen_ms.len() > 2500 {
            self.first_seen_ms.retain(|_, ts| now_ms - *ts < 300_000);
        }

        out
    }

    #[cfg(windows)]
    fn collect_tcp_v4(
        &mut self,
        now_ms: i64,
        interval_secs: f64,
        etw_rates: &HashMap<EtwFlowKey, (u64, u64, u64, u64)>,
        seen_etw_keys: &mut HashSet<EtwFlowKey>,
        out: &mut Vec<RawFlowEvent>,
    ) {
        use windows::Win32::Foundation::NO_ERROR;
        use windows::Win32::NetworkManagement::IpHelper::{
            GetExtendedTcpTable, MIB_TCPTABLE_OWNER_PID, TCP_TABLE_OWNER_PID_ALL,
        };
        use windows::Win32::Networking::WinSock::AF_INET;

        let mut size: u32 = 0;
        unsafe {
            let _ = GetExtendedTcpTable(
                None,
                &mut size,
                false,
                AF_INET.0 as u32,
                TCP_TABLE_OWNER_PID_ALL,
                0,
            );
            if size == 0 {
                return;
            }
            let mut buffer = vec![0u8; size as usize + 4096];
            let mut buf_size = buffer.len() as u32;
            let ret = GetExtendedTcpTable(
                Some(buffer.as_mut_ptr() as *mut _),
                &mut buf_size,
                false,
                AF_INET.0 as u32,
                TCP_TABLE_OWNER_PID_ALL,
                0,
            );
            if ret != NO_ERROR.0 {
                return;
            }
            let table = &*(buffer.as_ptr() as *const MIB_TCPTABLE_OWNER_PID);
            let count = table.dwNumEntries as usize;
            let rows = std::slice::from_raw_parts(table.table.as_ptr(), count);

            let mut active_tuples = HashSet::with_capacity(count);
            for row in rows {
                // Filter LISTEN (2), closed/zero remote, and PID 0 TIME_WAIT residual Idle noise
                if row.dwState == 2 || row.dwRemoteAddr == 0 || row.dwOwningPid == 0 {
                    continue;
                }
                let local_ip = Ipv4Addr::from(u32::from_be(row.dwLocalAddr));
                let remote_ip = Ipv4Addr::from(u32::from_be(row.dwRemoteAddr));
                let local_port = u16::from_be(row.dwLocalPort as u16);
                let remote_port = u16::from_be(row.dwRemotePort as u16);

                let tuple_key = TcpTupleKey {
                    local_addr: row.dwLocalAddr,
                    local_port: row.dwLocalPort,
                    remote_addr: row.dwRemoteAddr,
                    remote_port: row.dwRemotePort,
                };
                active_tuples.insert(tuple_key);

                let estats = self.estats.query_tcp_v4(
                    row.dwState,
                    row.dwLocalAddr,
                    row.dwLocalPort,
                    row.dwRemoteAddr,
                    row.dwRemotePort,
                    interval_secs,
                );

                let etw_key = EtwFlowKey {
                    pid: row.dwOwningPid,
                    is_udp: false,
                    local_port,
                    remote_ip: remote_ip.to_string(),
                    remote_port,
                };
                let (rx_bytes, tx_bytes, rx_bps, tx_bps) =
                    if let Some(&(erx, etx, erxb, etxb)) = etw_rates.get(&etw_key) {
                        seen_etw_keys.insert(etw_key);
                        (
                            estats.rx_bytes.max(erx),
                            estats.tx_bytes.max(etx),
                            estats.rx_bps.max(erxb),
                            estats.tx_bps.max(etxb),
                        )
                    } else {
                        (estats.rx_bytes, estats.tx_bytes, estats.rx_bps, estats.tx_bps)
                    };

                let status = if row.dwState == 5 {
                    FlowStatus::Active
                } else {
                    FlowStatus::Closed
                };
                let id = format!(
                    "tcp-{}-{}:{}-{}:{}",
                    row.dwOwningPid, local_ip, local_port, remote_ip, remote_port
                );
                let started = *self.first_seen_ms.entry(id.clone()).or_insert(now_ms);
                let remote_ip_str = remote_ip.to_string();
                let remote_host = self.dns.lookup(&remote_ip_str).map(|s| s.to_string());

                out.push(RawFlowEvent {
                    id,
                    timestamp_ms: now_ms,
                    kind: LogEventKind::FlowEvent,
                    protocol: Protocol::Tcp,
                    status,
                    pid: row.dwOwningPid,
                    process_name_hint: None,
                    local_addr: local_ip.to_string(),
                    local_port,
                    remote_host,
                    remote_ip: remote_ip_str,
                    remote_port,
                    rx_bytes,
                    tx_bytes,
                    rx_bps,
                    tx_bps,
                    duration_ms: now_ms.saturating_sub(started) as u64,
                    policy_action: None,
                    proxy_node: None,
                    matched_rule: None,
                    source_tag: if estats.rx_bytes > 0 || estats.tx_bytes > 0 || rx_bps > 0 || tx_bps > 0 {
                        "etw_estats".to_string()
                    } else {
                        "ip_helper".to_string()
                    },
                });
            }
            self.estats.retain_active(&active_tuples);
        }
    }
}
