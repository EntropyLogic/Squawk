//! Authoritative portable-profile model, parser and validator.
//!
//! Mirrors `src/domain/profileCodec.ts` (shape) and `src/domain/validation.ts`
//! (rules, same codes). Both implementations are pinned by the shared corpus
//! `tests/fixtures/profiles/conformance.json`. The webview is not trusted: every
//! profile crossing into the core is parsed and validated here again.

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;
use sha2::{Digest, Sha256};

pub const SCHEMA_VERSION: u64 = 1;
pub const MAX_JSON_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_STRING: usize = 4096;
pub const MAX_CHANNELS: usize = 4000;
pub const MAX_CONTACTS: usize = 250_000;
pub const MAX_ZONES: usize = 1000;
pub const MAX_ZONE_CHANNELS: usize = 4000;
pub const DMR_ID_MAX: f64 = 16_777_215.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Mode { FM, NFM, AM, DMR, M17 }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Source { Manual, Import, AgentDraft }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ContactKind { Group, Private }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Channel {
    pub id: String,
    pub name: String,
    #[serde(rename = "rxMHz", serialize_with = "ser_num")]
    pub rx_mhz: f64,
    /// Required key; `null` is the explicit receive-only marker.
    #[serde(rename = "txMHz", deserialize_with = "de_required_nullable", serialize_with = "ser_opt_num")]
    pub tx_mhz: Option<f64>,
    pub mode: Mode,
    #[serde(rename = "toneHz", default, skip_serializing_if = "Option::is_none", deserialize_with = "de_present", serialize_with = "ser_opt_num")]
    pub tone_hz: Option<f64>,
    #[serde(rename = "colorCode", default, skip_serializing_if = "Option::is_none", deserialize_with = "de_present", serialize_with = "ser_opt_num")]
    pub color_code: Option<f64>,
    #[serde(rename = "timeSlot", default, skip_serializing_if = "Option::is_none", deserialize_with = "de_time_slot")]
    pub time_slot: Option<u8>,
    #[serde(rename = "contactId", default, skip_serializing_if = "Option::is_none", deserialize_with = "de_present")]
    pub contact_id: Option<String>,
    pub source: Source,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Contact {
    pub id: String,
    pub name: String,
    #[serde(rename = "dmrId", serialize_with = "ser_num")]
    pub dmr_id: f64,
    pub kind: ContactKind,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Zone {
    pub id: String,
    pub name: String,
    #[serde(rename = "channelIds")]
    pub channel_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RadioProfile {
    #[serde(rename = "schemaVersion")]
    pub schema_version: u64,
    pub id: String,
    pub name: String,
    #[serde(serialize_with = "ser_num")]
    pub revision: f64,
    #[serde(rename = "targetRadioModel", deserialize_with = "de_required_nullable")]
    pub target_radio_model: Option<String>,
    pub channels: Vec<Channel>,
    pub contacts: Vec<Contact>,
    pub zones: Vec<Zone>,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue { pub code: &'static str, pub detail: String, pub level: Level }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Level { Error, Warning }

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum ParseError {
    #[error("profile JSON exceeds {MAX_JSON_BYTES} bytes")]
    TooLarge,
    #[error("unsupported profile schema version {0}")]
    SchemaVersion(String),
    #[error("profile does not match schema v1: {0}")]
    Shape(String),
}
impl ParseError {
    pub fn code(&self) -> &'static str {
        match self { ParseError::TooLarge => "parse.too-large", ParseError::SchemaVersion(_) => "schema.version", ParseError::Shape(_) => "parse.shape" }
    }
}

// ---- serde helpers --------------------------------------------------------------
fn de_required_nullable<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    Option::<T>::deserialize(d)
}
fn de_present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some) // `null` is rejected: absence and null are different things
}
fn de_time_slot<'de, D: Deserializer<'de>>(d: D) -> Result<Option<u8>, D::Error> {
    let v = f64::deserialize(d)?;
    if v == 1.0 { Ok(Some(1)) } else if v == 2.0 { Ok(Some(2)) } else { Err(serde::de::Error::custom("timeSlot must be 1 or 2")) }
}
/// Serialize whole numbers without a fractional part so output matches JavaScript JSON.
fn ser_num<S: Serializer>(v: &f64, s: S) -> Result<S::Ok, S::Error> {
    if v.is_finite() && v.fract() == 0.0 && v.abs() < 9_007_199_254_740_992.0 { s.serialize_i64(*v as i64) } else { s.serialize_f64(*v) }
}
fn ser_opt_num<S: Serializer>(v: &Option<f64>, s: S) -> Result<S::Ok, S::Error> {
    match v { Some(x) => ser_num(x, s), None => s.serialize_none() }
}

// ---- parsing --------------------------------------------------------------------
pub fn parse_profile_json(text: &str) -> Result<RadioProfile, ParseError> {
    if text.len() > MAX_JSON_BYTES { return Err(ParseError::TooLarge); }
    let value: Value = serde_json::from_str(text).map_err(|e| ParseError::Shape(format!("invalid JSON: {e}")))?;
    parse_profile_value(value)
}

pub fn parse_profile_value(value: Value) -> Result<RadioProfile, ParseError> {
    let obj = value.as_object().ok_or_else(|| ParseError::Shape("profile must be a JSON object".into()))?;
    match obj.get("schemaVersion") {
        Some(v) if v.as_u64() == Some(SCHEMA_VERSION) && !v.is_f64() => {}
        other => return Err(ParseError::SchemaVersion(other.map(|v| v.to_string()).unwrap_or_else(|| "null".into()))),
    }
    let p: RadioProfile = serde_json::from_value(value).map_err(|e| ParseError::Shape(e.to_string()))?;
    let too_long = |s: &str| s.len() > MAX_STRING;
    if p.channels.len() > MAX_CHANNELS || p.contacts.len() > MAX_CONTACTS || p.zones.len() > MAX_ZONES
        || p.zones.iter().any(|z| z.channel_ids.len() > MAX_ZONE_CHANNELS) {
        return Err(ParseError::Shape("too many items".into()));
    }
    let mut strings: Vec<&str> = vec![&p.id, &p.name, &p.updated_at];
    if let Some(m) = &p.target_radio_model { strings.push(m); }
    for c in &p.channels { strings.push(&c.id); strings.push(&c.name); if let Some(k) = &c.contact_id { strings.push(k); } }
    for c in &p.contacts { strings.push(&c.id); strings.push(&c.name); }
    for z in &p.zones { strings.push(&z.id); strings.push(&z.name); strings.extend(z.channel_ids.iter().map(String::as_str)); }
    if strings.into_iter().any(too_long) { return Err(ParseError::Shape(format!("string exceeds {MAX_STRING} characters"))); }
    Ok(p)
}

// ---- validation (mirror of src/domain/validation.ts) -----------------------------
/// JavaScript `String.prototype.trim` whitespace set (differs from Rust's White_Space).
fn is_js_ws(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'..='\u{200A}'
        | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}')
}
fn good_name(s: &str, max: usize) -> bool { s.chars().any(|c| !is_js_ws(c)) && s.chars().count() <= max }
pub fn valid_id(s: &str) -> bool {
    (1..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
}
fn in_range(f: f64) -> bool { f.is_finite() && f > 0.0 && f <= 6000.0 }
pub fn is_hz_precise(mhz: f64) -> bool { let hz = mhz * 1e6; (hz - hz.round()).abs() < 1e-3 }
fn is_integer(x: f64) -> bool { x.is_finite() && x.fract() == 0.0 }

pub fn is_rfc3339(s: &str) -> bool {
    let b = s.as_bytes();
    let digits = |r: std::ops::Range<usize>| b.get(r.clone()).is_some_and(|x| x.iter().all(u8::is_ascii_digit));
    let num = |r: std::ops::Range<usize>| std::str::from_utf8(&b[r]).ok().and_then(|x| x.parse::<u32>().ok()).unwrap_or(u32::MAX);
    if b.len() < 20 || !digits(0..4) || b[4] != b'-' || !digits(5..7) || b[7] != b'-' || !digits(8..10)
        || !matches!(b[10], b'T' | b't') || !digits(11..13) || b[13] != b':' || !digits(14..16) || b[16] != b':' || !digits(17..19) {
        return false;
    }
    let (year, month, day, hour, min, sec) = (num(0..4), num(5..7), num(8..10), num(11..13), num(14..16), num(17..19));
    if !(1..=12).contains(&month) || day < 1 || hour > 23 || min > 59 || sec > 59 { return false; }
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let dim = [31, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][(month - 1) as usize];
    if day > dim { return false; }
    let mut i = 19;
    if b.get(i) == Some(&b'.') {
        i += 1;
        let start = i;
        while b.get(i).is_some_and(u8::is_ascii_digit) { i += 1; }
        if i == start { return false; }
    }
    match &b[i..] {
        [b'Z' | b'z'] => true,
        [b'+' | b'-', h1, h2, b':', m1, m2] if [h1, h2, m1, m2].iter().all(|c| c.is_ascii_digit()) => {
            (*h1 - b'0') * 10 + (*h2 - b'0') <= 23 && (*m1 - b'0') * 10 + (*m2 - b'0') <= 59
        }
        _ => false,
    }
}

fn err(code: &'static str, detail: impl Into<String>) -> Issue { Issue { code, detail: detail.into(), level: Level::Error } }

pub fn validate_channel(ch: &Channel, out: &mut Vec<Issue>) {
    if !valid_id(&ch.id) { out.push(err("id.format", "Channel id has an invalid format")); }
    if !good_name(&ch.name, 32) { out.push(err("channel.name", "Channel name must be 1–32 characters")); }
    if !in_range(ch.rx_mhz) { out.push(err("channel.rx", "Invalid receive frequency")); }
    else if !is_hz_precise(ch.rx_mhz) { out.push(err("channel.precision", "Receive frequency is finer than 1 Hz")); }
    if let Some(tx) = ch.tx_mhz {
        if !in_range(tx) { out.push(err("channel.tx", "Invalid transmit frequency")); }
        else if !is_hz_precise(tx) { out.push(err("channel.precision", "Transmit frequency is finer than 1 Hz")); }
        if ch.source == Source::AgentDraft { out.push(err("channel.agent-tx", "Assistant-drafted channels must be receive-only")); }
        out.push(Issue { code: "channel.tx-review", detail: "Transmit capability requires regional/license and device-specific authorization checks before writing".into(), level: Level::Warning });
    }
    if let Some(t) = ch.tone_hz { if !(t.is_finite() && t > 0.0 && t <= 300.0) { out.push(err("channel.tone", "CTCSS tone must be between 0 and 300 Hz")); } }
    if let Some(cc) = ch.color_code { if !(is_integer(cc) && (0.0..=15.0).contains(&cc)) { out.push(err("dmr.color-code", "DMR color code must be 0–15")); } }
    if let Some(k) = &ch.contact_id { if !valid_id(k) { out.push(err("id.format", "Contact reference has an invalid id format")); } }
    if ch.mode == Mode::DMR {
        if ch.color_code.is_none() { out.push(err("dmr.color-code", "DMR color code must be 0–15")); }
        if ch.time_slot.is_none() { out.push(err("dmr.time-slot", "DMR time slot must be 1 or 2")); }
    }
}

pub fn validate_profile(p: &RadioProfile) -> Vec<Issue> {
    let mut out = Vec::new();
    if p.schema_version != SCHEMA_VERSION { out.push(err("schema.version", "Unsupported profile version")); }
    if !valid_id(&p.id) { out.push(err("id.format", "Profile id has an invalid format")); }
    if !good_name(&p.name, 70) { out.push(err("profile.name", "Profile name must be 1–70 characters")); }
    if !(is_integer(p.revision) && p.revision >= 1.0) { out.push(err("profile.revision", "Profile revision must be a positive integer")); }
    if p.target_radio_model.as_ref().is_some_and(|m| m.chars().count() > 120) { out.push(err("profile.target-model", "Target radio model must be at most 120 characters")); }
    if !is_rfc3339(&p.updated_at) { out.push(err("profile.updated-at", "updatedAt must be an RFC 3339 date-time")); }
    for ch in &p.channels { validate_channel(ch, &mut out); }
    for c in &p.contacts {
        if !valid_id(&c.id) { out.push(err("id.format", "Contact id has an invalid format")); }
        if !good_name(&c.name, 64) { out.push(err("contact.name", "Contact name must be 1–64 characters")); }
        if !(is_integer(c.dmr_id) && c.dmr_id >= 1.0 && c.dmr_id <= DMR_ID_MAX) { out.push(err("dmr.contact-id", "DMR ID must be an integer from 1 to 16777215")); }
    }
    for z in &p.zones {
        if !valid_id(&z.id) { out.push(err("id.format", "Zone id has an invalid format")); }
        if !good_name(&z.name, 70) { out.push(err("zone.name", "Zone name must be 1–70 characters")); }
        let unique: std::collections::HashSet<_> = z.channel_ids.iter().collect();
        if unique.len() != z.channel_ids.len() { out.push(err("zone.duplicate-channel", "Zone lists a channel more than once")); }
    }
    let channel_ids: std::collections::HashSet<&str> = p.channels.iter().map(|c| c.id.as_str()).collect();
    if channel_ids.len() != p.channels.len() { out.push(err("channels.duplicate-id", "Duplicate channel IDs")); }
    let contact_ids: std::collections::HashSet<&str> = p.contacts.iter().map(|c| c.id.as_str()).collect();
    if contact_ids.len() != p.contacts.len() { out.push(err("contacts.duplicate-id", "Duplicate contact IDs")); }
    let zone_ids: std::collections::HashSet<&str> = p.zones.iter().map(|z| z.id.as_str()).collect();
    if zone_ids.len() != p.zones.len() { out.push(err("zones.duplicate-id", "Duplicate zone IDs")); }
    for z in &p.zones { for id in &z.channel_ids { if !channel_ids.contains(id.as_str()) { out.push(err("zone.bad-reference", format!("Zone {} refers to a missing channel", z.name))); } } }
    for ch in &p.channels { if let Some(k) = &ch.contact_id { if !contact_ids.contains(k.as_str()) { out.push(err("dmr.contact", format!("{} refers to missing DMR contact", ch.name))); } } }
    out
}

pub fn has_errors(issues: &[Issue]) -> bool { issues.iter().any(|i| i.level == Level::Error) }

// ---- canonical form ---------------------------------------------------------------
/// Deterministic JSON (recursively sorted keys, no whitespace) used for revision hashes.
pub fn canonical_json(value: &Value) -> String {
    fn write(v: &Value, out: &mut String) {
        match v {
            Value::Object(map) => {
                let mut keys: Vec<&String> = map.keys().collect();
                keys.sort();
                out.push('{');
                for (i, k) in keys.iter().enumerate() {
                    if i > 0 { out.push(','); }
                    out.push_str(&Value::String((*k).clone()).to_string());
                    out.push(':');
                    write(&map[*k], out);
                }
                out.push('}');
            }
            Value::Array(items) => {
                out.push('[');
                for (i, item) in items.iter().enumerate() { if i > 0 { out.push(','); } write(item, out); }
                out.push(']');
            }
            other => out.push_str(&other.to_string()),
        }
    }
    let mut s = String::new();
    write(value, &mut s);
    s
}

pub fn canonical_profile(p: &RadioProfile) -> (String, String) {
    let json = canonical_json(&serde_json::to_value(p).expect("profile serializes"));
    let hash = hex::encode(Sha256::digest(json.as_bytes()));
    (json, hash)
}

pub fn mhz_to_hz(mhz: f64) -> i64 { (mhz * 1e6).round() as i64 }
pub fn hz_to_mhz(hz: i64) -> f64 { hz as f64 / 1e6 }

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    fn corpus() -> Vec<Value> {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../tests/fixtures/profiles/conformance.json");
        let doc: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        doc["cases"].as_array().unwrap().clone()
    }

    fn codes(issues: &[Issue], level: Level) -> BTreeSet<String> {
        issues.iter().filter(|i| i.level == level).map(|i| i.code.to_string()).collect()
    }

    #[test]
    fn shared_conformance_corpus_matches_typescript_expectations() {
        let cases = corpus();
        assert!(cases.len() >= 40);
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let expect = &case["expect"];
            let parsed = match case.get("raw") {
                Some(raw) => parse_profile_json(raw.as_str().unwrap()),
                None => parse_profile_value(case["profile"].clone()),
            };
            assert_eq!(parsed.is_ok(), expect["parse"].as_bool().unwrap(), "{name}: parse outcome {parsed:?}");
            if let Err(e) = &parsed {
                if expect["parseCode"] == "schema.version" { assert_eq!(e.code(), "schema.version", "{name}"); }
                continue;
            }
            let issues = validate_profile(&parsed.unwrap());
            let want = |k: &str| expect.get(k).and_then(Value::as_array).map(|a| a.iter().map(|v| v.as_str().unwrap().to_string()).collect()).unwrap_or_default();
            assert_eq!(codes(&issues, Level::Error), want("errors"), "{name}: errors");
            assert_eq!(codes(&issues, Level::Warning), want("warnings"), "{name}: warnings");
        }
    }

    #[test]
    fn serializes_like_javascript_and_round_trips() {
        let text = r#"{"schemaVersion":1,"id":"p","name":"P","revision":3,"targetRadioModel":null,"channels":[{"id":"c","name":"C","rxMHz":441,"txMHz":null,"mode":"DMR","colorCode":1,"timeSlot":2,"source":"agent-draft"}],"contacts":[{"id":"k","name":"K","dmrId":9,"kind":"group"}],"zones":[],"updatedAt":"2026-11-19T00:00:00Z"}"#;
        let p = parse_profile_json(text).unwrap();
        let back = serde_json::to_string(&p).unwrap();
        assert!(back.contains(r#""rxMHz":441,"txMHz":null"#), "{back}");
        assert!(back.contains(r#""revision":3"#) && back.contains(r#""dmrId":9"#) && back.contains(r#""source":"agent-draft""#));
        assert_eq!(parse_profile_json(&back).unwrap(), p);
    }

    #[test]
    fn canonical_hash_is_key_order_independent() {
        let a: Value = serde_json::from_str(r#"{"b":1,"a":{"y":[1,2],"x":null}}"#).unwrap();
        let b: Value = serde_json::from_str(r#"{"a":{"x":null,"y":[1,2]},"b":1}"#).unwrap();
        assert_eq!(canonical_json(&a), canonical_json(&b));
        assert_eq!(canonical_json(&a), r#"{"a":{"x":null,"y":[1,2]},"b":1}"#);
    }

    #[test]
    fn hertz_conversion_is_exact_for_hz_precise_values() {
        for mhz in [146.52, 446.0, 162.55, 0.000001, 5999.999999, 147.03, 441.0] {
            assert!(is_hz_precise(mhz));
            assert_eq!(hz_to_mhz(mhz_to_hz(mhz)), mhz);
        }
        assert!(!is_hz_precise(146.5200001));
    }

    #[test]
    fn whitespace_rules_match_javascript_trim() {
        assert!(!good_name("\u{FEFF}", 10)); // JS trims BOM
        assert!(good_name("\u{0085}", 10)); // JS does not trim NEL
        assert!(!good_name(" \t\n", 10));
    }
}
