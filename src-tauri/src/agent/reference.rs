//! Squawk's built-in reference frequencies (United States). Fixed, published allocations that
//! do not depend on where the user is, so the assistant can offer them without a list:
//! - NOAA Weather Radio: seven receive-only channels; each area uses one or two of them.
//! - National simplex calling frequencies from the ARRL band plan (amateur licence to transmit).
//!
//! The assistant may propose these as receive-only channels; the proposal names this list.

pub struct RefFreq { pub set: &'static str, pub name: &'static str, pub mhz: f64, pub mode: &'static str, pub origin: &'static str, pub note: &'static str }

const WX: &str = "Receive only. Each area is served by one or two of these; scanning all seven finds the local transmitter.";
const CALL: &str = "Simplex calling frequency (no repeater). Listening is fine anywhere; transmitting needs an amateur licence.";

/// Names stay distinct when a radio keeps only the first 7 characters ("WX1 162", "2m Call").
pub const REFERENCE: [RefFreq; 11] = [
    RefFreq { set: "weather", name: "WX1 162.550", mhz: 162.550, mode: "NFM", origin: "NOAA Weather Radio (US)", note: WX },
    RefFreq { set: "weather", name: "WX2 162.400", mhz: 162.400, mode: "NFM", origin: "NOAA Weather Radio (US)", note: WX },
    RefFreq { set: "weather", name: "WX3 162.475", mhz: 162.475, mode: "NFM", origin: "NOAA Weather Radio (US)", note: WX },
    RefFreq { set: "weather", name: "WX4 162.425", mhz: 162.425, mode: "NFM", origin: "NOAA Weather Radio (US)", note: WX },
    RefFreq { set: "weather", name: "WX5 162.450", mhz: 162.450, mode: "NFM", origin: "NOAA Weather Radio (US)", note: WX },
    RefFreq { set: "weather", name: "WX6 162.500", mhz: 162.500, mode: "NFM", origin: "NOAA Weather Radio (US)", note: WX },
    RefFreq { set: "weather", name: "WX7 162.525", mhz: 162.525, mode: "NFM", origin: "NOAA Weather Radio (US)", note: WX },
    RefFreq { set: "calling", name: "2m Call 146.520", mhz: 146.520, mode: "FM", origin: "ARRL band plan (US), 2 m", note: CALL },
    RefFreq { set: "calling", name: "70cm Call 446.000", mhz: 446.000, mode: "FM", origin: "ARRL band plan (US), 70 cm", note: CALL },
    RefFreq { set: "calling", name: "1.25m Call 223.500", mhz: 223.500, mode: "FM", origin: "ARRL band plan (US), 1.25 m", note: CALL },
    RefFreq { set: "calling", name: "6m Call 52.525", mhz: 52.525, mode: "FM", origin: "ARRL band plan (US), 6 m", note: CALL },
];

/// Amateur bands (MHz, US edges), the same as src/domain/bands.ts. New amateur channels may
/// transmit (ADR-008); everything else stays receive-only.
pub const AMATEUR_BANDS_MHZ: [(f64, f64); 7] = [(28.0, 29.7), (50.0, 54.0), (144.0, 148.0), (222.0, 225.0), (420.0, 450.0), (902.0, 928.0), (1240.0, 1300.0)];
pub fn is_amateur(mhz: f64) -> bool { AMATEUR_BANDS_MHZ.iter().any(|(a, b)| mhz >= *a && mhz <= *b) }

pub fn set(name: &str) -> Vec<&'static RefFreq> {
    REFERENCE.iter().filter(|r| name == "all" || r.set == name).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_reference_list_is_the_published_set_with_distinct_short_names() {
        let wx: Vec<f64> = set("weather").iter().map(|r| r.mhz).collect();
        let mut sorted = wx.clone(); sorted.sort_by(f64::total_cmp);
        assert_eq!(sorted, [162.400, 162.425, 162.450, 162.475, 162.500, 162.525, 162.550]);
        assert!(set("weather").iter().all(|r| r.mode == "NFM"));
        assert_eq!(set("calling").iter().map(|r| r.mhz).collect::<Vec<_>>(), [146.520, 446.000, 223.500, 52.525]);
        let short: std::collections::BTreeSet<String> = REFERENCE.iter().map(|r| r.name.chars().take(7).collect()).collect();
        assert_eq!(short.len(), REFERENCE.len(), "names are distinct on a 7-character radio display");
        assert_eq!(set("all").len(), 11);
        assert!(set("nonsense").is_empty());
    }
}
