//! Repeater lists from sources the user chose (Phase 3 retrieval, ADR-007).
//!
//! - Squawk ships no repeater data and no preconfigured online source.
//! - A source is a file the user imports, or an https address the user adds after
//!   recording why they may use the data. Web sources are downloaded only when the user
//!   presses Refresh (`fetch.rs`); nothing runs in the background, and the assistant can
//!   only search the stored copy.
//! - Every record keeps its provenance: source, origin, import time, row, and the SHA-256
//!   of the exact bytes imported.

pub mod csv;
pub mod fetch;

use crate::service::{lock, rejected, ServiceError};
use crate::store::repeaters::{RepeaterHit, RepeaterQuery, SourceMeta};
use crate::store::Store;
use serde::Serialize;
use std::sync::Mutex as StdMutex;

/// Amateur bands Squawk can filter on, as (name, low Hz, high Hz). Edges are generous
/// (regional plans differ); this is a search filter, not an allocation statement.
pub const BANDS: [(&str, i64, i64); 7] = [
    ("10m", 28_000_000, 29_700_000), ("6m", 50_000_000, 54_000_000), ("2m", 144_000_000, 148_000_000),
    ("1.25m", 219_000_000, 225_000_000), ("70cm", 420_000_000, 450_000_000), ("33cm", 902_000_000, 928_000_000), ("23cm", 1_240_000_000, 1_300_000_000),
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportOutcome { pub source: SourceMeta, pub skipped: usize, pub skipped_examples: Vec<String> }

fn check_text(name: &str, licence_note: &str, acknowledged: bool) -> Result<(String, String), ServiceError> {
    let name = csv::clean(name, 80);
    let note = csv::clean(licence_note, 300);
    if name.is_empty() { return Err(rejected("SOURCE_INVALID", "give the source a name")); }
    if note.is_empty() || !acknowledged {
        return Err(rejected("SOURCE_TERMS", "record where the data comes from and confirm you may use it (for example \"RepeaterBook export, personal use\")"));
    }
    Ok((name, note))
}

fn parse_or_reject(bytes: &[u8]) -> Result<csv::Parsed, ServiceError> {
    csv::parse(bytes).map_err(|e| match e {
        csv::ParseError::TooLarge => rejected("SOURCE_TOO_LARGE", e.to_string()),
        _ => rejected("SOURCE_FORMAT", e.to_string()),
    })
}

fn outcome(source: SourceMeta, parsed: &csv::Parsed) -> ImportOutcome {
    ImportOutcome { source, skipped: parsed.skipped.len(), skipped_examples: parsed.skipped.iter().take(5).map(|(row, why)| format!("row {row}: {why}")).collect() }
}

/// Imports a repeater list file the user chose. Parsed first; nothing is stored on failure.
pub fn import_file(store: &StdMutex<Store>, name: &str, licence_note: &str, acknowledged: bool, file_name: &str, bytes: &[u8]) -> Result<ImportOutcome, ServiceError> {
    let (name, note) = check_text(name, licence_note, acknowledged)?;
    let parsed = parse_or_reject(bytes)?;
    let file = csv::clean(file_name.rsplit(['/', '\\']).next().unwrap_or("list.csv"), 120);
    let mut st = lock(store)?;
    let src = st.add_repeater_source(&name, "file", if file.is_empty() { "list.csv" } else { &file }, &note)?;
    let meta = st.replace_repeaters(&src.id, bytes, parsed.format, &parsed.repeaters)?;
    Ok(outcome(meta, &parsed))
}

/// Records a web source. Nothing is downloaded until the user presses Refresh.
pub fn add_url(store: &StdMutex<Store>, name: &str, url: &str, licence_note: &str, acknowledged: bool) -> Result<SourceMeta, ServiceError> {
    let (name, note) = check_text(name, licence_note, acknowledged)?;
    let src = fetch::validate_url(url).map_err(|e| rejected("SOURCE_URL_INVALID", e.to_string()))?;
    Ok(lock(store)?.add_repeater_source(&name, "url", &src.url, &note)?)
}

/// Downloads a web source now (user pressed Refresh). Failures leave the stored copy as it was.
pub async fn refresh(store: &StdMutex<Store>, id: &str) -> Result<ImportOutcome, ServiceError> {
    let meta = lock(store)?.repeater_source(id)?;
    if meta.kind != "url" { return Err(rejected("SOURCE_NOT_WEB", "only web sources can be refreshed; import the file again instead")); }
    let src = fetch::validate_url(&meta.origin).map_err(|e| rejected("SOURCE_URL_INVALID", e.to_string()))?;
    let bytes = tokio::task::spawn_blocking(move || fetch::fetch(&src, csv::MAX_BYTES))
        .await.map_err(|_| rejected("SOURCE_FETCH_FAILED", "the download was interrupted"))?
        .map_err(|e| match e {
            fetch::FetchError::TooLarge(_) => rejected("SOURCE_TOO_LARGE", e.to_string()),
            fetch::FetchError::Redirect(_) => rejected("SOURCE_REDIRECT", e.to_string()),
            fetch::FetchError::Http(_) => rejected("SOURCE_HTTP_ERROR", e.to_string()),
            _ => rejected("SOURCE_FETCH_FAILED", e.to_string()),
        })?;
    let parsed = parse_or_reject(&bytes)?;
    let meta = lock(store)?.replace_repeaters(id, &bytes, parsed.format, &parsed.repeaters)?;
    Ok(outcome(meta, &parsed))
}

pub fn remove(store: &StdMutex<Store>, id: &str) -> Result<(), ServiceError> { Ok(lock(store)?.remove_repeater_source(id)?) }

pub fn list(store: &StdMutex<Store>) -> Result<Vec<SourceMeta>, ServiceError> { Ok(lock(store)?.list_repeater_sources()?) }

/// Search across all stored sources. `band` is one of `BANDS`.
pub fn search(store: &StdMutex<Store>, text: Option<&str>, band: Option<&str>, mode: Option<&str>, limit: usize) -> Result<Vec<RepeaterHit>, ServiceError> {
    let range = match band {
        None => None,
        Some(b) => Some(BANDS.iter().find(|(n, _, _)| *n == b).map(|(_, lo, hi)| (*lo, *hi)).ok_or_else(|| rejected("SOURCE_INVALID", "unknown band"))?),
    };
    let text = text.map(|t| csv::clean(t, 40)).filter(|t| !t.is_empty());
    let q = RepeaterQuery { text, min_hz: range.map(|r| r.0), max_hz: range.map(|r| r.1), mode: mode.map(String::from), limit };
    Ok(lock(store)?.search_repeaters(&q)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imports_need_a_licence_note_and_acknowledgement_and_bad_files_store_nothing() {
        let store = StdMutex::new(Store::open_in_memory().unwrap());
        let csv = b"Call,Output,Nearest City\nW1AW,146.94,Springfield\n";
        assert!(matches!(import_file(&store, "Club", "", true, "club.csv", csv), Err(ServiceError::Rejected { code: "SOURCE_TERMS", .. })));
        assert!(matches!(import_file(&store, "Club", "club handout", false, "club.csv", csv), Err(ServiceError::Rejected { code: "SOURCE_TERMS", .. })));
        assert!(matches!(import_file(&store, "Club", "club handout", true, "x.html", b"<html>login</html>"), Err(ServiceError::Rejected { code: "SOURCE_FORMAT", .. })));
        assert!(list(&store).unwrap().is_empty(), "nothing stored for refused imports");
        let out = import_file(&store, "Club", "club handout", true, "/Users/someone/Downloads/club.csv", csv).unwrap();
        assert_eq!((out.source.origin.as_str(), out.source.record_count), ("club.csv", 1), "only the file name is kept, not the folder");
        assert_eq!(search(&store, Some("spring"), Some("2m"), None, 10).unwrap().len(), 1);
        assert!(search(&store, None, Some("70cm"), None, 10).unwrap().is_empty());
        assert!(search(&store, None, Some("4m"), None, 10).is_err());
    }

    #[test]
    fn web_sources_are_validated_and_not_downloaded_when_added() {
        let store = StdMutex::new(Store::open_in_memory().unwrap());
        assert!(matches!(add_url(&store, "Local", "http://example.org/a.csv", "club", true), Err(ServiceError::Rejected { code: "SOURCE_URL_INVALID", .. })));
        let s = add_url(&store, "Club web", "https://example.org/club.csv", "club publishes it for members", true).unwrap();
        assert_eq!((s.kind.as_str(), s.record_count, s.imported_at.as_deref()), ("url", 0, None));
        let file = import_file(&store, "File", "mine", true, "a.csv", b"Name,Frequency\nA,146.52\n").unwrap();
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        assert!(matches!(rt.block_on(refresh(&store, &file.source.id)), Err(ServiceError::Rejected { code: "SOURCE_NOT_WEB", .. })));
    }
}
