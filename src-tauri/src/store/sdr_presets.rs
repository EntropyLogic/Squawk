//! Receiver presets for the Signal lab (migration 0005). Receive-only by construction:
//! a preset has a listening frequency and a demodulator, nothing that could transmit.

use super::{AuditActor, Outcome, Store, StoreError};
use crate::profile::{Issue, Level};
use crate::util::{now_rfc3339, sha256_hex};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PresetInput { pub name: String, pub listen_hz: i64, pub mode: String, pub rate_hz: i64, pub gain_db: Option<f64> }

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preset { pub id: String, pub name: String, pub listen_hz: i64, pub mode: String, pub rate_hz: i64, pub gain_db: Option<f64>, pub created_at: String }

fn invalid(code: &'static str, detail: &str) -> StoreError { StoreError::Invalid(vec![Issue { code, detail: detail.into(), level: Level::Error }]) }

impl PresetInput {
    fn check(&self) -> Result<(), StoreError> {
        let name = self.name.trim();
        if name.is_empty() || name.chars().count() > 60 || name.chars().any(char::is_control) { return Err(invalid("PRESET_NAME", "a name of 1–60 characters")); }
        if !(100_000..=2_200_000_000).contains(&self.listen_hz) { return Err(invalid("PRESET_FREQUENCY", "frequency out of range")); }
        if !["wfm", "nfm", "am"].contains(&self.mode.as_str()) { return Err(invalid("PRESET_MODE", "mode must be wfm, nfm or am")); }
        if !crate::sdr::dsp::RATES.contains(&(self.rate_hz as u32)) { return Err(invalid("PRESET_RATE", "unsupported sample rate")); }
        if self.gain_db.is_some_and(|g| !(g.is_finite() && (0.0..=60.0).contains(&g))) { return Err(invalid("PRESET_GAIN", "gain out of range")); }
        Ok(())
    }
}

impl Store {
    pub fn list_sdr_presets(&self) -> Result<Vec<Preset>, StoreError> {
        let mut stmt = self.conn.prepare("SELECT id, name, listen_hz, mode, rate_hz, gain_db, created_at FROM sdr_presets ORDER BY listen_hz, name")?;
        let rows = stmt.query_map([], |r| Ok(Preset { id: r.get(0)?, name: r.get(1)?, listen_hz: r.get(2)?, mode: r.get(3)?, rate_hz: r.get(4)?, gain_db: r.get(5)?, created_at: r.get(6)? }))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn save_sdr_preset(&mut self, p: &PresetInput) -> Result<Preset, StoreError> {
        p.check()?;
        let id = format!("sp-{}", &sha256_hex(format!("{}|{}|{}", now_rfc3339(), p.listen_hz, self.list_sdr_presets()?.len()).as_bytes())[..12]);
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute("INSERT INTO sdr_presets (id, name, listen_hz, mode, rate_hz, gain_db, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![id, p.name.trim(), p.listen_hz, p.mode, p.rate_hz, p.gain_db, now_rfc3339()])?;
        Self::append_audit_tx(&tx, AuditActor::User, "sdr.preset.saved", Some(&id), Outcome::Ok, json!({ "mode": p.mode }))?;
        tx.commit()?;
        self.conn.query_row("SELECT id, name, listen_hz, mode, rate_hz, gain_db, created_at FROM sdr_presets WHERE id = ?1", [&id],
            |r| Ok(Preset { id: r.get(0)?, name: r.get(1)?, listen_hz: r.get(2)?, mode: r.get(3)?, rate_hz: r.get(4)?, gain_db: r.get(5)?, created_at: r.get(6)? }))
            .optional()?.ok_or_else(|| StoreError::NotFound(format!("preset {id}")))
    }

    pub fn delete_sdr_preset(&mut self, id: &str) -> Result<(), StoreError> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if tx.execute("DELETE FROM sdr_presets WHERE id = ?1", [id])? == 0 { return Err(StoreError::NotFound(format!("preset {id}"))); }
        Self::append_audit_tx(&tx, AuditActor::User, "sdr.preset.deleted", Some(id), Outcome::Ok, json!({}))?;
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input() -> PresetInput { PresetInput { name: "Weather".into(), listen_hz: 162_550_000, mode: "nfm".into(), rate_hz: 1_920_000, gain_db: None } }

    #[test]
    fn presets_round_trip_and_are_audited() {
        let dir = tempfile::tempdir().unwrap();
        let mut s = Store::open(&dir.path().join("t.sqlite3")).unwrap();
        let p = s.save_sdr_preset(&input()).unwrap();
        assert_eq!(s.list_sdr_presets().unwrap(), vec![p.clone()]);
        s.delete_sdr_preset(&p.id).unwrap();
        assert!(s.list_sdr_presets().unwrap().is_empty());
        assert!(s.delete_sdr_preset(&p.id).is_err());
        let actions: Vec<String> = s.recent_audit(10).unwrap().into_iter().map(|a| a.action).collect();
        assert!(actions.contains(&"sdr.preset.saved".to_string()) && actions.contains(&"sdr.preset.deleted".to_string()));
    }

    #[test]
    fn invalid_presets_are_refused_by_the_core_and_the_schema() {
        let dir = tempfile::tempdir().unwrap();
        let mut s = Store::open(&dir.path().join("t.sqlite3")).unwrap();
        for bad in [PresetInput { name: " ".into(), ..input() }, PresetInput { listen_hz: 10, ..input() }, PresetInput { mode: "usb".into(), ..input() },
            PresetInput { rate_hz: 2_048_000, ..input() }, PresetInput { gain_db: Some(99.0), ..input() }] {
            assert!(matches!(s.save_sdr_preset(&bad), Err(StoreError::Invalid(_))), "{bad:?}");
        }
        // The table refuses what the core refuses, even if the core check were bypassed.
        assert!(s.conn.execute("INSERT INTO sdr_presets (id, name, listen_hz, mode, rate_hz, created_at) VALUES ('x', 'x', 146520000, 'tx', 960000, 'now')", []).is_err());
    }
}
