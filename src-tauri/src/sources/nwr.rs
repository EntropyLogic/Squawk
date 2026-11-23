//! NOAA Weather Radio transmitters (United States), for "which weather channel here?".
//!
//! The table is NOAA's station data (a US government work, public domain), converted by
//! `scripts/nwr-transmitters.py` and compiled in, so it works offline and for everyone. It is
//! a snapshot: stations are added or retuned occasionally, and temporary outages are not
//! included. Squawk never downloads it.
//!
//! The best channel for a place is the transmitter with the strongest expected signal there:
//! field strength grows with the square root of power and falls with distance, so the score
//! is distance / (typical range × sqrt(power / 1000 W)). NOAA quotes about 40 miles (65 km)
//! of reliable reception for a 1,000 W transmitter on level terrain; hills change that.

use serde::Serialize;
use std::sync::OnceLock;

use super::route::haversine_km;

/// The Last-Modified date of the NOAA file the table was made from.
pub const AS_OF: &str = "2026-11-23";
pub const SOURCE: &str = "NOAA Weather Radio station list";
const TABLE: &str = include_str!("../../data/nwr-transmitters.csv");
/// Typical reliable range of a 1,000 W transmitter on level terrain (NOAA: about 40 miles).
const RANGE_1KW_KM: f64 = 65.0;
/// The seven channels, in the usual WX1–WX7 numbering (as in agent/reference.rs).
pub const CHANNELS: [(&str, f64); 7] = [("WX1", 162.550), ("WX2", 162.400), ("WX3", 162.475), ("WX4", 162.425), ("WX5", 162.450), ("WX6", 162.500), ("WX7", 162.525)];

#[derive(Debug, Clone, PartialEq)]
pub struct Transmitter { pub callsign: String, pub mhz: f64, pub lat: f64, pub lon: f64, pub power_w: f64, pub site: String, pub location: String, pub state: String }

pub fn transmitters() -> &'static [Transmitter] {
    static ALL: OnceLock<Vec<Transmitter>> = OnceLock::new();
    ALL.get_or_init(|| TABLE.lines().skip(1).filter_map(|line| {
        let f: Vec<&str> = line.split(',').collect();
        let [callsign, mhz, lat, lon, power, site, location, state] = f.as_slice() else { return None };
        Some(Transmitter { callsign: callsign.to_string(), mhz: mhz.parse().ok()?, lat: lat.parse().ok()?, lon: lon.parse().ok()?, power_w: power.parse().ok()?,
            site: site.to_string(), location: location.to_string(), state: state.to_string() })
    }).collect())
}

/// A weather channel worth adding for a place, best first.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WeatherPick {
    /// "WX1" … "WX7".
    pub channel: &'static str,
    pub mhz: f64,
    pub callsign: String,
    /// "Site, ST" (the transmitter, not the user's town).
    pub site: String,
    pub power_w: f64,
    pub distance_km: f64,
    /// Expected reception: "good" (within the typical range), "fair" (up to twice it) or "weak".
    pub reception: &'static str,
}

fn expected_range_km(power_w: f64) -> f64 { RANGE_1KW_KM * (power_w.max(10.0) / 1000.0).sqrt() }

/// The best weather channels at `at` (lat, lon): the strongest expected transmitter, then up to
/// `max - 1` more on other frequencies that should also be receivable. Empty when no
/// transmitter is within reach (outside NOAA's coverage).
pub fn best_near(at: (f64, f64), max: usize) -> Vec<WeatherPick> {
    let mut scored: Vec<(f64, f64, &Transmitter)> = transmitters().iter().map(|t| {
        let d = haversine_km(at, (t.lat, t.lon));
        (d / expected_range_km(t.power_w), d, t)
    }).filter(|(score, d, _)| *score <= 3.0 && *d <= 250.0).collect();
    scored.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut out: Vec<WeatherPick> = vec![];
    for (i, (score, d, t)) in scored.into_iter().enumerate() {
        if out.len() >= max { break; }
        // Alternatives must be receivable and on a frequency not already picked.
        if i > 0 && (score > 2.0 || out.iter().any(|p| (p.mhz - t.mhz).abs() < 1e-6)) { continue; }
        let Some((channel, _)) = CHANNELS.iter().find(|(_, f)| (f - t.mhz).abs() < 1e-6) else { continue };
        out.push(WeatherPick { channel, mhz: t.mhz, callsign: t.callsign.clone(), site: if t.state.is_empty() { t.site.clone() } else { format!("{}, {}", t.site, t.state) },
            power_w: t.power_w, distance_km: (d * 10.0).round() / 10.0, reception: if score <= 1.0 { "good" } else if score <= 2.0 { "fair" } else { "weak" } });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_table_loads_with_valid_rows_on_the_seven_channels() {
        let all = transmitters();
        assert!(all.len() > 1000, "{}", all.len());
        assert_eq!(TABLE.lines().count() - 1, all.len(), "every row parses");
        assert!(all.iter().all(|t| CHANNELS.iter().any(|(_, f)| (f - t.mhz).abs() < 1e-6)));
        assert!(all.iter().all(|t| (-90.0..=90.0).contains(&t.lat) && (-180.0..=180.0).contains(&t.lon) && t.power_w >= 0.0 && !t.callsign.is_empty()));
        for (_, f) in CHANNELS { assert!(all.iter().filter(|t| (t.mhz - f).abs() < 1e-6).count() > 100, "{f}"); }
    }

    #[test]
    fn the_best_channel_is_the_strongest_expected_signal() {
        // At a transmitter's own site, that transmitter wins (Lincoln, NE: WXM20, 991 W, 162.475).
        let lincoln = transmitters().iter().find(|t| t.callsign == "WXM20").expect("WXM20 in the table");
        let picks = best_near((lincoln.lat, lincoln.lon), 3);
        assert_eq!((picks[0].callsign.as_str(), picks[0].channel, picks[0].reception), ("WXM20", "WX3", "good"));
        assert!(picks[0].distance_km < 1.0);
        let freqs: Vec<f64> = picks.iter().map(|p| p.mhz).collect();
        assert!(freqs.iter().enumerate().all(|(i, f)| !freqs[..i].contains(f)), "alternatives are on other frequencies");
        assert!(picks.iter().skip(1).all(|p| p.reception != "weak"));
        // Mid-Pacific: nothing in reach.
        assert!(best_near((30.0, -150.0), 3).is_empty());
    }

    #[test]
    fn a_stronger_transmitter_a_little_farther_away_beats_a_weak_close_one() {
        assert!(expected_range_km(1000.0) / expected_range_km(100.0) > 3.0);
        // 10 km from 100 W scores worse than 25 km from 1,000 W.
        assert!(10.0 / expected_range_km(100.0) > 25.0 / expected_range_km(1000.0));
    }
}
