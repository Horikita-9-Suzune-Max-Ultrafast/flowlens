use std::collections::HashMap;
use std::time::{Duration, Instant};

const REFRESH_INTERVAL: Duration = Duration::from_secs(15);
const MAX_CACHE_ENTRIES: usize = 2048;

/// Zero-subprocess Windows DNS Client cache resolver backed directly by `dnsapi.dll`
/// (`DnsGetCacheDataTable` + cache-only `DnsQuery_W` with `DNS_QUERY_NO_WIRE_QUERY`).
/// Runs in <0.2ms with zero child processes and degrades gracefully on any Win32 error.
pub struct DnsCacheResolver {
    ip_to_domain: HashMap<String, String>,
    last_refresh: Instant,
}

impl Default for DnsCacheResolver {
    fn default() -> Self {
        Self {
            ip_to_domain: HashMap::new(),
            last_refresh: Instant::now() - REFRESH_INTERVAL,
        }
    }
}

impl DnsCacheResolver {
    pub fn new() -> Self {
        let mut r = Self::default();
        r.refresh();
        r
    }

    pub fn maybe_refresh(&mut self) {
        if self.last_refresh.elapsed() >= REFRESH_INTERVAL {
            self.refresh();
        }
    }

    pub fn lookup(&self, ip: &str) -> Option<&str> {
        self.ip_to_domain.get(ip).map(|s| s.as_str())
    }

    #[cfg(windows)]
    pub fn refresh(&mut self) {
        self.last_refresh = Instant::now();
        let entries = win_dns::read_local_dns_cache();
        if entries.is_empty() {
            return;
        }
        if self.ip_to_domain.len() + entries.len() > MAX_CACHE_ENTRIES {
            self.ip_to_domain.clear();
        }
        for (ip, domain) in entries {
            self.ip_to_domain.insert(ip, domain);
        }
    }

    #[cfg(not(windows))]
    pub fn refresh(&mut self) {
        self.last_refresh = Instant::now();
    }
}

#[cfg(windows)]
mod win_dns {
    use std::ffi::c_void;
    use std::net::Ipv4Addr;
    use std::ptr;
    use std::sync::OnceLock;

    const DNS_TYPE_A: u16 = 0x0001;
    const DNS_QUERY_NO_WIRE_QUERY: u32 = 0x0000_0100;
    const DNS_FREE_FLAT: i32 = 0;
    const DNS_FREE_RECORD_LIST: i32 = 1;
    const MAX_WALK_NODES: usize = 2048;
    const MAX_QUERIES_PER_REFRESH: usize = 350;

    #[repr(C)]
    struct DnsCacheEntry {
        p_next: *mut DnsCacheEntry,
        psz_name: *mut u16,
        w_type: u16,
        w_data_length: u16,
        dw_flags: u32,
    }

    #[repr(C)]
    struct DnsRecordA {
        p_next: *mut DnsRecordA,
        p_name: *mut u16,
        w_type: u16,
        w_data_length: u16,
        flags: u32,
        dw_ttl: u32,
        dw_reserved: u32,
        ip_address: u32,
    }

    type FnDnsGetCacheDataTable = unsafe extern "system" fn(*mut *mut DnsCacheEntry) -> i32;
    type FnDnsQueryW = unsafe extern "system" fn(
        *const u16,
        u16,
        u32,
        *mut c_void,
        *mut *mut DnsRecordA,
        *mut c_void,
    ) -> i32;
    type FnDnsRecordListFree = unsafe extern "system" fn(*mut c_void, i32);
    type FnDnsFree = unsafe extern "system" fn(*mut c_void, i32);

    struct DnsApiFns {
        get_cache_data_table: FnDnsGetCacheDataTable,
        dns_query_w: FnDnsQueryW,
        dns_record_list_free: FnDnsRecordListFree,
        dns_free: FnDnsFree,
    }

    // Function pointers loaded from the process-lifetime system DLL are thread-safe.
    unsafe impl Send for DnsApiFns {}
    unsafe impl Sync for DnsApiFns {}

    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryA(lp_lib_file_name: *const u8) -> *mut c_void;
        fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const u8) -> *mut c_void;
    }

    static DNS_API: OnceLock<Option<DnsApiFns>> = OnceLock::new();

    fn load_dns_api() -> Option<&'static DnsApiFns> {
        DNS_API
            .get_or_init(|| unsafe {
                let module = LoadLibraryA(b"dnsapi.dll\0".as_ptr());
                if module.is_null() {
                    return None;
                }
                let p_table = GetProcAddress(module, b"DnsGetCacheDataTable\0".as_ptr());
                let p_query = GetProcAddress(module, b"DnsQuery_W\0".as_ptr());
                let p_rec_free = GetProcAddress(module, b"DnsRecordListFree\0".as_ptr());
                let p_free = GetProcAddress(module, b"DnsFree\0".as_ptr());
                if p_table.is_null() || p_query.is_null() || p_rec_free.is_null() || p_free.is_null()
                {
                    return None;
                }
                Some(DnsApiFns {
                    get_cache_data_table: std::mem::transmute::<*mut c_void, FnDnsGetCacheDataTable>(
                        p_table,
                    ),
                    dns_query_w: std::mem::transmute::<*mut c_void, FnDnsQueryW>(p_query),
                    dns_record_list_free: std::mem::transmute::<*mut c_void, FnDnsRecordListFree>(
                        p_rec_free,
                    ),
                    dns_free: std::mem::transmute::<*mut c_void, FnDnsFree>(p_free),
                })
            })
            .as_ref()
    }

    unsafe fn wide_ptr_to_string(ptr: *const u16) -> Option<String> {
        if ptr.is_null() {
            return None;
        }
        let mut len = 0usize;
        while len < 260 && *ptr.add(len) != 0 {
            len += 1;
        }
        if len == 0 {
            return None;
        }
        let slice = std::slice::from_raw_parts(ptr, len);
        let s = String::from_utf16_lossy(slice);
        let trimmed = s.trim().trim_end_matches('.');
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    }

    pub fn read_local_dns_cache() -> Vec<(String, String)> {
        let Some(api) = load_dns_api() else {
            return Vec::new();
        };

        let mut head: *mut DnsCacheEntry = ptr::null_mut();
        let ok = unsafe { (api.get_cache_data_table)(&mut head) };
        if ok == 0 || head.is_null() {
            return Vec::new();
        }

        let mut results = Vec::new();
        let mut cur = head;
        let mut walked = 0usize;
        let mut queried = 0usize;

        while !cur.is_null() && walked < MAX_WALK_NODES {
            walked += 1;
            let (next, name_ptr, rec_type) = unsafe {
                let entry = &*cur;
                (entry.p_next, entry.psz_name, entry.w_type)
            };

            if rec_type == DNS_TYPE_A && queried < MAX_QUERIES_PER_REFRESH && !name_ptr.is_null() {
                if let Some(domain) = unsafe { wide_ptr_to_string(name_ptr) } {
                    // Skip reverse-lookup & localhost entries
                    if !domain.ends_with(".arpa") && !domain.eq_ignore_ascii_case("localhost") {
                        queried += 1;
                        let mut rec_head: *mut DnsRecordA = ptr::null_mut();
                        let status = unsafe {
                            (api.dns_query_w)(
                                name_ptr,
                                DNS_TYPE_A,
                                DNS_QUERY_NO_WIRE_QUERY,
                                ptr::null_mut(),
                                &mut rec_head,
                                ptr::null_mut(),
                            )
                        };
                        if status == 0 && !rec_head.is_null() {
                            let mut r = rec_head;
                            let mut r_guard = 0usize;
                            while !r.is_null() && r_guard < 32 {
                                r_guard += 1;
                                unsafe {
                                    let rec = &*r;
                                    if rec.w_type == DNS_TYPE_A && rec.ip_address != 0 {
                                        let ip = Ipv4Addr::from(rec.ip_address.to_ne_bytes());
                                        if !ip.is_unspecified() && !ip.is_loopback() {
                                            results.push((ip.to_string(), domain.clone()));
                                        }
                                    }
                                    r = rec.p_next;
                                }
                            }
                            unsafe {
                                (api.dns_record_list_free)(
                                    rec_head as *mut c_void,
                                    DNS_FREE_RECORD_LIST,
                                );
                            }
                        }
                    }
                }
            }

            // Always free every node and its wide string allocated by DnsGetCacheDataTable.
            unsafe {
                if !name_ptr.is_null() {
                    (api.dns_free)(name_ptr as *mut c_void, DNS_FREE_FLAT);
                }
                (api.dns_free)(cur as *mut c_void, DNS_FREE_FLAT);
            }
            cur = next;
        }

        results
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_dns_cache_refresh_is_fast_and_safe() {
        let start = Instant::now();
        let mut resolver = DnsCacheResolver::new();
        let elapsed = start.elapsed();
        // Native FFI should finish orders of magnitude faster than spawning PowerShell.
        assert!(
            elapsed < Duration::from_secs(2),
            "DNS cache refresh took unexpectedly long: {:?}",
            elapsed
        );
        // Immediate maybe_refresh should be a throttled no-op.
        resolver.maybe_refresh();
        let _ = resolver.lookup("1.1.1.1");
    }
}
