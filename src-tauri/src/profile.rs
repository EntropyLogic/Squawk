//! Authoritative portable-profile model, parser and validator.
//!
//! Mirrors `src/domain/profileCodec.ts` (shape) and `src/domain/validation.ts`
//! (rules, same codes). Both implementations are pinned by the shared corpus
//! `tests/fixtures/profiles/conformance.json`. The webview is not trusted: every
//! profile crossing into the core is parsed and validated here again.

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;
use sha2::{Digest, Sha256};

pub const SCHEMA_VERSION: u64 = 3;
pub const MAX_RADIO_IDS: usize = 1000;
pub const MAX_GROUP_LISTS: usize = 1000;
pub const MAX_JSON_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_STRING: usize = 4096;
pub const MAX_CHANNELS: usize = 4000;
pub const MAX_CONTACTS: usize = 250_000;
pub const MAX_ZONES: usize = 1000;
pub const MAX_ZONE_CHANNELS: usize = 4000;
pub const DMR_ID_MAX: f64 = 16_777_215.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Mode { FM, NFM, WFM, AM, NAM, USB, LSB, CW, DV, DIG, DMR, M17 }

/// Modes that existed in profile schema v1.
const V1_MODES: [Mode; 5] = [Mode::FM, Mode::NFM, Mode::AM, Mode::DMR, Mode::M17];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Polarity { N, I }

/// Device-neutral sub-audible signalling (schema v2).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum Squelch {
    Ctcss {
        #[serde(serialize_with = "ser_num")]
        hz: f64,
    },
    Dcs {
        #[serde(serialize_with = "ser_num")]
        code: f64,
        polarity: Polarity,
    },
}

/// Standard tables (mirrors src/domain/standards.ts and the v2 schema enums).
pub const CTCSS_TONES: [f64; 50] = [
    67.0, 69.3, 71.9, 74.4, 77.0, 79.7, 82.5, 85.4, 88.5, 91.5, 94.8, 97.4, 100.0, 103.5, 107.2, 110.9, 114.8, 118.8, 123.0, 127.3,
    131.8, 136.5, 141.3, 146.2, 151.4, 156.7, 159.8, 162.2, 165.5, 167.9, 171.3, 173.8, 177.3, 179.9, 183.5, 186.2, 189.9, 192.8, 196.6, 199.5,
    203.5, 206.5, 210.7, 218.1, 225.7, 229.1, 233.6, 241.8, 250.3, 254.1,
];
pub const DCS_CODES: [f64; 104] = [
    23.0, 25.0, 26.0, 31.0, 32.0, 36.0, 43.0, 47.0, 51.0, 53.0, 54.0, 65.0, 71.0, 72.0, 73.0, 74.0, 114.0, 115.0, 116.0, 122.0, 125.0, 131.0,
    132.0, 134.0, 143.0, 145.0, 152.0, 155.0, 156.0, 162.0, 165.0, 172.0, 174.0, 205.0, 212.0, 223.0, 225.0, 226.0, 243.0, 244.0, 245.0, 246.0,
    251.0, 252.0, 255.0, 261.0, 263.0, 265.0, 266.0, 271.0, 274.0, 306.0, 311.0, 315.0, 325.0, 331.0, 332.0, 343.0, 346.0, 351.0, 356.0, 364.0,
    365.0, 371.0, 411.0, 412.0, 413.0, 423.0, 431.0, 432.0, 445.0, 446.0, 452.0, 454.0, 455.0, 462.0, 464.0, 465.0, 466.0, 503.0, 506.0, 516.0,
    523.0, 526.0, 532.0, 546.0, 565.0, 606.0, 612.0, 624.0, 627.0, 631.0, 632.0, 654.0, 662.0, 664.0, 703.0, 712.0, 723.0, 731.0, 732.0, 734.0,
    743.0, 754.0,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Source { Manual, Import, AgentDraft }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ContactKind { Group, Private, AllCall }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Admit { Always, ChannelFree, ColorCode }

/// The operator's own DMR ID (personal data: never logged).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RadioIdEntry {
    pub id: String,
    pub name: String,
    #[serde(rename = "dmrId", serialize_with = "ser_num")]
    pub dmr_id: f64,
}

/// RX group list.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GroupList {
    pub id: String,
    pub name: String,
    #[serde(rename = "contactIds")]
    pub contact_ids: Vec<String>,
}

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
    #[serde(rename = "txSquelch", default, skip_serializing_if = "Option::is_none", deserialize_with = "de_present")]
    pub tx_squelch: Option<Squelch>,
    #[serde(rename = "rxSquelch", default, skip_serializing_if = "Option::is_none", deserialize_with = "de_present")]
    pub rx_squelch: Option<Squelch>,
    #[serde(rename = "scanSkip", default, skip_serializing_if = "Option::is_none", deserialize_with = "de_present")]
    pub scan_skip: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "de_present", serialize_with = "ser_opt_num")]
    pub slot: Option<f64>,
    #[serde(rename = "colorCode", default, skip_serializing_if = "Option::is_none", deserialize_with = "de_present", serialize_with = "ser_opt_num")]
    pub color_code: Option<f64>,
    #[serde(rename = "timeSlot", default, skip_serializing_if = "Option::is_none", deserialize_with = "de_time_slot")]
    pub time_slot: Option<u8>,
    #[serde(rename = "contactId", default, skip_serializing_if = "Option::is_none", deserialize_with = "de_present")]
    pub contact_id: Option<String>,
    #[serde(rename = "groupListId", default, skip_serializing_if = "Option::is_none", deserialize_with = "de_present")]
    pub group_list_id: Option<String>,
    #[serde(rename = "radioId", default, skip_serializing_if = "Option::is_none", deserialize_with = "de_present")]
    pub radio_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "de_present")]
    pub admit: Option<Admit>,
    pub source: Source,
}

/// Schema v1 channel, read-only: migrated to v2 on parse (toneHz -> txSquelch).
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
struct ChannelV1 {
    id: String,
    name: String,
    #[serde(rename = "rxMHz")]
    rx_mhz: f64,
    #[serde(rename = "txMHz", deserialize_with = "de_required_nullable")]
    tx_mhz: Option<f64>,
    mode: Mode,
    #[serde(rename = "toneHz", default, deserialize_with = "de_present")]
    tone_hz: Option<f64>,
    #[serde(rename = "colorCode", default, deserialize_with = "de_present")]
    color_code: Option<f64>,
    #[serde(rename = "timeSlot", default, deserialize_with = "de_time_slot")]
    time_slot: Option<u8>,
    #[serde(rename = "contactId", default, deserialize_with = "de_present")]
    contact_id: Option<String>,
    source: Source,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
struct RadioProfileV1 {
    #[serde(rename = "schemaVersion")]
    _schema_version: u64,
    id: String,
    name: String,
    revision: f64,
    #[serde(rename = "targetRadioModel", deserialize_with = "de_required_nullable")]
    target_radio_model: Option<String>,
    channels: Vec<ChannelV1>,
    contacts: Vec<Contact>,
    zones: Vec<Zone>,
    #[serde(rename = "updatedAt")]
    updated_at: String,
}

fn migrate_v1(v1: RadioProfileV1) -> Result<RadioProfile, ParseError> {
    let mut channels = Vec::with_capacity(v1.channels.len());
    for c in v1.channels {
        if !V1_MODES.contains(&c.mode) { return Err(ParseError::Shape(format!("mode {:?} is not valid in schema v1", c.mode))); }
        channels.push(Channel {
            id: c.id, name: c.name, rx_mhz: c.rx_mhz, tx_mhz: c.tx_mhz, mode: c.mode,
            tx_squelch: c.tone_hz.map(|hz| Squelch::Ctcss { hz }), rx_squelch: None, scan_skip: None, slot: None,
            color_code: c.color_code, time_slot: c.time_slot, contact_id: c.contact_id, group_list_id: None, radio_id: None, admit: None, source: c.source,
        });
    }
    if v1.contacts.iter().any(|c| c.kind == ContactKind::AllCall) { return Err(ParseError::Shape("all-call contacts are not valid before schema v3".into())); }
    if v1.zones.iter().any(|z| z.channel_ids_b.is_some()) { return Err(ParseError::Shape("zone list B is not valid before schema v3".into())); }
    Ok(RadioProfile {
        schema_version: SCHEMA_VERSION, id: v1.id, name: v1.name, revision: v1.revision, target_radio_model: v1.target_radio_model,
        channels, contacts: v1.contacts, zones: v1.zones, radio_ids: vec![], default_radio_id: None, group_lists: vec![], updated_at: v1.updated_at,
    })
}

/// v2 -> v3: reject any v3-only field (strict, like the TS parser), then add the empty DMR collections.
fn migrate_v2(mut value: Value) -> Result<RadioProfile, ParseError> {
    let shape = |m: &str| ParseError::Shape(m.to_string());
    let obj = value.as_object_mut().ok_or_else(|| shape("profile must be a JSON object"))?;
    for k in ["radioIds", "groupLists", "defaultRadioId"] { if obj.contains_key(k) { return Err(shape("unknown field for schema v2")); } }
    let arr = |o: &serde_json::Map<String, Value>, k: &str| o.get(k).and_then(Value::as_array).cloned().unwrap_or_default();
    for c in arr(obj, "channels") { if ["groupListId", "radioId", "admit"].iter().any(|k| c.get(*k).is_some()) { return Err(shape("unknown channel field for schema v2")); } }
    for z in arr(obj, "zones") { if z.get("channelIdsB").is_some() { return Err(shape("unknown zone field for schema v2")); } }
    for c in arr(obj, "contacts") { if c.get("kind") == Some(&Value::String("all-call".into())) { return Err(shape("all-call contacts are not valid before schema v3")); } }
    obj.insert("schemaVersion".into(), Value::from(SCHEMA_VERSION));
    obj.insert("radioIds".into(), Value::Array(vec![]));
    obj.insert("groupLists".into(), Value::Array(vec![]));
    serde_json::from_value::<RadioProfile>(value).map_err(|e| ParseError::Shape(e.to_string()))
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
    #[serde(rename = "channelIdsB", default, skip_serializing_if = "Option::is_none", deserialize_with = "de_present")]
    pub channel_ids_b: Option<Vec<String>>,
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
    #[serde(rename = "radioIds")]
    pub radio_ids: Vec<RadioIdEntry>,
    #[serde(rename = "defaultRadioId", default, skip_serializing_if = "Option::is_none", deserialize_with = "de_present")]
    pub default_radio_id: Option<String>,
    #[serde(rename = "groupLists")]
    pub group_lists: Vec<GroupList>,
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

pub fn parse_profile_value(value: Value) -> Result<RadioProfile, ParseError> { parse_profile_versioned(value).map(|(p, _)| p) }

/// Parses schema v2, or v1 migrated to v2. Returns the source version when migrated.
pub fn parse_profile_versioned(value: Value) -> Result<(RadioProfile, Option<u64>), ParseError> {
    let obj = value.as_object().ok_or_else(|| ParseError::Shape("profile must be a JSON object".into()))?;
    let version = match obj.get("schemaVersion") {
        Some(v) if !v.is_f64() && matches!(v.as_u64(), Some(1) | Some(2) | Some(3)) => v.as_u64().unwrap(),
        other => return Err(ParseError::SchemaVersion(other.map(|v| v.to_string()).unwrap_or_else(|| "null".into()))),
    };
    let (p, migrated) = if version == 1 {
        let v1: RadioProfileV1 = serde_json::from_value(value).map_err(|e| ParseError::Shape(e.to_string()))?;
        (migrate_v1(v1)?, Some(1))
    } else if version == 2 {
        (migrate_v2(value)?, Some(2))
    } else {
        (serde_json::from_value::<RadioProfile>(value).map_err(|e| ParseError::Shape(e.to_string()))?, None)
    };
    let too_long = |s: &str| s.len() > MAX_STRING;
    if p.channels.len() > MAX_CHANNELS || p.contacts.len() > MAX_CONTACTS || p.zones.len() > MAX_ZONES
        || p.radio_ids.len() > MAX_RADIO_IDS || p.group_lists.len() > MAX_GROUP_LISTS
        || p.group_lists.iter().any(|g| g.contact_ids.len() > MAX_ZONE_CHANNELS)
        || p.zones.iter().any(|z| z.channel_ids.len() > MAX_ZONE_CHANNELS || z.channel_ids_b.as_ref().is_some_and(|b| b.len() > MAX_ZONE_CHANNELS)) {
        return Err(ParseError::Shape("too many items".into()));
    }
    let mut strings: Vec<&str> = vec![&p.id, &p.name, &p.updated_at];
    if let Some(m) = &p.target_radio_model { strings.push(m); }
    for c in &p.channels { strings.push(&c.id); strings.push(&c.name); if let Some(k) = &c.contact_id { strings.push(k); } }
    for c in &p.contacts { strings.push(&c.id); strings.push(&c.name); }
    for z in &p.zones { strings.push(&z.id); strings.push(&z.name); strings.extend(z.channel_ids.iter().map(String::as_str)); if let Some(b) = &z.channel_ids_b { strings.extend(b.iter().map(String::as_str)); } }
    for r in &p.radio_ids { strings.push(&r.id); strings.push(&r.name); }
    for g in &p.group_lists { strings.push(&g.id); strings.push(&g.name); strings.extend(g.contact_ids.iter().map(String::as_str)); }
    if let Some(d) = &p.default_radio_id { strings.push(d); }
    for c in &p.channels { for k in [&c.group_list_id, &c.radio_id].into_iter().flatten() { strings.push(k); } }
    if strings.into_iter().any(too_long) { return Err(ParseError::Shape(format!("string exceeds {MAX_STRING} characters"))); }
    Ok((p, migrated))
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

pub fn is_standard_tone(hz: f64) -> bool { CTCSS_TONES.contains(&hz) }
pub fn is_standard_dcs(code: f64) -> bool { DCS_CODES.contains(&code) }

fn validate_squelch(s: &Squelch, out: &mut Vec<Issue>) {
    match s {
        Squelch::Ctcss { hz } if !is_standard_tone(*hz) => out.push(err("squelch.ctcss", "CTCSS tone is not one of the 50 standard tones")),
        Squelch::Dcs { code, .. } if !is_standard_dcs(*code) => out.push(err("squelch.dcs", "DCS code is not one of the 104 standard codes")),
        _ => {}
    }
}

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
    if let Some(s) = &ch.tx_squelch { validate_squelch(s, out); }
    if let Some(s) = &ch.rx_squelch { validate_squelch(s, out); }
    if ch.tx_squelch.is_some() && ch.tx_mhz.is_none() {
        out.push(Issue { code: "squelch.tx-on-rx-only", detail: "Transmit signalling is set but the channel is receive-only".into(), level: Level::Warning });
    }
    if let Some(slot) = ch.slot { if !(is_integer(slot) && (0.0..=99_999.0).contains(&slot)) { out.push(err("channel.slot", "Memory slot must be an integer from 0 to 99999")); } }
    if let Some(cc) = ch.color_code { if !(is_integer(cc) && (0.0..=15.0).contains(&cc)) { out.push(err("dmr.color-code", "DMR color code must be 0–15")); } }
    if let Some(k) = &ch.contact_id { if !valid_id(k) { out.push(err("id.format", "Contact reference has an invalid id format")); } }
    if let Some(k) = &ch.group_list_id { if !valid_id(k) { out.push(err("id.format", "Group list reference has an invalid id format")); } }
    if let Some(k) = &ch.radio_id { if !valid_id(k) { out.push(err("id.format", "Radio ID reference has an invalid id format")); } }
    if ch.mode == Mode::DMR {
        if ch.color_code.is_none() { out.push(err("dmr.color-code", "DMR color code must be 0–15")); }
        if ch.time_slot.is_none() { out.push(err("dmr.time-slot", "DMR time slot must be 1 or 2")); }
    }
}

pub fn validate_profile(p: &RadioProfile) -> Vec<Issue> {
    let mut out = Vec::new();
    if p.schema_version != SCHEMA_VERSION { out.push(err("schema.version", "Unsupported profile version")); }
    if p.default_radio_id.as_ref().is_some_and(|d| !valid_id(d)) { out.push(err("id.format", "Default radio ID reference has an invalid id format")); }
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
        else if c.kind == ContactKind::AllCall && c.dmr_id != DMR_ID_MAX { out.push(err("dmr.all-call", "An all-call contact must use DMR ID 16777215")); }
    }
    for r in &p.radio_ids {
        if !valid_id(&r.id) { out.push(err("id.format", "Radio ID entry has an invalid id format")); }
        if !good_name(&r.name, 64) { out.push(err("radio-id.name", "Radio ID name must be 1–64 characters")); }
        if !(is_integer(r.dmr_id) && r.dmr_id >= 1.0 && r.dmr_id <= DMR_ID_MAX) { out.push(err("dmr.radio-id", "Radio ID must be an integer from 1 to 16777215")); }
    }
    for g in &p.group_lists {
        if !valid_id(&g.id) { out.push(err("id.format", "Group list has an invalid id format")); }
        if !good_name(&g.name, 70) { out.push(err("group-list.name", "Group list name must be 1–70 characters")); }
        let unique: std::collections::HashSet<_> = g.contact_ids.iter().collect();
        if unique.len() != g.contact_ids.len() { out.push(err("group-list.duplicate-contact", "Group list lists a contact more than once")); }
    }
    for z in &p.zones {
        if !valid_id(&z.id) { out.push(err("id.format", "Zone id has an invalid format")); }
        if !good_name(&z.name, 70) { out.push(err("zone.name", "Zone name must be 1–70 characters")); }
        let unique: std::collections::HashSet<_> = z.channel_ids.iter().collect();
        if unique.len() != z.channel_ids.len() { out.push(err("zone.duplicate-channel", "Zone lists a channel more than once")); }
        if let Some(b) = &z.channel_ids_b {
            let ub: std::collections::HashSet<_> = b.iter().collect();
            if ub.len() != b.len() { out.push(err("zone.duplicate-channel", "Zone list B lists a channel more than once")); }
        }
    }
    let channel_ids: std::collections::HashSet<&str> = p.channels.iter().map(|c| c.id.as_str()).collect();
    if channel_ids.len() != p.channels.len() { out.push(err("channels.duplicate-id", "Duplicate channel IDs")); }
    let contact_ids: std::collections::HashSet<&str> = p.contacts.iter().map(|c| c.id.as_str()).collect();
    if contact_ids.len() != p.contacts.len() { out.push(err("contacts.duplicate-id", "Duplicate contact IDs")); }
    let zone_ids: std::collections::HashSet<&str> = p.zones.iter().map(|z| z.id.as_str()).collect();
    if zone_ids.len() != p.zones.len() { out.push(err("zones.duplicate-id", "Duplicate zone IDs")); }
    for z in &p.zones { for id in z.channel_ids.iter().chain(z.channel_ids_b.iter().flatten()) { if !channel_ids.contains(id.as_str()) { out.push(err("zone.bad-reference", format!("Zone {} refers to a missing channel", z.name))); } } }
    let radio_id_ids: std::collections::HashSet<&str> = p.radio_ids.iter().map(|r| r.id.as_str()).collect();
    if radio_id_ids.len() != p.radio_ids.len() { out.push(err("radio-ids.duplicate-id", "Duplicate radio ID entries")); }
    let group_list_ids: std::collections::HashSet<&str> = p.group_lists.iter().map(|g| g.id.as_str()).collect();
    if group_list_ids.len() != p.group_lists.len() { out.push(err("group-lists.duplicate-id", "Duplicate group list IDs")); }
    for g in &p.group_lists { for k in &g.contact_ids { if !contact_ids.contains(k.as_str()) { out.push(err("group-list.bad-reference", format!("Group list {} refers to a missing contact", g.name))); } } }
    if p.default_radio_id.as_ref().is_some_and(|d| !radio_id_ids.contains(d.as_str())) { out.push(err("dmr.default-radio-id", "The default radio ID refers to a missing radio ID entry")); }
    for ch in &p.channels {
        if ch.group_list_id.as_ref().is_some_and(|g| !group_list_ids.contains(g.as_str())) { out.push(err("dmr.group-list", format!("{} refers to a missing group list", ch.name))); }
        if ch.radio_id.as_ref().is_some_and(|r| !radio_id_ids.contains(r.as_str())) { out.push(err("dmr.radio-id-ref", format!("{} refers to a missing radio ID", ch.name))); }
    }
    for ch in &p.channels { if let Some(k) = &ch.contact_id { if !contact_ids.contains(k.as_str()) { out.push(err("dmr.contact", format!("{} refers to missing DMR contact", ch.name))); } } }
    let slots: Vec<u64> = p.channels.iter().filter_map(|c| c.slot).map(|s| if s == 0.0 { 0 } else { s.to_bits() }).collect();
    if slots.iter().collect::<std::collections::HashSet<_>>().len() != slots.len() { out.push(err("channels.duplicate-slot", "Two channels use the same device memory slot")); }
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
        assert!(cases.len() >= 80);
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let expect = &case["expect"];
            let parsed = match case.get("raw") {
                Some(raw) => parse_profile_json(raw.as_str().unwrap()).map(|p| (p, None)),
                None => parse_profile_versioned(case["profile"].clone()),
            };
            assert_eq!(parsed.is_ok(), expect["parse"].as_bool().unwrap(), "{name}: parse outcome {parsed:?}");
            if let Err(e) = &parsed {
                if expect["parseCode"] == "schema.version" { assert_eq!(e.code(), "schema.version", "{name}"); }
                continue;
            }
            let (profile, migrated) = parsed.unwrap();
            assert_eq!(migrated, expect.get("migratedFrom").and_then(Value::as_u64), "{name}: migratedFrom");
            assert_eq!(profile.schema_version, 3);
            let issues = validate_profile(&profile);
            let want = |k: &str| expect.get(k).and_then(Value::as_array).map(|a| a.iter().map(|v| v.as_str().unwrap().to_string()).collect()).unwrap_or_default();
            assert_eq!(codes(&issues, Level::Error), want("errors"), "{name}: errors");
            assert_eq!(codes(&issues, Level::Warning), want("warnings"), "{name}: warnings");
        }
    }

    #[test]
    fn serializes_like_javascript_and_round_trips() {
        let text = r#"{"schemaVersion":3,"radioIds":[],"groupLists":[],"id":"p","name":"P","revision":3,"targetRadioModel":null,"channels":[{"id":"c","name":"C","rxMHz":441,"txMHz":null,"mode":"DMR","colorCode":1,"timeSlot":2,"source":"agent-draft"}],"contacts":[{"id":"k","name":"K","dmrId":9,"kind":"group"}],"zones":[],"updatedAt":"2026-11-19T00:00:00Z"}"#;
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
