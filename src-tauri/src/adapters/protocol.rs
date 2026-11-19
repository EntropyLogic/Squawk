//! Adapter contract v1: wire types, typed results, normalized errors.
//! Spec: schemas/adapter-protocol-v1.schema.json and schemas/adapter-error-codes-v1.json.

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const CONTRACT_VERSION: u32 = 1;

/// The complete set of methods a worker can be asked to run. There is
/// deliberately no write/upload/firmware/transmit variant in contract v1, so no
/// code path can serialize such a request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Method { Hello, Probe, Capabilities, Discover, ReadImage, Decode, Cancel }

impl Method {
    pub const ALL: [Method; 7] = [Method::Hello, Method::Probe, Method::Capabilities, Method::Discover, Method::ReadImage, Method::Decode, Method::Cancel];
    pub fn as_str(self) -> &'static str {
        match self {
            Method::Hello => "hello", Method::Probe => "probe", Method::Capabilities => "capabilities", Method::Discover => "discover",
            Method::ReadImage => "read_image", Method::Decode => "decode", Method::Cancel => "cancel",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    NotInstalled, PermissionDenied, DeviceNotFound, Busy, Disconnected, PartialRead, InvalidImage, Unsupported, Cancelled, Internal,
    Timeout, WorkerExited, ProtocolError, MessageTooLarge, UnsupportedContract, WrongModel, ChecksumMismatch, InvalidProfile, PolicyViolation, WriteDisabled,
}

impl ErrorCode {
    pub const ALL: [ErrorCode; 20] = [
        ErrorCode::NotInstalled, ErrorCode::PermissionDenied, ErrorCode::DeviceNotFound, ErrorCode::Busy, ErrorCode::Disconnected,
        ErrorCode::PartialRead, ErrorCode::InvalidImage, ErrorCode::Unsupported, ErrorCode::Cancelled, ErrorCode::Internal,
        ErrorCode::Timeout, ErrorCode::WorkerExited, ErrorCode::ProtocolError, ErrorCode::MessageTooLarge, ErrorCode::UnsupportedContract,
        ErrorCode::WrongModel, ErrorCode::ChecksumMismatch, ErrorCode::InvalidProfile, ErrorCode::PolicyViolation, ErrorCode::WriteDisabled,
    ];
    /// Codes a worker is allowed to put on the wire. Anything else is a protocol violation.
    pub fn worker_may_send(self) -> bool {
        matches!(self, ErrorCode::NotInstalled | ErrorCode::PermissionDenied | ErrorCode::DeviceNotFound | ErrorCode::Busy | ErrorCode::Disconnected
            | ErrorCode::PartialRead | ErrorCode::InvalidImage | ErrorCode::Unsupported | ErrorCode::Cancelled | ErrorCode::Internal)
    }
    pub fn as_str(self) -> String { serde_json::to_value(self).ok().and_then(|v| v.as_str().map(String::from)).unwrap_or_default() }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdapterError {
    pub code: ErrorCode,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<Value>,
}

impl AdapterError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        let mut message: String = message.into();
        if message.len() > 2000 { message.truncate(message.char_indices().take_while(|(i, _)| *i < 2000).last().map(|(i, c)| i + c.len_utf8()).unwrap_or(0)); }
        AdapterError { code, message, details: None }
    }
    pub fn with_details(mut self, details: Value) -> Self { self.details = Some(details); self }
}
impl std::fmt::Display for AdapterError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "{}: {}", self.code.as_str(), self.message) }
}
impl std::error::Error for AdapterError {}

// ---- wire envelope -------------------------------------------------------------------
#[derive(Debug, Serialize)]
pub struct WireRequest<'a> { pub v: u32, pub id: &'a str, pub method: Method, pub params: &'a Value }

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WireMessage {
    pub v: u32,
    pub id: String,
    #[serde(default)] pub ok: Option<bool>,
    #[serde(default)] pub result: Option<Value>,
    #[serde(default)] pub error: Option<WireError>,
    #[serde(default)] pub event: Option<String>,
    #[serde(default)] pub data: Option<Value>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WireError { pub code: String, pub message: String }

// ---- typed results --------------------------------------------------------------------
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AdapterInfo { pub id: String, pub name: String, pub version: String }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpstreamInfo { pub name: String, pub version: Option<String>, pub license: String }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct HelloResult {
    pub contract_version: u32,
    pub adapter: AdapterInfo,
    pub upstream: UpstreamInfo,
    pub methods: Vec<String>,
    #[serde(default)] pub simulated: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProbeResult {
    pub installed: bool,
    #[serde(default)] pub version: Option<String>,
    #[serde(default)] pub details: Option<Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SupportLevel { Unsupported, Unverified, UpstreamReference, Experimental, SquawkVerified }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct WireCapabilities {
    pub model: String,
    #[serde(default)] pub image_size: Option<u64>,
    pub read: SupportLevel,
    pub decode: SupportLevel,
    pub encode: SupportLevel,
    pub write: String,
    pub firmware: String,
    pub transmit: String,
    pub sdr_receive: SupportLevel,
    #[serde(default)] pub notes: Option<String>,
}

/// Capabilities after policy: write/firmware/transmit are not representable as enabled.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub model: String,
    pub image_size: Option<u64>,
    pub read: SupportLevel,
    pub decode: SupportLevel,
    pub encode: SupportLevel,
    pub sdr_receive: SupportLevel,
    pub write: &'static str,
    pub firmware: &'static str,
    pub transmit: &'static str,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DiscoverResult { pub candidates: Vec<Candidate> }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Candidate {
    pub port: String,
    pub description: String,
    pub vid: Option<u16>,
    pub pid: Option<u16>,
    pub permission: Permission,
    #[serde(default)] pub simulated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Permission { Ok, Denied, Unknown }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Identity {
    pub vendor: String,
    pub model: String,
    pub firmware_version: Option<String>,
    #[serde(default)] pub hardware_revision: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct WireReadImage { pub identity: Identity, pub image_b64: String, pub size: u64, pub sha256: String }

/// A verified image: bytes hashed by the supervisor, identity and size checked.
#[derive(Debug, Clone, PartialEq)]
pub struct ImageRead { pub identity: Identity, pub image: Vec<u8>, pub sha256: String }

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WireDecode { pub profile: Value, pub opaque: Value }

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Decoded { pub profile: crate::profile::RadioProfile, pub opaque: Value }

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AdapterEvent {
    Progress { done: u64, total: u64, stage: String },
    Log { level: String, message: String },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn error_codes_match_shared_catalogue_exactly() {
        let doc: Value = serde_json::from_str(include_str!("../../../schemas/adapter-error-codes-v1.json")).unwrap();
        let codes = doc["codes"].as_object().unwrap();
        assert_eq!(codes.len(), ErrorCode::ALL.len());
        for code in ErrorCode::ALL {
            let entry = &codes[&code.as_str()];
            assert!(entry.is_object(), "{} missing from catalogue", code.as_str());
            assert_eq!(entry["origin"] == "worker", code.worker_may_send(), "{} origin", code.as_str());
        }
    }

    #[test]
    fn method_enum_matches_protocol_schema_and_has_no_write() {
        let schema: Value = serde_json::from_str(include_str!("../../../schemas/adapter-protocol-v1.schema.json")).unwrap();
        let methods: Vec<&str> = schema["$defs"]["method"]["enum"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
        assert_eq!(methods, Method::ALL.map(Method::as_str).to_vec());
        for forbidden in ["write", "upload", "flash", "flash_firmware", "transmit", "tx", "exec", "shell"] {
            assert!(serde_json::from_value::<Method>(Value::String(forbidden.into())).is_err(), "{forbidden} must not deserialize");
        }
    }
}
