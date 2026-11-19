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

pub const MIGRATIONS: &[Migration] = &[Migration { version: 1, name: "initial", sql: include_str!("../../migrations/0001_initial.sql") }];

#[derive(Debug, thiserror::Error)]
pub enum MigrationError {
    #[error("database schema v{found} is newer than this build supports (v{supported}); refusing to open")]
    DatabaseNewerThanApp { found: u32, supported: u32 },
    #[error("applied migration v{version} does not match this build's copy (checksum mismatch); refusing to open")]
    Tampered { version: u32 },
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
    for m in pending {
        let tx = conn.transaction()?;
        tx.execute_batch(m.sql).map_err(|source| MigrationError::Failed { version: m.version, name: m.name, source })?;
        tx.execute("INSERT INTO schema_migrations (version, name, sha256) VALUES (?1, ?2, ?3)", params![m.version, m.name, checksum(m.sql)])?;
        tx.pragma_update(None, "user_version", m.version)?;
        tx.commit()?;
    }
    Ok(conn.query_row("SELECT COALESCE(MAX(version), 0) FROM schema_migrations", [], |r| r.get(0))?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fresh_database_reaches_latest_and_reopen_is_idempotent() {
        let mut conn = Connection::open_in_memory().unwrap();
        assert_eq!(migrate(&mut conn, MIGRATIONS).unwrap(), 1);
        assert_eq!(migrate(&mut conn, MIGRATIONS).unwrap(), 1);
        let n: i64 = conn.query_row("SELECT COUNT(*) FROM schema_migrations", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
        let uv: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
        assert_eq!(uv, 1);
    }

    #[test]
    fn refuses_database_from_newer_build() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn, MIGRATIONS).unwrap();
        conn.execute("INSERT INTO schema_migrations (version, name, sha256) VALUES (99, 'future', 'x')", []).unwrap();
        assert!(matches!(migrate(&mut conn, MIGRATIONS), Err(MigrationError::DatabaseNewerThanApp { found: 99, supported: 1 })));
    }

    #[test]
    fn refuses_edited_migration() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn, &[Migration { version: 1, name: "a", sql: "CREATE TABLE a (x);" }]).unwrap();
        let edited = [Migration { version: 1, name: "a", sql: "CREATE TABLE a (x, y);" }];
        assert!(matches!(migrate(&mut conn, &edited), Err(MigrationError::Tampered { version: 1 })));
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
