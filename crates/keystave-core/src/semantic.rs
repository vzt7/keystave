//! Route-3 Semantic Recall Engine (`ext.semantic-recall` host core).
//!
//! Provides built-in E5, local Ollama (`/api/embed`) and OpenAI-compatible (`/v1/embeddings`) vector
//! embedding, incremental `.keystave/vectors.sqlite` storage (pre-normalized IEEE-754 `f16`
//! blobs), an opt-in independent `.keystave/source-vectors.sqlite` chunk index,
//! zero-duplication `what-if/*` branch delta overlays, and a [`crate::graph::RecallSeedProvider`]
//! implementation shared across the desktop host and headless MCP (`stdio` & HTTP).
//!
//! Security & design invariants:
//! - Disabled by default (`ext.semantic-recall` enabled = `false` in `~/.keystave/plugins.json`).
//!   Caller-supplied `settings_override` can NEVER override `saved.enabled == false` for sync/search.
//! - Secrets live strictly in `~/.keystave/secrets.enc` (or `0600` fallback) or host `api_key_env`;
//!   persisted secrets and `api_key_env` are ONLY attached when `(provider, normalized_base_url)`
//!   matches the persisted config (anti-exfiltration).
//! - `reuse_byok_key` respects `<project>/.keystave/config.toml` `override_global`, refuses
//!   non-OpenAI-compatible providers, and requires an exact scheme+host+port
//!   origin match between BYOK `base_url` and the embedding `base_url`.
//! - Never follows HTTP redirects (`max_redirects(0)`), never sends Authorization to `ollama`,
//!   and refuses plaintext `http://` with an API key to non-loopback hosts.
//! - Fails open on network, timeout, or schema mismatch so lexical recall never stalls or errors.

mod client;
mod codec;
mod config;
mod credentials;
mod documents;
mod index;
mod organizer_pairs;
mod profile;
mod provider;
mod scheduler;
mod search;
mod source_index;
mod sync;

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::vault::validate_api_key_env_name;

use config::check_transport_security;
use credentials::{resolve_embedding_api_key_passive, ResolvedKeySource};
use documents::GraphIndexSnapshot;
use index::{dominant_dimensions, VectorIndex};

pub use client::{test_semantic_connection, SemanticTestResult};
pub use config::{
    canonical_http_origin, canonical_or_logical_path, is_loopback_http_url,
    is_untrusted_project_ks_home, load_semantic_config, normalize_base_url, parse_http_url_origin,
    source_index_consent_granted, SemanticConfigOverride, SemanticProviderKind,
    SemanticRecallConfig, DEFAULT_OLLAMA_BASE_URL, DEFAULT_OLLAMA_EMBED_MODEL,
    DEFAULT_OPENAI_EMBED_BASE_URL, DEFAULT_OPENAI_EMBED_MODEL, DEFAULT_SEMANTIC_MIN_SCORE,
    DEFAULT_SEMANTIC_TOP_K, LOCAL_SOURCE_INDEX_CONSENT_SETTING, MAX_SEMANTIC_MIN_SCORE,
    MAX_SEMANTIC_TOP_K, MIN_SEMANTIC_MIN_SCORE, SEMANTIC_RECALL_PLUGIN_ID,
    SOURCE_INDEX_CONSENT_SETTING,
};
pub use index::{index_organizer_points, vectors_db_path, VECTORS_DB_FILE};
pub use organizer_pairs::{
    organizer_pairs, organizer_pairs_local, organizer_pairs_local_with_spans,
    organizer_vector_stamp, OrganizerPairs,
};
pub use profile::{model_profile, recommended_min_score_for_model, ModelProfile};
pub use provider::{prefetch_mcp_recall_seeds, PrecomputedSemanticRecall, SemanticSeedProvider};
pub(crate) use scheduler::{schedule_cli_background_sync, schedule_cli_source_check};
pub use search::{
    search_organizer_seeds, search_semantic_seeds, search_semantic_seeds_detailed,
    search_semantic_seeds_with_query_cache, OrganizerHit, OrganizerSearch, SemanticQueryVecCache,
};
pub use source_index::{
    chunk_source_text, search_source_vectors, source_vectors_db_path, sync_source_vectors,
    SourceChunk, SourceSyncStats, SourceVectorHit, SOURCE_VECTORS_DB_FILE,
};
pub use sync::{sync_project_vectors, SemanticSyncStats};

const EMBEDDING_CHUNK_CHARS: usize = 1_800;
const EMBEDDING_OVERLAP_CHARS: usize = EMBEDDING_CHUNK_CHARS / 20;
const EMBED_BATCH_SIZE: usize = 32;

/// Split graph documents, queries and oversized source lines on UTF-8 boundaries.
/// Overlap protects phrases that would otherwise straddle two windows. Keeping
/// borrowed slices avoids building a per-character offset table for large notes.
fn split_embedding_text_with_limit(
    mut text: &str,
    max_chars: usize,
    overlap_chars: usize,
) -> Vec<&str> {
    let max_chars = max_chars.max(1);
    let overlap_chars = overlap_chars.min(max_chars.saturating_sub(1));
    let mut windows = Vec::new();
    while let Some((end, _)) = text.char_indices().nth(max_chars) {
        let chunk = &text[..end];
        windows.push(chunk);
        if overlap_chars == 0 {
            text = &text[end..];
        } else {
            // A full window always has strictly more characters than the overlap.
            let (next, _) = chunk.char_indices().nth_back(overlap_chars - 1).unwrap();
            text = &text[next..];
        }
    }
    if !text.is_empty() {
        windows.push(text);
    }
    windows
}

fn clip_text(s: &str, max_chars: usize) -> String {
    s.chars().take(max_chars).collect()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SemanticRecallStatus {
    pub enabled: bool,
    pub configured: bool,
    pub provider: SemanticProviderKind,
    pub base_url: String,
    pub model: String,
    pub model_key: String,
    pub recommended_min_score: f64,
    pub model_bundled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_state: Option<String>,
    pub has_embedding_api_key: bool,
    pub effective_key_source: String,
    pub total_nodes: usize,
    pub indexed_nodes: usize,
    pub stale_or_missing_nodes: usize,
    pub dims: usize,
    pub indexing_in_progress: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

/// Computes read-only status of the semantic vector index for `project_root` (passive single-read
/// secret lookup: never triggers OS keyring prompts during Settings renders or background polls).
pub fn inspect_semantic_status(
    project_root: Option<&Path>,
    ks_home: &Path,
    override_cfg: Option<&SemanticConfigOverride>,
    indexing_in_progress: bool,
    last_error: Option<String>,
) -> SemanticRecallStatus {
    let saved = load_semantic_config(ks_home, project_root);
    let mut cfg = saved.clone();
    if let Some(ov) = override_cfg {
        cfg.apply_override(ov);
    }
    let model_key = cfg.model_key();
    let (has_embedding_api_key, key_source) =
        resolve_embedding_api_key_passive(ks_home, project_root, &saved, &cfg);
    let builtin = cfg.provider == SemanticProviderKind::Builtin;
    let configured = builtin
        || cfg.normalized_base_url().is_ok_and(|url| {
            let has_remote_key = matches!(
                key_source,
                ResolvedKeySource::DedicatedSecret
                    | ResolvedKeySource::Env
                    | ResolvedKeySource::ByokReused
            );
            let auth_ok = cfg.provider != SemanticProviderKind::OpenaiCompat
                || has_remote_key
                || is_loopback_http_url(&url);
            let env_ok = cfg.api_key_env.trim().is_empty()
                || validate_api_key_env_name(&cfg.api_key_env).is_ok();
            auth_ok
                && env_ok
                && !cfg.model.trim().is_empty()
                && check_transport_security(cfg.provider, &url, has_remote_key).is_ok()
        });

    let profile = cfg.model_profile();
    let snap = project_root
        .and_then(|root| GraphIndexSnapshot::read(root, None, profile.max_chunk_chars).ok());
    let total_nodes = snap.as_ref().map_or(0, |s| s.desired_docs.len());
    let (dims, indexed_nodes) = project_root
        .zip(snap)
        .and_then(|(root, snap)| {
            let index = VectorIndex::read_only(root).ok()??;
            let existing = index.metadata().ok()?;
            dominant_dimensions(&snap.desired_docs, &existing, &model_key)
        })
        .unwrap_or_default();

    let stale_or_missing_nodes = total_nodes.saturating_sub(indexed_nodes);
    SemanticRecallStatus {
        enabled: cfg.enabled,
        configured,
        provider: cfg.provider,
        base_url: cfg.base_url,
        model: cfg.model,
        model_key,
        recommended_min_score: profile.default_min_score,
        model_bundled: cfg!(feature = "bundled-model"),
        model_state: builtin.then(|| crate::embedding::model_state(ks_home).to_owned()),
        has_embedding_api_key,
        effective_key_source: key_source.as_str().to_string(),
        total_nodes,
        indexed_nodes,
        stale_or_missing_nodes,
        dims,
        indexing_in_progress,
        last_error,
    }
}
