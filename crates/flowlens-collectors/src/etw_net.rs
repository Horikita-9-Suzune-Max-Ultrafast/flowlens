use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

const ETW_PRUNE_STALE_EPOCHS: u64 = 60;
const ETW_SOFT_CAP: usize = 2500;
const ETW_HARD_CAP: usize = 6000;

/// Key identifying a real-time ETW kernel network flow bucket.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct EtwFlowKey {
    pub pid: u32,
    pub is_udp: bool,
    pub local_port: u16,
    pub remote_ip: String,
    pub remote_port: u16,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct EtwByteCounters {
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    pub last_epoch: u64,
}

/// Real-time Windows ETW (`FlowLens-NetTrace` private system logger with `EVENT_TRACE_FLAG_NETWORK_TCPIP`)
/// capturing both TCP and UDP send/receive byte counts per PID & endpoint.
/// Requires Administrator elevation; starts cleanly in a dedicated background thread and stops on Drop.
pub struct EtwNetworkMonitor {
    active: bool,
    counters: Arc<Mutex<HashMap<EtwFlowKey, EtwByteCounters>>>,
    prev_snapshot: HashMap<EtwFlowKey, EtwByteCounters>,
}

static GLOBAL_ETW_COUNTERS: OnceLock<Arc<Mutex<HashMap<EtwFlowKey, EtwByteCounters>>>> =
    OnceLock::new();
static ETW_EPOCH: AtomicU64 = AtomicU64::new(1);

impl EtwNetworkMonitor {
    pub fn start_if_elevated(is_elevated: bool) -> Self {
        let counters = GLOBAL_ETW_COUNTERS
            .get_or_init(|| Arc::new(Mutex::new(HashMap::new())))
            .clone();

        if !is_elevated {
            return Self {
                active: false,
                counters,
                prev_snapshot: HashMap::new(),
            };
        }

        #[cfg(windows)]
        let active = start_windows_etw_thread();
        #[cfg(not(windows))]
        let active = false;

        Self {
            active,
            counters,
            prev_snapshot: HashMap::new(),
        }
    }

    pub fn is_active(&self) -> bool {
        self.active
    }

    /// Returns `(total_rx, total_tx, delta_rx_bps, delta_tx_bps)` per active flow observed by ETW.
    /// Smoothly prunes stale inactive flows instead of ever hard-clearing live counters.
    pub fn drain_rates(&mut self, interval_secs: f64) -> HashMap<EtwFlowKey, (u64, u64, u64, u64)> {
        let dt = interval_secs.max(0.15);
        let cur_epoch = ETW_EPOCH.fetch_add(1, Ordering::Relaxed) + 1;

        let current = {
            let mut guard = self
                .counters
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            prune_stale_counters(&mut guard, cur_epoch);
            guard.clone()
        };

        let mut out = HashMap::with_capacity(current.len());
        for (k, v) in &current {
            let prev = self.prev_snapshot.get(k).copied().unwrap_or_default();
            let rx_bps = (v.rx_bytes.saturating_sub(prev.rx_bytes) as f64 / dt) as u64;
            let tx_bps = (v.tx_bytes.saturating_sub(prev.tx_bytes) as f64 / dt) as u64;
            out.insert(k.clone(), (v.rx_bytes, v.tx_bytes, rx_bps, tx_bps));
        }
        self.prev_snapshot = current;
        out
    }
}

/// Smoothly prunes inactive ETW entries by staleness epoch while preserving active flows.
fn prune_stale_counters(map: &mut HashMap<EtwFlowKey, EtwByteCounters>, cur_epoch: u64) {
    if map.is_empty() {
        return;
    }

    // Standard staleness pass: drop flows with no packets for ~60 ticks.
    if cur_epoch > ETW_PRUNE_STALE_EPOCHS {
        let cutoff = cur_epoch - ETW_PRUNE_STALE_EPOCHS;
        map.retain(|_, v| v.last_epoch >= cutoff);
    }

    // Soft-cap pass: tighten staleness window before considering eviction.
    if map.len() > ETW_SOFT_CAP {
        let tight_cutoff = cur_epoch.saturating_sub(12);
        map.retain(|_, v| v.last_epoch >= tight_cutoff);
    }

    // If still very large (bursty workload), evict only the oldest ~30% by last_epoch.
    if map.len() > ETW_SOFT_CAP {
        let mut epochs: Vec<u64> = map.values().map(|v| v.last_epoch).collect();
        epochs.sort_unstable();
        let drop_idx = (epochs.len() * 3) / 10;
        let threshold = epochs.get(drop_idx).copied().unwrap_or(cur_epoch);
        map.retain(|_, v| v.last_epoch > threshold);
    }
}

#[cfg(windows)]
fn start_windows_etw_thread() -> bool {
    use std::mem::size_of;
    use windows::core::{GUID, PWSTR};
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Diagnostics::Etw::{
        ControlTraceW, OpenTraceW, ProcessTrace, StartTraceW, CONTROLTRACE_HANDLE,
        EVENT_RECORD, EVENT_TRACE_CONTROL_STOP, EVENT_TRACE_FLAG_NETWORK_TCPIP,
        EVENT_TRACE_LOGFILEW, EVENT_TRACE_LOGFILEW_0, EVENT_TRACE_LOGFILEW_1,
        EVENT_TRACE_PROPERTIES, EVENT_TRACE_REAL_TIME_MODE, EVENT_TRACE_SYSTEM_LOGGER_MODE,
        PROCESS_TRACE_MODE_EVENT_RECORD, PROCESS_TRACE_MODE_REAL_TIME,
        WNODE_FLAG_TRACED_GUID,
    };

    const SESSION_NAME: &str = "FlowLens-NetTrace";
    // TcpIp provider GUID: {9a280ac0-c8e0-11d1-84e2-00c04fb998a2}
    const TCPIP_GUID: GUID = GUID::from_u128(0x9a280ac0_c8e0_11d1_84e2_00c04fb998a2);
    // UdpIp provider GUID: {bf3a50c5-a9c9-4988-a005-2df0b7c80f80}
    const UDPIP_GUID: GUID = GUID::from_u128(0xbf3a50c5_a9c9_4988_a005_2df0b7c80f80);

    unsafe extern "system" fn on_event_record(record: *mut EVENT_RECORD) {
        if record.is_null() {
            return;
        }
        let rec = &*record;
        let provider = rec.EventHeader.ProviderId;
        let is_tcp = provider == TCPIP_GUID;
        let is_udp = provider == UDPIP_GUID;
        if !is_tcp && !is_udp {
            return;
        }

        let opcode = rec.EventHeader.EventDescriptor.Opcode;
        // Standard Kernel Network IPv4 opcodes:
        // Send=10, Recv=11 (TcpIp/UdpIp TypeGroup1 IPv4 layout: PID(4), size(4), daddr(4), saddr(4), dport(2), sport(2))
        let is_send = opcode == 10 || opcode == 42;
        let is_recv = opcode == 11 || opcode == 43;
        if !is_send && !is_recv {
            return;
        }

        let data_len = rec.UserDataLength as usize;
        if rec.UserData.is_null() || data_len < 20 {
            return;
        }
        let data = std::slice::from_raw_parts(rec.UserData as *const u8, data_len);
        let pid = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
        let size = u32::from_le_bytes([data[4], data[5], data[6], data[7]]) as u64;
        if size == 0 {
            return;
        }
        let daddr = Ipv4Addr::new(data[8], data[9], data[10], data[11]);
        let dport = u16::from_be_bytes([data[16], data[17]]);
        let sport = u16::from_be_bytes([data[18], data[19]]);

        let key = EtwFlowKey {
            pid,
            is_udp,
            local_port: sport,
            remote_ip: daddr.to_string(),
            remote_port: dport,
        };

        if let Some(map) = GLOBAL_ETW_COUNTERS.get() {
            if let Ok(mut guard) = map.lock() {
                let epoch = ETW_EPOCH.load(Ordering::Relaxed);
                if guard.len() > ETW_HARD_CAP {
                    // Emergency smooth trim keeping recent active flows (never blind clear).
                    let cutoff = epoch.saturating_sub(4);
                    guard.retain(|_, v| v.last_epoch >= cutoff);
                }
                let entry = guard.entry(key).or_default();
                entry.last_epoch = epoch;
                if is_recv {
                    entry.rx_bytes = entry.rx_bytes.saturating_add(size);
                } else {
                    entry.tx_bytes = entry.tx_bytes.saturating_add(size);
                }
            }
        }
    }

    let name_wide: Vec<u16> = SESSION_NAME.encode_utf16().chain(std::iter::once(0)).collect();
    let prop_size = size_of::<EVENT_TRACE_PROPERTIES>() + name_wide.len() * 2 + 256;
    let qwords = (prop_size + 7) / 8;

    // Stop any stale session from a previous crash before starting fresh (8-byte aligned buffer)
    let mut stop_buf = vec![0u64; qwords];
    unsafe {
        let stop_props = &mut *(stop_buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES);
        stop_props.Wnode.BufferSize = (qwords * 8) as u32;
        stop_props.LoggerNameOffset = size_of::<EVENT_TRACE_PROPERTIES>() as u32;
        let _ = ControlTraceW(
            CONTROLTRACE_HANDLE::default(),
            windows::core::PCWSTR(name_wide.as_ptr()),
            stop_props,
            EVENT_TRACE_CONTROL_STOP,
        );
    }

    let mut start_buf = vec![0u64; qwords];
    let mut session_handle = CONTROLTRACE_HANDLE::default();
    let started = unsafe {
        let props = &mut *(start_buf.as_mut_ptr() as *mut EVENT_TRACE_PROPERTIES);
        props.Wnode.BufferSize = (qwords * 8) as u32;
        props.Wnode.Flags = WNODE_FLAG_TRACED_GUID;
        props.Wnode.ClientContext = 1; // QPC clock
        props.EnableFlags = EVENT_TRACE_FLAG_NETWORK_TCPIP;
        props.LogFileMode = EVENT_TRACE_REAL_TIME_MODE | EVENT_TRACE_SYSTEM_LOGGER_MODE;
        props.LoggerNameOffset = size_of::<EVENT_TRACE_PROPERTIES>() as u32;

        let err = StartTraceW(
            &mut session_handle,
            windows::core::PCWSTR(name_wide.as_ptr()),
            props,
        );
        err == ERROR_SUCCESS
    };

    if !started {
        tracing::warn!("Could not start FlowLens-NetTrace ETW session (falling back to TCP EStats)");
        return false;
    }

    std::thread::Builder::new()
        .name("flowlens-etw-net".to_string())
        .spawn(move || {
            let mut logger_name = name_wide;
            let mut logfile = EVENT_TRACE_LOGFILEW::default();
            logfile.LoggerName = PWSTR(logger_name.as_mut_ptr());
            logfile.Anonymous1 = EVENT_TRACE_LOGFILEW_0 {
                ProcessTraceMode: PROCESS_TRACE_MODE_REAL_TIME | PROCESS_TRACE_MODE_EVENT_RECORD,
            };
            logfile.Anonymous2 = EVENT_TRACE_LOGFILEW_1 {
                EventRecordCallback: Some(on_event_record),
            };

            unsafe {
                let trace_handle = OpenTraceW(&mut logfile);
                if trace_handle.Value != u64::MAX {
                    let handles = [trace_handle];
                    let _ = ProcessTrace(&handles, None, None);
                }
            }
        })
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_key(port: u16) -> EtwFlowKey {
        EtwFlowKey {
            pid: 1234,
            is_udp: false,
            local_port: port,
            remote_ip: "1.1.1.1".to_string(),
            remote_port: 443,
        }
    }

    #[test]
    fn prunes_stale_entries_without_dropping_active_flows() {
        let mut map = HashMap::new();
        map.insert(
            mk_key(1000),
            EtwByteCounters {
                rx_bytes: 5000,
                tx_bytes: 1000,
                last_epoch: 10,
            },
        );
        map.insert(
            mk_key(1001),
            EtwByteCounters {
                rx_bytes: 9000,
                tx_bytes: 2000,
                last_epoch: 95,
            },
        );

        prune_stale_counters(&mut map, 100);
        assert!(!map.contains_key(&mk_key(1000)));
        assert!(map.contains_key(&mk_key(1001)));
    }
}
