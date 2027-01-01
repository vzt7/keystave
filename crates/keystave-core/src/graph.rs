use std::fs;
use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, TransactionBehavior};

use crate::error::{KeystaveError, Result};
use crate::format_versions::GRAPH_DB_VERSION;

mod cascade;
mod history;
mod mutations;
mod overview;
mod promotion;
mod recall;
mod schema;
mod sync;
mod types;
mod undo_blocks;
mod what_if;

pub use history::StatusChange;
pub(crate) use history::{is_visible_at_time, status_at};
pub(crate) use mutations::is_external_mcp;
pub use promotion::{WhatIfStepPreview, WhatIfStepReference};
pub use recall::RecallSeedProvider;
pub(crate) use types::MutationFiles;
pub use types::{
    BranchWhatIfRequest, BranchWhatIfResponse, EntityStat, EntityTrajectoryPoint,
    ExternalRecallSeed, InvalidateRequest, InvalidateResponse, MatchedPrinciple,
    MutationCanvasTarget, MutationFileSnapshot, MutationRecord, OverviewResponse, ProjectSummary,
    RecallRequest, RecallResponse, RecallVaultHints, RecalledEdge, RecalledNode,
    RelatedCaseSummary, RevalidateRequest, RevalidateResponse, SchemaFinding, SourceFileSummary,
    SourceInventorySummary, SourceMove, SourceRecallHit, UnclassifiedKindUse, WhatIfBranchDetail,
};

pub const MAIN_BRANCH: &str = "main";
pub(super) const DETERMINISTIC_EPOCH: &str = "1970-01-01T00:00:00Z";

/// Project-local commit sequence. Each domain remembers the last generation that
/// affected it. A history clear and a note save do not require a new graph layout.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ProjectRevision {
    pub generation: u64,
    pub graph: u64,
    pub files: u64,
    /// Resolved mode used to classify the shared graph, including local overrides.
    pub mode_hash: Option<[u8; 32]>,
}

pub struct GraphDb {
    pub(crate) conn: Connection,
    pub(crate) read_only_newer_version: bool,
}

impl GraphDb {
    /// Inspect the current file without creating it or running migrations.
    pub(crate) fn file_uses_newer_version(path: &Path) -> Result<bool> {
        if !path.try_exists()? {
            return Ok(false);
        }
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        Self::uses_newer_version(&conn)
    }

    fn uses_newer_version(conn: &Connection) -> Result<bool> {
        let version: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        Ok(version > GRAPH_DB_VERSION)
    }

    pub fn open(sqlite_path: &Path) -> Result<Self> {
        let mut db = Self::connect(sqlite_path)?;
        if !db.read_only_newer_version && db.needs_index_rebuild()? {
            let tx = db
                .conn
                .transaction_with_behavior(TransactionBehavior::Immediate)?;
            schema::reset_derived_schema(&tx)?;
            tx.commit()?;
        }
        Ok(db)
    }

    /// Opening a vault defers schema replacement until Markdown replay can join the same
    /// transaction. Never unlink a potentially live SQLite file or its WAL to fix a cache.
    pub(crate) fn connect(sqlite_path: &Path) -> Result<Self> {
        if let Some(parent) = sqlite_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(sqlite_path)?;
        conn.busy_timeout(Duration::from_millis(5000))?;
        if Self::uses_newer_version(&conn)? {
            return Self::read_only_projection();
        }
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;",
        )?;
        Ok(Self {
            conn,
            read_only_newer_version: false,
        })
    }

    pub(crate) fn needs_index_rebuild(&mut self) -> Result<bool> {
        let version = schema::writable_version(&self.conn)?;
        if version < GRAPH_DB_VERSION {
            return Ok(true);
        }
        // Already-current databases never need a writer lock. Only commit an additive
        // upgrade if it fixes the entire schema, otherwise replay Markdown atomically.
        if schema::sqlite_schema_matches_current(&self.conn)? {
            return Ok(false);
        }
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        schema::writable_version(&tx)?;
        schema::apply_additive_column_upgrades(&tx)?;
        if !schema::sqlite_schema_matches_current(&tx)? {
            return Ok(true);
        }
        tx.commit()?;
        Ok(false)
    }

    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch("PRAGMA foreign_keys = ON;")?;
        schema::reset_derived_schema(&conn)?;
        Ok(Self {
            conn,
            read_only_newer_version: false,
        })
    }

    pub(crate) fn read_only_projection() -> Result<Self> {
        let mut db = Self::open_in_memory()?;
        db.read_only_newer_version = true;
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
        let user_version: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if user_version != GRAPH_DB_VERSION || !schema::sqlite_schema_readable(&conn)? {
            return Err(KeystaveError::InvalidInput(format!(
                "Read-only graph cache version or schema mismatch (user_version={user_version}, expected={GRAPH_DB_VERSION})"
            )));
        }
        Ok(Self {
            conn,
            read_only_newer_version: false,
        })
    }

    pub fn project_revision(&self) -> Result<ProjectRevision> {
        Ok(self
            .conn
            .prepare_cached(
                "SELECT generation, graph, files,
                    (SELECT projection_hash FROM branches WHERE branch_id = 'main')
             FROM project_revision WHERE id = 1",
            )?
            .query_row([], |row| {
                Ok(ProjectRevision {
                    generation: row.get(0)?,
                    graph: row.get(1)?,
                    files: row.get(2)?,
                    mode_hash: row.get(3)?,
                })
            })?)
    }

    pub(crate) fn advance_project_revision(&self, graph: bool, files: bool) -> Result<()> {
        let updated = self
            .conn
            .prepare_cached(
                "UPDATE project_revision SET generation = generation + 1,
                graph = CASE WHEN ?1 THEN generation + 1 ELSE graph END,
                files = CASE WHEN ?2 THEN generation + 1 ELSE files END
             WHERE id = 1",
            )?
            .execute([graph, files])?;
        if updated != 1 {
            return Err(KeystaveError::InvalidInput(
                "Missing project revision".into(),
            ));
        }
        Ok(())
    }

    pub fn connection(&self) -> &Connection {
        &self.conn
    }

    pub fn is_read_only_newer_version(&self) -> bool {
        self.read_only_newer_version
    }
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
