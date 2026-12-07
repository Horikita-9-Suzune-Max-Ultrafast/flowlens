/// Pluggable passive SNI (TLS ClientHello / QUIC Initial) extractor interface.
/// Core FlowLens requires zero third-party kernel drivers; optional Npcap/WinDivert
/// plugins can implement this trait to enrich direct DoH flows with exact SNI hostnames.
pub trait PassiveSniProvider: Send + Sync {
    fn provider_name(&self) -> &'static str;
    fn lookup_sni(&self, local_port: u16, remote_ip: &str, remote_port: u16) -> Option<String>;
}

/// Default zero-driver no-op provider.
#[derive(Debug, Default)]
pub struct NoopSniProvider;

impl PassiveSniProvider for NoopSniProvider {
    fn provider_name(&self) -> &'static str {
        "none (zero-driver)"
    }

    fn lookup_sni(&self, _local_port: u16, _remote_ip: &str, _remote_port: u16) -> Option<String> {
        None
    }
}
