//! Repeater lists from sources the user chose (Phase 3 retrieval, ADR-007).
//!
//! - Squawk ships no repeater data. It knows one free online source (`PRESETS`, the HearHam
//!   directory), downloaded once on first start unless the user turned that off (ADR-007,
//!   amended 2026-11-22).
//! - A source is a file the user imports, or an https address the user adds after
//!   recording why they may use the data. Web sources are downloaded only by
//!   `sources_refresh` (`fetch.rs`), and the assistant can only search the stored copy.
//! - Every record keeps its provenance: source, origin, import time, row, and the SHA-256
//!   of the exact bytes imported.

pub mod csv;
pub mod json;
pub mod nwr;
pub mod route;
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
    let parsed = if json::looks_like_json(bytes) { json::parse(bytes) } else { csv::parse(bytes) };
    parsed.map_err(|e| match e {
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

/// Built-in sources the user can add with one click (no account, no key). Adding one only
/// records it; it is downloaded when the user presses Refresh, like any web source.
pub const PRESETS: [(&str, &str, &str, &str); 1] = [
    ("hearham", "HearHam repeater directory", "https://hearham.com/api/repeaters/v1",
     "HearHam: \"Free to use and free to use in your application.\" Crowd-sourced, worldwide (about 24,000 repeaters, 10 MB). Lists can be out of date; check repeaters locally."),
];

pub fn add_preset(store: &StdMutex<Store>, preset: &str, acknowledged: bool) -> Result<SourceMeta, ServiceError> {
    let (_, name, url, note) = PRESETS.iter().find(|(id, ..)| *id == preset).ok_or_else(|| rejected("SOURCE_INVALID", "unknown built-in source"))?;
    if let Some(existing) = list(store)?.into_iter().find(|s| s.origin == *url) { return Ok(existing); }
    add_url(store, name, url, note, acknowledged)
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
    let bytes = tokio::task::spawn_blocking(move || fetch::fetch(&src, json::MAX_BYTES))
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
    let q = RepeaterQuery { text, min_hz: range.map(|r| r.0), max_hz: range.map(|r| r.1), mode: mode.map(String::from), limit, located_only: false };
    Ok(lock(store)?.search_repeaters(&q)?)
}

fn band_range(band: Option<&str>) -> Result<Option<(i64, i64)>, ServiceError> {
    band.map(|b| BANDS.iter().find(|(n, _, _)| *n == b).map(|(_, lo, hi)| (*lo, *hi)).ok_or_else(|| rejected("SOURCE_INVALID", "unknown band"))).transpose()
}

/// A frequency typed as text, as the output range it covers: "146.94" is 146.940 to
/// 146.949999 MHz, "146" is all of 146 MHz. None if the text is not a frequency.
pub fn freq_range(text: &str) -> Option<(i64, i64)> {
    let t = text.trim().to_ascii_lowercase();
    let t = t.trim_end_matches("mhz").trim();
    let (int, frac) = t.split_once('.').unwrap_or((t, ""));
    if !(1..=4).contains(&int.len()) || frac.len() > 6 || !int.chars().chain(frac.chars()).all(|c| c.is_ascii_digit()) { return None; }
    let mhz: f64 = t.parse().ok()?;
    if !(1.0..=6000.0).contains(&mhz) { return None; }
    let lo = (mhz * 1e6).round() as i64;
    Some((lo, lo + 10_i64.pow(6 - frac.len() as u32) - 1))
}

/// A repeater from the user's lists, with its distance from the place searched near.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LookupHit { #[serde(flatten)] pub hit: RepeaterHit, pub distance_km: Option<f64> }

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LookupPlace {
    pub label: String,
    /// "located" (from coordinates), "town-name" (matched by name; no coordinates),
    /// "ambiguous" (towns with this name in different areas) or "not-found".
    pub status: &'static str,
}

/// What the library's add-channel search found.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Lookup {
    /// "near", "text", "frequency" or "none" (nothing to search for).
    pub method: &'static str,
    pub place: Option<LookupPlace>,
    pub results: Vec<LookupHit>,
    /// The best NOAA weather channels at the place, when it was located (best first).
    pub weather: Vec<nwr::WeatherPick>,
    /// How many repeater lists the user has.
    pub sources: usize,
}

/// The library's search: repeaters near a town (closest first, with distances), optionally
/// narrowed by text or a frequency; or a plain text or frequency search. Local data only.
pub fn lookup(store: &StdMutex<Store>, text: Option<&str>, near: Option<&str>, radius_km: f64, band: Option<&str>, limit: usize) -> Result<Lookup, ServiceError> {
    let band = band_range(band)?;
    let limit = limit.clamp(1, 200);
    let text = text.map(|t| csv::clean(t, 40)).filter(|t| !t.is_empty());
    let freq = text.as_deref().and_then(freq_range);
    let needle = text.as_deref().map(str::to_lowercase);
    let keep = |h: &RepeaterHit| band.is_none_or(|(lo, hi)| h.output_hz >= lo && h.output_hz <= hi) && match (freq, &needle) {
        (Some((lo, hi)), _) => h.output_hz >= lo && h.output_hz <= hi,
        (None, Some(n)) => [Some(&h.name), h.callsign.as_ref(), h.location.as_ref(), h.comment.as_ref()].into_iter().flatten().any(|s| s.to_lowercase().contains(n.as_str())),
        (None, None) => true,
    };
    let st = lock(store)?;
    let sources = st.list_repeater_sources()?.len();
    if let Some(place) = near.and_then(route::parse_place) {
        let located = st.search_repeaters(&RepeaterQuery { located_only: true, limit: 20_000, ..Default::default() })?;
        let mut weather = vec![];
        let (status, results) = match route::locate(&place, &located) {
            route::Located::Found { at, .. } => {
                weather = nwr::best_near(at, 3);
                let candidates: Vec<RepeaterHit> = located.into_iter().filter(|h| keep(h)).collect();
                ("located", route::along(&[at], &candidates, radius_km.clamp(1.0, 200.0)).into_iter().take(limit)
                    .map(|p| LookupHit { distance_km: Some((p.off_km * 10.0).round() / 10.0), hit: p.hit }).collect())
            }
            route::Located::Ambiguous { .. } => ("ambiguous", vec![]),
            route::Located::NotFound => {
                // Lists without coordinates: records that name the town.
                let key = place.town.split(' ').max_by_key(|w| w.len()).unwrap_or_default().to_string();
                let named: Vec<LookupHit> = st.search_repeaters(&RepeaterQuery { text: Some(key), limit: 200, ..Default::default() })?.into_iter()
                    .filter(|h| route::names_place(h, &place) && keep(h)).take(limit).map(|hit| LookupHit { hit, distance_km: None }).collect();
                (if named.is_empty() { "not-found" } else { "town-name" }, named)
            }
        };
        return Ok(Lookup { method: "near", place: Some(LookupPlace { label: place.label, status }), results, weather, sources });
    }
    let Some(t) = text else { return Ok(Lookup { method: "none", place: None, results: vec![], weather: vec![], sources }) };
    let (method, q) = match freq {
        Some((lo, hi)) => ("frequency", RepeaterQuery { min_hz: Some(lo.max(band.map_or(lo, |b| b.0))), max_hz: Some(hi.min(band.map_or(hi, |b| b.1))), limit, ..Default::default() }),
        None => ("text", RepeaterQuery { text: Some(t), min_hz: band.map(|b| b.0), max_hz: band.map(|b| b.1), limit, ..Default::default() }),
    };
    let results = st.search_repeaters(&q)?.into_iter().map(|hit| LookupHit { hit, distance_km: None }).collect();
    Ok(Lookup { method, place: None, results, weather: vec![], sources })
}

/// Where the places are and which repeaters lie near them, from the user's own lists.
pub struct RoutePlan {
    /// "coordinates" (located from records with latitude/longitude) or "town names".
    pub method: &'static str,
    /// Each place as written, and what happened to it.
    pub places: Vec<(String, String)>,
    pub hits: Vec<route::Placed>,
    pub sources: usize,
    pub located_records: usize,
}

/// Repeaters near one place (radius) or along a route through several places (corridor), in
/// order along the way. Offline: places are located from the user's own records.
pub fn plan_route(store: &StdMutex<Store>, places: &[String], radius_km: f64, band: Option<&str>) -> Result<RoutePlan, ServiceError> {
    let parsed: Vec<route::Place> = places.iter().filter_map(|p| route::parse_place(p)).take(12).collect();
    if parsed.is_empty() { return Err(rejected("SOURCE_INVALID", "name at least one town")); }
    let range = match band {
        None => None,
        Some(b) => Some(BANDS.iter().find(|(n, _, _)| *n == b).map(|(_, lo, hi)| (*lo, *hi)).ok_or_else(|| rejected("SOURCE_INVALID", "unknown band"))?),
    };
    let in_band = |h: &RepeaterHit| range.is_none_or(|(lo, hi)| h.output_hz >= lo && h.output_hz <= hi);
    let st = lock(store)?;
    let sources = st.list_repeater_sources()?.len();
    let located = st.search_repeaters(&RepeaterQuery { located_only: true, limit: 20_000, ..Default::default() })?;
    let mut statuses = vec![];
    let mut path = vec![];
    let mut found = vec![];
    for p in &parsed {
        match route::locate(p, &located) {
            route::Located::Found { at, .. } => { path.push(at); found.push(true); statuses.push((p.label.clone(), "located".to_string())); }
            route::Located::NotFound => { found.push(false); statuses.push((p.label.clone(), "not found in your lists with coordinates".to_string())); }
            route::Located::Ambiguous { .. } => { found.push(false); statuses.push((p.label.clone(), "matches towns in different areas; add the state".to_string())); }
        }
    }
    // The start and the end (or the one place) must be located to use coordinates; a via
    // town that cannot be located is left out of the line.
    if !located.is_empty() && found[0] && *found.last().unwrap() {
        let candidates: Vec<RepeaterHit> = located.into_iter().filter(|h| in_band(h)).collect();
        return Ok(RoutePlan { method: "coordinates", places: statuses, hits: route::along(&path, &candidates, radius_km), sources, located_records: candidates.len() });
    }
    // Town names, in the order given: records whose location (or comment) names each town.
    let mut hits = vec![];
    let mut statuses = vec![];
    for (i, p) in parsed.iter().enumerate() {
        let key = p.town.split(' ').max_by_key(|w| w.len()).unwrap_or_default().to_string();
        let q = RepeaterQuery { text: Some(key), min_hz: range.map(|r| r.0), max_hz: range.map(|r| r.1), mode: None, limit: 200, located_only: false };
        let matched: Vec<RepeaterHit> = st.search_repeaters(&q)?.into_iter().filter(|h| route::names_place(h, p)).collect();
        statuses.push((p.label.clone(), format!("{} matched by town name", matched.len())));
        hits.extend(matched.into_iter().map(|h| route::Placed { hit: h, along_km: i as f64 * 1000.0, off_km: 0.0 }));
    }
    Ok(RoutePlan { method: "town names", places: statuses, hits, sources, located_records: 0 })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typed_frequencies_cover_the_digits_given() {
        assert_eq!(freq_range("146.94"), Some((146_940_000, 146_949_999)));
        assert_eq!(freq_range("146"), Some((146_000_000, 146_999_999)));
        assert_eq!(freq_range(" 444.100 MHz"), Some((444_100_000, 444_100_999)));
        assert_eq!(freq_range("162.55"), Some((162_550_000, 162_559_999)));
        for no in ["W9ABC", "146.94.1", "12345", "0.5", "", "1e3", "-146"] { assert_eq!(freq_range(no), None, "{no}"); }
    }

    /// Synthetic list (made-up callsigns): three Illinois towns with coordinates, a
    /// Springfield in another state, and a town without coordinates.
    const IL_LIST: &str = "Call,Output,Input,PL,Nearest City,State,Mode,Lat,Long
T9SPA,146.940,146.340,100.0,Springfield,Illinois,FM,39.80,-89.64
T9SPB,444.100,449.100,,Springfield,IL,FM,39.78,-89.66
T9CHA,147.090,147.690,,Chatham,Illinois,FM,39.67,-89.70
T9DEC,146.700,146.100,,Decatur,Illinois,FM,39.84,-88.95
T1SPM,146.940,146.340,,Springfield,Massachusetts,FM,42.10,-72.59
T1SPN,147.000,147.600,,Springfield,Massachusetts,FM,42.11,-72.58
T9DMR,442.500,447.500,,Springfield,IL,DMR,39.81,-89.65
T9NOC,145.150,144.550,,Pawnee,Illinois,FM,,
";

    #[test]
    fn lookup_finds_repeaters_near_a_town_by_text_and_by_frequency() {
        let store = StdMutex::new(Store::open_in_memory().unwrap());
        assert_eq!(lookup(&store, None, Some("Springfield, IL"), 40.0, None, 50).unwrap().sources, 0);
        import_file(&store, "Test list", "synthetic test data", true, "il.csv", IL_LIST.as_bytes()).unwrap();
        let calls = |l: &Lookup| l.results.iter().map(|r| r.hit.callsign.clone().unwrap_or_default()).collect::<Vec<_>>();

        let near = lookup(&store, None, Some("Springfield, IL"), 40.0, None, 50).unwrap();
        assert_eq!((near.method, near.place.as_ref().unwrap().status, near.sources), ("near", "located", 1));
        assert_eq!(calls(&near), ["T9SPA", "T9DMR", "T9SPB", "T9CHA"], "closest first; Decatur (about 60 km) and Massachusetts are out");
        assert!(near.results.iter().all(|r| r.distance_km.is_some()) && near.results[3].distance_km.unwrap() > 10.0);
        // The best NOAA weather channel there, from the bundled transmitter table.
        let wx = &near.weather;
        assert!(!wx.is_empty() && wx[0].reception != "weak" && wx[0].channel.starts_with("WX"), "{wx:?}");
        assert!(wx[0].distance_km < 100.0, "{wx:?}");
        let amb_wx = lookup(&store, None, Some("Springfield"), 40.0, None, 50).unwrap().weather;
        assert!(amb_wx.is_empty(), "no weather pick for a place that was not located");
        assert_eq!(calls(&lookup(&store, None, Some("springfield il"), 80.0, None, 50).unwrap()).last().unwrap(), "T9DEC", "a wider radius reaches Decatur");

        assert_eq!(calls(&lookup(&store, Some("146.9"), Some("Springfield, IL"), 40.0, None, 50).unwrap()), ["T9SPA"], "a frequency narrows a near search");
        assert_eq!(calls(&lookup(&store, Some("chat"), Some("Springfield, IL"), 40.0, None, 50).unwrap()), ["T9CHA"], "so does text");
        assert_eq!(calls(&lookup(&store, None, Some("Springfield, IL"), 40.0, Some("70cm"), 50).unwrap()), ["T9DMR", "T9SPB"]);

        let amb = lookup(&store, None, Some("Springfield"), 40.0, None, 50).unwrap();
        assert_eq!((amb.place.unwrap().status, amb.results.len()), ("ambiguous", 0));
        let by_name = lookup(&store, None, Some("Pawnee, IL"), 40.0, None, 50).unwrap();
        assert_eq!((by_name.place.as_ref().unwrap().status, calls(&by_name)), ("town-name", vec!["T9NOC".to_string()]));
        assert!(by_name.results[0].distance_km.is_none());
        assert_eq!(lookup(&store, None, Some("Nowhere, IL"), 40.0, None, 50).unwrap().place.unwrap().status, "not-found");

        let f = lookup(&store, Some("146.94"), None, 40.0, None, 50).unwrap();
        assert_eq!((f.method, calls(&f)), ("frequency", vec!["T9SPA".to_string(), "T1SPM".to_string()]));
        let t = lookup(&store, Some("decatur"), None, 40.0, None, 50).unwrap();
        assert_eq!((t.method, calls(&t)), ("text", vec!["T9DEC".to_string()]));
        assert_eq!(lookup(&store, Some("  "), None, 40.0, None, 50).unwrap().method, "none");
        assert!(lookup(&store, None, None, 40.0, Some("4m"), 50).is_err(), "unknown band");
    }

    /// The built-in directory downloads (no redirect, under the size limit) and parses.
    #[test]
    #[ignore = "uses the network (downloads about 10 MB from HearHam)"]
    fn live_hearham_directory_downloads_and_parses() {
        let (_, _, url, _) = PRESETS[0];
        let started = std::time::Instant::now();
        let bytes = fetch::fetch(&fetch::validate_url(url).unwrap(), json::MAX_BYTES).unwrap();
        let parsed = parse_or_reject(&bytes).unwrap();
        println!("{} bytes in {:?}; {} repeaters kept, {} skipped", bytes.len(), started.elapsed(), parsed.repeaters.len(), parsed.skipped.len());
        assert_eq!(parsed.format, "hearham-json");
        assert!(parsed.repeaters.len() > 10_000 && parsed.repeaters.iter().filter(|r| r.lat.is_some()).count() > 10_000);
    }

    /// Real-data check (opt-in, prints a summary): import a local copy of the HearHam directory
    /// and plan a route.
    ///   SQUAWK_HEARHAM_FILE=/path/repeaters.json cargo test --lib real_hearham -- --ignored --nocapture
    #[test]
    #[ignore = "needs a local copy of the HearHam directory"]
    fn real_hearham_file_plans_a_route() {
        let bytes = std::fs::read(std::env::var("SQUAWK_HEARHAM_FILE").expect("set SQUAWK_HEARHAM_FILE")).unwrap();
        let store = StdMutex::new(Store::open_in_memory().unwrap());
        let out = import_file(&store, "HearHam", "free to use in applications", true, "repeaters.json", &bytes).unwrap();
        eprintln!("imported {} ({} skipped)", out.source.record_count, out.skipped);
        for (places, r) in [(vec!["Alexandria, Minnesota".to_string(), "St. Paul, Minnesota".to_string()], 25.0), (vec!["Alexandria, MN".to_string()], 30.0)] {
            let plan = plan_route(&store, &places, r, None).unwrap();
            eprintln!("\n{:?} -> method {}, places {:?}, {} candidates", places, plan.method, plan.places, plan.hits.len());
            let fm: Vec<_> = plan.hits.into_iter().filter(|p| p.hit.mode == "FM").collect();
            for p in route::spread(fm, 12) { eprintln!("  {:>6.1} km along, {:>5.1} km off  {:>10.4} MHz  {:<8} {}", p.along_km, p.off_km, p.hit.output_hz as f64 / 1e6, p.hit.callsign.clone().unwrap_or_default(), p.hit.location.clone().unwrap_or_default()); }
        }
    }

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
