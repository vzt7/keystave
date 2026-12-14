use std::fs;
use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, ErrorCode, OpenFlags};

use crate::error::{KeystaveError, Result};
use crate::format_versions::GRAPH_DB_VERSION;

mod cascade;
mod mutations;
mod overview;
mod recall;
mod schema;
mod sync;
mod types;
mod what_if;

pub use recall::RecallSeedProvider;
pub use types::{
    BranchWhatIfRequest, BranchWhatIfResponse, EntityStat, EntityTrajectoryPoint,
    ExternalRecallSeed, InvalidateRequest, InvalidateResponse, MatchedPrinciple,
    MutationFileSnapshot, MutationRecord, OverviewResponse, ProjectSummary, RecallRequest,
    RecallResponse, RecallVaultHints, RecalledEdge, RecalledNode, RelatedCaseSummary,
    RevalidateRequest, RevalidateResponse, SchemaFinding, SourceFileSummary,
    SourceInventorySummary, UnclassifiedKindUse, WhatIfBranchDetail,
};

pub const MAIN_BRANCH: &str = "main";
pub(super) const DETERMINISTIC_EPOCH: &str = "1970-01-01T00:00:00Z";

pub struct GraphDb {
    pub(crate) conn: Connection,
    pub(crate) needs_initial_sync: bool,
    pub(crate) read_only_newer_version: bool,
}

fn is_sqlite_lock_error(err: &KeystaveError) -> bool {
    matches!(
        err,
        KeystaveError::Sqlite(rusqlite::Error::SqliteFailure(inner, _))
            if matches!(inner.code, ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)
    )
}

impl GraphDb {
    pub fn open(sqlite_path: &Path) -> Result<Self> {
        if let Some(parent) = sqlite_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let existed = sqlite_path.exists();
        let mut conn = Connection::open(sqlite_path)?;
        conn.busy_timeout(Duration::from_millis(5000))?;
        let mut needs_initial_sync = !existed;
        let mut read_only_newer_version = false;

        if existed {
            let user_version: i32 = match conn.query_row("PRAGMA user_version", [], |r| r.get(0)) {
                Ok(v) => v,
                Err(rusqlite::Error::SqliteFailure(inner, _))
                    if matches!(
                        inner.code,
                        ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked
                    ) =>
                {
                    return Err(KeystaveError::Sqlite(rusqlite::Error::SqliteFailure(
                        inner, None,
                    )));
                }
                Err(_) => 0,
            };
            if user_version > GRAPH_DB_VERSION {
                // Newer DB format: never overwrite on disk; fall back to an in-memory index.
                drop(conn);
                conn = Connection::open_in_memory()?;
                needs_initial_sync = true;
                read_only_newer_version = true;
            } else {
                let mut needs_rebuild = user_version < GRAPH_DB_VERSION;
                if !needs_rebuild {
                    match schema::apply_additive_column_upgrades(&conn) {
                        Ok(()) => {}
                        Err(err) if is_sqlite_lock_error(&err) => return Err(err),
                        Err(_) => needs_rebuild = true,
                    }
                }
                if !needs_rebuild {
                    match schema::sqlite_schema_matches_current(&conn) {
                        Ok(true) => {}
                        Ok(false) => needs_rebuild = true,
                        Err(err) if is_sqlite_lock_error(&err) => return Err(err),
                        Err(_) => needs_rebuild = true,
                    }
                }
                if needs_rebuild {
                    // Legacy unversioned or schema-incompatible cache: drop DB + WAL/SHM and rebuild cleanly from Markdown.
                    drop(conn);
                    schema::remove_sqlite_with_sidecars(sqlite_path);
                    conn = Connection::open(sqlite_path)?;
                    conn.busy_timeout(Duration::from_millis(5000))?;
                    needs_initial_sync = true;
                }
            }
        }

        let db = Self {
            conn,
            needs_initial_sync,
            read_only_newer_version,
        };
        db.init_pragmas_and_schema()?;
        Ok(db)
    }

    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        let db = Self {
            conn,
            needs_initial_sync: false,
            read_only_newer_version: false,
        };
        db.init_pragmas_and_schema()?;
        Ok(db)
    }

    /// Opens an existing `.keystave/graph.sqlite` in SQLite read-only mode (`PRAGMA query_only = ON`)
    /// without running DDL or mutating WAL files so concurrent readers do not block on writer locks.
    pub fn open_read_only(sqlite_path: &Path) -> Result<Self> {
        if !sqlite_path.is_file() {
            return Err(KeystaveError::InvalidInput(format!(
                "Graph database does not exist yet: {}",
                sqlite_path.display()
            )));
        }
        let conn = Connection::open_with_flags(
            sqlite_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.execute_batch(
            "PRAGMA query_only = ON;
PRAGMA busy_timeout = 5000;",
        )?;
        let user_version: i32 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap_or(0);
        if user_version != GRAPH_DB_VERSION || !schema::sqlite_schema_matches_current(&conn)? {
            return Err(KeystaveError::InvalidInput(format!(
                "Read-only graph cache version or schema mismatch (user_version={user_version}, expected={GRAPH_DB_VERSION})"
            )));
        }
        Ok(Self {
            conn,
            needs_initial_sync: false,
            read_only_newer_version: false,
        })
    }

    pub fn connection(&self) -> &Connection {
        &self.conn
    }

    pub fn is_read_only_newer_version(&self) -> bool {
        self.read_only_newer_version
    }
}

pub(super) fn is_visible_at_time(
    as_of_time: Option<&str>,
    event_time: Option<&str>,
    recorded_at: &str,
) -> bool {
    let Some(scrubber) = as_of_time else {
        return true;
    };
    let scrubber = scrubber.trim();
    if scrubber.is_empty() {
        return true;
    }
    if recorded_at != DETERMINISTIC_EPOCH && recorded_at > scrubber {
        return false;
    }
    if let Some(et) = event_time {
        if !et.is_empty() && et > scrubber {
            return false;
        }
    }
    true
}

pub(super) fn compute_effective_status(
    as_of_time: Option<&str>,
    current_status: &str,
    invalidated_at: Option<&str>,
) -> String {
    let Some(scrubber) = as_of_time else {
        return current_status.to_string();
    };
    let scrubber = scrubber.trim();
    if scrubber.is_empty() {
        return current_status.to_string();
    }
    if let Some(inv) = invalidated_at {
        if !inv.is_empty() && inv <= scrubber {
            return "falsified".to_string();
        }
    }
    "active".to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault::Vault;

    #[test]
    fn open_read_only_reads_wal_db_without_locking_writer_and_checks_version() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let writer = Vault::init(tmp.path()).expect("init vault");
        let sqlite_path = tmp.path().join(".keystave").join("graph.sqlite");

        let reader = GraphDb::open_read_only(&sqlite_path).expect("open_read_only");
        let writer_ov = writer.overview().expect("writer overview");
        let reader_ov = reader.overview().expect("reader overview");
        assert_eq!(reader_ov.total_cases, writer_ov.total_cases);
        assert_eq!(reader_ov.active_nodes, writer_ov.active_nodes);

        let writer_recall = writer
            .recall(&RecallRequest::default())
            .expect("writer recall");
        let reader_recall = reader
            .recall(&RecallRequest::default())
            .expect("reader recall");
        assert_eq!(reader_recall.nodes.len(), writer_recall.nodes.len());

        drop(reader);
        drop(writer);

        let conn = Connection::open(&sqlite_path).expect("raw sqlite");
        conn.execute_batch("PRAGMA user_version = 99;")
            .expect("bump version");
        drop(conn);

        assert!(GraphDb::open_read_only(&sqlite_path).is_err());
    }
}
