use std::collections::HashMap;
use std::process::Command;

/// Periodically snapshots the local Windows DNS Client resolver cache (`ipconfig /displaydns`)
/// to map remote IPs back to real domain names completely offline and without packet drivers.
#[derive(Default)]
pub struct DnsCacheResolver {
    ip_to_domain: HashMap<String, String>,
    refresh_ticks: u64,
}

impl DnsCacheResolver {
    pub fn new() -> Self {
        let mut r = Self::default();
        r.refresh();
        r
    }

    pub fn maybe_refresh(&mut self) {
        self.refresh_ticks += 1;
        if self.refresh_ticks % 24 == 1 {
            self.refresh();
        }
    }

    pub fn lookup(&self, ip: &str) -> Option<&str> {
        self.ip_to_domain.get(ip).map(|s| s.as_str())
    }

    #[cfg(windows)]
    pub fn refresh(&mut self) {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let Ok(output) = Command::new("powershell")
            .args([
                "-NoProfile",
                "-Command",
                "Get-DnsClientCache | Where-Object { $_.Data -match '^\\d+\\.\\d+\\.\\d+\\.\\d+$' } | Select-Object -First 300 -Property Entry,Data | ForEach-Object { \"$($_.Data)=$($_.Entry)\" }",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        else {
            return;
        };

        if !output.status.success() {
            return;
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        for line in stdout.lines() {
            if let Some((ip, domain)) = line.trim().split_once('=') {
                if !ip.is_empty() && !domain.is_empty() {
                    self.ip_to_domain
                        .insert(ip.to_string(), domain.trim_end_matches('.').to_string());
                }
            }
        }
    }

    #[cfg(not(windows))]
    pub fn refresh(&mut self) {}
}
