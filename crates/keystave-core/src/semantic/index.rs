//! Project-local vector cache. All schema, metadata, write transactions and
//! branch-aware reads of vectors.sqlite live here. No network I/O under a transaction.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OpenFlags, TransactionBehavior};

use crate::error::{KeystaveError, Result};

use super::codec::append_unit_f16_le;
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

/// One row per node, with consecutive unit vectors of the same dimension.
/// A single-window row has exactly the legacy encoding. A node spanning
/// multiple provider requests is published only after all windows succeeded.
pub(super) struct NodeVectors {
    pub(super) dims: usize,
    pub(super) blobs: Vec<Vec<u8>>,
}

impl NodeVectors {
    pub(super) fn pack(docs: &[IndexableNodeDoc], vectors: &[Vec<f32>]) -> Result<Self> {
        let dims = vectors.first().map_or(0, Vec::len);
        let count: usize = docs.iter().map(|d| d.chunks.len()).sum();
        if dims == 0 || count != vectors.len() || vectors.iter().any(|v| v.len() != dims) {
            return Err(KeystaveError::InvalidInput(
                "Inconsistent embedding count or dimensions across node chunks".into(),
            ));
        }
        let mut rows = vectors.iter();
        let blobs = docs
            .iter()
            .map(|doc| {
                let mut blob = Vec::with_capacity(doc.chunks.len() * dims * 2);
                for vector in rows.by_ref().take(doc.chunks.len()) {
                    append_unit_f16_le(&mut blob, vector);
                }
                blob
            })
            .collect();
        Ok(Self { dims, blobs })
    }
}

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
        Self::open_path(&ks_dir.join(VECTORS_DB_FILE), OpenFlags::default())
    }

    fn open_path(path: &Path, flags: OpenFlags) -> Result<Self> {
        let conn = Connection::open_with_flags(path, flags)?;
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
        vectors: &NodeVectors,
    ) -> Result<()> {
        if docs.len() != vectors.blobs.len() {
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
            for (doc, blob) in docs.iter().zip(&vectors.blobs) {
                stmt.execute(params![
                    doc.node_id,
                    doc.branch_id,
                    doc.tier,
                    model_key,
                    doc.text_hash,
                    vectors.dims as i64,
                    blob,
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

/// Project-local organizer cache. The host supplies already scoped point bodies
/// and a multi-window encoder (`Vec<Vec<f32>>` per point). Sharing the graph
/// index format, but not its file, keeps an optional provider rebuild from
/// evicting the local organizer model or vice versa.
pub fn index_organizer_points(
    root: &Path,
    model: &str,
    width: usize,
    inputs: Vec<(String, String)>,
    mut encode: impl FnMut(&str) -> anyhow::Result<Vec<Vec<f32>>>,
    mut progress: impl FnMut(usize) -> bool,
) -> anyhow::Result<HashMap<String, Vec<Vec<f32>>>> {
    use super::codec::{decode_unit_f16_le, normalize_unit_f32};
    use crate::graph::MAIN_BRANCH;
    use anyhow::ensure;

    ensure!(width > 0, "Organizer embedding width must be positive");
    ensure!(progress(0), "Index cancelled");
    let mut index = VectorIndex::open_path(
        &root
            .canonicalize()?
            .join(".keystave/organizer-vectors.sqlite"),
        OpenFlags::default() | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    let existing = index.metadata()?;
    let docs: Vec<_> = inputs
        .into_iter()
        .map(|(id, text)| IndexableNodeDoc::local_point(id, text))
        .collect();
    let hashes = docs
        .iter()
        .map(|d| (d.node_id.clone(), d.text_hash.clone()))
        .collect::<HashMap<_, _>>();
    let ids = hashes.keys().cloned().collect();
    let stride = width
        .checked_mul(2)
        .ok_or_else(|| anyhow::anyhow!("Organizer embedding width overflow"))?;
    let mut rows: HashMap<String, Vec<Vec<f32>>> = HashMap::new();
    for (id, blob) in index.candidates(MAIN_BRANCH, model, width, &ids, &hashes)? {
        if blob.is_empty() || !blob.len().is_multiple_of(stride) {
            continue;
        }
        if let Some(windows) = blob
            .chunks_exact(stride)
            .map(decode_unit_f16_le)
            .collect::<Option<Vec<_>>>()
        {
            rows.insert(id, windows);
        }
    }
    ensure!(progress(rows.len()), "Index cancelled");
    let desired = ids
        .into_iter()
        .map(|id| (id, MAIN_BRANCH.to_owned()))
        .collect();
    let missing = docs
        .into_iter()
        .filter(|d| !rows.contains_key(&d.node_id))
        .collect::<Vec<_>>();
    for batch in missing.chunks(32) {
        let mut blobs = Vec::with_capacity(batch.len());
        for doc in batch {
            ensure!(progress(rows.len() + blobs.len()), "Index cancelled");
            let windows = encode(&doc.chunks[0])?;
            ensure!(!windows.is_empty(), "Empty organizer embedding windows");
            let mut blob = Vec::with_capacity(windows.len() * stride);
            for v in &windows {
                ensure!(v.len() == width, "Unexpected organizer embedding width");
                let unit = normalize_unit_f32(v)?;
                append_unit_f16_le(&mut blob, &unit);
            }
            blobs.push(blob);
        }
        ensure!(progress(rows.len() + blobs.len()), "Index cancelled");
        let packed = NodeVectors { dims: width, blobs };
        index.write_batch(model, batch, &packed)?;
        for (doc, blob) in batch.iter().zip(&packed.blobs) {
            let windows = blob
                .chunks_exact(stride)
                .map(decode_unit_f16_le)
                .collect::<Option<Vec<_>>>()
                .ok_or_else(|| anyhow::anyhow!("Invalid local vector"))?;
            rows.insert(doc.node_id.clone(), windows);
        }
    }
    ensure!(progress(rows.len()), "Index cancelled");
    index.prune(&existing, &desired)?;
    Ok(rows)
}
