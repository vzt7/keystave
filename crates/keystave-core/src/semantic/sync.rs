//! Plan dirty batches, heal model dimension changes and prune after a successful sync.

use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};

use crate::error::{KeystaveError, Result};
use crate::vault::Vault;

use super::cache::CacheTarget;
use super::client::EmbeddingClient;
use super::config::SemanticConfigOverride;
use super::documents::GraphIndexSnapshot;
use super::index::{dominant_dimensions, NodeVectors, VectorIndex, VECTORS_DB_FILE};
use super::EMBED_BATCH_SIZE;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SemanticSyncStats {
    pub total_nodes: usize,
    pub indexed_nodes: usize,
    pub embedded_now: usize,
    pub deleted_stale: usize,
    pub dims: usize,
    pub cancelled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<super::source_index::SourceSyncStats>,
}

/// Incrementally (or fully, when `force_rebuild = true`) embeds dirty nodes for `project_root`
/// into `<project_root>/.keystave/vectors.sqlite`.
/// - Refuses to run when persisted `ext.semantic-recall` is disabled (`saved.enabled == false`).
/// - Enforces anti-exfiltration: persisted secrets / `api_key_env` are never attached to an unsaved
///   endpoint override.
/// - Non-destructive `force_rebuild`: overwrites rows in place per batch via `INSERT OR REPLACE`
///   and only prunes obsolete keys after successful non-cancelled completion, so a network error
///   never wipes an existing index.
pub fn sync_project_vectors(
    project_root: &Path,
    ks_home: &Path,
    override_cfg: Option<&SemanticConfigOverride>,
    force_rebuild: bool,
    cancel_flag: Option<&AtomicBool>,
) -> Result<SemanticSyncStats> {
    let Some(client) = EmbeddingClient::for_project(project_root, ks_home, override_cfg)? else {
        return Err(KeystaveError::InvalidInput(
            "Semantic recall plugin (ext.semantic-recall) is disabled".to_string(),
        ));
    };
    let target = CacheTarget::capture(project_root, VECTORS_DB_FILE)?;
    Vault::ensure_project_format_writable(project_root)?;

    let cancelled =
        || cancel_flag.is_some_and(|f| f.load(Ordering::Relaxed)) || !client.settings_current();
    let profile = client.config().model_profile();
    let snap = GraphIndexSnapshot::read(project_root, None, profile.max_chunk_chars)?;
    let total_nodes = snap.desired_docs.len();
    if cancelled() {
        return Ok(SemanticSyncStats {
            total_nodes,
            cancelled: true,
            ..Default::default()
        });
    }
    if total_nodes > 0 {
        if let Err(err) = client.prepare_for_sync(cancel_flag) {
            if !cancelled() {
                return Err(err);
            }
        }
    }
    let mut index = VectorIndex::open(target, rusqlite::OpenFlags::default())?;
    let model_key = client.config().model_key();
    let existing = index.metadata()?;
    let desired_keys: HashSet<_> = snap
        .desired_docs
        .iter()
        .map(|d| (d.node_id.clone(), d.branch_id.clone()))
        .collect();

    let mut dims = if force_rebuild {
        0
    } else {
        dominant_dimensions(&snap.desired_docs, &existing, &model_key).map_or(0, |(dims, _)| dims)
    };
    let (mut skipped, mut dirty): (Vec<_>, Vec<_>) =
        snap.desired_docs.into_iter().partition(|doc| {
            dims > 0
                && existing
                    .get(&(doc.node_id.clone(), doc.branch_id.clone()))
                    .is_some_and(|meta| {
                        meta.model_key == model_key
                            && meta.text_hash == doc.text_hash
                            && meta.dims == dims
                    })
        });

    let mut embedded_now = 0;
    'sync: while embedded_now < dirty.len() && !cancelled() {
        // Batch by embedding windows but commit whole nodes. If a single
        // node needs multiple requests, a failed tail leaves its old row intact.
        let mut end = embedded_now;
        let mut count = 0;
        while end < dirty.len() {
            let next = count + dirty[end].chunks.len();
            if next > EMBED_BATCH_SIZE && end > embedded_now {
                break;
            }
            end += 1;
            count = next;
        }
        let chunk = &dirty[embedded_now..end];
        let mut texts = chunk.iter().flat_map(|d| d.chunks.iter().cloned());
        let mut vectors = Vec::with_capacity(count);
        while vectors.len() < count {
            let inputs = texts.by_ref().take(EMBED_BATCH_SIZE).collect::<Vec<_>>();
            match client.embed_documents_for_sync(&inputs, cancel_flag) {
                Ok(batch) => vectors.extend(batch),
                Err(_) if cancelled() => break 'sync,
                Err(err) => return Err(err),
            }
            if cancelled() {
                break 'sync;
            }
        }
        let packed = NodeVectors::pack(chunk, &vectors)?;
        let batch_dims = packed.dims;
        if embedded_now > 0 && dims != batch_dims {
            return Err(KeystaveError::InvalidInput(
                "Embedding dimensions changed during sync".into(),
            ));
        }
        index.write_batch(&model_key, chunk, &packed)?;
        // A model tag can keep its name and change dimensions. Re-embed the
        // previously valid rows if the first response exposes such a change.
        if embedded_now == 0 && dims != batch_dims {
            dirty.append(&mut skipped);
        }
        dims = batch_dims;
        embedded_now = end;
    }
    let cancelled = cancelled();
    let deleted_stale = if cancelled {
        0
    } else {
        index.prune(&existing, &desired_keys)?
    };
    let source = if client.config().index_sources && !cancelled {
        Some(super::source_index::sync_source_vectors(
            project_root,
            ks_home,
            true,
            override_cfg,
            force_rebuild,
            cancel_flag,
        )?)
    } else {
        None
    };
    Ok(SemanticSyncStats {
        total_nodes,
        indexed_nodes: skipped.len() + embedded_now,
        embedded_now,
        deleted_stale,
        dims,
        cancelled,
        source,
    })
}
