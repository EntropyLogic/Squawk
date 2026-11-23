//! Repeater sources and their records (migration 0004). A source's records are replaced
//! as a whole on each import or refresh, in one transaction; provenance (origin, time,
//! SHA-256 of the exact bytes, row numbers) is kept with them.

use super::{AuditActor, Outcome, Store, StoreError};
use crate::sources::csv::Repeater;
use crate::util::{now_rfc3339, sha256_hex};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use serde_json::json;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceMeta {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub origin: String,
    pub licence_note: String,
    pub created_at: String,
    pub imported_at: Option<String>,
    pub content_sha256: Option<String>,
    pub content_bytes: Option<i64>,
    pub format: Option<String>,
    pub record_count: i64,
}

/// A stored repeater with its provenance.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepeaterHit {
    pub source_id: String,
    pub source_name: String,
    pub source_kind: String,
    pub origin: String,
    pub imported_at: Option<String>,
    pub row: i64,
    pub name: String,
    pub callsign: Option<String>,
    pub location: Option<String>,
    pub output_hz: i64,
    pub input_hz: Option<i64>,
    pub access_tone_hz: Option<f64>,
    pub output_tone_hz: Option<f64>,
    pub dcs_code: Option<i64>,
    pub mode: String,
    pub comment: Option<String>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct RepeaterQuery {
    pub text: Option<String>, pub min_hz: Option<i64>, pub max_hz: Option<i64>, pub mode: Option<String>, pub limit: usize,
    /// Only records with coordinates (route and distance searches); allows a larger limit.
    pub located_only: bool,
}

/// Host part of an origin, for audit entries (a full address may contain a location query).
fn origin_for_audit(kind: &str, origin: &str) -> String {
    if kind == "url" { origin.trim_start_matches("https://").split(['/', '?', '#']).next().unwrap_or_default().to_string() } else { "file".into() }
}

impl Store {
    pub fn add_repeater_source(&mut self, name: &str, kind: &str, origin: &str, licence_note: &str) -> Result<SourceMeta, StoreError> {
        let id = format!("rs-{}", &sha256_hex(format!("{}|{origin}|{}", now_rfc3339(), self.list_repeater_sources()?.len()).as_bytes())[..12]);
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute("INSERT INTO repeater_sources (id, name, kind, origin, licence_note, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, name, kind, origin, licence_note, now_rfc3339()])?;
        Self::append_audit_tx(&tx, AuditActor::User, "sources.added", Some(&id), Outcome::Ok, json!({ "kind": kind, "origin": origin_for_audit(kind, origin) }))?;
        tx.commit()?;
        self.repeater_source(&id)
    }

    pub fn repeater_source(&self, id: &str) -> Result<SourceMeta, StoreError> {
        self.conn.query_row("SELECT id, name, kind, origin, licence_note, created_at, imported_at, content_sha256, content_bytes, format, record_count FROM repeater_sources WHERE id = ?1", [id],
            |r| Ok(SourceMeta { id: r.get(0)?, name: r.get(1)?, kind: r.get(2)?, origin: r.get(3)?, licence_note: r.get(4)?, created_at: r.get(5)?, imported_at: r.get(6)?,
                content_sha256: r.get(7)?, content_bytes: r.get(8)?, format: r.get(9)?, record_count: r.get(10)? }))
            .optional()?.ok_or_else(|| StoreError::NotFound(format!("repeater source {id}")))
    }

    pub fn list_repeater_sources(&self) -> Result<Vec<SourceMeta>, StoreError> {
        let mut stmt = self.conn.prepare("SELECT id FROM repeater_sources ORDER BY created_at, id")?;
        let ids = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
        ids.iter().map(|id| self.repeater_source(id)).collect()
    }

    /// Replaces all records of a source with a freshly parsed list.
    pub fn replace_repeaters(&mut self, id: &str, content: &[u8], format: &str, records: &[Repeater]) -> Result<SourceMeta, StoreError> {
        let meta = self.repeater_source(id)?;
        let sha = sha256_hex(content);
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute("DELETE FROM repeaters WHERE source_id = ?1", [id])?;
        {
            let mut ins = tx.prepare("INSERT INTO repeaters (source_id, row, name, callsign, location, output_hz, input_hz, access_tone_hz, output_tone_hz, dcs_code, mode, comment, lat, lon)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)")?;
            for r in records {
                ins.execute(params![id, r.row as i64, r.name, r.callsign, r.location, r.output_hz, r.input_hz, r.access_tone_hz, r.output_tone_hz, r.dcs_code.map(i64::from), r.mode, r.comment, r.lat, r.lon])?;
            }
        }
        tx.execute("UPDATE repeater_sources SET imported_at = ?2, content_sha256 = ?3, content_bytes = ?4, format = ?5, record_count = ?6 WHERE id = ?1",
            params![id, now_rfc3339(), sha, content.len() as i64, format, records.len() as i64])?;
        Self::append_audit_tx(&tx, AuditActor::User, "sources.imported", Some(id), Outcome::Ok,
            json!({ "kind": meta.kind, "origin": origin_for_audit(&meta.kind, &meta.origin), "records": records.len(), "sha256": sha }))?;
        tx.commit()?;
        self.repeater_source(id)
    }

    pub fn remove_repeater_source(&mut self, id: &str) -> Result<(), StoreError> {
        let meta = self.repeater_source(id)?;
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute("DELETE FROM repeater_sources WHERE id = ?1", [id])?;
        Self::append_audit_tx(&tx, AuditActor::User, "sources.removed", Some(id), Outcome::Ok, json!({ "kind": meta.kind, "records": meta.record_count }))?;
        tx.commit()?;
        Ok(())
    }

    pub fn search_repeaters(&self, q: &RepeaterQuery) -> Result<Vec<RepeaterHit>, StoreError> {
        let like = q.text.as_ref().map(|t| format!("%{}%", t.trim().replace(['%', '_', '\\'], "")));
        let mut stmt = self.conn.prepare(
            "SELECT r.source_id, s.name, s.kind, s.origin, s.imported_at, r.row, r.name, r.callsign, r.location, r.output_hz, r.input_hz, r.access_tone_hz, r.output_tone_hz, r.dcs_code, r.mode, r.comment, r.lat, r.lon
             FROM repeaters r JOIN repeater_sources s ON s.id = r.source_id
             WHERE (?1 IS NULL OR r.name LIKE ?1 OR r.callsign LIKE ?1 OR r.location LIKE ?1 OR r.comment LIKE ?1)
               AND (?2 IS NULL OR r.output_hz >= ?2) AND (?3 IS NULL OR r.output_hz <= ?3) AND (?4 IS NULL OR r.mode = ?4)
               AND (?6 = 0 OR r.lat IS NOT NULL)
             ORDER BY r.output_hz, s.created_at, r.row LIMIT ?5")?;
        let max = if q.located_only { 20_000 } else { 200 };
        let rows = stmt.query_map(params![like, q.min_hz, q.max_hz, q.mode, q.limit.clamp(1, max) as i64, q.located_only as i64], |r| Ok(RepeaterHit {
            source_id: r.get(0)?, source_name: r.get(1)?, source_kind: r.get(2)?, origin: r.get(3)?, imported_at: r.get(4)?, row: r.get(5)?, name: r.get(6)?,
            callsign: r.get(7)?, location: r.get(8)?, output_hz: r.get(9)?, input_hz: r.get(10)?, access_tone_hz: r.get(11)?, output_tone_hz: r.get(12)?,
            dcs_code: r.get(13)?, mode: r.get(14)?, comment: r.get(15)?, lat: r.get(16)?, lon: r.get(17)?,
        }))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sources::csv::parse;

    const LIST: &str = "Call,Output,Input,PL,Nearest City,Mode\nW1AW,146.9400,146.3400,100.0,Springfield,FM\nK1ABC,444.1000,449.1000,88.5,Shelbyville,FM\nN1DMR,442.5000,447.5000,,Springfield,DMR\n";

    #[test]
    fn sources_import_replace_search_and_remove_with_provenance_and_audit() {
        let mut st = Store::open_in_memory().unwrap();
        let src = st.add_repeater_source("Club list", "url", "https://example.org/club.csv?state=IL", "Published by the club for members").unwrap();
        assert_eq!((src.record_count, src.imported_at.as_deref()), (0, None));
        let p = parse(LIST.as_bytes()).unwrap();
        let meta = st.replace_repeaters(&src.id, LIST.as_bytes(), p.format, &p.repeaters).unwrap();
        assert_eq!((meta.record_count, meta.content_sha256.as_deref()), (3, Some(sha256_hex(LIST.as_bytes()).as_str())));
        let q = |text: Option<&str>, band: Option<(i64, i64)>, mode: Option<&str>| RepeaterQuery { text: text.map(String::from), min_hz: band.map(|b| b.0), max_hz: band.map(|b| b.1), mode: mode.map(String::from), limit: 20, located_only: false };
        assert_eq!(st.search_repeaters(&q(Some("springfield"), None, None)).unwrap().len(), 2);
        let two_m = st.search_repeaters(&q(None, Some((144_000_000, 148_000_000)), None)).unwrap();
        assert_eq!((two_m.len(), two_m[0].row, two_m[0].source_name.as_str()), (1, 1, "Club list"));
        assert_eq!(st.search_repeaters(&q(None, None, Some("DMR"))).unwrap()[0].callsign.as_deref(), Some("N1DMR"));
        assert!(st.search_repeaters(&q(Some("100%_"), None, None)).unwrap().is_empty(), "LIKE wildcards in user text are neutralised");
        // A refresh replaces the records as a whole.
        let p2 = parse(b"Call,Output\nW1AW,146.9400\n").unwrap();
        assert_eq!(st.replace_repeaters(&src.id, b"Call,Output\nW1AW,146.9400\n", p2.format, &p2.repeaters).unwrap().record_count, 1);
        let audit = st.recent_audit(10).unwrap();
        assert!(audit.iter().any(|a| a.action == "sources.imported" && a.detail["origin"] == "example.org"), "audit records the host, not the full address");
        assert!(!audit.iter().any(|a| a.detail.to_string().contains("state=IL")));
        st.remove_repeater_source(&src.id).unwrap();
        assert!(st.search_repeaters(&q(None, None, None)).unwrap().is_empty(), "records go with their source");
        assert!(st.status().unwrap().audit.intact);
    }

    #[test]
    fn database_rejects_bad_sources_and_records() {
        let mut st = Store::open_in_memory().unwrap();
        assert!(st.add_repeater_source("", "file", "x.csv", "mine").is_err());
        assert!(st.add_repeater_source("X", "ftp", "x", "mine").is_err());
        assert!(st.add_repeater_source("X", "file", "x.csv", "").is_err(), "a licence note is required");
        let s = st.add_repeater_source("X", "file", "x.csv", "mine").unwrap();
        assert!(st.raw().execute("INSERT INTO repeaters (source_id, row, name, output_hz, mode) VALUES (?1, 1, 'bad', 0, 'FM')", [&s.id]).is_err());
    }
}
