//! Offline "near a place" and "along a route" planning over the user's own repeater lists.
//!
//! Squawk has no map data and never looks anything up online. A place the user names is
//! located from their own lists: the records whose town matches it, when those records carry
//! coordinates (for example a RepeaterBook export). A route is the straight line through the
//! places in order; repeaters within a corridor of it are kept, ordered by distance along it.
//! Lists without coordinates fall back to matching town names, in the order given.

use crate::store::repeaters::RepeaterHit;

const STATES: [(&str, &str); 51] = [("al", "alabama"), ("ak", "alaska"), ("az", "arizona"), ("ar", "arkansas"), ("ca", "california"), ("co", "colorado"), ("ct", "connecticut"),
    ("de", "delaware"), ("dc", "district of columbia"), ("fl", "florida"), ("ga", "georgia"), ("hi", "hawaii"), ("id", "idaho"), ("il", "illinois"), ("in", "indiana"), ("ia", "iowa"),
    ("ks", "kansas"), ("ky", "kentucky"), ("la", "louisiana"), ("me", "maine"), ("md", "maryland"), ("ma", "massachusetts"), ("mi", "michigan"), ("mn", "minnesota"), ("ms", "mississippi"),
    ("mo", "missouri"), ("mt", "montana"), ("ne", "nebraska"), ("nv", "nevada"), ("nh", "new hampshire"), ("nj", "new jersey"), ("nm", "new mexico"), ("ny", "new york"),
    ("nc", "north carolina"), ("nd", "north dakota"), ("oh", "ohio"), ("ok", "oklahoma"), ("or", "oregon"), ("pa", "pennsylvania"), ("ri", "rhode island"), ("sc", "south carolina"),
    ("sd", "south dakota"), ("tn", "tennessee"), ("tx", "texas"), ("ut", "utah"), ("vt", "vermont"), ("va", "virginia"), ("wa", "washington"), ("wv", "west virginia"), ("wi", "wisconsin"), ("wy", "wyoming")];

/// Lowercase words, punctuation removed, "saint" written "st" and "mount" "mt", so
/// "St. Paul", "Saint Paul" and "st paul" compare equal.
pub fn norm(s: &str) -> String {
    let cleaned: String = s.to_lowercase().chars().map(|c| if c.is_alphanumeric() { c } else { ' ' }).collect();
    cleaned.split_whitespace().map(|w| match w { "saint" => "st", "mount" => "mt", "fort" => "ft", other => other }).collect::<Vec<_>>().join(" ")
}

/// A place as the user wrote it: the town and, if given, the state (two-letter code).
#[derive(Debug, Clone, PartialEq)]
pub struct Place { pub label: String, pub town: String, pub state: Option<&'static str> }

pub fn parse_place(input: &str) -> Option<Place> {
    let label: String = input.chars().filter(|c| !c.is_control()).take(60).collect::<String>().trim().to_string();
    let n = norm(&label);
    if n.is_empty() { return None; }
    // A trailing state name or code ("alexandria minnesota", "alexandria mn").
    for (code, name) in STATES {
        for suffix in [name, code] {
            if let Some(town) = n.strip_suffix(suffix).map(str::trim).filter(|t| !t.is_empty() && n.len() > suffix.len() && n.as_bytes()[n.len() - suffix.len() - 1] == b' ') {
                return Some(Place { label, town: town.to_string(), state: Some(code) });
            }
        }
    }
    Some(Place { label, town: n, state: None })
}

/// States named after the town in a record ("St. Paul, MN", "Bemidji, MN USA",
/// "Saint Paul, Minnesota"): an upper-case two-letter code or a full state name.
fn states_in(raw: &str) -> Vec<&'static str> {
    let mut out = vec![];
    for part in raw.split(',').skip(1) {
        for tok in part.split(|c: char| !c.is_ascii_alphanumeric()) {
            if tok.len() == 2 && tok.chars().all(|c| c.is_ascii_uppercase()) {
                if let Some((code, _)) = STATES.iter().find(|(c, _)| c.eq_ignore_ascii_case(tok)) { out.push(*code); }
            }
        }
        let words = format!(" {} ", norm(part));
        for (code, name) in STATES { if words.contains(&format!(" {name} ")) && !out.contains(&code) { out.push(code); } }
    }
    out
}

/// A word that only names a region ("mn", "minnesota", "usa"), allowed after the town.
fn region_word(w: &str) -> bool {
    matches!(w, "usa" | "us" | "united" | "states" | "of" | "america") || STATES.iter().any(|(c, n)| *c == w || n.split(' ').any(|x| x == w))
}

/// The record's town and the states it names. The town is the part before the first comma
/// ("Alexandria" in "Alexandria, MN USA"); a state may also follow the town without a comma
/// ("Alexandria MN"). "Columbia Falls" or "British Columbia" are not "Columbia".
fn record_place(raw: &str) -> (String, Vec<&'static str>) {
    let first = norm(raw.split(',').next().unwrap_or_default());
    let mut states = states_in(raw);
    let words: Vec<&str> = first.split(' ').collect();
    let mut end = words.len();
    while end > 1 && region_word(words[end - 1]) {
        if let Some((code, _)) = STATES.iter().find(|(c, n)| *c == words[end - 1] || *n == words[end - 1]) { if !states.contains(code) { states.push(code); } }
        end -= 1;
    }
    (words[..end].join(" "), states)
}

/// Does this record (its location, or its comment in CHIRP lists that have no location) name the place?
pub fn names_place(hit: &RepeaterHit, place: &Place) -> bool {
    let raw = hit.location.as_deref().or(hit.comment.as_deref()).unwrap_or_default();
    let (town, states) = record_place(raw);
    if town != place.town { return false; }
    match place.state { Some(st) => states.is_empty() || states.contains(&st), None => true }
}

/// The record names the place and explicitly names its state.
fn names_place_and_state(hit: &RepeaterHit, place: &Place) -> bool {
    let raw = hit.location.as_deref().or(hit.comment.as_deref()).unwrap_or_default();
    let (town, states) = record_place(raw);
    town == place.town && place.state.is_some_and(|st| states.contains(&st))
}

pub fn haversine_km(a: (f64, f64), b: (f64, f64)) -> f64 {
    let (la1, lo1, la2, lo2) = (a.0.to_radians(), a.1.to_radians(), b.0.to_radians(), b.1.to_radians());
    let h = ((la2 - la1) / 2.0).sin().powi(2) + la1.cos() * la2.cos() * ((lo2 - lo1) / 2.0).sin().powi(2);
    2.0 * 6371.0 * h.sqrt().asin()
}

#[derive(Debug, Clone, PartialEq)]
pub enum Located { Found { at: (f64, f64), records: usize }, NotFound, Ambiguous { records: usize } }

/// Locates a place from the user's records: the centre of the records that name it. If they
/// are spread over different areas (Alexandria, MN and Alexandria, VA in one list), it is ambiguous.
pub fn locate(place: &Place, records: &[RepeaterHit]) -> Located {
    // Records that name the state too are the most reliable; use them when there are any.
    let explicit: Vec<(f64, f64)> = records.iter().filter(|h| names_place_and_state(h, place)).filter_map(|h| Some((h.lat?, h.lon?))).collect();
    let pts: Vec<(f64, f64)> = if !explicit.is_empty() { explicit } else { records.iter().filter(|h| names_place(h, place)).filter_map(|h| Some((h.lat?, h.lon?))).collect() };
    if pts.is_empty() { return Located::NotFound; }
    let median = |mut v: Vec<f64>| { v.sort_by(f64::total_cmp); v[v.len() / 2] };
    let centre = (median(pts.iter().map(|p| p.0).collect()), median(pts.iter().map(|p| p.1).collect()));
    let near: Vec<&(f64, f64)> = pts.iter().filter(|p| haversine_km(**p, centre) <= 40.0).collect();
    if (near.len() as f64) < 0.75 * pts.len() as f64 { return Located::Ambiguous { records: pts.len() }; }
    let n = near.len() as f64;
    Located::Found { at: (near.iter().map(|p| p.0).sum::<f64>() / n, near.iter().map(|p| p.1).sum::<f64>() / n), records: pts.len() }
}

/// A repeater placed on the route: `along_km` from the start, `off_km` from the line.
#[derive(Debug, Clone, PartialEq)]
pub struct Placed { pub hit: RepeaterHit, pub along_km: f64, pub off_km: f64 }

/// Repeaters within `corridor_km` of the path (a single point: within that radius), ordered
/// along the path (a single point: by distance).
pub fn along(path: &[(f64, f64)], records: &[RepeaterHit], corridor_km: f64) -> Vec<Placed> {
    if path.is_empty() { return vec![]; }
    let lat0 = (path.iter().map(|p| p.0).sum::<f64>() / path.len() as f64).to_radians();
    let xy = |p: (f64, f64)| (p.1 * lat0.cos() * 111.32, p.0 * 110.574);
    let pts: Vec<(f64, f64)> = path.iter().map(|p| xy(*p)).collect();
    let mut out = vec![];
    for h in records {
        let (Some(lat), Some(lon)) = (h.lat, h.lon) else { continue };
        let q = xy((lat, lon));
        let (mut best, mut best_along, mut walked) = (f64::INFINITY, 0.0, 0.0);
        if pts.len() == 1 { best = ((q.0 - pts[0].0).powi(2) + (q.1 - pts[0].1).powi(2)).sqrt(); }
        for w in pts.windows(2) {
            let (a, b) = (w[0], w[1]);
            let (dx, dy) = (b.0 - a.0, b.1 - a.1);
            let len2 = dx * dx + dy * dy;
            let t = if len2 == 0.0 { 0.0 } else { (((q.0 - a.0) * dx + (q.1 - a.1) * dy) / len2).clamp(0.0, 1.0) };
            let d = ((q.0 - (a.0 + t * dx)).powi(2) + (q.1 - (a.1 + t * dy)).powi(2)).sqrt();
            if d < best { best = d; best_along = walked + t * len2.sqrt(); }
            walked += len2.sqrt();
        }
        if best <= corridor_km { out.push(Placed { hit: h.clone(), along_km: best_along, off_km: best }); }
    }
    if pts.len() == 1 { out.sort_by(|a, b| a.off_km.total_cmp(&b.off_km)); } else { out.sort_by(|a, b| a.along_km.total_cmp(&b.along_km)); }
    out
}

/// At most `max` repeaters, spread along the route: one per equal stretch (the closest to the
/// line), then the closest of the rest. Duplicate output frequencies keep the closest record.
pub fn spread(placed: Vec<Placed>, max: usize) -> Vec<Placed> {
    let mut by_freq: Vec<Placed> = vec![];
    for p in placed {
        match by_freq.iter_mut().find(|x| x.hit.output_hz == p.hit.output_hz) {
            Some(x) => if p.off_km < x.off_km { *x = p; },
            None => by_freq.push(p),
        }
    }
    if by_freq.len() <= max || max == 0 { by_freq.sort_by(|a, b| a.along_km.total_cmp(&b.along_km)); return by_freq; }
    let total = by_freq.iter().map(|p| p.along_km).fold(0.0, f64::max).max(1e-9);
    let mut chosen: Vec<usize> = vec![];
    for i in 0..max {
        let (lo, hi) = (total * i as f64 / max as f64, total * (i + 1) as f64 / max as f64);
        if let Some((k, _)) = by_freq.iter().enumerate().filter(|(k, p)| !chosen.contains(k) && p.along_km >= lo && (p.along_km < hi || (i + 1 == max && p.along_km <= hi)))
            .min_by(|a, b| a.1.off_km.total_cmp(&b.1.off_km)) { chosen.push(k); }
    }
    let mut rest: Vec<usize> = (0..by_freq.len()).filter(|k| !chosen.contains(k)).collect();
    rest.sort_by(|a, b| by_freq[*a].off_km.total_cmp(&by_freq[*b].off_km));
    chosen.extend(rest.into_iter().take(max - chosen.len()));
    let mut out: Vec<Placed> = chosen.into_iter().map(|k| by_freq[k].clone()).collect();
    out.sort_by(|a, b| a.along_km.total_cmp(&b.along_km));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hit(row: i64, loc: &str, out_mhz: f64, at: Option<(f64, f64)>) -> RepeaterHit {
        RepeaterHit { source_id: "s".into(), source_name: "MN list".into(), source_kind: "file".into(), origin: "mn.csv".into(), imported_at: None, row, name: format!("R{row}"),
            callsign: None, location: Some(loc.into()), output_hz: (out_mhz * 1e6).round() as i64, input_hz: None, access_tone_hz: None, output_tone_hz: None, dcs_code: None,
            mode: "FM".into(), comment: None, lat: at.map(|p| p.0), lon: at.map(|p| p.1) }
    }
    // Synthetic test records (not real repeaters) at the approximate positions of towns on I-70.
    fn mn() -> Vec<RepeaterHit> {
        vec![hit(1, "Alexandria, Minnesota", 145.11, Some((45.89, -95.38))), hit(2, "Alexandria, Minnesota", 444.1, Some((45.88, -95.36))),
            hit(3, "Osakis, MN", 146.73, Some((45.87, -95.15))), hit(4, "Monticello, Minnesota", 147.03, Some((45.31, -93.79))),
            hit(5, "St. Michael, Minnesota", 146.85, Some((45.21, -93.66))), hit(6, "Saint Paul, Minnesota", 146.94, Some((44.95, -93.09))),
            hit(7, "St Paul, MN", 443.0, Some((44.94, -93.12))), hit(8, "Duluth, Minnesota", 146.82, Some((46.79, -92.10))),
            hit(9, "Mankato, Minnesota", 146.79, Some((44.16, -94.00))), hit(10, "Glenwood, MN", 147.15, None)]
    }

    #[test]
    fn places_are_read_with_their_state_and_spelling_variants_match() {
        assert_eq!(parse_place("Alexandria, Minnesota").unwrap(), Place { label: "Alexandria, Minnesota".into(), town: "alexandria".into(), state: Some("mn") });
        assert_eq!(parse_place("st. paul mn").unwrap().town, "st paul");
        assert_eq!(parse_place("Saint Paul").unwrap(), Place { label: "Saint Paul".into(), town: "st paul".into(), state: None });
        assert!(parse_place("  ").is_none());
        let sc = hit(20, "Alexandria, Virginia", 146.0, Some((38.80, -77.05)));
        assert!(!names_place(&sc, &parse_place("Alexandria, MN").unwrap()), "a different state does not match");
        assert!(names_place(&sc, &parse_place("Alexandria").unwrap()));
        assert!(!names_place(&hit(21, "North Columbiana", 1.0, None), &parse_place("Columbia").unwrap()), "whole words only");
        for other in ["Kamloops, British Columbia, Canada", "Vancouver British Columbia", "Columbia Falls, Montana"] {
            assert!(!names_place(&hit(26, other, 1.0, None), &parse_place("Columbia").unwrap()), "{other} is not Columbia");
        }
        assert!(names_place(&hit(27, "Alexandria MN", 1.0, None), &parse_place("Alexandria, Minnesota").unwrap()));
        assert!(!names_place(&hit(28, "Alexandria VA", 1.0, None), &parse_place("Alexandria, Minnesota").unwrap()));
        // HearHam writes "Town, ST Country"; a code in a town name is not a state.
        let mn = parse_place("Alexandria, Minnesota").unwrap();
        assert!(names_place(&hit(22, "Alexandria, MN USA", 1.0, None), &mn));
        assert!(!names_place(&hit(23, "Alexandria, LA USA", 1.0, None), &mn));
        assert!(!names_place(&hit(24, "St Paul Park, MN", 1.0, None), &parse_place("St. Paul, MN").unwrap()));
        assert!(names_place(&hit(25, "Saint Paul, Minnesota", 1.0, None), &parse_place("St Paul MN").unwrap()));
    }

    #[test]
    fn places_are_located_from_the_users_records_and_ambiguity_is_reported() {
        let recs = mn();
        match locate(&parse_place("Alexandria, MN").unwrap(), &recs) { Located::Found { at, records } => { assert_eq!(records, 2); assert!(haversine_km(at, (45.89, -95.38)) < 3.0); } other => panic!("{other:?}") }
        assert_eq!(locate(&parse_place("Glenwood").unwrap(), &recs), Located::NotFound, "records without coordinates cannot locate a town");
        let mut two = recs.clone();
        two.push(hit(30, "Alexandria, Virginia", 146.0, Some((38.80, -77.05))));
        two.push(hit(31, "Alexandria, Virginia", 147.0, Some((38.81, -77.04))));
        assert!(matches!(locate(&parse_place("Alexandria").unwrap(), &two), Located::Ambiguous { .. }));
        assert!(matches!(locate(&parse_place("Alexandria, Minnesota").unwrap(), &two), Located::Found { .. }), "the state settles it");
    }

    #[test]
    fn the_route_keeps_nearby_repeaters_in_driving_order_and_leaves_far_ones_out() {
        let recs = mn();
        let path = [(45.89, -95.38), (44.95, -93.09)];
        let got = along(&path, &recs, 25.0);
        let rows: Vec<i64> = got.iter().map(|p| p.hit.row).collect();
        // Record 7 sits slightly west of record 6, so it comes first when driving east.
        assert_eq!(rows, [1, 2, 3, 4, 5, 7, 6], "Duluth and Mankato are off the route; Glenwood has no coordinates");
        assert!(got.windows(2).all(|w| w[0].along_km <= w[1].along_km));
        assert!(haversine_km(path[0], path[1]) > 195.0 && haversine_km(path[0], path[1]) < 215.0, "Alexandria to St. Paul is about 205 km");
        let near = along(&[(45.89, -95.38)], &recs, 40.0);
        assert_eq!(near.iter().map(|p| p.hit.row).collect::<Vec<_>>(), [1, 2, 3], "around Alexandria, closest first");
    }

    #[test]
    fn a_long_list_is_thinned_evenly_and_duplicate_frequencies_keep_the_closest() {
        let placed: Vec<Placed> = (0..40).map(|i| Placed { hit: hit(i, "x", 146.0 + i as f64 * 0.015, None), along_km: i as f64 * 5.0, off_km: (i % 7) as f64 }).collect();
        let picked = spread(placed.clone(), 8);
        assert_eq!(picked.len(), 8);
        assert!(picked.first().unwrap().along_km < 25.0 && picked.last().unwrap().along_km > 170.0, "covers the whole route");
        let mut dup = placed[..2].to_vec();
        dup[1].hit.output_hz = dup[0].hit.output_hz;
        dup[1].off_km = 0.1; dup[0].off_km = 5.0;
        let one = spread(dup, 8);
        assert_eq!((one.len(), one[0].off_km), (1, 0.1));
    }
}
