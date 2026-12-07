pub mod dns_cache;
pub mod etw_net;
pub mod ip_helper;
pub mod proxy_clash;
pub mod replay_mock;
pub mod sni_trait;
pub mod tcp_estats;

use flowlens_proto::{FlowStatus, LogEventKind, PolicyAction, Protocol};
use serde::{Deserialize, Serialize};

/// Unified raw sample produced by any collector (IP Helper, ETW, TCP EStats, Proxy Adapter, or Replay).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RawFlowEvent {
    pub id: String,
    pub timestamp_ms: i64,
    pub kind: LogEventKind,
    pub protocol: Protocol,
    pub status: FlowStatus,
    pub pid: u32,
    pub process_name_hint: Option<String>,
    pub local_addr: String,
    pub local_port: u16,
    pub remote_host: Option<String>,
    pub remote_ip: String,
    pub remote_port: u16,
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    pub rx_bps: u64,
    pub tx_bps: u64,
    pub duration_ms: u64,
    pub policy_action: Option<PolicyAction>,
    pub proxy_node: Option<String>,
    pub matched_rule: Option<String>,
    pub source_tag: String,
}

/// Checks whether the current Windows process holds an elevated Administrator token.
#[cfg(windows)]
pub fn is_process_elevated() -> bool {
    use std::mem::size_of;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    unsafe {
        let mut token = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
            return false;
        }
        let mut elevation = TOKEN_ELEVATION::default();
        let mut returned_len = 0u32;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            Some(&mut elevation as *mut _ as *mut _),
            size_of::<TOKEN_ELEVATION>() as u32,
            &mut returned_len,
        )
        .is_ok();
        let _ = CloseHandle(token);
        ok && elevation.TokenIsElevated != 0
    }
}

#[cfg(not(windows))]
pub fn is_process_elevated() -> bool {
    false
}
