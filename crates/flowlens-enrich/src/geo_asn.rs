use flowlens_proto::GeoInfo;
use std::net::IpAddr;

/// Detects RFC 2544 / Clash / Mihomo / Sing-box TUN Fake-IP pool (`198.18.0.0/15`).
pub fn is_fake_ip(ip_str: &str) -> bool {
    if let Ok(IpAddr::V4(v4)) = ip_str.parse::<IpAddr>() {
        let [a, b, _, _] = v4.octets();
        return a == 198 && (b == 18 || b == 19);
    }
    false
}

/// Offline GeoIP & ASN resolver with zero external network calls.
/// Recognizes loopback/LAN/TUN Fake-IP addresses, major cloud/CDN prefixes, domain hints,
/// and proxy landing node locations (for two-hop 3D/2D Globe visualization).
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

    // China mainland services & major cloud/ISP prefixes (differentiated regional hubs)
    if host_l.contains("bilibili")
        || host_l.contains("bilivideo")
        || host_l.contains("qq.com")
        || host_l.contains("weixin")
        || host_l.contains("steamcontent")
        || remote_ip.starts_with("119.29.")
        || remote_ip.starts_with("183.3.")
    {
        return GeoInfo {
            country_code: "CN".to_string(),
            country_name: "中国".to_string(),
            city: Some("深圳/广州".to_string()),
            asn: Some("China South Cloud / CDN".to_string()),
            lat: 22.54,
            lon: 114.06,
        };
    }

    if host_l.ends_with(".cn")
        || host_l.contains("163.com")
        || host_l.contains("126.net")
        || host_l.contains("aliyun")
        || host_l.contains("taobao")
        || host_l.contains("tmall")
        || host_l.contains("jd.com")
        || host_l.contains("baidu")
        || host_l.contains("zhihu")
        || host_l.contains("douyin")
        || host_l.contains("bytedance")
        || host_l.contains("xiaomi")
        || remote_ip.starts_with("59.111.")
        || remote_ip.starts_with("20.190.")
        || remote_ip.starts_with("114.114.")
        || remote_ip.starts_with("223.5.")
    {
        return GeoInfo {
            country_code: "CN".to_string(),
            country_name: "中国".to_string(),
            city: Some("北京/华北".to_string()),
            asn: Some("China Cloud / ISP".to_string()),
            lat: 39.90,
            lon: 116.40,
        };
    }

    // US West Coast (GitHub / OpenAI / Anthropic / Apple / Discord / X)
    if host_l.contains("github")
        || host_l.contains("openai")
        || host_l.contains("chatgpt")
        || host_l.contains("anthropic")
        || host_l.contains("claude")
        || host_l.contains("apple")
        || host_l.contains("icloud")
        || host_l.contains("discord")
        || host_l.contains("twitter")
        || host_l.contains("x.com")
        || host_l.contains("reddit")
        || remote_ip.starts_with("140.82.")
        || remote_ip.starts_with("17.")
    {
        return GeoInfo {
            country_code: "US".to_string(),
            country_name: "美国".to_string(),
            city: Some("圣何塞".to_string()),
            asn: Some("US West Cloud".to_string()),
            lat: 37.33,
            lon: -121.89,
        };
    }

    // US East Coast (AWS / Microsoft / Azure / NVIDIA / Fastly)
    if host_l.contains("amazonaws")
        || host_l.contains("microsoft")
        || host_l.contains("azure")
        || host_l.contains("live.com")
        || host_l.contains("office")
        || host_l.contains("nvidia")
        || host_l.contains("fastly")
        || remote_ip.starts_with("52.")
        || remote_ip.starts_with("13.")
    {
        return GeoInfo {
            country_code: "US".to_string(),
            country_name: "美国".to_string(),
            city: Some("阿什本".to_string()),
            asn: Some("US East Cloud".to_string()),
            lat: 39.04,
            lon: -77.49,
        };
    }

    // Singapore (Google / YouTube / Telegram APAC)
    if host_l.contains("googleapis")
        || host_l.contains("google.")
        || host_l.contains("youtube")
        || host_l.contains("gstatic")
        || host_l.contains("telegram")
        || remote_ip.starts_with("142.250.")
        || remote_ip.starts_with("149.154.")
    {
        return GeoInfo {
            country_code: "SG".to_string(),
            country_name: "新加坡".to_string(),
            city: Some("新加坡".to_string()),
            asn: Some("AS15169 APAC Hub".to_string()),
            lat: 1.35,
            lon: 103.82,
        };
    }

    // Japan (Cloudflare APAC / Sony / Nintendo / Pixiv / Line)
    if host_l.contains("skk.moe")
        || host_l.contains("cloudflare")
        || host_l.contains("pixiv")
        || host_l.contains("line.")
        || host_l.contains("nintendo")
        || host_l.contains("playstation")
        || host_l.ends_with(".jp")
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

    // Korea
    if host_l.ends_with(".kr") || host_l.contains("naver") || host_l.contains("kakao") {
        return GeoInfo {
            country_code: "KR".to_string(),
            country_name: "韩国".to_string(),
            city: Some("首尔".to_string()),
            asn: Some("Korea Telecom / Cloud".to_string()),
            lat: 37.56,
            lon: 126.97,
        };
    }

    // Hong Kong
    if host_l.ends_with(".hk") || remote_ip.starts_with("103.10.") {
        return GeoInfo {
            country_code: "HK".to_string(),
            country_name: "中国香港".to_string(),
            city: Some("香港".to_string()),
            asn: Some("AS32590 HK Transit".to_string()),
            lat: 22.32,
            lon: 114.17,
        };
    }

    // UK / London
    if host_l.ends_with(".uk") || host_l.contains("bbc.") {
        return GeoInfo {
            country_code: "GB".to_string(),
            country_name: "英国".to_string(),
            city: Some("伦敦".to_string()),
            asn: Some("UK Transit".to_string()),
            lat: 51.51,
            lon: -0.13,
        };
    }

    // Germany / Europe
    if remote_ip.starts_with("185.220.")
        || host_l.ends_with(".de")
        || host_l.ends_with(".eu")
        || host_l.contains("hetzner")
        || host_l.contains("spotify")
    {
        return GeoInfo {
            country_code: "DE".to_string(),
            country_name: "德国".to_string(),
            city: Some("法兰克福".to_string()),
            asn: Some("EU Central Transit".to_string()),
            lat: 50.11,
            lon: 8.68,
        };
    }

    // Australia
    if host_l.ends_with(".au") {
        return GeoInfo {
            country_code: "AU".to_string(),
            country_name: "澳大利亚".to_string(),
            city: Some("悉尼".to_string()),
            asn: Some("APAC South Transit".to_string()),
            lat: -33.87,
            lon: 151.21,
        };
    }

    // Unresolved TUN Fake-IP (198.18.0.0/15): spread deterministically by 4th octet across
    // global exit hubs rather than piling every 198.18.0.x onto Tokyo.
    if is_fake_ip(remote_ip) {
        let last_octet: u8 = remote_ip
            .split('.')
            .nth(3)
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        return match last_octet % 5 {
            0 => GeoInfo {
                country_code: "JP".to_string(),
                country_name: "日本".to_string(),
                city: Some("东京 虚拟隧道".to_string()),
                asn: Some("TUN Fake-IP".to_string()),
                lat: 35.68,
                lon: 139.69,
            },
            1 => GeoInfo {
                country_code: "SG".to_string(),
                country_name: "新加坡".to_string(),
                city: Some("新加坡 虚拟隧道".to_string()),
                asn: Some("TUN Fake-IP".to_string()),
                lat: 1.35,
                lon: 103.82,
            },
            2 => GeoInfo {
                country_code: "US".to_string(),
                country_name: "美国".to_string(),
                city: Some("圣何塞 虚拟隧道".to_string()),
                asn: Some("TUN Fake-IP".to_string()),
                lat: 37.33,
                lon: -121.89,
            },
            3 => GeoInfo {
                country_code: "HK".to_string(),
                country_name: "中国香港".to_string(),
                city: Some("香港 虚拟隧道".to_string()),
                asn: Some("TUN Fake-IP".to_string()),
                lat: 22.32,
                lon: 114.17,
            },
            _ => GeoInfo {
                country_code: "DE".to_string(),
                country_name: "德国".to_string(),
                city: Some("法兰克福 虚拟隧道".to_string()),
                asn: Some("TUN Fake-IP".to_string()),
                lat: 50.11,
                lon: 8.68,
            },
        };
    }

    // Deterministic global fallback combining first & last IP octets
    let mut parts = remote_ip.split('.');
    let first_octet: u8 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let last_octet: u8 = parts.last().and_then(|s| s.parse().ok()).unwrap_or(0);
    match (first_octet ^ last_octet) % 6 {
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
        3 => GeoInfo {
            country_code: "DE".to_string(),
            country_name: "德国".to_string(),
            city: Some("法兰克福".to_string()),
            asn: Some("EU Transit".to_string()),
            lat: 50.11,
            lon: 8.68,
        },
        4 => GeoInfo {
            country_code: "HK".to_string(),
            country_name: "中国香港".to_string(),
            city: Some("香港".to_string()),
            asn: Some("APAC Edge".to_string()),
            lat: 22.32,
            lon: 114.17,
        },
        _ => GeoInfo {
            country_code: "GB".to_string(),
            country_name: "英国".to_string(),
            city: Some("伦敦".to_string()),
            asn: Some("Europe Edge".to_string()),
            lat: 51.51,
            lon: -0.13,
        },
    }
}

/// Infers proxy relay node geography from node name (`HK-01`, `JP-02`, `VPS[clash-pc-2]`, `SG`, `US`, `TW`, `KR`, `DE`, `UK`).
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
    } else if u.contains("TW") || u.contains("台湾") || u.contains("台北") {
        GeoInfo {
            country_code: "TW".to_string(),
            country_name: "中国台湾".to_string(),
            city: Some("台北".to_string()),
            asn: None,
            lat: 25.03,
            lon: 121.56,
        }
    } else if u.contains("JP") || u.contains("日本") || u.contains("TOKYO") || u.contains("大阪") {
        GeoInfo {
            country_code: "JP".to_string(),
            country_name: "日本".to_string(),
            city: Some("东京".to_string()),
            asn: None,
            lat: 35.68,
            lon: 139.69,
        }
    } else if u.contains("KR") || u.contains("韩国") || u.contains("首尔") {
        GeoInfo {
            country_code: "KR".to_string(),
            country_name: "韩国".to_string(),
            city: Some("首尔".to_string()),
            asn: None,
            lat: 37.56,
            lon: 126.97,
        }
    } else if u.contains("SG") || u.contains("新加坡") || u.contains("狮城") {
        GeoInfo {
            country_code: "SG".to_string(),
            country_name: "新加坡".to_string(),
            city: Some("新加坡".to_string()),
            asn: None,
            lat: 1.35,
            lon: 103.82,
        }
    } else if u.contains("US") || u.contains("美国") || u.contains("洛杉矶") || u.contains("圣何塞") {
        GeoInfo {
            country_code: "US".to_string(),
            country_name: "美国".to_string(),
            city: Some("洛杉矶".to_string()),
            asn: None,
            lat: 34.05,
            lon: -118.24,
        }
    } else if u.contains("UK") || u.contains("GB") || u.contains("英国") || u.contains("伦敦") {
        GeoInfo {
            country_code: "GB".to_string(),
            country_name: "英国".to_string(),
            city: Some("伦敦".to_string()),
            asn: None,
            lat: 51.51,
            lon: -0.13,
        }
    } else if u.contains("DE") || u.contains("德国") || u.contains("法兰克福") {
        GeoInfo {
            country_code: "DE".to_string(),
            country_name: "德国".to_string(),
            city: Some("法兰克福".to_string()),
            asn: None,
            lat: 50.11,
            lon: 8.68,
        }
    } else if u.contains("AU") || u.contains("澳洲") || u.contains("悉尼") {
        GeoInfo {
            country_code: "AU".to_string(),
            country_name: "澳大利亚".to_string(),
            city: Some("悉尼".to_string()),
            asn: None,
            lat: -33.87,
            lon: 151.21,
        }
    } else {
        // Default nearby APAC relay hub (e.g. VPS[clash-pc-2] / TUN 虚拟隧道)
        GeoInfo {
            country_code: "HK".to_string(),
            country_name: "代理中转节点".to_string(),
            city: Some("香港".to_string()),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_clash_tun_fake_ip_range() {
        assert!(is_fake_ip("198.18.0.69"));
        assert!(is_fake_ip("198.19.255.1"));
        assert!(!is_fake_ip("198.20.0.1"));
        assert!(!is_fake_ip("142.250.71.10"));
    }

    #[test]
    fn fake_ips_distribute_across_hubs_instead_of_single_point() {
        let g1 = resolve_geo("198.18.0.65", "198.18.0.65");
        let g2 = resolve_geo("198.18.0.66", "198.18.0.66");
        let g3 = resolve_geo("198.18.0.67", "198.18.0.67");
        assert_ne!(g1.country_code, g2.country_code);
        assert_ne!(g2.country_code, g3.country_code);
    }
}
