//! The HearHam repeater directory (hearham.com/api/repeaters/v1): one JSON array, about
//! 24,000 repeaters worldwide with coordinates, downloaded only when the user asks. HearHam
//! says it is "free to use and free to use in your application". Input is untrusted: sizes
//! and every field are bounded and checked, and unusable rows are skipped with a reason.

use super::csv::{self, clean, ParseError, Parsed, Repeater};
use serde_json::Value;

pub const MAX_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_ROWS: usize = 40_000;

pub fn looks_like_json(bytes: &[u8]) -> bool {
    bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes).iter().find(|b| !b.is_ascii_whitespace()) == Some(&b'[')
}

fn text(v: &Value, max: usize) -> Option<String> { v.as_str().map(|s| clean(s, max)).filter(|s| !s.is_empty()) }

pub fn parse(bytes: &[u8]) -> Result<Parsed, ParseError> {
    if bytes.len() > MAX_BYTES { return Err(ParseError::TooLarge); }
    let rows: Vec<Value> = serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes))
        .map_err(|_| ParseError::Unrecognized("a JSON file, but not a list of repeaters".into()))?;
    let first = rows.first().ok_or(ParseError::Empty)?;
    if !["frequency", "callsign", "latitude", "longitude"].iter().all(|k| first.get(k).is_some()) {
        return Err(ParseError::Unrecognized("JSON, but not the HearHam directory format".into()));
    }
    let (mut repeaters, mut skipped) = (vec![], vec![]);
    for (i, r) in rows.iter().enumerate() {
        let row = i + 1;
        if repeaters.len() >= MAX_ROWS { break; }
        let Some(out) = r["frequency"].as_i64().or_else(|| r["frequency"].as_f64().map(|f| f.round() as i64)).filter(|f| (1_000_000..=6_000_000_000).contains(f)) else {
            skipped.push((row, "no valid output frequency".to_string())); continue
        };
        if r["operational"].as_i64() == Some(0) { skipped.push((row, "listed as not operational".to_string())); continue; }
        let input = r["offset"].as_i64().filter(|o| *o != 0).map(|o| out + o).filter(|f| (1_000_000..=6_000_000_000).contains(f));
        // "YSF/FM" and "P25/FM" repeaters also pass analog FM; keep them listenable and say so.
        let raw_mode = r["mode"].as_str().unwrap_or("FM").trim().to_string();
        let mixed = raw_mode.to_ascii_uppercase().ends_with("/FM");
        let mode = if mixed { "FM".to_string() } else { csv::mode(&raw_mode) };
        let tone_of = |v: &Value| -> (Option<f64>, Option<u16>) {
            let s = v.as_str().unwrap_or("").trim();
            match s.to_ascii_uppercase().strip_prefix("DCS") {
                Some(code) => (None, code.trim().parse::<u16>().ok().filter(|d| *d > 0 && *d <= 777)),
                None => (csv::tone(s), None),
            }
        };
        let (access, dcs_enc) = tone_of(&r["encode"]);
        let (out_tone, _) = tone_of(&r["decode"]);
        let coord = |k: &str, max: f64| r[k].as_f64().filter(|v| v.is_finite() && v.abs() <= max && *v != 0.0);
        let (lat, lon) = match (coord("latitude", 90.0), coord("longitude", 180.0)) { (Some(a), Some(b)) => (Some(a), Some(b)), _ => (None, None) };
        let callsign = text(&r["callsign"], 12);
        let mut comment = vec![];
        if mixed { comment.push(format!("Also {}", raw_mode.trim_end_matches("/FM").trim_end_matches("/fm"))); }
        if let Some(g) = text(&r["group"], 40) { comment.push(g); }
        if let Some(d) = text(&r["description"], 160) { comment.push(d); }
        repeaters.push(Repeater {
            row, name: callsign.clone().unwrap_or_else(|| format!("{:.4} MHz", out as f64 / 1e6)), callsign, location: text(&r["city"], 60),
            output_hz: out, input_hz: input, access_tone_hz: access, output_tone_hz: out_tone, dcs_code: dcs_enc, mode,
            comment: if comment.is_empty() { None } else { Some(clean(&comment.join(" · "), 200)) }, lat, lon,
        });
    }
    if repeaters.is_empty() { return Err(ParseError::Unrecognized(format!("no usable repeaters ({} skipped)", skipped.len()))); }
    Ok(Parsed { format: "hearham-json", repeaters, skipped })
}

#[cfg(test)]
mod tests {
    use super::*;

    // Shaped like the HearHam directory (fields and value styles as published); made-up callsigns.
    const SAMPLE: &str = r#"[
      {"id":1,"callsign":"T0AAA","latitude":45.89,"longitude":-95.38,"city":"Alexandria, MN USA","group":"IRLP","internet_node":"","mode":"FM","encode":"127.3","decode":"127.3","frequency":145110000,"offset":-600000,"description":"","power":"","operational":1,"restriction":""},
      {"id":2,"callsign":"T0BBB","latitude":44.95,"longitude":-93.09,"city":"St. Paul, MN","group":"","internet_node":"","mode":"YSF/FM ","encode":"DCS023","decode":"","frequency":444100000,"offset":5000000,"description":"Wide area","power":"","operational":1,"restriction":""},
      {"id":3,"callsign":"T0CCC","latitude":45.31,"longitude":-93.79,"city":"Monticello, Minnesota","group":"","internet_node":"","mode":"DMR    ","encode":"","decode":"","frequency":442000000,"offset":5000000,"description":"","power":"","operational":1,"restriction":""},
      {"id":4,"callsign":"T0DDD","latitude":47.47,"longitude":-94.88,"city":"Bemidji, MN USA","group":"","internet_node":"","mode":"FM","encode":"","decode":"","frequency":443150000,"offset":5000000,"description":"","power":"","operational":0,"restriction":""},
      {"id":5,"callsign":"T0EEE","latitude":0,"longitude":0,"city":"Nowhere","group":"","internet_node":"","mode":"FM","encode":"0","decode":"0","frequency":1456625000000,"offset":0,"description":"","power":"","operational":1,"restriction":""}
    ]"#;

    #[test]
    fn the_hearham_directory_is_read_with_coordinates_tones_and_inputs() {
        assert!(looks_like_json(SAMPLE.as_bytes()) && !looks_like_json(b"Call,Output\n"));
        let p = parse(SAMPLE.as_bytes()).unwrap();
        assert_eq!(p.format, "hearham-json");
        assert_eq!(p.repeaters.len(), 3, "not operational and impossible frequencies are skipped");
        assert_eq!(p.skipped.iter().map(|(r, _)| *r).collect::<Vec<_>>(), [4, 5]);
        let a = &p.repeaters[0];
        assert_eq!((a.output_hz, a.input_hz, a.access_tone_hz, a.mode.as_str(), a.lat, a.location.as_deref()), (145_110_000, Some(144_510_000), Some(127.3), "FM", Some(45.89), Some("Alexandria, MN USA")));
        let b = &p.repeaters[1];
        assert_eq!((b.mode.as_str(), b.dcs_code, b.input_hz, b.comment.as_deref()), ("FM", Some(23), Some(449_100_000), Some("Also YSF · Wide area")));
        assert_eq!(p.repeaters[2].mode, "DMR");
    }

    #[test]
    fn other_json_and_hostile_input_are_refused() {
        assert!(matches!(parse(b"[{\"name\":\"x\"}]"), Err(ParseError::Unrecognized(_))));
        assert!(matches!(parse(b"{\"a\":1}"), Err(ParseError::Unrecognized(_))));
        assert_eq!(parse(&[b'['; MAX_BYTES + 1]), Err(ParseError::TooLarge));
        assert!(matches!(parse(b"[]"), Err(ParseError::Empty)));
    }
}
