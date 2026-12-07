use flowlens_proto::GeoInfo;
use std::net::IpAddr;

/// Offline GeoIP & ASN resolver with zero external network calls.
/// Recognizes loopback/LAN/TUN addresses, major cloud/CDN prefixes, domain hints,
/// and proxy landing node locations (for two-hop 3D Globe visualization).
pub fn resolve_geo(remote_ip: &str, remote_host: &str) -> GeoInfo {
    if is_local_or_private(remote_ip, remote_host) {
        return GeoInfo {
            country_code: "LAN".to_string(),
            country_name: "本机与局域网".to_string(),
            city: Some("Local".to_string()),
            asn: Some("Private Network".to_string()),
            lat: 31.23,
            lon: 121.47,
        };
    }

    let host_l = remote_host.to_ascii_lowercase();

    // Domain & cloud CIDR offline heuristics
    if host_l.ends_with(".cn")
        || host_l.contains("bilibili")
        || host_l.contains("bilivideo")
        || host_l.contains("163.com")
        || host_l.contains("126.net")
        || host_l.contains("qq.com")
        || host_l.contains("weixin")
        || host_l.contains("aliyun")
        || host_l.contains("steamcontent")
        || remote_ip.starts_with("119.29.")
        || remote_ip.starts_with("183.3.")
        || remote_ip.starts_with("59.111.")
        || remote_ip.starts_with("20.190.")
    {
        return GeoInfo {
            country_code: "CN".to_string(),
            country_name: "中国".to_string(),
            city: Some("上海/深圳".to_string()),
            asn: Some("China Cloud / ISP".to_string()),
            lat: 31.23,
            lon: 121.47,
        };
    }

    if host_l.contains("github") || remote_ip.starts_with("140.82.") {
        return GeoInfo {
            country_code: "US".to_string(),
            country_name: "美国".to_string(),
            city: Some("圣何塞".to_string()),
            asn: Some("AS36459 GitHub".to_string()),
            lat: 37.33,
            lon: -121.89,
        };
    }

    if host_l.contains("googleapis")
        || host_l.contains("google.")
        || host_l.contains("youtube")
        || remote_ip.starts_with("142.250.")
    {
        return GeoInfo {
            country_code: "SG".to_string(),
            country_name: "新加坡".to_string(),
            city: Some("新加坡".to_string()),
            asn: Some("AS15169 Google LLC".to_string()),
            lat: 1.35,
            lon: 103.82,
        };
    }

    if host_l.contains("skk.moe")
        || host_l.contains("cloudflare")
        || remote_ip.starts_with("104.21.")
        || remote_ip.starts_with("104.18.")
        || remote_ip.starts_with("1.1.1.")
    {
        return GeoInfo {
            country_code: "JP".to_string(),
            country_name: "日本".to_string(),
            city: Some("东京".to_string()),
            asn: Some("AS13335 Cloudflare".to_string()),
            lat: 35.68,
            lon: 139.69,
        };
    }

    if remote_ip.starts_with("185.220.") {
        return GeoInfo {
            country_code: "DE".to_string(),
            country_name: "德国".to_string(),
            city: Some("法兰克福".to_string()),
            asn: Some("AS205100 Unknown VPS".to_string()),
            lat: 50.11,
            lon: 8.68,
        };
    }

    if remote_ip.starts_with("103.10.") {
        return GeoInfo {
            country_code: "HK".to_string(),
            country_name: "中国香港".to_string(),
            city: Some("香港".to_string()),
            asn: Some("AS32590 Valve CDN".to_string()),
            lat: 22.32,
            lon: 114.17,
        };
    }

    // Fallback deterministic bucket by first IP octet so unknown global IPs still map cleanly
    let first_octet: u8 = remote_ip
        .split('.')
        .next()
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    match first_octet % 4 {
        0 => GeoInfo {
            country_code: "US".to_string(),
            country_name: "美国".to_string(),
            city: Some("洛杉矶".to_string()),
            asn: Some("Global Transit".to_string()),
            lat: 34.05,
            lon: -118.24,
        },
        1 => GeoInfo {
            country_code: "SG".to_string(),
            country_name: "新加坡".to_string(),
            city: Some("新加坡".to_string()),
            asn: Some("APAC Cloud".to_string()),
            lat: 1.35,
            lon: 103.82,
        },
        2 => GeoInfo {
            country_code: "JP".to_string(),
            country_name: "日本".to_string(),
            city: Some("东京".to_string()),
            asn: Some("APAC Transit".to_string()),
            lat: 35.68,
            lon: 139.69,
        },
        _ => GeoInfo {
            country_code: "EU".to_string(),
            country_name: "欧洲".to_string(),
            city: Some("法兰克福".to_string()),
            asn: Some("EU Transit".to_string()),
            lat: 50.11,
            lon: 8.68,
        },
    }
}

/// Infers proxy relay node geography from node name (`HK-01`, `JP-02`, `VPS[clash-pc-2]`, `SG`, `US`).
pub fn resolve_proxy_node_geo(node_name: &str) -> GeoInfo {
    let u = node_name.to_ascii_uppercase();
    if u.contains("HK") || u.contains("香港") {
        GeoInfo {
            country_code: "HK".to_string(),
            country_name: "中国香港".to_string(),
            city: Some("香港".to_string()),
            asn: None,
            lat: 22.32,
            lon: 114.17,
        }
    } else if u.contains("JP") || u.contains("日本") || u.contains("TOKYO") {
        GeoInfo {
            country_code: "JP".to_string(),
            country_name: "日本".to_string(),
            city: Some("东京".to_string()),
            asn: None,
            lat: 35.68,
            lon: 139.69,
        }
    } else if u.contains("SG") || u.contains("新加坡") {
        GeoInfo {
            country_code: "SG".to_string(),
            country_name: "新加坡".to_string(),
            city: Some("新加坡".to_string()),
            asn: None,
            lat: 1.35,
            lon: 103.82,
        }
    } else if u.contains("US") || u.contains("美国") {
        GeoInfo {
            country_code: "US".to_string(),
            country_name: "美国".to_string(),
            city: Some("洛杉矶".to_string()),
            asn: None,
            lat: 34.05,
            lon: -118.24,
        }
    } else {
        // Default nearby APAC relay hub (e.g. VPS[clash-pc-2])
        GeoInfo {
            country_code: "HK".to_string(),
            country_name: "代理中转节点".to_string(),
            city: Some("香港/东京".to_string()),
            asn: None,
            lat: 22.32,
            lon: 114.17,
        }
    }
}

pub fn is_local_or_private(ip_str: &str, host: &str) -> bool {
    if host.eq_ignore_ascii_case("localhost") || host == "127.0.0.1" || host == "::1" {
        return true;
    }
    if let Ok(ip) = ip_str.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => {
                v4.is_loopback()
                    || v4.is_private()
                    || v4.is_link_local()
                    || v4.is_unspecified()
                    || v4.is_multicast()
            }
            IpAddr::V6(v6) => v6.is_loopback() || v6.is_unspecified(),
        };
    }
    false
}
