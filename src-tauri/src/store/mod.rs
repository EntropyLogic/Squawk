//! Local SQLite store: profiles (normalized head + immutable revisions), devices,
//! immutable device-image backups, and a hash-chained audit journal.
//!
//! This module never talks to hardware. Device images enter only through
//! `insert_backup`, which hashes the bytes itself and refuses mismatches.

pub mod migrations;
pub mod repeaters;
pub mod sdr_presets;
pub mod mesh;

use crate::profile::{self, canonical_profile, has_errors, hz_to_mhz, mhz_to_hz, Admit, Channel, Contact, ContactKind, GroupList, Issue, Mode, Polarity, RadioIdEntry, RadioProfile, Source, Squelch, Zone};
use crate::util::{now_rfc3339, sha256_hex};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub const MAX_BACKUP_BYTES: usize = 64 * 1024 * 1024;
const GENESIS: &str = "0000000000000000000000000000000000000000000000000000000000000000";

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error(transparent)]
    Migration(#[from] migrations::MigrationError),
    #[error("database error: {0}")]
    Sql(#[from] rusqlite::Error),
    #[error("profile failed validation ({} issue(s))", .0.len())]
    Invalid(Vec<Issue>),
    #[error("profile revision conflict: expected head {expected:?}, found {found:?}")]
    Conflict { expected: Option<i64>, found: Option<i64> },
    #[error("profile revision {incoming} must be greater than stored head {head}")]
    StaleRevision { incoming: i64, head: i64 },
    #[error("not found: {0}")]
    NotFound(String),
    #[error("stored data failed integrity check: {0}")]
    Integrity(String),
    #[error("backup image is empty or larger than {MAX_BACKUP_BYTES} bytes")]
    BackupSize,
    #[error("could not write the read-only backup mirror file: {0}")]
    Mirror(String),
    #[error("backup checksum mismatch: bytes hash to {actual}, caller expected {expected}")]
    ChecksumMismatch { expected: String, actual: String },
}

impl StoreError {
    pub fn code(&self) -> &'static str {
        match self {
            StoreError::Migration(_) => "STORE_MIGRATION",
            StoreError::Sql(_) => "STORE_SQL",
            StoreError::Invalid(_) => "INVALID_PROFILE",
            StoreError::Conflict { .. } | StoreError::StaleRevision { .. } => "REVISION_CONFLICT",
            StoreError::NotFound(_) => "NOT_FOUND",
            StoreError::Integrity(_) => "INTEGRITY",
            StoreError::BackupSize => "BACKUP_SIZE",
            StoreError::ChecksumMismatch { .. } => "CHECKSUM_MISMATCH",
            StoreError::Mirror(_) => "BACKUP_MIRROR",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RevisionActor { User, AssistantApproved, Import, System }
impl RevisionActor {
    fn as_str(self) -> &'static str {
        match self { RevisionActor::User => "user", RevisionActor::AssistantApproved => "assistant-approved", RevisionActor::Import => "import", RevisionActor::System => "system" }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AuditActor { User, Assistant, System, Adapter }
impl AuditActor {
    fn as_str(self) -> &'static str {
        match self { AuditActor::User => "user", AuditActor::Assistant => "assistant", AuditActor::System => "system", AuditActor::Adapter => "adapter" }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Outcome { Ok, Rejected, Error }
impl Outcome {
    fn as_str(self) -> &'static str { match self { Outcome::Ok => "ok", Outcome::Rejected => "rejected", Outcome::Error => "error" } }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SaveOutcome { pub profile_id: String, pub head_revision: i64, pub created: bool }

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RevisionMeta { pub profile_id: String, pub revision: i64, pub sha256: String, pub actor: String, pub created_at: String }

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProfileSummary {
    pub id: String, pub name: String, pub head_revision: i64, pub updated_at: String,
    /// The radio model the profile is for (read from a radio, or chosen for a list).
    pub target_radio_model: Option<String>,
    pub channel_count: i64,
}

#[derive(Debug, Clone)]
pub struct NewBackup<'a> {
    pub device_id: Option<&'a str>,
    pub source: &'a str, // 'device-read' | 'file-import' | 'simulator'
    pub adapter_id: &'a str,
    pub adapter_version: &'a str,
    pub upstream_version: Option<&'a str>,
    pub vendor: &'a str,
    pub model: &'a str,
    pub firmware_version: Option<&'a str>,
    pub image: &'a [u8],
    /// Hash reported by the producer; storage is refused if the bytes disagree.
    pub expected_sha256: Option<&'a str>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackupMeta {
    pub id: String, pub device_id: Option<String>, pub source: String, pub adapter_id: String, pub adapter_version: String,
    pub upstream_version: Option<String>, pub vendor: String, pub model: String, pub firmware_version: Option<String>,
    pub size_bytes: i64, pub sha256: String, pub created_at: String,
}

#[derive(Debug, Clone)]
pub struct DeviceInput<'a> {
    pub id: &'a str, pub vendor: &'a str, pub model: &'a str, pub hardware_revision: Option<&'a str>, pub firmware_version: Option<&'a str>,
    pub interface_kind: &'a str, pub usb_vid: Option<u16>, pub usb_pid: Option<u16>,
    /// Raw serial is hashed with the per-install salt and then dropped.
    pub raw_serial: Option<&'a str>,
    pub adapter_id: &'a str, pub support_level: &'a str,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DeviceRecord {
    pub id: String, pub vendor: String, pub model: String, pub hardware_revision: Option<String>, pub firmware_version: Option<String>,
    pub interface_kind: String, pub usb_vid: Option<i64>, pub usb_pid: Option<i64>, pub serial_fingerprint: Option<String>,
    pub adapter_id: String, pub support_level: String, pub first_seen_at: String, pub last_seen_at: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AuditEntry { pub seq: i64, pub at: String, pub actor: String, pub action: String, pub target: Option<String>, pub outcome: String, pub detail: Value, pub entry_hash: String }

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AuditVerification { pub entries: i64, pub intact: bool, pub first_bad_seq: Option<i64> }

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StoreStatus { pub backend: &'static str, pub schema_version: u32, pub profiles: i64, pub revisions: i64, pub backups: i64, pub audit: AuditVerification }

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DeviceBinding { pub profile_id: String, pub backup_id: String, pub model: String, pub adapter_id: String, pub created_at: String }

pub struct NewWritePlan<'a> {
    pub profile_id: &'a str,
    pub profile_revision: i64,
    pub backup_id: &'a str,
    pub model: &'a str,
    pub adapter_id: &'a str,
    pub adapter_version: &'a str,
    pub upstream_version: Option<&'a str>,
    pub candidate_image: &'a [u8],
    pub diff: &'a Value,
    pub blocking: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WritePlanMeta {
    pub id: String, pub created_at: String, pub profile_id: String, pub profile_revision: i64, pub backup_id: String, pub base_sha256: String,
    pub model: String, pub adapter_id: String, pub adapter_version: String, pub upstream_version: Option<String>,
    pub candidate_sha256: String, pub diff_sha256: String, pub blocking: bool,
}

pub struct Store { conn: Connection, schema_version: u32, mirror_dir: Option<PathBuf> }

fn audit_hash(prev: &str, at: &str, actor: &str, action: &str, target: Option<&str>, outcome: &str, detail: &str) -> String {
    let material = json!([prev, at, actor, action, target, outcome, detail]);
    sha256_hex(profile::canonical_json(&material).as_bytes())
}

impl Store {
    /// Opens (and migrates) the database. Original device images are additionally
    /// mirrored as read-only, content-addressed files in `<db dir>/backups/`.
    pub fn open(path: &Path) -> Result<Self, StoreError> {
        let mut store = Self::init(Connection::open(path)?)?;
        store.mirror_dir = path.parent().map(|d| d.join("backups"));
        Ok(store)
    }
    pub fn open_in_memory() -> Result<Self, StoreError> { Self::init(Connection::open_in_memory()?) }

    pub fn mirror_dir(&self) -> Option<&Path> { self.mirror_dir.as_deref() }

    fn init(mut conn: Connection) -> Result<Self, StoreError> {
        conn.pragma_update(None, "foreign_keys", true)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "FULL")?;
        conn.pragma_update(None, "trusted_schema", false)?;
        let schema_version = migrations::migrate(&mut conn, migrations::MIGRATIONS)?;
        Ok(Store { conn, schema_version, mirror_dir: None })
    }

    pub fn schema_version(&self) -> u32 { self.schema_version }

    #[cfg(test)]
    pub(crate) fn raw(&self) -> &Connection { &self.conn }

    // ---- profiles ------------------------------------------------------------------
    /// Persists the head of a profile. `expected_head` is the revision the caller
    /// last loaded (None when creating); mismatches fail with `Conflict` so
    /// concurrent edits or a stale approval can never silently overwrite data.
    pub fn save_profile(&mut self, p: &RadioProfile, expected_head: Option<i64>, actor: RevisionActor) -> Result<SaveOutcome, StoreError> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let out = Self::save_profile_in(&tx, p, expected_head, actor)?;
        tx.commit()?;
        Ok(out)
    }

    fn save_profile_in(tx: &Connection, p: &RadioProfile, expected_head: Option<i64>, actor: RevisionActor) -> Result<SaveOutcome, StoreError> {
        let issues = profile::validate_profile(p);
        if has_errors(&issues) { return Err(StoreError::Invalid(issues)); }
        let incoming = p.revision as i64;
        let head: Option<i64> = tx.query_row("SELECT head_revision FROM profiles WHERE id = ?1", [&p.id], |r| r.get(0)).optional()?;
        if head != expected_head { return Err(StoreError::Conflict { expected: expected_head, found: head }); }
        if let Some(h) = head { if incoming <= h { return Err(StoreError::StaleRevision { incoming, head: h }); } }
        let now = now_rfc3339();
        tx.execute(
            "INSERT INTO profiles (id, name, head_revision, target_radio_model, updated_at, created_at, default_radio_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, head_revision = excluded.head_revision,
               target_radio_model = excluded.target_radio_model, updated_at = excluded.updated_at, default_radio_id = excluded.default_radio_id",
            params![p.id, p.name, incoming, p.target_radio_model, p.updated_at, now, p.default_radio_id],
        )?;
        for table in ["zone_channels", "zones", "group_list_contacts", "group_lists", "channels", "contacts", "radio_ids"] {
            tx.execute(&format!("DELETE FROM {table} WHERE profile_id = ?1"), [&p.id])?;
        }
        for (i, c) in p.contacts.iter().enumerate() {
            tx.execute("INSERT INTO contacts (profile_id, id, position, name, dmr_id, kind) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![p.id, c.id, i as i64, c.name, c.dmr_id as i64, match c.kind { ContactKind::Group => "group", ContactKind::Private => "private", ContactKind::AllCall => "all-call" }])?;
        }
        for (i, r) in p.radio_ids.iter().enumerate() {
            tx.execute("INSERT INTO radio_ids (profile_id, id, position, name, dmr_id) VALUES (?1, ?2, ?3, ?4, ?5)", params![p.id, r.id, i as i64, r.name, r.dmr_id as i64])?;
        }
        for (i, g) in p.group_lists.iter().enumerate() {
            tx.execute("INSERT INTO group_lists (profile_id, id, position, name) VALUES (?1, ?2, ?3, ?4)", params![p.id, g.id, i as i64, g.name])?;
            for (j, k) in g.contact_ids.iter().enumerate() {
                tx.execute("INSERT INTO group_list_contacts (profile_id, group_list_id, position, contact_id) VALUES (?1, ?2, ?3, ?4)", params![p.id, g.id, j as i64, k])?;
            }
        }
        for (i, c) in p.channels.iter().enumerate() {
            let (tt, th, tc, tp) = squelch_cols(&c.tx_squelch);
            let (rt, rh, rc, rp) = squelch_cols(&c.rx_squelch);
            tx.execute(
                "INSERT INTO channels (profile_id, id, position, name, rx_hz, tx_hz, mode,
                   tx_sq_type, tx_sq_hz, tx_sq_code, tx_sq_pol, rx_sq_type, rx_sq_hz, rx_sq_code, rx_sq_pol,
                   scan_skip, slot, color_code, time_slot, contact_id, source, group_list_id, radio_id, admit)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24)",
                params![p.id, c.id, i as i64, c.name, mhz_to_hz(c.rx_mhz), c.tx_mhz.map(mhz_to_hz), mode_str(c.mode),
                    tt, th, tc, tp, rt, rh, rc, rp, c.scan_skip, c.slot.map(|v| v as i64),
                    c.color_code.map(|v| v as i64), c.time_slot, c.contact_id, source_str(c.source),
                    c.group_list_id, c.radio_id, c.admit.map(admit_str)],
            )?;
        }
        for (i, z) in p.zones.iter().enumerate() {
            tx.execute("INSERT INTO zones (profile_id, id, position, name, has_b) VALUES (?1, ?2, ?3, ?4, ?5)", params![p.id, z.id, i as i64, z.name, z.channel_ids_b.is_some()])?;
            for (side, list) in [("A", Some(&z.channel_ids)), ("B", z.channel_ids_b.as_ref())] {
                for (j, ch) in list.into_iter().flatten().enumerate() {
                    tx.execute("INSERT INTO zone_channels (profile_id, zone_id, side, position, channel_id) VALUES (?1, ?2, ?3, ?4, ?5)", params![p.id, z.id, side, j as i64, ch])?;
                }
            }
        }
        if head.is_none() || actor != RevisionActor::User {
            let action = if head.is_none() { "profile.create" } else { "profile.save" };
            Self::append_audit_tx(tx, AuditActor::from(actor), action, Some(&p.id), Outcome::Ok, json!({ "revision": incoming, "channels": p.channels.len(), "contacts": p.contacts.len(), "zones": p.zones.len() }))?;
        }
        Ok(SaveOutcome { profile_id: p.id.clone(), head_revision: incoming, created: head.is_none() })
    }

    pub fn load_profile(&self, id: &str) -> Result<Option<RadioProfile>, StoreError> {
        let head = self.conn.query_row(
            "SELECT name, head_revision, target_radio_model, updated_at, default_radio_id FROM profiles WHERE id = ?1", [id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, String>(3)?, r.get::<_, Option<String>>(4)?)),
        ).optional()?;
        let Some((name, revision, target_radio_model, updated_at, default_radio_id)) = head else { return Ok(None) };
        let mut stmt = self.conn.prepare(
            "SELECT id, name, rx_hz, tx_hz, mode, tx_sq_type, tx_sq_hz, tx_sq_code, tx_sq_pol, rx_sq_type, rx_sq_hz, rx_sq_code, rx_sq_pol,
                    scan_skip, slot, color_code, time_slot, contact_id, source, group_list_id, radio_id, admit
             FROM channels WHERE profile_id = ?1 ORDER BY position")?;
        let channels = stmt.query_map([id], |r| {
            Ok(Channel {
                id: r.get(0)?, name: r.get(1)?, rx_mhz: hz_to_mhz(r.get(2)?), tx_mhz: r.get::<_, Option<i64>>(3)?.map(hz_to_mhz),
                mode: parse_mode(&r.get::<_, String>(4)?)?,
                tx_squelch: squelch_from(r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?)?,
                rx_squelch: squelch_from(r.get(9)?, r.get(10)?, r.get(11)?, r.get(12)?)?,
                scan_skip: r.get(13)?, slot: r.get::<_, Option<i64>>(14)?.map(|v| v as f64),
                color_code: r.get::<_, Option<i64>>(15)?.map(|v| v as f64),
                time_slot: r.get::<_, Option<u8>>(16)?, contact_id: r.get(17)?, source: parse_source(&r.get::<_, String>(18)?)?,
                group_list_id: r.get(19)?, radio_id: r.get(20)?,
                admit: r.get::<_, Option<String>>(21)?.map(|a| parse_admit(&a)).transpose()?,
            })
        })?.collect::<Result<Vec<_>, _>>()?;
        let mut stmt = self.conn.prepare("SELECT id, name, dmr_id, kind FROM contacts WHERE profile_id = ?1 ORDER BY position")?;
        let contacts = stmt.query_map([id], |r| Ok(Contact {
            id: r.get(0)?, name: r.get(1)?, dmr_id: r.get::<_, i64>(2)? as f64,
            kind: match r.get::<_, String>(3)?.as_str() { "group" => ContactKind::Group, "private" => ContactKind::Private, "all-call" => ContactKind::AllCall, _ => return Err(bad_column(3, "contact kind")) },
        }))?.collect::<Result<Vec<_>, _>>()?;
        let mut stmt = self.conn.prepare("SELECT id, name, dmr_id FROM radio_ids WHERE profile_id = ?1 ORDER BY position")?;
        let radio_ids = stmt.query_map([id], |r| Ok(RadioIdEntry { id: r.get(0)?, name: r.get(1)?, dmr_id: r.get::<_, i64>(2)? as f64 }))?.collect::<Result<Vec<_>, _>>()?;
        let mut stmt = self.conn.prepare("SELECT id, name FROM group_lists WHERE profile_id = ?1 ORDER BY position")?;
        let gl_rows = stmt.query_map([id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.collect::<Result<Vec<_>, _>>()?;
        let mut stmt = self.conn.prepare("SELECT contact_id FROM group_list_contacts WHERE profile_id = ?1 AND group_list_id = ?2 ORDER BY position")?;
        let mut group_lists = Vec::with_capacity(gl_rows.len());
        for (gid, gname) in gl_rows {
            let contact_ids = stmt.query_map(params![id, gid], |r| r.get(0))?.collect::<Result<Vec<String>, _>>()?;
            group_lists.push(GroupList { id: gid, name: gname, contact_ids });
        }
        let mut stmt = self.conn.prepare("SELECT id, name, has_b FROM zones WHERE profile_id = ?1 ORDER BY position")?;
        let zone_rows = stmt.query_map([id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, bool>(2)?)))?.collect::<Result<Vec<_>, _>>()?;
        let mut zones = Vec::with_capacity(zone_rows.len());
        let mut stmt = self.conn.prepare("SELECT channel_id FROM zone_channels WHERE profile_id = ?1 AND zone_id = ?2 AND side = ?3 ORDER BY position")?;
        for (zid, zname, has_b) in zone_rows {
            let channel_ids = stmt.query_map(params![id, zid, "A"], |r| r.get(0))?.collect::<Result<Vec<String>, _>>()?;
            let channel_ids_b = if has_b { Some(stmt.query_map(params![id, zid, "B"], |r| r.get(0))?.collect::<Result<Vec<String>, _>>()?) } else { None };
            zones.push(Zone { id: zid, name: zname, channel_ids, channel_ids_b });
        }
        // Structure is guaranteed by CHECK constraints and fail-closed enum parsing. Semantic
        // rules may tighten across schema versions (e.g. v1 free-form tones -> v2 standard
        // tones), so validation findings are surfaced to the user rather than hiding the data.
        Ok(Some(RadioProfile { schema_version: profile::SCHEMA_VERSION, id: id.to_string(), name, revision: revision as f64, target_radio_model, channels, contacts, zones,
            radio_ids, default_radio_id, group_lists, updated_at }))
    }

    pub fn list_profiles(&self) -> Result<Vec<ProfileSummary>, StoreError> {
        let mut stmt = self.conn.prepare("SELECT p.id, p.name, p.head_revision, p.updated_at, p.target_radio_model, (SELECT COUNT(*) FROM channels c WHERE c.profile_id = p.id)
             FROM profiles p ORDER BY p.updated_at DESC")?;
        let rows = stmt.query_map([], |r| Ok(ProfileSummary { id: r.get(0)?, name: r.get(1)?, head_revision: r.get(2)?, updated_at: r.get(3)?, target_radio_model: r.get(4)?, channel_count: r.get(5)? }))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Freezes the current head as an immutable revision. Idempotent for an unchanged head.
    pub fn snapshot_profile(&mut self, id: &str, actor: RevisionActor) -> Result<RevisionMeta, StoreError> {
        let p = self.load_profile(id)?.ok_or_else(|| StoreError::NotFound(format!("profile {id}")))?;
        let (json_text, sha) = canonical_profile(&p);
        let revision = p.revision as i64;
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let existing: Option<RevisionMeta> = tx.query_row(
            "SELECT profile_id, revision, sha256, actor, created_at FROM profile_revisions WHERE profile_id = ?1 AND revision = ?2",
            params![id, revision], |r| Ok(RevisionMeta { profile_id: r.get(0)?, revision: r.get(1)?, sha256: r.get(2)?, actor: r.get(3)?, created_at: r.get(4)? }),
        ).optional()?;
        if let Some(meta) = existing {
            if meta.sha256 != sha { return Err(StoreError::Integrity(format!("revision {revision} of {id} already frozen with different content"))); }
            return Ok(meta);
        }
        let now = now_rfc3339();
        tx.execute("INSERT INTO profile_revisions (profile_id, revision, schema_version, canonical_json, sha256, actor, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![id, revision, profile::SCHEMA_VERSION as i64, json_text, sha, actor.as_str(), now])?;
        Self::append_audit_tx(&tx, AuditActor::from(actor), "profile.snapshot", Some(id), Outcome::Ok, json!({ "revision": revision, "sha256": sha }))?;
        tx.commit()?;
        Ok(RevisionMeta { profile_id: id.into(), revision, sha256: sha, actor: actor.as_str().into(), created_at: now })
    }

    pub fn list_revisions(&self, id: &str) -> Result<Vec<RevisionMeta>, StoreError> {
        let mut stmt = self.conn.prepare("SELECT profile_id, revision, sha256, actor, created_at FROM profile_revisions WHERE profile_id = ?1 ORDER BY revision DESC")?;
        let rows = stmt.query_map([id], |r| Ok(RevisionMeta { profile_id: r.get(0)?, revision: r.get(1)?, sha256: r.get(2)?, actor: r.get(3)?, created_at: r.get(4)? }))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Loads a frozen revision, verifying its SHA-256 and re-validating it.
    pub fn load_revision(&self, id: &str, revision: i64) -> Result<RadioProfile, StoreError> {
        let (text, sha): (String, String) = self.conn.query_row(
            "SELECT canonical_json, sha256 FROM profile_revisions WHERE profile_id = ?1 AND revision = ?2", params![id, revision],
            |r| Ok((r.get(0)?, r.get(1)?)),
        ).optional()?.ok_or_else(|| StoreError::NotFound(format!("revision {revision} of {id}")))?;
        if sha256_hex(text.as_bytes()) != sha { return Err(StoreError::Integrity(format!("revision {revision} of {id} checksum mismatch"))); }
        profile::parse_profile_json(&text).map_err(|e| StoreError::Integrity(e.to_string()))
    }

    // ---- devices -------------------------------------------------------------------
    pub fn upsert_device(&mut self, d: &DeviceInput) -> Result<DeviceRecord, StoreError> {
        let salt: String = self.conn.query_row("SELECT value FROM meta WHERE key = 'install_salt'", [], |r| r.get(0))?;
        let fingerprint = d.raw_serial.map(|s| sha256_hex(format!("{salt}:{s}").as_bytes()));
        let now = now_rfc3339();
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "INSERT INTO devices (id, vendor, model, hardware_revision, firmware_version, interface_kind, usb_vid, usb_pid, serial_fingerprint, adapter_id, support_level, first_seen_at, last_seen_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12)
             ON CONFLICT(id) DO UPDATE SET vendor = excluded.vendor, model = excluded.model, hardware_revision = excluded.hardware_revision,
               firmware_version = excluded.firmware_version, interface_kind = excluded.interface_kind, usb_vid = excluded.usb_vid, usb_pid = excluded.usb_pid,
               serial_fingerprint = excluded.serial_fingerprint, adapter_id = excluded.adapter_id, support_level = excluded.support_level, last_seen_at = excluded.last_seen_at",
            params![d.id, d.vendor, d.model, d.hardware_revision, d.firmware_version, d.interface_kind, d.usb_vid, d.usb_pid, fingerprint, d.adapter_id, d.support_level, now],
        )?;
        Self::append_audit_tx(&tx, AuditActor::Adapter, "device.seen", Some(d.id), Outcome::Ok, json!({ "adapter": d.adapter_id, "model": d.model, "interface": d.interface_kind }))?;
        tx.commit()?;
        self.list_devices()?.into_iter().find(|x| x.id == d.id).ok_or_else(|| StoreError::NotFound(d.id.into()))
    }

    pub fn list_devices(&self) -> Result<Vec<DeviceRecord>, StoreError> {
        let mut stmt = self.conn.prepare("SELECT id, vendor, model, hardware_revision, firmware_version, interface_kind, usb_vid, usb_pid, serial_fingerprint, adapter_id, support_level, first_seen_at, last_seen_at FROM devices ORDER BY last_seen_at DESC")?;
        let rows = stmt.query_map([], |r| Ok(DeviceRecord {
            id: r.get(0)?, vendor: r.get(1)?, model: r.get(2)?, hardware_revision: r.get(3)?, firmware_version: r.get(4)?, interface_kind: r.get(5)?,
            usb_vid: r.get(6)?, usb_pid: r.get(7)?, serial_fingerprint: r.get(8)?, adapter_id: r.get(9)?, support_level: r.get(10)?, first_seen_at: r.get(11)?, last_seen_at: r.get(12)?,
        }))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    // ---- immutable backups ---------------------------------------------------------------
    pub fn insert_backup(&mut self, b: &NewBackup) -> Result<BackupMeta, StoreError> {
        if b.image.is_empty() || b.image.len() > MAX_BACKUP_BYTES { return Err(StoreError::BackupSize); }
        let sha = sha256_hex(b.image);
        if let Some(expected) = b.expected_sha256 {
            if !expected.eq_ignore_ascii_case(&sha) {
                return Err(StoreError::ChecksumMismatch { expected: expected.to_string(), actual: sha });
            }
        }
        if let Some(dir) = &self.mirror_dir { write_mirror(dir, &sha, b.image)?; }
        let now = now_rfc3339();
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let id: String = tx.query_row("SELECT 'bk-' || lower(hex(randomblob(8)))", [], |r| r.get(0))?;
        tx.execute(
            "INSERT INTO device_backups (id, device_id, source, adapter_id, adapter_version, upstream_version, vendor, model, firmware_version, size_bytes, sha256, image, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
            params![id, b.device_id, b.source, b.adapter_id, b.adapter_version, b.upstream_version, b.vendor, b.model, b.firmware_version, b.image.len() as i64, sha, b.image, now],
        )?;
        Self::append_audit_tx(&tx, AuditActor::Adapter, "backup.store", Some(&id), Outcome::Ok, json!({ "sha256": sha, "size": b.image.len(), "adapter": b.adapter_id, "source": b.source, "model": b.model }))?;
        tx.commit()?;
        Ok(BackupMeta {
            id, device_id: b.device_id.map(Into::into), source: b.source.into(), adapter_id: b.adapter_id.into(), adapter_version: b.adapter_version.into(),
            upstream_version: b.upstream_version.map(Into::into), vendor: b.vendor.into(), model: b.model.into(), firmware_version: b.firmware_version.map(Into::into),
            size_bytes: b.image.len() as i64, sha256: sha, created_at: now,
        })
    }

    /// Returns the original bytes only if they still hash to the recorded SHA-256.
    pub fn read_backup(&self, id: &str) -> Result<Vec<u8>, StoreError> {
        let (image, sha, size): (Vec<u8>, String, i64) = self.conn.query_row(
            "SELECT image, sha256, size_bytes FROM device_backups WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        ).optional()?.ok_or_else(|| StoreError::NotFound(format!("backup {id}")))?;
        if image.len() as i64 != size || sha256_hex(&image) != sha { return Err(StoreError::Integrity(format!("backup {id} failed SHA-256 verification"))); }
        Ok(image)
    }

    pub fn list_backups(&self) -> Result<Vec<BackupMeta>, StoreError> {
        let mut stmt = self.conn.prepare("SELECT id, device_id, source, adapter_id, adapter_version, upstream_version, vendor, model, firmware_version, size_bytes, sha256, created_at FROM device_backups ORDER BY created_at DESC")?;
        let rows = stmt.query_map([], |r| Ok(BackupMeta {
            id: r.get(0)?, device_id: r.get(1)?, source: r.get(2)?, adapter_id: r.get(3)?, adapter_version: r.get(4)?, upstream_version: r.get(5)?,
            vendor: r.get(6)?, model: r.get(7)?, firmware_version: r.get(8)?, size_bytes: r.get(9)?, sha256: r.get(10)?, created_at: r.get(11)?,
        }))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    // ---- device-bound profiles ------------------------------------------------------------
    /// Creates a profile decoded from `backup_id` and binds it to that backup and model,
    /// atomically, after re-verifying the backup's SHA-256. Also freezes revision 1.
    pub fn import_device_profile(&mut self, p: &RadioProfile, backup_id: &str, model: &str, adapter_id: &str) -> Result<DeviceBinding, StoreError> {
        self.read_backup(backup_id)?; // fail closed: the original must exist and verify
        let now = now_rfc3339();
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        Self::save_profile_in(&tx, p, None, RevisionActor::Import)?;
        tx.execute("INSERT INTO device_bindings (profile_id, backup_id, model, adapter_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![p.id, backup_id, model, adapter_id, now])?;
        let (json_text, sha) = canonical_profile(p);
        tx.execute("INSERT INTO profile_revisions (profile_id, revision, schema_version, canonical_json, sha256, actor, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 'import', ?6)",
            params![p.id, p.revision as i64, profile::SCHEMA_VERSION as i64, json_text, sha, now])?;
        Self::append_audit_tx(&tx, AuditActor::System, "profile.import", Some(&p.id), Outcome::Ok, json!({ "backup": backup_id, "model": model, "channels": p.channels.len(), "sha256": sha }))?;
        tx.commit()?;
        Ok(DeviceBinding { profile_id: p.id.clone(), backup_id: backup_id.into(), model: model.into(), adapter_id: adapter_id.into(), created_at: now })
    }

    pub fn device_binding(&self, profile_id: &str) -> Result<Option<DeviceBinding>, StoreError> {
        Ok(self.conn.query_row("SELECT profile_id, backup_id, model, adapter_id, created_at FROM device_bindings WHERE profile_id = ?1", [profile_id],
            |r| Ok(DeviceBinding { profile_id: r.get(0)?, backup_id: r.get(1)?, model: r.get(2)?, adapter_id: r.get(3)?, created_at: r.get(4)? })).optional()?)
    }

    pub fn backup_meta(&self, id: &str) -> Result<BackupMeta, StoreError> {
        self.list_backups()?.into_iter().find(|b| b.id == id).ok_or_else(|| StoreError::NotFound(format!("backup {id}")))
    }

    // ---- write plans (previews; never executed in Phase 1) -------------------------------
    pub fn insert_write_plan(&mut self, w: &NewWritePlan) -> Result<WritePlanMeta, StoreError> {
        let binding = self.device_binding(w.profile_id)?.ok_or_else(|| StoreError::NotFound(format!("device binding for {}", w.profile_id)))?;
        if binding.backup_id != w.backup_id || binding.model != w.model {
            return Err(StoreError::Integrity("write plan does not match the profile's bound backup/model".into()));
        }
        self.read_backup(w.backup_id)?; // re-verify the original before planning anything
        let base_sha256 = self.backup_meta(w.backup_id)?.sha256;
        if w.candidate_image.is_empty() || w.candidate_image.len() > MAX_BACKUP_BYTES { return Err(StoreError::BackupSize); }
        let candidate_sha256 = sha256_hex(w.candidate_image);
        let diff_json = profile::canonical_json(w.diff);
        let diff_sha256 = sha256_hex(diff_json.as_bytes());
        let now = now_rfc3339();
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let id: String = tx.query_row("SELECT 'wp-' || lower(hex(randomblob(8)))", [], |r| r.get(0))?;
        tx.execute(
            "INSERT INTO write_plans (id, created_at, profile_id, profile_revision, backup_id, base_sha256, model, adapter_id, adapter_version, upstream_version,
               candidate_image, candidate_sha256, diff_json, diff_sha256, blocking) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            params![id, now, w.profile_id, w.profile_revision, w.backup_id, base_sha256, w.model, w.adapter_id, w.adapter_version, w.upstream_version,
                w.candidate_image, candidate_sha256, diff_json, diff_sha256, w.blocking],
        )?;
        Self::append_audit_tx(&tx, AuditActor::System, "write.preview", Some(&id), Outcome::Ok, json!({ "profile": w.profile_id, "revision": w.profile_revision, "candidate": candidate_sha256, "diff": diff_sha256, "blocking": w.blocking }))?;
        tx.commit()?;
        Ok(WritePlanMeta { id, created_at: now, profile_id: w.profile_id.into(), profile_revision: w.profile_revision, backup_id: w.backup_id.into(), base_sha256,
            model: w.model.into(), adapter_id: w.adapter_id.into(), adapter_version: w.adapter_version.into(), upstream_version: w.upstream_version.map(Into::into),
            candidate_sha256, diff_sha256, blocking: w.blocking })
    }

    /// Loads a plan, re-verifying the candidate image and diff against their stored hashes.
    pub fn load_write_plan(&self, id: &str) -> Result<(WritePlanMeta, Vec<u8>, Value), StoreError> {
        let row = self.conn.query_row(
            "SELECT id, created_at, profile_id, profile_revision, backup_id, base_sha256, model, adapter_id, adapter_version, upstream_version,
                    candidate_image, candidate_sha256, diff_json, diff_sha256, blocking FROM write_plans WHERE id = ?1", [id],
            |r| Ok((WritePlanMeta { id: r.get(0)?, created_at: r.get(1)?, profile_id: r.get(2)?, profile_revision: r.get(3)?, backup_id: r.get(4)?, base_sha256: r.get(5)?,
                model: r.get(6)?, adapter_id: r.get(7)?, adapter_version: r.get(8)?, upstream_version: r.get(9)?, candidate_sha256: r.get(11)?, diff_sha256: r.get(13)?, blocking: r.get(14)? },
                r.get::<_, Vec<u8>>(10)?, r.get::<_, String>(12)?)),
        ).optional()?.ok_or_else(|| StoreError::NotFound(format!("write plan {id}")))?;
        let (meta, image, diff_text) = row;
        if sha256_hex(&image) != meta.candidate_sha256 || sha256_hex(diff_text.as_bytes()) != meta.diff_sha256 {
            return Err(StoreError::Integrity(format!("write plan {id} failed hash verification")));
        }
        let diff = serde_json::from_str(&diff_text).map_err(|_| StoreError::Integrity(format!("write plan {id} diff is not JSON")))?;
        Ok((meta, image, diff))
    }

    // ---- audit ------------------------------------------------------------------------
    pub fn append_audit(&mut self, actor: AuditActor, action: &str, target: Option<&str>, outcome: Outcome, detail: Value) -> Result<AuditEntry, StoreError> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let entry = Self::append_audit_tx(&tx, actor, action, target, outcome, detail)?;
        tx.commit()?;
        Ok(entry)
    }

    fn append_audit_tx(conn: &Connection, actor: AuditActor, action: &str, target: Option<&str>, outcome: Outcome, detail: Value) -> Result<AuditEntry, StoreError> {
        let prev: String = conn.query_row("SELECT entry_hash FROM audit_log ORDER BY seq DESC LIMIT 1", [], |r| r.get(0)).optional()?.unwrap_or_else(|| GENESIS.into());
        let at = now_rfc3339();
        let detail_json = profile::canonical_json(&detail);
        let hash = audit_hash(&prev, &at, actor.as_str(), action, target, outcome.as_str(), &detail_json);
        conn.execute("INSERT INTO audit_log (at, actor, action, target, outcome, detail_json, prev_hash, entry_hash) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![at, actor.as_str(), action, target, outcome.as_str(), detail_json, prev, hash])?;
        Ok(AuditEntry { seq: conn.last_insert_rowid(), at, actor: actor.as_str().into(), action: action.into(), target: target.map(Into::into), outcome: outcome.as_str().into(), detail, entry_hash: hash })
    }

    pub fn recent_audit(&self, limit: u32) -> Result<Vec<AuditEntry>, StoreError> {
        let mut stmt = self.conn.prepare("SELECT seq, at, actor, action, target, outcome, detail_json, entry_hash FROM audit_log ORDER BY seq DESC LIMIT ?1")?;
        let rows = stmt.query_map([limit.min(500)], |r| Ok(AuditEntry {
            seq: r.get(0)?, at: r.get(1)?, actor: r.get(2)?, action: r.get(3)?, target: r.get(4)?, outcome: r.get(5)?,
            detail: serde_json::from_str(&r.get::<_, String>(6)?).unwrap_or(Value::Null), entry_hash: r.get(7)?,
        }))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Recomputes the hash chain. Detects modified or removed rows (not tail truncation; see docs/design/BACKUPS.md).
    pub fn verify_audit_chain(&self) -> Result<AuditVerification, StoreError> {
        let mut stmt = self.conn.prepare("SELECT seq, at, actor, action, target, outcome, detail_json, prev_hash, entry_hash FROM audit_log ORDER BY seq")?;
        let mut rows = stmt.query([])?;
        let mut prev = GENESIS.to_string();
        let mut entries = 0;
        while let Some(r) = rows.next()? {
            entries += 1;
            let seq: i64 = r.get(0)?;
            let (at, actor, action, target, outcome, detail, prev_hash, hash): (String, String, String, Option<String>, String, String, String, String) =
                (r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?);
            if prev_hash != prev || audit_hash(&prev, &at, &actor, &action, target.as_deref(), &outcome, &detail) != hash {
                return Ok(AuditVerification { entries, intact: false, first_bad_seq: Some(seq) });
            }
            prev = hash;
        }
        Ok(AuditVerification { entries, intact: true, first_bad_seq: None })
    }

    pub fn status(&self) -> Result<StoreStatus, StoreError> {
        let count = |sql: &str| -> Result<i64, StoreError> { Ok(self.conn.query_row(sql, [], |r| r.get(0))?) };
        Ok(StoreStatus {
            backend: "sqlite", schema_version: self.schema_version,
            profiles: count("SELECT COUNT(*) FROM profiles")?, revisions: count("SELECT COUNT(*) FROM profile_revisions")?,
            backups: count("SELECT COUNT(*) FROM device_backups")?, audit: self.verify_audit_chain()?,
        })
    }
}

impl From<RevisionActor> for AuditActor {
    fn from(a: RevisionActor) -> Self {
        match a { RevisionActor::User => AuditActor::User, RevisionActor::AssistantApproved => AuditActor::Assistant, RevisionActor::Import | RevisionActor::System => AuditActor::System }
    }
}

fn mode_str(m: Mode) -> String { serde_json::to_value(m).ok().and_then(|v| v.as_str().map(String::from)).unwrap_or_default() }
fn bad_column(col: usize, what: &str) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(col, rusqlite::types::Type::Text, format!("unknown {what} value in database").into())
}
/// Unknown stored enum values fail closed (they can only appear through tampering).
fn parse_mode(s: &str) -> rusqlite::Result<Mode> {
    serde_json::from_value(Value::String(s.to_string())).map_err(|_| bad_column(4, "mode"))
}
fn admit_str(a: Admit) -> &'static str { match a { Admit::Always => "always", Admit::ChannelFree => "channel-free", Admit::ColorCode => "color-code" } }
fn parse_admit(s: &str) -> rusqlite::Result<Admit> {
    match s { "always" => Ok(Admit::Always), "channel-free" => Ok(Admit::ChannelFree), "color-code" => Ok(Admit::ColorCode), _ => Err(bad_column(21, "admit")) }
}
fn source_str(s: Source) -> &'static str { match s { Source::Manual => "manual", Source::Import => "import", Source::AgentDraft => "agent-draft" } }
fn parse_source(s: &str) -> rusqlite::Result<Source> {
    match s { "manual" => Ok(Source::Manual), "import" => Ok(Source::Import), "agent-draft" => Ok(Source::AgentDraft), _ => Err(bad_column(9, "source")) }
}

type SqCols = (Option<&'static str>, Option<f64>, Option<i64>, Option<&'static str>);
fn squelch_cols(s: &Option<Squelch>) -> SqCols {
    match s {
        None => (None, None, None, None),
        Some(Squelch::Ctcss { hz }) => (Some("ctcss"), Some(*hz), None, None),
        Some(Squelch::Dcs { code, polarity }) => (Some("dcs"), None, Some(*code as i64), Some(match polarity { Polarity::N => "N", Polarity::I => "I" })),
    }
}
fn squelch_from(kind: Option<String>, hz: Option<f64>, code: Option<i64>, pol: Option<String>) -> rusqlite::Result<Option<Squelch>> {
    match (kind.as_deref(), hz, code, pol.as_deref()) {
        (None, None, None, None) => Ok(None),
        (Some("ctcss"), Some(hz), None, None) => Ok(Some(Squelch::Ctcss { hz })),
        (Some("dcs"), None, Some(code), Some(p @ ("N" | "I"))) => Ok(Some(Squelch::Dcs { code: code as f64, polarity: if p == "N" { Polarity::N } else { Polarity::I } })),
        _ => Err(bad_column(5, "squelch")),
    }
}

/// Content-addressed, read-only copy of an original image. Written before the DB row
/// so a backup is never recorded without its mirror (fail closed). Idempotent.
fn write_mirror(dir: &Path, sha: &str, bytes: &[u8]) -> Result<PathBuf, StoreError> {
    let io = |e: std::io::Error| StoreError::Mirror(e.kind().to_string());
    std::fs::create_dir_all(dir).map_err(io)?;
    let path = dir.join(format!("{sha}.img"));
    if path.exists() {
        if sha256_hex(&std::fs::read(&path).map_err(io)?) == sha { return Ok(path); }
        return Err(StoreError::Mirror(format!("existing mirror {sha}.img does not match its name")));
    }
    let tmp = dir.join(format!(".{sha}.tmp"));
    std::fs::write(&tmp, bytes).map_err(io)?;
    let mut perms = std::fs::metadata(&tmp).map_err(io)?.permissions();
    perms.set_readonly(true);
    std::fs::set_permissions(&tmp, perms).map_err(io)?;
    std::fs::rename(&tmp, &path).map_err(io)?;
    Ok(path)
}

#[cfg(test)]
mod tests;
