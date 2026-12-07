use std::collections::{HashMap, HashSet};

/// Tracks per-TCPv4-connection byte deltas using Windows native `SetPerTcpConnectionEStats`
/// and `GetPerTcpConnectionEStats` (`TcpConnectionEstatsData`).
/// Requires Administrator elevation; degrades cleanly to zeros when unprivileged.
#[derive(Default)]
pub struct TcpEstatsTracker {
    enabled_keys: HashSet<TcpTupleKey>,
    prev_totals: HashMap<TcpTupleKey, (u64, u64)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct TcpTupleKey {
    pub local_addr: u32,
    pub local_port: u32,
    pub remote_addr: u32,
    pub remote_port: u32,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct TcpByteStats {
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    pub rx_bps: u64,
    pub tx_bps: u64,
}

impl TcpEstatsTracker {
    pub fn new() -> Self {
        Self::default()
    }

    #[cfg(windows)]
    pub fn query_tcp_v4(
        &mut self,
        state: u32,
        local_addr: u32,
        local_port: u32,
        remote_addr: u32,
        remote_port: u32,
        interval_secs: f64,
    ) -> TcpByteStats {
        use std::mem::size_of;
        use windows::Win32::Foundation::NO_ERROR;
        use windows::Win32::NetworkManagement::IpHelper::{
            GetPerTcpConnectionEStats, SetPerTcpConnectionEStats, TcpConnectionEstatsData,
            MIB_TCPROW_LH, MIB_TCPROW_LH_0, TCP_ESTATS_DATA_ROD_v0, TCP_ESTATS_DATA_RW_v0,
        };

        let key = TcpTupleKey {
            local_addr,
            local_port,
            remote_addr,
            remote_port,
        };

        let row = MIB_TCPROW_LH {
            Anonymous: MIB_TCPROW_LH_0 { dwState: state },
            dwLocalAddr: local_addr,
            dwLocalPort: local_port,
            dwRemoteAddr: remote_addr,
            dwRemotePort: remote_port,
        };

        unsafe {
            if !self.enabled_keys.contains(&key) {
                let rw = TCP_ESTATS_DATA_RW_v0 {
                    EnableCollection: windows::Win32::Foundation::BOOLEAN(1),
                };
                let rw_bytes = std::slice::from_raw_parts(
                    &rw as *const TCP_ESTATS_DATA_RW_v0 as *const u8,
                    size_of::<TCP_ESTATS_DATA_RW_v0>(),
                );
                let ret = SetPerTcpConnectionEStats(
                    &row,
                    TcpConnectionEstatsData,
                    rw_bytes,
                    0,
                    0,
                );
                if ret == NO_ERROR.0 {
                    self.enabled_keys.insert(key);
                } else {
                    return TcpByteStats::default();
                }
            }

            let mut rod = TCP_ESTATS_DATA_ROD_v0::default();
            let rod_bytes = std::slice::from_raw_parts_mut(
                &mut rod as *mut TCP_ESTATS_DATA_ROD_v0 as *mut u8,
                size_of::<TCP_ESTATS_DATA_ROD_v0>(),
            );
            let ret = GetPerTcpConnectionEStats(
                &row,
                TcpConnectionEstatsData,
                None,
                0,
                None,
                0,
                Some(rod_bytes),
                0,
            );
            if ret != NO_ERROR.0 {
                return TcpByteStats::default();
            }

            let rx = rod.DataBytesIn;
            let tx = rod.DataBytesOut;
            let (prev_rx, prev_tx) = self.prev_totals.insert(key, (rx, tx)).unwrap_or((rx, tx));
            let dt = interval_secs.max(0.15);
            let rx_bps = (rx.saturating_sub(prev_rx) as f64 / dt) as u64;
            let tx_bps = (tx.saturating_sub(prev_tx) as f64 / dt) as u64;

            TcpByteStats {
                rx_bytes: rx,
                tx_bytes: tx,
                rx_bps,
                tx_bps,
            }
        }
    }

    #[cfg(not(windows))]
    pub fn query_tcp_v4(
        &mut self,
        _state: u32,
        _local_addr: u32,
        _local_port: u32,
        _remote_addr: u32,
        _remote_port: u32,
        _interval_secs: f64,
    ) -> TcpByteStats {
        TcpByteStats::default()
    }

    pub fn retain_active(&mut self, active: &HashSet<TcpTupleKey>) {
        self.enabled_keys.retain(|k| active.contains(k));
        self.prev_totals.retain(|k, _| active.contains(k));
    }
}
