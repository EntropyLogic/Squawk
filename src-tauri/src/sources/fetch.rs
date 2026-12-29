//! The only outbound network path in Squawk (ADR-007): downloads a repeater list from an
//! https address the user added, when the user presses Refresh. Never called by the
//! assistant or in the background.
//!
//! Rules: https only; the host is fixed when the source is added; no redirects (a redirect
//! is reported so the user can enter the final address); no cookies, credentials or
//! custom headers beyond a fixed User-Agent; 20 s deadline; 5 MB cap; addresses on this
//! computer or a private network are refused.

use std::time::Duration;

pub const USER_AGENT: &str = "Squawk/0.1 (local radio app; user-requested repeater list download)";
/// The whole download, including the body: the free directory is about 10 MB (16 MiB at most),
/// which needs about 90 s on a 1.5 Mbit/s connection.
const TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, PartialEq)]
pub struct SourceUrl { pub url: String, pub host: String }

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum FetchError {
    #[error("{0}")]
    Invalid(&'static str),
    #[error("the address redirects elsewhere{}; add the final address instead", .0.as_deref().map(|h| format!(" ({h})")).unwrap_or_default())]
    Redirect(Option<String>),
    #[error("the server answered HTTP {0}")]
    Http(u16),
    #[error("the download is larger than {0} bytes")]
    TooLarge(usize),
    #[error("the download failed: {0}")]
    Network(String),
}

fn private_host(host: &str) -> bool {
    let h = host.trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    if h == "localhost" || h.ends_with(".localhost") || h.ends_with(".local") || h.ends_with(".internal") || h.ends_with(".lan") { return true; }
    if let Ok(ip) = h.parse::<std::net::IpAddr>() {
        return match ip {
            std::net::IpAddr::V4(v) => v.is_loopback() || v.is_private() || v.is_link_local() || v.is_unspecified() || v.is_broadcast() || v.octets()[0] == 100 && (64..128).contains(&v.octets()[1]),
            std::net::IpAddr::V6(v) => v.is_loopback() || v.is_unspecified() || (v.segments()[0] & 0xfe00) == 0xfc00 || (v.segments()[0] & 0xffc0) == 0xfe80,
        };
    }
    false
}

/// Checks a user-entered address. Only `https://host[:port]/path?query` on a public host.
pub fn validate_url(input: &str) -> Result<SourceUrl, FetchError> {
    let url = input.trim();
    if url.len() > 500 || url.chars().any(|c| c.is_control() || c.is_whitespace()) { return Err(FetchError::Invalid("the address is too long or contains spaces")); }
    let rest = url.strip_prefix("https://").ok_or(FetchError::Invalid("only https:// addresses are allowed"))?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if authority.is_empty() { return Err(FetchError::Invalid("the address has no host")); }
    if authority.contains('@') { return Err(FetchError::Invalid("addresses with a user name or password are not allowed")); }
    let host = if authority.starts_with('[') { authority.split(']').next().map(|h| format!("{h}]")).unwrap_or_default() } else { authority.split(':').next().unwrap_or_default().to_string() };
    if host.is_empty() || !host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '[' | ']' | ':')) { return Err(FetchError::Invalid("the host name is not valid")); }
    if private_host(&host) { return Err(FetchError::Invalid("addresses on this computer or a private network are not allowed")); }
    if url.contains('#') { return Err(FetchError::Invalid("remove the #fragment from the address")); }
    Ok(SourceUrl { url: url.to_string(), host: host.to_ascii_lowercase() })
}

/// Blocking download (call from `spawn_blocking`). Returns the body bytes.
pub fn fetch(src: &SourceUrl, max_bytes: usize) -> Result<Vec<u8>, FetchError> {
    // The operating system's TLS and trust store (Security.framework, SChannel, OpenSSL 3).
    let tls = ureq::tls::TlsConfig::builder().provider(ureq::tls::TlsProvider::NativeTls).root_certs(ureq::tls::RootCerts::PlatformVerifier).build();
    let config = ureq::Agent::config_builder()
        .tls_config(tls)
        .https_only(true)
        .max_redirects(0)
        .timeout_global(Some(TIMEOUT))
        .user_agent(USER_AGENT)
        .http_status_as_error(false)
        .build();
    let agent: ureq::Agent = config.into();
    let mut resp = agent.get(&src.url).header("Accept", "text/csv, application/json;q=0.9, text/plain;q=0.8, */*;q=0.1").call().map_err(|e| FetchError::Network(e.to_string().chars().take(200).collect()))?;
    let status = resp.status().as_u16();
    if (300..400).contains(&status) {
        let target = resp.headers().get("location").and_then(|v| v.to_str().ok()).and_then(|l| l.strip_prefix("https://").or_else(|| l.strip_prefix("http://")))
            .map(|l| l.split(['/', '?', '#']).next().unwrap_or_default().to_string());
        return Err(FetchError::Redirect(target));
    }
    if !(200..300).contains(&status) { return Err(FetchError::Http(status)); }
    resp.body_mut().with_config().limit(max_bytes as u64).read_to_vec().map_err(|e| {
        let text = e.to_string();
        if text.to_lowercase().contains("limit") { FetchError::TooLarge(max_bytes) } else { FetchError::Network(text.chars().take(200).collect()) }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_public_https_addresses_are_accepted() {
        let ok = validate_url("https://example.org/lists/club.csv?state=NY").unwrap();
        assert_eq!(ok.host, "example.org");
        for (bad, why) in [
            ("http://example.org/a.csv", "https"), ("ftp://example.org/a", "https"), ("https://", "host"), ("https://user:pw@example.org/a", "user name"),
            ("https://localhost/a.csv", "private"), ("https://127.0.0.1:11434/api/tags", "private"), ("https://192.168.1.10/x", "private"),
            ("https://10.0.0.5/x", "private"), ("https://[::1]/x", "private"), ("https://router.local/x", "private"), ("https://100.64.1.1/x", "private"),
            ("https://example.org/a b.csv", "spaces"), ("https://ex%41mple.org/", "host"), ("https://example.org/a.csv#top", "fragment"),
        ] {
            let e = validate_url(bad).unwrap_err().to_string();
            assert!(e.contains(why) || (why == "private" && e.contains("private")), "{bad}: {e}");
        }
    }

    /// Exercises real TLS once against a public site that returns HTML (not a repeater list).
    #[test]
    #[ignore = "uses the network"]
    fn live_https_download_works_and_redirects_are_refused() {
        let body = fetch(&validate_url("https://example.com/").unwrap(), 1_000_000).unwrap();
        assert!(String::from_utf8_lossy(&body).contains("Example Domain"));
        assert!(matches!(fetch(&validate_url("https://example.com/").unwrap(), 10), Err(FetchError::TooLarge(10))));
        assert!(matches!(fetch(&validate_url("https://github.com/login/oauth").unwrap(), 1_000_000), Err(FetchError::Redirect(_)) | Err(FetchError::Http(_))));
    }
}
