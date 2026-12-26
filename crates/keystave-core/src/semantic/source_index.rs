//! Optional project-local vector cache for free-form `sources/` documents.
//!
//! Source chunks intentionally live in a separate SQLite file from the graph node vectors.
//! A source row stores only the embedding and stable citation metadata. The source text remains
//! in the project's source file and is read through the normal document API when a caller needs
//! to display a result.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[cfg(any(target_os = "macos", target_os = "linux"))]
use rustix::fs::{flock, FlockOperation};
#[cfg(target_os = "windows")]
use std::os::windows::io::AsRawHandle;
#[cfg(target_os = "windows")]
use windows_sys::Win32::Storage::FileSystem::{LockFileEx, UnlockFileEx, LOCKFILE_EXCLUSIVE_LOCK};
#[cfg(target_os = "windows")]
use windows_sys::Win32::System::IO::OVERLAPPED;

use rusqlite::{params, Connection, OpenFlags, TransactionBehavior};
use serde::{Deserialize, Serialize};

use crate::error::{KeystaveError, Result};
use crate::vault::{scan_source_tree, Vault};

use super::client::EmbeddingClient;
use super::codec::{dot_unit_f32_f16_le, encode_unit_f16_le};
use super::config::{SemanticConfigOverride, MAX_SEMANTIC_MIN_SCORE, MAX_SEMANTIC_TOP_K};
use super::{split_embedding_text_with_limit, EMBEDDING_CHUNK_CHARS, EMBED_BATCH_SIZE};

/// The source index is deliberately separate from graph vectors so enabling it cannot alter
/// graph recall or graph-cache migration behavior.
pub const SOURCE_VECTORS_DB_FILE: &str = "source-vectors.sqlite";
const SOURCE_VECTORS_DB_VERSION: i32 = 1;
const SOURCE_CHUNK_OVERLAP_LINES: usize = 5;
const SOURCE_SYNC_LOCK_FILE: &str = "source-vectors.sqlite.lock";

fn source_sync_lock() -> &'static Mutex<()> {
    // Keep the scan, embedding and prune phases of a source sync together. Without one
    // process-wide guard, two callers can scan different revisions and let the older caller
    // prune or overwrite rows written by the newer caller. The desktop scheduler also has an
    // outer I/O lock, while this guard protects direct library and CLI callers.
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(Mutex::default)
}

struct SourceSyncFileLock {
    file: File,
}

impl SourceSyncFileLock {
    fn acquire(project_root: &Path) -> Result<Self> {
        let lock_path = project_root.join(".keystave").join(SOURCE_SYNC_LOCK_FILE);
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(lock_path)?;
        lock_source_sync_file(&file)?;
        Ok(Self { file })
    }
}

impl Drop for SourceSyncFileLock {
    fn drop(&mut self) {
        unlock_source_sync_file(&self.file);
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn lock_source_sync_file(file: &File) -> std::io::Result<()> {
    flock(file, FlockOperation::LockExclusive)
        .map_err(|err| std::io::Error::from_raw_os_error(err.raw_os_error()))
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn unlock_source_sync_file(file: &File) {
    let _ = flock(file, FlockOperation::Unlock);
}

#[cfg(target_os = "windows")]
fn lock_source_sync_file(file: &File) -> std::io::Result<()> {
    let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
    let result = unsafe {
        LockFileEx(
            file.as_raw_handle() as _,
            LOCKFILE_EXCLUSIVE_LOCK,
            0,
            1,
            0,
            &mut overlapped,
        )
    };
    if result == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(target_os = "windows")]
fn unlock_source_sync_file(file: &File) {
    let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
    unsafe {
        let _ = UnlockFileEx(file.as_raw_handle() as _, 0, 1, 0, &mut overlapped);
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
fn lock_source_sync_file(_file: &File) -> std::io::Result<()> {
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
fn unlock_source_sync_file(_file: &File) {}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SourceChunk {
    pub rel_path: String,
    pub chunk_id: String,
    pub line_start: usize,
    pub line_end: usize,
    pub text: String,
    pub text_hash: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct SourceSyncStats {
    pub total_files: usize,
    pub total_chunks: usize,
    pub indexed_chunks: usize,
    pub embedded_now: usize,
    pub deleted_stale: usize,
    pub cancelled: bool,
}

/// A source hit keeps the logical path and 1-based inclusive line range required to cite the
/// original source file. The snippet is intentionally omitted because source text can change
/// between indexing and recall and should be read from disk at citation time.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SourceVectorHit {
    pub rel_path: String,
    pub line_start: usize,
    pub line_end: usize,
    pub score: f32,
}

#[derive(Debug, Clone)]
struct StoredSourceVectorMeta {
    model_key: String,
    text_hash: String,
    dims: usize,
}

type SourceVectorMetadata = HashMap<(String, String), StoredSourceVectorMeta>;
type SourceChunkHashes = HashMap<String, (usize, usize, String)>;
type CurrentSourceChunkMap = HashMap<String, Option<SourceChunkHashes>>;

#[derive(Debug)]
struct SourceVectorCandidate {
    rel_path: String,
    chunk_id: String,
    line_start: usize,
    line_end: usize,
    text_hash: String,
    vector_f16: Vec<u8>,
}

/// Deterministically chunks source text into line-addressable windows. Every chunk has a stable
/// id within a file and a content hash, allowing sync to skip unchanged rows while preserving
/// path and line references in recall responses.
pub fn chunk_source_text(rel_path: &str, text: &str) -> Vec<SourceChunk> {
    chunk_source_text_with_limit(rel_path, text, EMBEDDING_CHUNK_CHARS)
}

fn chunk_source_text_with_limit(
    rel_path: &str,
    text: &str,
    max_chunk_chars: usize,
) -> Vec<SourceChunk> {
    let max_chunk_chars = max_chunk_chars.max(1);
    let overlap_chars = if max_chunk_chars == EMBEDDING_CHUNK_CHARS {
        super::EMBEDDING_OVERLAP_CHARS
    } else {
        (max_chunk_chars / 20).max(16).min(max_chunk_chars / 2)
    };
    let lines: Vec<&str> = text.lines().collect();
    if lines.is_empty() {
        return Vec::new();
    }

    let mut chunks = Vec::new();
    let mut start = 0usize;
    while start < lines.len() {
        let mut end = start;
        let mut chars = 0usize;
        while end < lines.len() {
            let line_len = lines[end].chars().take(max_chunk_chars + 1).count();
            let separator = usize::from(end > start);
            if end > start && chars + separator + line_len > max_chunk_chars {
                break;
            }
            chars += separator + line_len;
            end += 1;
            if chars >= max_chunk_chars {
                break;
            }
        }
        let line_start = start + 1;
        let line_end = end;
        let mut append = |chunk_id: String, text: String| {
            if text.trim().is_empty() {
                return;
            }
            chunks.push(SourceChunk {
                rel_path: rel_path.to_string(),
                chunk_id,
                line_start,
                line_end,
                text_hash: blake3::hash(text.as_bytes()).to_hex().to_string(),
                text,
            });
        };
        if chars > max_chunk_chars {
            // A single line can span many vectors. Keep its citation intact and
            // distinguish parts from the old unsplit row during incremental sync.
            for (part, window) in
                split_embedding_text_with_limit(lines[start], max_chunk_chars, overlap_chars)
                    .into_iter()
                    .enumerate()
            {
                append(format!("{line_start}-{line_end}:{part}"), window.to_owned());
            }
        } else {
            append(
                format!("{line_start}-{line_end}"),
                lines[start..end].join("\n"),
            );
        }
        if end >= lines.len() {
            break;
        }
        // Avoid emitting repeatedly shorter suffixes of an already indexed
        // paragraph when there is no room to share a window with the next line.
        if lines[end].chars().nth(max_chunk_chars - 1).is_some() {
            start = end;
        } else {
            let overlap = SOURCE_CHUNK_OVERLAP_LINES.min(end.saturating_sub(start + 1));
            start = end - overlap;
        }
    }
    chunks
}

pub fn source_vectors_db_path(project_root: &Path) -> PathBuf {
    project_root.join(".keystave").join(SOURCE_VECTORS_DB_FILE)
}

struct SourceVectorIndex(Connection);

impl SourceVectorIndex {
    fn open(project_root: &Path) -> Result<Self> {
        let ks_dir = project_root.join(".keystave");
        fs::create_dir_all(&ks_dir)?;
        let conn = Connection::open(ks_dir.join(SOURCE_VECTORS_DB_FILE))?;
        conn.busy_timeout(Duration::from_millis(5_000))?;
        let uv: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if uv > SOURCE_VECTORS_DB_VERSION {
            return Err(KeystaveError::InvalidInput(format!(
                "source-vectors.sqlite uses newer schema version {uv} (max supported {SOURCE_VECTORS_DB_VERSION})"
            )));
        }
        conn.execute_batch(
            r#"
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        CREATE TABLE IF NOT EXISTS source_chunks (
            rel_path    TEXT NOT NULL,
            chunk_id    TEXT NOT NULL,
            line_start  INTEGER NOT NULL,
            line_end    INTEGER NOT NULL,
            model_key   TEXT NOT NULL,
            text_hash   TEXT NOT NULL,
            dims        INTEGER NOT NULL,
            vector_f16  BLOB NOT NULL,
            updated_at  INTEGER NOT NULL,
            PRIMARY KEY (rel_path, chunk_id)
        );
        CREATE INDEX IF NOT EXISTS idx_source_chunks_model
            ON source_chunks(model_key, dims);
        PRAGMA user_version = 1;
        "#,
        )?;
        Ok(Self(conn))
    }

    fn read_only(project_root: &Path) -> Result<Option<Self>> {
        let path = source_vectors_db_path(project_root);
        if !path.is_file() {
            return Ok(None);
        }
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.execute_batch("PRAGMA query_only = ON; PRAGMA busy_timeout = 5000;")?;
        let uv: i32 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if uv != SOURCE_VECTORS_DB_VERSION {
            return Ok(None);
        }
        Ok(Some(Self(conn)))
    }

    fn metadata(&self) -> Result<SourceVectorMetadata> {
        let mut map = HashMap::new();
        let mut stmt = self.0.prepare_cached(
            "SELECT rel_path, chunk_id, model_key, text_hash, dims FROM source_chunks",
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
            let (rel_path, chunk_id, model_key, text_hash, dims) = row?;
            map.insert(
                (rel_path, chunk_id),
                StoredSourceVectorMeta {
                    model_key,
                    text_hash,
                    dims,
                },
            );
        }
        Ok(map)
    }

    fn write_batch(
        &mut self,
        model_key: &str,
        chunks: &[SourceChunk],
        vectors: &[Vec<f32>],
    ) -> Result<()> {
        if chunks.len() != vectors.len() {
            return Err(KeystaveError::InvalidInput(
                "Embedding batch size mismatch for source chunks".into(),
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
                "INSERT OR REPLACE INTO source_chunks (
                    rel_path, chunk_id, line_start, line_end, model_key, text_hash,
                    dims, vector_f16, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            )?;
            for (chunk, unit_vec) in chunks.iter().zip(vectors) {
                stmt.execute(params![
                    chunk.rel_path,
                    chunk.chunk_id,
                    chunk.line_start as i64,
                    chunk.line_end as i64,
                    model_key,
                    chunk.text_hash,
                    unit_vec.len() as i64,
                    encode_unit_f16_le(unit_vec),
                    now,
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    fn prune(
        &mut self,
        existing: &SourceVectorMetadata,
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
            let mut stmt = tx.prepare_cached(
                "DELETE FROM source_chunks WHERE rel_path = ?1 AND chunk_id = ?2",
            )?;
            for (rel_path, chunk_id) in stale {
                deleted += stmt.execute(params![rel_path, chunk_id])?;
            }
        }
        tx.commit()?;
        Ok(deleted)
    }

    fn candidates(&self, model_key: &str, dims: usize) -> Result<Vec<SourceVectorCandidate>> {
        let mut stmt = self.0.prepare_cached(
            "SELECT rel_path, line_start, line_end, text_hash, vector_f16, chunk_id
             FROM source_chunks WHERE model_key = ?1 AND dims = ?2",
        )?;
        let rows = stmt.query_map(params![model_key, dims as i64], |r| {
            Ok(SourceVectorCandidate {
                rel_path: r.get(0)?,
                line_start: r.get::<_, usize>(1)?,
                line_end: r.get::<_, usize>(2)?,
                text_hash: r.get(3)?,
                vector_f16: r.get(4)?,
                chunk_id: r.get(5)?,
            })
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(Into::into)
    }

    /// Separate index seeks distinguish an empty vault from a partial or
    /// completed provider change without scanning the stored vectors.
    fn model_coverage(&self, model_key: &str) -> Result<(bool, bool)> {
        Ok(self.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM source_chunks WHERE model_key = ?1),
                    EXISTS(SELECT 1 FROM source_chunks WHERE model_key < ?1)
                 OR EXISTS(SELECT 1 FROM source_chunks WHERE model_key > ?1)",
            [model_key],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?)
    }
}

fn collect_source_chunks(
    project_root: &Path,
    max_chunk_chars: usize,
) -> Result<(usize, Vec<SourceChunk>)> {
    let scan = scan_source_tree(project_root)?;
    let total_files = scan.files.len();
    let mut chunks = Vec::new();
    for rel_path in scan.files {
        let abs_path = Vault::resolve_rel_path_in_root(project_root, &rel_path)?;
        let text = match fs::read_to_string(abs_path) {
            Ok(text) => text,
            // An undecodable Markdown file contributes no current windows.
            // Successful sync prunes any rows from its last valid version.
            Err(err) if err.kind() == std::io::ErrorKind::InvalidData => continue,
            Err(err) => return Err(err.into()),
        };
        chunks.extend(chunk_source_text_with_limit(
            &rel_path,
            &text,
            max_chunk_chars,
        ));
    }
    Ok((total_files, chunks))
}

/// Syncs the opt-in `sources/` chunk index. The caller supplies the project-level opt-in so a
/// project setting can disable this independent cache without changing graph semantic recall.
pub fn sync_source_vectors(
    project_root: &Path,
    ks_home: &Path,
    index_enabled: bool,
    override_cfg: Option<&SemanticConfigOverride>,
    force_rebuild: bool,
    cancel_flag: Option<&AtomicBool>,
) -> Result<SourceSyncStats> {
    if !index_enabled
        || super::config::is_untrusted_project_ks_home(ks_home, Some(project_root))
        || !super::config::source_index_consent_granted(ks_home, project_root)
    {
        return Ok(SourceSyncStats::default());
    }
    let _sync_guard = source_sync_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let Some(client) = EmbeddingClient::for_project(project_root, ks_home, override_cfg)? else {
        return Err(KeystaveError::InvalidInput(
            "Semantic recall plugin (ext.semantic-recall) is disabled".to_string(),
        ));
    };
    // A queued source sync may run after the user has switched off this project.
    if !client.config().index_sources {
        return Ok(SourceSyncStats::default());
    }
    let client = client.for_source();
    if super::documents::project_read_only(project_root)? {
        return Err(KeystaveError::InvalidInput(
            "Project was written by a newer version of Keystave and is read-only".to_string(),
        ));
    }
    // The process-local guard above coalesces callers in one process. Keep the same critical
    // section across independent Keystave processes with an advisory lock beside the derived DB.
    let _file_lock = SourceSyncFileLock::acquire(project_root)?;
    let cancelled =
        || cancel_flag.is_some_and(|f| f.load(Ordering::Relaxed)) || !client.settings_current();
    let profile = client.config().model_profile();
    let (total_files, chunks) = collect_source_chunks(project_root, profile.max_chunk_chars)?;
    let total_chunks = chunks.len();
    if cancelled() {
        return Ok(SourceSyncStats {
            total_files,
            total_chunks,
            cancelled: true,
            ..Default::default()
        });
    }

    if total_chunks > 0 {
        if let Err(err) = client.prepare_for_sync(cancel_flag) {
            if !cancelled() {
                return Err(err);
            }
        }
    }
    let mut index = SourceVectorIndex::open(project_root)?;
    let model_key = client.config().model_key();
    let existing = index.metadata()?;
    let desired_keys: HashSet<_> = chunks
        .iter()
        .map(|c| (c.rel_path.clone(), c.chunk_id.clone()))
        .collect();
    let pending = if force_rebuild {
        chunks
    } else {
        chunks
            .into_iter()
            .filter(|chunk| {
                !existing
                    .get(&(chunk.rel_path.clone(), chunk.chunk_id.clone()))
                    .is_some_and(|meta| {
                        meta.model_key == model_key
                            && meta.text_hash == chunk.text_hash
                            && meta.dims > 0
                    })
            })
            .collect()
    };
    let skipped = total_chunks.saturating_sub(pending.len());
    let mut embedded_now = 0;
    for batch in pending.chunks(EMBED_BATCH_SIZE) {
        if cancelled() {
            break;
        }
        let texts = batch.iter().map(|c| c.text.clone()).collect::<Vec<_>>();
        let vectors = match client.embed_documents_for_sync(&texts, cancel_flag) {
            Ok(vectors) => vectors,
            // The transport also checks individual legacy requests inside a
            // batch. A settings change cancels the sync without pruning.
            Err(_) if cancelled() => break,
            Err(err) => return Err(err),
        };
        if cancelled() {
            break;
        }
        index.write_batch(&model_key, batch, &vectors)?;
        embedded_now += batch.len();
    }
    let cancelled = cancelled();
    let deleted_stale = if cancelled {
        0
    } else {
        index.prune(&existing, &desired_keys)?
    };
    Ok(SourceSyncStats {
        total_files,
        total_chunks,
        indexed_chunks: skipped + embedded_now,
        embedded_now,
        deleted_stale,
        cancelled,
    })
}

/// Searches the opt-in source chunk index and returns stable path/line citations. Source text is
/// never returned from SQLite, so callers can reread the current file before displaying a hit.
pub fn search_source_vectors(
    project_root: &Path,
    ks_home: &Path,
    index_enabled: bool,
    query: &str,
    limit_override: Option<usize>,
    min_score_override: Option<f64>,
    override_cfg: Option<&SemanticConfigOverride>,
) -> Result<Vec<SourceVectorHit>> {
    if !index_enabled
        || super::config::is_untrusted_project_ks_home(ks_home, Some(project_root))
        || !super::config::source_index_consent_granted(ks_home, project_root)
        || query.trim().is_empty()
    {
        return Ok(Vec::new());
    }
    let Some(index) = SourceVectorIndex::read_only(project_root)? else {
        return Ok(Vec::new());
    };
    search_source_index(
        &index,
        project_root,
        ks_home,
        query,
        limit_override,
        min_score_override,
        override_cfg,
    )
}

/// HTTP MCP can target inactive projects with no graph nodes or watcher.
/// Request a background pass independently of graph catch-up, and never
/// provision model files or contact a provider for an unusable index here.
pub(super) fn prefetch_source_vectors(
    project_root: &Path,
    ks_home: &Path,
    query: &str,
) -> Result<(Vec<SourceVectorHit>, bool)> {
    let cfg = super::config::load_semantic_config(ks_home, Some(project_root));
    if !cfg.enabled || !cfg.index_sources || query.is_empty() {
        return Ok((Vec::new(), false));
    }
    let can_sync = || {
        cfg.can_auto_index(ks_home)
            && matches!(super::documents::project_read_only(project_root), Ok(false))
    };
    let Some(index) = SourceVectorIndex::read_only(project_root)? else {
        // Never replace an existing index with an unknown schema version.
        return Ok((
            Vec::new(),
            !source_vectors_db_path(project_root).is_file() && can_sync(),
        ));
    };
    let (current, stale) = index.model_coverage(&cfg.model_key())?;
    let missing = cfg.provider == super::SemanticProviderKind::Builtin
        && crate::embedding::local_model_state(ks_home) != "ready";
    let needs_sync = (stale || (current && missing)) && can_sync();
    let hits = if current && !missing {
        search_source_index(&index, project_root, ks_home, query, None, None, None)
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    Ok((hits, needs_sync))
}

fn search_source_index(
    index: &SourceVectorIndex,
    project_root: &Path,
    ks_home: &Path,
    query: &str,
    limit_override: Option<usize>,
    min_score_override: Option<f64>,
    override_cfg: Option<&SemanticConfigOverride>,
) -> Result<Vec<SourceVectorHit>> {
    let Some(client) = EmbeddingClient::for_project(project_root, ks_home, override_cfg)? else {
        return Ok(Vec::new());
    };
    if !client.config().index_sources || client.local_model_missing() {
        return Ok(Vec::new());
    }
    let client = client.for_source();
    let profile = client.config().model_profile();
    let mut seen = HashSet::new();
    let queries: Vec<_> = split_embedding_text_with_limit(
        query.trim(),
        profile.max_chunk_chars,
        profile.overlap_chars(),
    )
    .into_iter()
    .filter(|chunk| !chunk.trim().is_empty() && seen.insert(*chunk))
    .map(str::to_owned)
    .collect();
    let vectors = client.embed_queries_for_recall(&queries)?;
    let Some(query_vec) = vectors.first() else {
        return Ok(Vec::new());
    };
    let model_key = client.config().model_key();
    let limit = limit_override
        .unwrap_or(client.config().top_k)
        .clamp(1, MAX_SEMANTIC_TOP_K);
    let min_score = min_score_override
        .unwrap_or(client.config().min_score)
        .clamp(-MAX_SEMANTIC_MIN_SCORE, MAX_SEMANTIC_MIN_SCORE);
    let mut candidates = index
        .candidates(&model_key, query_vec.len())?
        .into_iter()
        .map(|candidate| {
            let score = vectors
                .iter()
                .map(|v| dot_unit_f32_f16_le(v, &candidate.vector_f16))
                .fold(f32::NEG_INFINITY, f32::max);
            (candidate, score)
        })
        .filter(|(_, score)| min_score <= f64::from(*score))
        .collect::<Vec<_>>();
    candidates.sort_by(|(a, a_score), (b, b_score)| {
        b_score
            .total_cmp(a_score)
            .then_with(|| a.rel_path.cmp(&b.rel_path))
            .then_with(|| a.line_start.cmp(&b.line_start))
            .then_with(|| a.line_end.cmp(&b.line_end))
    });

    // Watcher-triggered sync is asynchronous. Verify the stored chunk hash against the current
    // source file so changed or deleted notes cannot surface stale line citations in that window.
    let mut current_chunks = CurrentSourceChunkMap::new();
    let mut hits = Vec::with_capacity(limit);
    let mut cited = HashSet::new();
    for (candidate, score) in candidates {
        if hits.len() >= limit {
            break;
        }
        let chunks = current_chunks
            .entry(candidate.rel_path.clone())
            .or_insert_with(|| {
                let Ok(abs_path) =
                    Vault::resolve_rel_path_in_root(project_root, &candidate.rel_path)
                else {
                    return None;
                };
                let Ok(text) = fs::read_to_string(abs_path) else {
                    return None;
                };
                Some(
                    chunk_source_text_with_limit(
                        &candidate.rel_path,
                        &text,
                        profile.max_chunk_chars,
                    )
                    .into_iter()
                    .map(|c| (c.chunk_id, (c.line_start, c.line_end, c.text_hash)))
                    .collect(),
                )
            });
        if chunks
            .as_ref()
            .and_then(|map| map.get(&candidate.chunk_id))
            .is_some_and(|(start, end, hash)| {
                *start == candidate.line_start
                    && *end == candidate.line_end
                    && *hash == candidate.text_hash
            })
            // Multiple windows of the same long line count as one citation.
            // Only a verified current hit can claim the slot, highest score first.
            && cited.insert((candidate.rel_path.clone(), candidate.line_start, candidate.line_end))
        {
            hits.push(SourceVectorHit {
                rel_path: candidate.rel_path,
                line_start: candidate.line_start,
                line_end: candidate.line_end,
                score,
            });
        }
    }
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunks_keep_one_based_line_ranges_and_hashes() {
        let chunks = chunk_source_text("sources/notes.md", "alpha\nbeta\ngamma");
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].line_start, 1);
        assert_eq!(chunks[0].line_end, 3);
        assert_eq!(chunks[0].rel_path, "sources/notes.md");
        assert_eq!(
            chunks[0].text_hash,
            blake3::hash(chunks[0].text.as_bytes()).to_hex().to_string()
        );
    }

    #[test]
    fn long_sources_split_with_bounded_overlap() {
        let text = (0..80)
            .map(|i| format!("line-{i}-{}", "x".repeat(80)))
            .collect::<Vec<_>>()
            .join("\n");
        let chunks = chunk_source_text("sources/long.txt", &text);
        assert!(chunks.len() > 1);
        assert_eq!(chunks[0].line_start, 1);
        for pair in chunks.windows(2) {
            assert!(pair[1].line_start <= pair[0].line_end);
            assert!(pair[1].line_start > pair[0].line_start);
        }
        assert_eq!(chunks.last().unwrap().line_end, 80);
    }

    #[test]
    fn long_line_windows_overlap_without_losing_multibyte_text_or_line_numbers() {
        let line = format!(
            "{}security{}",
            "章".repeat(EMBEDDING_CHUNK_CHARS - 4),
            "🪐字".repeat(1800)
        );
        let text = format!("heading\r\nintro\r\n{line}\r\nfooter");
        let chunks = chunk_source_text("sources/long.md", &text);
        let parts = &chunks[1..chunks.len() - 1];
        assert_eq!(chunks[0].chunk_id, "1-2");
        assert_eq!(chunks.last().unwrap().chunk_id, "4-4");
        assert!(parts.len() > 2);
        assert!(parts[1].text.contains("security"), "word crosses the cut");
        let mut rebuilt = String::new();
        for (i, part) in parts.iter().enumerate() {
            assert_eq!((part.line_start, part.line_end), (3, 3));
            assert_eq!(part.chunk_id, format!("3-3:{i}"));
            assert!(part.text.chars().count() <= EMBEDDING_CHUNK_CHARS);
            let overlap = if i == 0 {
                0
            } else {
                super::super::EMBEDDING_OVERLAP_CHARS
            };
            let prefix = part.text.chars().take(overlap).collect::<String>();
            assert!(rebuilt.ends_with(&prefix));
            rebuilt.extend(part.text.chars().skip(overlap));
        }
        assert_eq!(rebuilt, line);
    }

    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    #[test]
    fn source_sync_file_lock_serializes_separate_handles() {
        use std::sync::mpsc;
        use std::thread;

        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("project");
        fs::create_dir_all(root.join(".keystave")).unwrap();
        let first = SourceSyncFileLock::acquire(&root).unwrap();
        let (started_tx, started_rx) = mpsc::channel();
        let (done_tx, done_rx) = mpsc::channel();
        let child_root = root.clone();
        let child = thread::spawn(move || {
            started_tx.send(()).unwrap();
            let _second = SourceSyncFileLock::acquire(&child_root).unwrap();
            done_tx.send(()).unwrap();
        });

        started_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("lock waiter started");
        assert!(done_rx.recv_timeout(Duration::from_millis(100)).is_err());
        drop(first);
        done_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("lock waiter acquired after release");
        child.join().unwrap();
    }
}
