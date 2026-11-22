//! Adapter contracts v1–v4: wire types, typed results, normalized errors.
//! Spec: schemas/adapter-protocol-v{1,2,3,4}.schema.json and schemas/adapter-error-codes-v1.json.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Highest contract version this build speaks. Workers may speak 1, 2, 3 or 4.
pub const CONTRACT_VERSION: u32 = 4;
pub const SUPPORTED_CONTRACTS: [u32; 4] = [1, 2, 3, 4];
/// Wire envelope version (`v` in every message). Independent of the method-set contract.
pub const ENVELOPE_VERSION: u32 = 1;

/// The complete set of methods a worker can be asked to run. Contracts v1–v3 have no
/// write. Contract v4 adds exactly one, `WriteImage` (a clone-mode upload), which the core
/// sends only from the approval-controlled execute path, for models on the policy
/// allowlist, after a fresh read matches the plan's original backup
/// (docs/design/APPROVAL-CONTROLLER.md). There is no firmware, transmit or shell method.
/// `Encode` and `EncodeProfile` build an in-memory candidate image only.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Method { Hello, Probe, Capabilities, Discover, ReadImage, Decode, Cancel, ListModels, IdentifyImage, Encode, ExportImage, EncodeProfile, WriteImage }

impl Method {
    pub const ALL: [Method; 13] = [
        Method::Hello, Method::Probe, Method::Capabilities, Method::Discover, Method::ReadImage, Method::Decode, Method::Cancel,
        Method::ListModels, Method::IdentifyImage, Method::Encode, Method::ExportImage, Method::EncodeProfile, Method::WriteImage,
    ];
    pub fn as_str(self) -> &'static str {
        match self {
            Method::Hello => "hello", Method::Probe => "probe", Method::Capabilities => "capabilities", Method::Discover => "discover",
            Method::ReadImage => "read_image", Method::Decode => "decode", Method::Cancel => "cancel", Method::ListModels => "list_models",
            Method::IdentifyImage => "identify_image", Method::Encode => "encode", Method::ExportImage => "export_image",
            Method::EncodeProfile => "encode_profile", Method::WriteImage => "write_image",
        }
    }
    /// Contract version that introduced the method.
    pub fn since(self) -> u32 {
        match self { Method::WriteImage => 4, Method::EncodeProfile => 3, Method::ListModels | Method::IdentifyImage | Method::Encode | Method::ExportImage => 2, _ => 1 }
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
            | ErrorCode::PartialRead | ErrorCode::InvalidImage | ErrorCode::Unsupported | ErrorCode::Cancelled | ErrorCode::Internal
            | ErrorCode::WrongModel)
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

/// Per-model device features (contract v2), straight from the upstream driver.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Features {
    pub memory_bounds: [i64; 2],
    pub valid_modes: Vec<String>,
    pub valid_tmodes: Vec<String>,
    pub valid_duplexes: Vec<String>,
    pub valid_cross_modes: Vec<String>,
    pub valid_name_length: u32,
    pub valid_characters: String,
    pub valid_bands: Vec<[u64; 2]>,
    pub valid_skips: Vec<String>,
    pub has_settings: bool,
    pub rx_only_representable: bool,
}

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
    #[serde(default)] pub features: Option<Features>,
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
    pub features: Option<Features>,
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
    /// Contract v4: other models whose detector claims the downloaded image (only present
    /// when the user deliberately read despite the mismatch).
    #[serde(default, skip_serializing_if = "Option::is_none")] pub model_conflict: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct WireReadImage { pub identity: Identity, pub image_b64: String, pub size: u64, pub sha256: String }

/// A verified image: bytes hashed by the supervisor, identity and size checked.
#[derive(Debug, Clone, PartialEq)]
pub struct ImageRead { pub identity: Identity, pub image: Vec<u8>, pub sha256: String }

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WireDecode {
    pub profile: Value,
    pub opaque: Value,
    #[serde(default)] pub memories: Vec<Value>,
    #[serde(default)] pub unmapped: Vec<Unmapped>,
    #[serde(default, rename = "modelConflict")] pub model_conflict: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Unmapped { pub number: i64, pub reason: String }

/// Contract v4 `write_image` result.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct WireWrite { pub written: u64, #[serde(default)] pub progress_events: u64 }

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Decoded {
    pub profile: crate::profile::RadioProfile,
    pub opaque: Value,
    /// Lossless per-memory view, validated by the supervisor: objects with a unique integer
    /// `number` (contracts v1/v2) or entity views with a unique string `key` (contract v3).
    pub memories: Vec<Value>,
    pub unmapped: Vec<Unmapped>,
    /// Contract v4: models whose detector claims this image when the chosen model does not.
    pub model_conflict: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ModelInfo { pub id: String, pub vendor: String, pub model: String, pub variant: String, pub clone_mode: bool }

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WireListModels { pub models: Vec<ModelInfo> }

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ImageIdentity {
    pub model: Option<String>,
    pub vendor: Option<String>,
    pub model_name: Option<String>,
    pub variant: Option<String>,
    pub has_metadata: bool,
    pub metadata: Value,
    pub raw_size: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EncodeMessage { pub number: i64, pub level: String, pub text: String }

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct WireEncode { pub image_b64: String, pub size: u64, pub sha256: String, pub memories: Vec<Value>, pub messages: Vec<EncodeMessage> }

/// In-memory candidate image (never written anywhere by the worker).
#[derive(Debug, Clone, PartialEq)]
pub struct Encoded { pub image: Vec<u8>, pub sha256: String, pub memories: Vec<Value>, pub messages: Vec<EncodeMessage> }

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct WireExport { pub image_b64: String, pub file_name: String }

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
        let schemas = [
            (1, include_str!("../../../schemas/adapter-protocol-v1.schema.json")),
            (2, include_str!("../../../schemas/adapter-protocol-v2.schema.json")),
            (3, include_str!("../../../schemas/adapter-protocol-v3.schema.json")),
            (4, include_str!("../../../schemas/adapter-protocol-v4.schema.json")),
        ];
        for (version, text) in schemas {
            let schema: Value = serde_json::from_str(text).unwrap();
            let methods: Vec<&str> = schema["$defs"]["method"]["enum"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
            assert_eq!(methods, Method::ALL.iter().filter(|m| m.since() <= version).map(|m| m.as_str()).collect::<Vec<_>>(), "contract v{version}");
        }
        assert_eq!(SUPPORTED_CONTRACTS.last(), Some(&CONTRACT_VERSION));
        for forbidden in ["write", "upload", "flash", "flash_firmware", "transmit", "tx", "exec", "shell", "write_codeplug", "write_firmware"] {
            assert!(serde_json::from_value::<Method>(Value::String(forbidden.into())).is_err(), "{forbidden} must not deserialize");
        }
        // Exactly one write method, and only from contract v4.
        let writes: Vec<Method> = Method::ALL.iter().copied().filter(|m| m.as_str().contains("write")).collect();
        assert_eq!(writes, [Method::WriteImage]);
        assert_eq!(Method::WriteImage.since(), 4);
    }
}
