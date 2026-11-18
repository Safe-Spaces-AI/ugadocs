// SPDX-License-Identifier: Apache-2.0

//! Geolocation and Anti-Proxy Inspection for Ugadocs Enterprise (`docs/184`).
//!
//! Provides sovereign, self-contained country detection and proxy/VPN identification
//! without requiring third-party cloud analytics or external trackers.

/// Result of evaluating an incoming client's network origin.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NetworkOrigin {
    /// Canonical client IP address string.
    pub ip: String,
    /// Resolved two-letter ISO 3166-1 alpha-2 country code (e.g. `"UG"`, `"KE"`, `"US"`, or
    /// `"ZZ"` when the address is not in the local table and no trusted edge supplied one).
    pub country: String,
    /// Whether the peer socket itself is in the configured trusted proxy CIDRs.
    pub trusted_peer: bool,
    /// Whether a proxy, VPN, or forwarder signature was detected.
    pub is_proxy: bool,
    /// Explanation of why the connection was identified as a proxy.
    pub proxy_reason: Option<String>,
}

/// Helper to parse an IPv4 string into a 32-bit integer for fast subnet matching.
fn parse_ipv4(s: &str) -> Option<u32> {
    let clean = s.trim();
    let parts: Vec<&str> = clean.split('.').collect();
    if parts.len() != 4 {
        return None;
    }
    let a: u32 = parts[0].parse().ok()?;
    let b: u32 = parts[1].parse().ok()?;
    let c: u32 = parts[2].parse().ok()?;
    let d: u32 = parts[3].parse().ok()?;
    if a > 255 || b > 255 || c > 255 || d > 255 {
        return None;
    }
    Some((a << 24) | (b << 16) | (c << 8) | d)
}

/// Checks if an IPv4 address falls within a CIDR prefix (e.g. "196.201.216.0", 21).
fn ip_in_cidr(ip: u32, base: &str, prefix_len: u8) -> bool {
    if let Some(base_ip) = parse_ipv4(base) {
        if prefix_len == 0 {
            return true;
        }
        let mask = !((1u32 << (32 - prefix_len)) - 1);
        (ip & mask) == (base_ip & mask)
    } else {
        false
    }
}

/// Returns whether the given IP string matches any CIDR prefix in the slice.
#[must_use]
pub fn is_ip_in_cidrs(ip_str: &str, cidrs: &[String]) -> bool {
    let clean = ip_str.trim();
    if clean == "127.0.0.1" || clean == "::1" || clean == "localhost" {
        return true;
    }
    let Some(ip) = parse_ipv4(clean) else {
        return false;
    };
    for cidr in cidrs {
        let parts: Vec<&str> = cidr.split('/').collect();
        let base = parts[0].trim();
        let prefix: u8 = parts.get(1).and_then(|p| p.parse().ok()).unwrap_or(32);
        if ip_in_cidr(ip, base, prefix) {
            return true;
        }
    }
    false
}

/// Autonomous sovereign country detection by IP.
/// Defaults to Uganda ("UG") for local loopback / sovereign deployment subnets,
/// and recognises key East African and international CIDR blocks.
pub fn lookup_country_by_ip(ip_str: &str) -> String {
    let clean = ip_str.trim();
    if clean == "127.0.0.1" || clean == "::1" || clean == "localhost" {
        return "UG".to_string();
    }

    if let Some(ip) = parse_ipv4(clean) {
        // RFC 1918 Private / Intranet (treated as host nation UG in a sovereign on-prem deployment)
        if ip_in_cidr(ip, "10.0.0.0", 8)
            || ip_in_cidr(ip, "172.16.0.0", 12)
            || ip_in_cidr(ip, "192.168.0.0", 16)
        {
            return "UG".to_string();
        }

        // Uganda (UG) National Subnets:
        // MTN Uganda: 196.201.216.0/21, 41.220.0.0/16
        // Airtel Uganda: 197.239.0.0/16, 41.222.0.0/16
        // RENU (Research and Education Network Uganda): 196.43.128.0/18
        // Uganda Telecom: 196.0.8.0/22, 196.10.220.0/22
        // Africell / Roke Telecom: 41.210.128.0/18, 196.216.240.0/20
        if ip_in_cidr(ip, "196.201.216.0", 21)
            || ip_in_cidr(ip, "41.220.0.0", 16)
            || ip_in_cidr(ip, "197.239.0.0", 16)
            || ip_in_cidr(ip, "41.222.0.0", 16)
            || ip_in_cidr(ip, "196.43.128.0", 18)
            || ip_in_cidr(ip, "196.0.8.0", 22)
            || ip_in_cidr(ip, "196.10.220.0", 22)
            || ip_in_cidr(ip, "41.210.128.0", 18)
            || ip_in_cidr(ip, "196.216.240.0", 20)
        {
            return "UG".to_string();
        }

        // Kenya (KE) Subnets:
        if ip_in_cidr(ip, "196.201.224.0", 21) || ip_in_cidr(ip, "197.232.0.0", 16) {
            return "KE".to_string();
        }

        // Tanzania (TZ) Subnets:
        if ip_in_cidr(ip, "196.192.64.0", 18) || ip_in_cidr(ip, "41.59.0.0", 16) {
            return "TZ".to_string();
        }

        // Rwanda (RW) Subnets:
        if ip_in_cidr(ip, "197.243.0.0", 16) || ip_in_cidr(ip, "41.216.96.0", 19) {
            return "RW".to_string();
        }

        // United States (US) documentation / test blocks:
        if ip_in_cidr(ip, "198.51.100.0", 24)
            || ip_in_cidr(ip, "203.0.113.0", 24)
            || ip_in_cidr(ip, "8.8.8.0", 24)
            || ip_in_cidr(ip, "104.16.0.0", 12)
            || ip_in_cidr(ip, "142.250.0.0", 15)
        {
            return "US".to_string();
        }

        // United Kingdom (GB):
        if ip_in_cidr(ip, "81.2.69.0", 24) || ip_in_cidr(ip, "151.101.0.0", 16) {
            return "GB".to_string();
        }
    }

    "ZZ".to_string()
}

/// Inspects request headers and peer socket address to determine client IP, country, and proxy status.
///
/// Country and forwarding headers are only trusted when the **peer socket** is inside
/// `trusted_cidrs`. A browser can set `X-Country-Code` and `X-Forwarded-For` to anything; treating
/// those values as geography turned the geofence into a request for the client's opinion. When no
/// trusted edge supplies a country and the address is not in the table, the result is `"ZZ"`, which
/// fails every configured allow-list instead of defaulting to Uganda.
pub fn inspect_origin(
    headers: &[(String, String)],
    peer_addr: Option<&str>,
    trusted_cidrs: &[String],
) -> NetworkOrigin {
    let peer_ip = peer_addr
        .and_then(|addr| addr.split(':').next())
        .filter(|ip| !ip.is_empty())
        .unwrap_or("127.0.0.1")
        .to_string();
    let trusted_peer = is_ip_in_cidrs(&peer_ip, trusted_cidrs);

    let mut ip: Option<String> = None;
    let mut explicit_country: Option<String> = None;
    let mut is_proxy = false;
    let mut proxy_reasons = Vec::new();

    // 1. Scan headers
    for (name, value) in headers {
        let n = name.to_ascii_lowercase();
        let val = value.trim();

        match n.as_str() {
            // Anti-Proxy and VPN Detection Signatures. A trusted edge is *expected* to add
            // forwarding headers; only an untrusted peer using them is suspicious.
            "via" => {
                if !trusted_peer {
                    is_proxy = true;
                    proxy_reasons.push(format!("Via header present ({val})"));
                }
            }
            "proxy-connection"
            | "x-proxy-id"
            | "x-forwarded-server"
            | "x-anonymizer"
            | "x-tor-exit-node"
            | "proxy-authorization" => {
                if !trusted_peer {
                    is_proxy = true;
                    proxy_reasons.push(format!("Proxy or VPN header {n} detected"));
                }
            }
            "x-is-proxy" | "x-mock-proxy" | "x-force-proxy" | "x-vpn" | "x-vpn-detected"
            | "x-force-vpn" | "sec-ch-ua-vpn" => {
                if val == "1" || val.eq_ignore_ascii_case("true") {
                    is_proxy = true;
                    proxy_reasons.push(format!("Explicit VPN/proxy flag header {n} set"));
                }
            }
            "forwarded" => {
                if !trusted_peer {
                    is_proxy = true;
                    proxy_reasons.push("RFC 7239 Forwarded proxy header present".to_string());
                }
            }
            "x-forwarded-for" => {
                if trusted_peer {
                    if ip.is_none() {
                        let first = val.split(',').next().unwrap_or("").trim();
                        if !first.is_empty() {
                            ip = Some(first.to_string());
                        }
                    }
                } else {
                    is_proxy = true;
                    proxy_reasons
                        .push("Client-supplied X-Forwarded-For from an untrusted peer".to_string());
                }
            }
            "cf-connecting-ip" | "x-real-ip" => {
                if trusted_peer {
                    if ip.is_none() {
                        ip = Some(val.to_string());
                    }
                } else {
                    is_proxy = true;
                    proxy_reasons.push(format!("Client-supplied {n} from an untrusted peer"));
                }
            }
            // Country headers from a trusted edge / reverse-proxy only.
            "cf-ipcountry" | "x-country-code" | "x-geo-country" | "geoip_country_code"
            | "x-client-country" | "x-test-country"
                if trusted_peer && explicit_country.is_none() && val.len() == 2 =>
            {
                explicit_country = Some(val.to_ascii_uppercase());
            }
            _ => {}
        }
    }

    // 2. Resolve final IP
    let final_ip = ip.unwrap_or_else(|| peer_ip.clone());

    // 3. Resolve country
    let final_country = explicit_country.unwrap_or_else(|| lookup_country_by_ip(&final_ip));

    let proxy_reason = if is_proxy {
        Some(proxy_reasons.join("; "))
    } else {
        None
    };

    NetworkOrigin {
        ip: final_ip,
        country: final_country,
        is_proxy,
        proxy_reason,
        trusted_peer,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn trusted() -> Vec<String> {
        vec!["127.0.0.1/32".to_string(), "10.0.0.0/8".to_string()]
    }

    #[test]
    fn direct_local_connection_is_uganda_and_not_proxy() {
        let headers = vec![("User-Agent".to_string(), "Mozilla/5.0".to_string())];
        let origin = inspect_origin(&headers, Some("127.0.0.1:45678"), &trusted());
        assert_eq!(origin.country, "UG");
        assert!(!origin.is_proxy);
        assert!(origin.trusted_peer);
        assert_eq!(origin.proxy_reason, None);
    }

    #[test]
    fn untrusted_peer_cannot_spoof_country() {
        let headers = vec![
            ("X-Country-Code".to_string(), "UG".to_string()),
            ("CF-IPCountry".to_string(), "UG".to_string()),
        ];
        let origin = inspect_origin(&headers, Some("198.51.100.42:1234"), &trusted());
        assert_eq!(origin.country, "US");
        assert!(!origin.trusted_peer);
    }

    #[test]
    fn trusted_edge_country_header_is_honored() {
        let headers = vec![
            ("CF-IPCountry".to_string(), "GB".to_string()),
            ("X-Real-IP".to_string(), "127.0.0.1".to_string()),
        ];
        let origin = inspect_origin(&headers, Some("127.0.0.1:80"), &trusted());
        assert_eq!(origin.country, "GB");
    }

    #[test]
    fn untrusted_via_header_identifies_proxy() {
        let headers = vec![
            ("Via".to_string(), "1.1 squid.proxy.net".to_string()),
            ("X-Forwarded-For".to_string(), "196.201.216.50".to_string()),
        ];
        let origin = inspect_origin(&headers, Some("198.51.100.8:8080"), &trusted());
        assert!(origin.is_proxy);
        let reason = origin.proxy_reason.unwrap();
        assert!(reason.contains("Via header present"), "{reason}");
        assert!(
            reason.contains("Client-supplied X-Forwarded-For"),
            "{reason}"
        );
    }

    #[test]
    fn trusted_edge_forwarding_headers_are_not_treated_as_a_proxy() {
        let headers = vec![
            ("Via".to_string(), "1.1 edge.ugadocs.ug".to_string()),
            (
                "X-Forwarded-For".to_string(),
                "196.201.216.10, 10.0.0.2".to_string(),
            ),
        ];
        let origin = inspect_origin(&headers, Some("10.0.0.2:80"), &trusted());
        assert!(!origin.is_proxy);
        assert_eq!(origin.ip, "196.201.216.10");
        assert_eq!(origin.country, "UG");
    }

    #[test]
    fn unknown_ip_fails_closed_instead_of_defaulting_to_uganda() {
        let headers = vec![];
        let origin = inspect_origin(&headers, Some("1.2.3.4:1234"), &trusted());
        assert_eq!(origin.country, "ZZ");
    }

    #[test]
    fn foreign_ip_resolves_to_foreign_country() {
        let headers = vec![];
        let origin = inspect_origin(&headers, Some("198.51.100.42:1234"), &trusted());
        assert_eq!(origin.country, "US");
        assert!(!origin.is_proxy);
    }
}
