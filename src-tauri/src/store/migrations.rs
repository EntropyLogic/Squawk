//! Versioned, checksummed, transactional schema migrations.
//!
//! Rules: migrations are append-only (never edit a released file); each runs in
//! its own transaction; the SHA-256 of every applied migration is re-checked on
//! open; a database written by a NEWER Squawk is refused rather than guessed at.

use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, Copy)]
pub struct Migration {
    pub version: u32,
    pub name: &'static str,
    pub sql: &'static str,
}

pub const MIGRATIONS: &[Migration] = &[
    Migration { version: 1, name: "initial", sql: include_str!("../../migrations/0001_initial.sql") },
    Migration { version: 2, name: "profile_v2_device_bindings", sql: include_str!("../../migrations/0002_profile_v2_device_bindings.sql") },
    Migration { version: 3, name: "profile_v3_dmr", sql: include_str!("../../migrations/0003_profile_v3_dmr.sql") },
    Migration { version: 4, name: "repeater_sources", sql: include_str!("../../migrations/0004_repeater_sources.sql") },
    Migration { version: 5, name: "sdr_presets", sql: include_str!("../../migrations/0005_sdr_presets.sql") },
    Migration { version: 6, name: "repeater_coordinates", sql: include_str!("../../migrations/0006_repeater_coordinates.sql") },
    Migration { version: 7, name: "messages", sql: include_str!("../../migrations/0007_messages.sql") },
    Migration { version: 8, name: "mesh_teams", sql: include_str!("../../migrations/0008_mesh_teams.sql") },
];

#[derive(Debug, thiserror::Error)]
pub enum MigrationError {
    #[error("database schema v{found} is newer than this build supports (v{supported}); refusing to open")]
    DatabaseNewerThanApp { found: u32, supported: u32 },
    #[error("applied migration v{version} does not match this build's copy (checksum mismatch); refusing to open")]
    Tampered { version: u32 },
    #[error("migration v{version} left {violations} foreign-key violation(s) and was rolled back")]
    ForeignKeys { version: u32, violations: usize },
    #[error("migration v{version} ({name}) failed and was rolled back: {source}")]
    Failed { version: u32, name: &'static str, source: rusqlite::Error },
    #[error(transparent)]
    Sql(#[from] rusqlite::Error),
}

pub fn checksum(sql: &str) -> String { hex::encode(Sha256::digest(sql.as_bytes())) }

/// Applies pending migrations; returns the resulting schema version.
pub fn migrate(conn: &mut Connection, migrations: &[Migration]) -> Result<u32, MigrationError> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            sha256 TEXT NOT NULL,
            applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );",
    )?;
    let supported = migrations.iter().map(|m| m.version).max().unwrap_or(0);
    let applied: Vec<(u32, String)> = {
        let mut stmt = conn.prepare("SELECT version, sha256 FROM schema_migrations ORDER BY version")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<Result<_, _>>()?
    };
    for (version, sha) in &applied {
        match migrations.iter().find(|m| m.version == *version) {
            None => return Err(MigrationError::DatabaseNewerThanApp { found: *version, supported }),
            Some(m) if checksum(m.sql) != *sha => return Err(MigrationError::Tampered { version: *version }),
            Some(_) => {}
        }
    }
    let current = applied.last().map(|(v, _)| *v).unwrap_or(0);
    let mut pending: Vec<&Migration> = migrations.iter().filter(|m| m.version > current).collect();
    pending.sort_by_key(|m| m.version);
    // SQLite's table-rebuild procedure needs foreign keys off (the pragma is a no-op
    // inside a transaction), so integrity is re-checked explicitly before each commit.
    let fk_was_on: bool = conn.pragma_query_value(None, "foreign_keys", |r| r.get(0))?;
    conn.pragma_update(None, "foreign_keys", false)?;
    let result = (|| -> Result<(), MigrationError> {
        for m in pending {
            let tx = conn.transaction()?;
            tx.execute_batch(m.sql).map_err(|source| MigrationError::Failed { version: m.version, name: m.name, source })?;
            let violations: usize = tx.prepare("PRAGMA foreign_key_check")?.query_map([], |_| Ok(()))?.count();
            if violations > 0 { return Err(MigrationError::ForeignKeys { version: m.version, violations }); }
            tx.execute("INSERT INTO schema_migrations (version, name, sha256) VALUES (?1, ?2, ?3)", params![m.version, m.name, checksum(m.sql)])?;
            tx.pragma_update(None, "user_version", m.version)?;
            tx.commit()?;
        }
        Ok(())
    })();
    conn.pragma_update(None, "foreign_keys", fk_was_on)?;
    result?;
    Ok(conn.query_row("SELECT COALESCE(MAX(version), 0) FROM schema_migrations", [], |r| r.get(0))?)
}

#[cfg(test)]
mod tests {
    /// The newest schema version this build knows.
    const LATEST: u32 = 8;
    use super::*;

    #[test]
    fn fresh_database_reaches_latest_and_reopen_is_idempotent() {
        let mut conn = Connection::open_in_memory().unwrap();
        assert_eq!(migrate(&mut conn, MIGRATIONS).unwrap(), LATEST);
        assert_eq!(migrate(&mut conn, MIGRATIONS).unwrap(), LATEST);
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM schema_migrations", [], |r| r.get(0)).unwrap();
        assert_eq!(n, LATEST as i64);
        let uv: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
        assert_eq!(uv, LATEST as i64);
    }

    #[test]
    fn refuses_database_from_newer_build() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn, MIGRATIONS).unwrap();
        conn.execute("INSERT INTO schema_migrations (version, name, sha256) VALUES (99, 'future', 'x')", []).unwrap();
        assert!(matches!(migrate(&mut conn, MIGRATIONS), Err(MigrationError::DatabaseNewerThanApp { found: 99, supported: LATEST })));
    }

    #[test]
    fn refuses_edited_migration() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn, &[Migration { version: 1, name: "a", sql: "CREATE TABLE a (x);" }]).unwrap();
        let edited = [Migration { version: 1, name: "a", sql: "CREATE TABLE a (x, y);" }];
        assert!(matches!(migrate(&mut conn, &edited), Err(MigrationError::Tampered { version: 1 })));
    }

    /// A database created by the Phase 0 build (v1 schema with tone_hz) upgrades in place:
    /// channels keep their data, tone_hz becomes a transmit CTCSS squelch, history is untouched.
    #[test]
    fn v1_database_upgrades_to_v2_preserving_data() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", true).unwrap();
        migrate(&mut conn, &MIGRATIONS[..1]).unwrap();
        conn.execute_batch(
            "INSERT INTO profiles VALUES ('p','P',4,NULL,'2026-11-19T00:00:00Z','2026-11-19T00:00:00Z');
             INSERT INTO contacts VALUES ('p','k',0,'TG',9,'group');
             INSERT INTO channels (profile_id,id,position,name,rx_hz,tx_hz,mode,tone_hz,color_code,time_slot,contact_id,source)
               VALUES ('p','a',0,'A',146520000,NULL,'FM',100.0,NULL,NULL,NULL,'manual'),
                      ('p','b',1,'B',441000000,NULL,'DMR',NULL,1,2,'k','import');
             INSERT INTO zones VALUES ('p','z',0,'Z');
             INSERT INTO zone_channels VALUES ('p','z',0,'a'),('p','z',1,'b');
             INSERT INTO profile_revisions VALUES ('p',4,1,'{}','0000000000000000000000000000000000000000000000000000000000000000','user','2026-11-19T00:00:00Z');",
        ).unwrap();
        assert_eq!(migrate(&mut conn, MIGRATIONS).unwrap(), LATEST);
        let row: (String, f64, Option<String>) = conn.query_row("SELECT tx_sq_type, tx_sq_hz, rx_sq_type FROM channels WHERE id = 'a'", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        assert_eq!(row, ("ctcss".into(), 100.0, None));
        let zone_members: i64 = conn.query_row("SELECT COUNT(*) FROM zone_channels", [], |r| r.get(0)).unwrap();
        assert_eq!(zone_members, 2, "zone membership survives the channels rebuild");
        let revs: i64 = conn.query_row("SELECT COUNT(*) FROM profile_revisions", [], |r| r.get(0)).unwrap();
        assert_eq!(revs, 1, "immutable history untouched");
        let fk_on: bool = conn.pragma_query_value(None, "foreign_keys", |r| r.get(0)).unwrap();
        assert!(fk_on, "foreign keys restored after migration");
        assert!(conn.execute("DELETE FROM channels WHERE id = 'a'", []).is_ok());
        let after: i64 = conn.query_row("SELECT COUNT(*) FROM zone_channels", [], |r| r.get(0)).unwrap();
        assert_eq!(after, 1, "ON DELETE CASCADE from zone_channels to the rebuilt channels table still works");
    }

    /// A database created by the Phase 1 build (v2 schema) upgrades to v3: contacts and zone
    /// membership survive the table rebuilds, zone members become side A, nothing gains a B list.
    #[test]
    fn v2_database_upgrades_to_v3_preserving_data() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", true).unwrap();
        migrate(&mut conn, &MIGRATIONS[..2]).unwrap();
        conn.execute_batch(
            "INSERT INTO profiles VALUES ('p','P',4,NULL,'2026-11-19T00:00:00Z','2026-11-19T00:00:00Z');
             INSERT INTO contacts VALUES ('p','k',0,'TG',9,'group');
             INSERT INTO channels (profile_id,id,position,name,rx_hz,tx_hz,mode,color_code,time_slot,contact_id,source)
               VALUES ('p','a',0,'A',146520000,NULL,'FM',NULL,NULL,NULL,'manual'),
                      ('p','b',1,'B',441000000,NULL,'DMR',1,2,'k','import');
             INSERT INTO zones VALUES ('p','z',0,'Z');
             INSERT INTO zone_channels VALUES ('p','z',0,'a'),('p','z',1,'b');",
        ).unwrap();
        assert_eq!(migrate(&mut conn, MIGRATIONS).unwrap(), LATEST);
        let members: Vec<(String, i64, String)> = conn.prepare("SELECT side, position, channel_id FROM zone_channels ORDER BY position").unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap().collect::<Result<_, _>>().unwrap();
        assert_eq!(members, vec![("A".into(), 0, "a".into()), ("A".into(), 1, "b".into())]);
        let has_b: i64 = conn.query_row("SELECT has_b FROM zones", [], |r| r.get(0)).unwrap();
        assert_eq!(has_b, 0);
        let kind: String = conn.query_row("SELECT kind FROM contacts WHERE id = 'k'", [], |r| r.get(0)).unwrap();
        assert_eq!(kind, "group");
        let dmr: (Option<String>, Option<String>, Option<String>) = conn.query_row("SELECT group_list_id, radio_id, admit FROM channels WHERE id = 'b'", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).unwrap();
        assert_eq!(dmr, (None, None, None));
        let fk_on: bool = conn.pragma_query_value(None, "foreign_keys", |r| r.get(0)).unwrap();
        assert!(fk_on);
        conn.execute("DELETE FROM channels WHERE id = 'a'", []).unwrap();
        let after: i64 = conn.query_row("SELECT COUNT(*) FROM zone_channels", [], |r| r.get(0)).unwrap();
        assert_eq!(after, 1, "ON DELETE CASCADE into the rebuilt zone_channels table works");
    }

    #[test]
    fn failing_migration_rolls_back_completely() {
        let mut conn = Connection::open_in_memory().unwrap();
        let bad = [
            Migration { version: 1, name: "ok", sql: "CREATE TABLE a (x);" },
            Migration { version: 2, name: "bad", sql: "CREATE TABLE b (x); THIS IS NOT SQL;" },
        ];
        assert!(matches!(migrate(&mut conn, &bad), Err(MigrationError::Failed { version: 2, .. })));
        let b_exists: i64 = conn.query_row("SELECT COUNT(*) FROM sqlite_master WHERE name = 'b'", [], |r| r.get(0)).unwrap();
        assert_eq!(b_exists, 0, "partial migration must not persist");
        let v: i64 = conn.query_row("SELECT MAX(version) FROM schema_migrations", [], |r| r.get(0)).unwrap();
        assert_eq!(v, 1);
    }
}
