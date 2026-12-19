//! Project-local vector cache. All schema, metadata, write transactions and
//! branch-aware reads of vectors.sqlite live here. No network I/O under a transaction.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OpenFlags, TransactionBehavior};

use crate::error::{KeystaveError, Result};

use super::codec::encode_unit_f16_le;
use super::documents::IndexableNodeDoc;

pub const VECTORS_DB_FILE: &str = "vectors.sqlite";
const VECTORS_DB_VERSION: i32 = 1;

#[derive(Debug, Clone)]
pub(super) struct StoredVectorMeta {
    pub(super) model_key: String,
    pub(super) text_hash: String,
    pub(super) dims: usize,
}

pub fn vectors_db_path(project_root: &Path) -> PathBuf {
    project_root.join(".keystave").join(VECTORS_DB_FILE)
}

pub(super) type VectorMetadata = HashMap<(String, String), StoredVectorMeta>;

/// Detect mixed dimensions under the same model key (e.g. an updated Ollama
/// model). Status and bulk sync must agree about which rows need replacing.
pub(super) fn dominant_dimensions(
    docs: &[IndexableNodeDoc],
    existing: &VectorMetadata,
    model_key: &str,
) -> Option<(usize, usize)> {
    let mut counts = HashMap::<usize, usize>::new();
    for doc in docs {
        if let Some(meta) = existing.get(&(doc.node_id.clone(), doc.branch_id.clone())) {
            if meta.model_key == model_key && meta.text_hash == doc.text_hash && meta.dims > 0 {
                *counts.entry(meta.dims).or_default() += 1;
            }
        }
    }
    counts
        .into_iter()
        .max_by_key(|&(dims, count)| (count, dims))
}

pub(super) struct VectorIndex(Connection);

impl VectorIndex {
    pub(super) fn open(project_root: &Path) -> Result<Self> {
        let ks_dir = project_root.join(".keystave");
        fs::create_dir_all(&ks_dir)?;
        let path = ks_dir.join(VECTORS_DB_FILE);
        let conn = Connection::open(&path)?;
        conn.busy_timeout(Duration::from_millis(5_000))?;
        let uv: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if uv > VECTORS_DB_VERSION {
            return Err(KeystaveError::InvalidInput(format!(
                "vectors.sqlite uses newer schema version {uv} (max supported {VECTORS_DB_VERSION})"
            )));
        }
        conn.execute_batch(
            r#"
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        CREATE TABLE IF NOT EXISTS node_vectors (
            node_id    TEXT NOT NULL,
            branch_id  TEXT NOT NULL DEFAULT 'main',
            tier       TEXT NOT NULL DEFAULT 'case',
            model_key  TEXT NOT NULL,
            text_hash  TEXT NOT NULL,
            dims       INTEGER NOT NULL,
            vector_f16 BLOB NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (node_id, branch_id)
        );
        CREATE INDEX IF NOT EXISTS idx_node_vectors_branch_model
            ON node_vectors(branch_id, model_key);
        PRAGMA user_version = 1;
        "#,
        )?;
        Ok(Self(conn))
    }

    pub(super) fn read_only(project_root: &Path) -> Result<Option<Self>> {
        let path = vectors_db_path(project_root);
        if !path.is_file() {
            return Ok(None);
        }
        let conn = Connection::open_with_flags(
            &path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.execute_batch("PRAGMA query_only = ON; PRAGMA busy_timeout = 5000;")?;
        let uv: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if uv != VECTORS_DB_VERSION {
            return Ok(None);
        }
        Ok(Some(Self(conn)))
    }

    pub(super) fn metadata(&self) -> Result<VectorMetadata> {
        let mut map = HashMap::new();
        let mut stmt = self.0.prepare_cached(
            "SELECT node_id, branch_id, model_key, text_hash, dims FROM node_vectors",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, usize>(4)?,
            ))
        })?;
        for row in rows {
            let (nid, bid, mkey, thash, dims) = row?;
            map.insert(
                (nid, bid),
                StoredVectorMeta {
                    model_key: mkey,
                    text_hash: thash,
                    dims,
                },
            );
        }
        Ok(map)
    }

    pub(super) fn write_batch(
        &mut self,
        model_key: &str,
        docs: &[IndexableNodeDoc],
        vectors: &[Vec<f32>],
    ) -> Result<()> {
        if docs.len() != vectors.len() {
            return Err(KeystaveError::InvalidInput(
                "Embedding batch size mismatch".into(),
            ));
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        {
            let mut stmt = tx.prepare_cached(
                "INSERT OR REPLACE INTO node_vectors (
                    node_id, branch_id, tier, model_key, text_hash, dims, vector_f16, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )?;
            for (doc, unit_vec) in docs.iter().zip(vectors) {
                stmt.execute(params![
                    doc.node_id,
                    doc.branch_id,
                    doc.tier,
                    model_key,
                    doc.text_hash,
                    unit_vec.len() as i64,
                    encode_unit_f16_le(unit_vec),
                    now,
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub(super) fn prune(
        &mut self,
        existing: &VectorMetadata,
        desired: &HashSet<(String, String)>,
    ) -> Result<usize> {
        let mut stale = existing
            .keys()
            .filter(|key| !desired.contains(*key))
            .peekable();
        if stale.peek().is_none() {
            return Ok(0);
        }
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut deleted = 0;
        {
            let mut stmt = tx
                .prepare_cached("DELETE FROM node_vectors WHERE node_id = ?1 AND branch_id = ?2")?;
            for (node, branch) in stale {
                deleted += stmt.execute(params![node, branch])?;
            }
        }
        tx.commit()?;
        Ok(deleted)
    }

    pub(super) fn candidates(
        &self,
        branch: &str,
        model_key: &str,
        dims: usize,
        eligible: &HashSet<String>,
        active_hashes: &HashMap<String, String>,
    ) -> Result<BTreeMap<String, Vec<u8>>> {
        let mut candidates = BTreeMap::new();
        let mut stmt = self.0.prepare_cached(
            "SELECT node_id, text_hash, vector_f16, branch_id = ?1 FROM node_vectors
             WHERE branch_id IN ('main', ?1) AND model_key = ?2 AND dims = ?3",
        )?;
        // A branch row replaces a matching mainline row, irrespective of row order.
        let mut rows = stmt.query(params![branch, model_key, dims])?;
        while let Some(row) = rows.next()? {
            let node: String = row.get(0)?;
            if !eligible.contains(&node)
                || active_hashes.get(&node) != Some(&row.get::<_, String>(1)?)
            {
                continue;
            }
            if row.get::<_, bool>(3)? || !candidates.contains_key(&node) {
                candidates.insert(node, row.get(2)?);
            }
        }
        Ok(candidates)
    }
}
