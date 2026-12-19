//! Scope filtering, query embedding reuse, bounded inline catch-up and seed ranking.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;

use crate::error::Result;
use crate::graph::{is_visible_at_time, ExternalRecallSeed, RecallRequest, MAIN_BRANCH};
use crate::mode::{NodeClass, NodeMaturity};

use super::client::EmbeddingClient;
use super::codec::{dot_unit_f32_f16_le, encode_unit_f16_le};
use super::config::{SemanticConfigOverride, MAX_SEMANTIC_TOP_K, SEMANTIC_RECALL_PLUGIN_ID};
use super::documents::{project_read_only, GraphIndexSnapshot, IndexableNodeDoc, NodeFilterMeta};
use super::index::VectorIndex;
use super::{clip_text, MAX_EMBED_TEXT_CHARS};

const MAX_QUERY_PHRASES: usize = 6;
const INLINE_CATCHUP_MAX_DIRTY: usize = 8;

/// Cache of unit-normalized query embeddings keyed by `(provider, normalized_url, model_key, phrases)`
/// so cross-project MCP recalls embed identical query phrases at most once.
pub type SemanticQueryVecCache = HashMap<(String, String, String, Vec<String>), Vec<Vec<f32>>>;

pub(super) fn collect_query_phrases(req: &RecallRequest) -> Vec<String> {
    let mut phrases = Vec::new();
    let mut seen = HashSet::new();
    let mut push = |raw: &str| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return;
        }
        let key = trimmed.to_lowercase();
        if seen.insert(key) && phrases.len() < MAX_QUERY_PHRASES {
            phrases.push(clip_text(trimmed, MAX_EMBED_TEXT_CHARS));
        }
    };
    if let Some(ref q) = req.query {
        push(q);
    }
    for q in &req.queries {
        push(q);
    }
    phrases
}

struct SemanticRecallScopeFilter<'a> {
    case_id_filter: &'a BTreeSet<String>,
    tag_allowed_cases: Option<&'a BTreeSet<String>>,
    classes: &'a [NodeClass],
    maturity: &'a [NodeMaturity],
    hop_depth: usize,
    as_of_time: Option<&'a str>,
    include_principles: bool,
    include_folded: bool,
}

fn node_matches_recall_scope(meta: &NodeFilterMeta, scope: &SemanticRecallScopeFilter<'_>) -> bool {
    if meta.tier == "principle" {
        return scope.include_principles
            && scope.case_id_filter.is_empty()
            && scope.tag_allowed_cases.is_none();
    }
    if !scope.case_id_filter.is_empty() && !scope.case_id_filter.contains(&meta.case_id) {
        return false;
    }
    if let Some(allowed) = scope.tag_allowed_cases {
        if !allowed.contains(&meta.case_id) {
            return false;
        }
    }
    if !is_visible_at_time(
        scope.as_of_time,
        meta.event_time.as_deref(),
        &meta.recorded_at,
    ) {
        return false;
    }
    if meta.is_folded
        && !scope.include_folded
        && meta.status == "active"
        && scope.as_of_time.is_none()
    {
        return false;
    }
    // Mirror `recall.rs`: when `hop_depth == 0`, only facet-matching case nodes are eligible
    // seeds (preventing starvation behind non-matching nodes); when `hop_depth > 0`, bridge nodes
    // remain eligible so multi-hop traversal can reach facet-matching neighbors.
    if scope.hop_depth == 0 {
        if !scope.classes.is_empty() && !scope.classes.contains(&meta.class) {
            return false;
        }
        if !scope.maturity.is_empty() && !scope.maturity.contains(&meta.maturity) {
            return false;
        }
    }
    true
}

/// Performs semantic seed retrieval against `<project_root>/.keystave/vectors.sqlite`.
/// - Enforces `saved.enabled == true` and anti-exfiltration secret authorization.
/// - Pre-filters candidates by `case_ids`, `tags`, `as_of_time`, `classes`/`maturity`,
///   `include_principles`, and `include_folded` BEFORE truncating to `top_k`.
/// - Combines small inline catch-up (`1..=8` dirty nodes) and query phrases into ONE batch HTTP
///   call under a single `2.2s` deadline (fail-fast on error; zero double round-trips).
pub fn search_semantic_seeds(
    project_root: &Path,
    ks_home: &Path,
    req: &RecallRequest,
    branch_id: &str,
    limit_override: Option<usize>,
    override_cfg: Option<&SemanticConfigOverride>,
) -> Result<(Vec<ExternalRecallSeed>, bool)> {
    let (seeds, needs_bg, _) = search_semantic_seeds_detailed(
        project_root,
        ks_home,
        req,
        branch_id,
        limit_override,
        override_cfg,
        None,
    )?;
    Ok((seeds, needs_bg))
}

pub fn search_semantic_seeds_with_query_cache(
    project_root: &Path,
    ks_home: &Path,
    req: &RecallRequest,
    branch_id: &str,
    limit_override: Option<usize>,
    override_cfg: Option<&SemanticConfigOverride>,
    query_cache: Option<&mut SemanticQueryVecCache>,
) -> Result<(Vec<ExternalRecallSeed>, bool)> {
    let (seeds, needs_bg, _) = search_semantic_seeds_detailed(
        project_root,
        ks_home,
        req,
        branch_id,
        limit_override,
        override_cfg,
        query_cache,
    )?;
    Ok((seeds, needs_bg))
}

/// Returns `(seeds, needs_background_sync, needs_force_rebuild)`.
/// `needs_force_rebuild` is `true` when silent dimension drift (`stored_dims != q_dims`) is
/// detected under an unchanged `model_key` so background indexing heals all rows in one pass.
pub fn search_semantic_seeds_detailed(
    project_root: &Path,
    ks_home: &Path,
    req: &RecallRequest,
    branch_id: &str,
    limit_override: Option<usize>,
    override_cfg: Option<&SemanticConfigOverride>,
    query_cache: Option<&mut SemanticQueryVecCache>,
) -> Result<(Vec<ExternalRecallSeed>, bool, bool)> {
    let phrases = collect_query_phrases(req);
    if phrases.is_empty() {
        return Ok((Vec::new(), false, false));
    }

    let Some(client) = EmbeddingClient::for_project(project_root, ks_home, override_cfg)? else {
        return Ok((Vec::new(), false, false));
    };
    let cfg = client.config();
    let effective_branch = if branch_id.trim().is_empty() {
        MAIN_BRANCH
    } else {
        branch_id.trim()
    };
    let model_key = cfg.model_key();

    let read_only_newer = project_read_only(project_root)?;
    let snap = GraphIndexSnapshot::read(project_root, Some(effective_branch))?;

    if snap.active_branch_hashes.is_empty() {
        return Ok((Vec::new(), false, false));
    }

    // Build scope pre-filter set so bi-temporal (`as_of_time`), `case_ids`, `tags`,
    // `include_principles`, and `include_folded` never starve behind ineligible top-K nodes.
    let case_id_filter: BTreeSet<String> = req
        .case_ids
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    let tag_filter_lower: BTreeSet<String> = req
        .tags
        .iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let tag_allowed_cases: Option<BTreeSet<String>> = if tag_filter_lower.is_empty() {
        None
    } else {
        Some(
            snap.case_tags_lower
                .iter()
                .filter(|(_, ctags)| ctags.iter().any(|t| tag_filter_lower.contains(t)))
                .map(|(cid, _)| cid.clone())
                .collect(),
        )
    };
    let as_of_time = req
        .as_of_time
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let scope_filter = SemanticRecallScopeFilter {
        case_id_filter: &case_id_filter,
        tag_allowed_cases: tag_allowed_cases.as_ref(),
        classes: &req.classes,
        maturity: &req.maturity,
        hop_depth: req.hop_depth,
        as_of_time,
        include_principles: req.include_principles,
        include_folded: req.include_folded,
    };
    let eligible_node_ids: HashSet<String> = snap
        .active_branch_meta
        .iter()
        .filter(|(_, meta)| node_matches_recall_scope(meta, &scope_filter))
        .map(|(nid, _)| nid.clone())
        .collect();

    if eligible_node_ids.is_empty() {
        return Ok((Vec::new(), false, false));
    }

    let read_index = VectorIndex::read_only(project_root)?;
    let existing_meta = read_index
        .as_ref()
        .map(VectorIndex::metadata)
        .transpose()?
        .unwrap_or_default();

    let dirty_docs: Vec<IndexableNodeDoc> = snap
        .desired_docs
        .into_iter()
        .filter(|doc| {
            !existing_meta
                .get(&(doc.node_id.clone(), doc.branch_id.clone()))
                .is_some_and(|m| {
                    m.model_key == model_key && m.text_hash == doc.text_hash && m.dims > 0
                })
        })
        .collect();

    let existing_eligible_for_model = existing_meta.iter().any(|((nid, bid), m)| {
        m.model_key == model_key
            && m.dims > 0
            && (bid == effective_branch || bid == MAIN_BRANCH)
            && eligible_node_ids.contains(nid)
            && snap.active_branch_hashes.get(nid) == Some(&m.text_hash)
    });

    let cache_key = (
        cfg.provider.as_str().to_string(),
        client.normalized_url().to_owned(),
        model_key.clone(),
        phrases.clone(),
    );

    let mut needs_background_sync = false;
    let mut needs_force_rebuild = false;
    let query_vecs: Vec<Vec<f32>>;
    let mut inline_blobs: HashMap<String, (usize, Vec<u8>)> = HashMap::new();

    if !read_only_newer
        && !dirty_docs.is_empty()
        && cfg.auto_index
        && dirty_docs.len() <= INLINE_CATCHUP_MAX_DIRTY
    {
        // Combine dirty nodes + query phrases into ONE HTTP batch call under a single 2.2s deadline!
        let cached_q = query_cache
            .as_deref()
            .and_then(|c| c.get(&cache_key).cloned());
        let mut combined_texts: Vec<String> = dirty_docs.iter().map(|d| d.text.clone()).collect();
        let dirty_len = combined_texts.len();
        if cached_q.is_none() {
            combined_texts.extend(phrases.iter().cloned());
        }

        let all_vecs = client.embed_for_recall(&combined_texts)?;
        let (doc_vecs, q_slice) = all_vecs.split_at(dirty_len);
        query_vecs = match cached_q {
            Some(q) => q,
            None => {
                let q = q_slice.to_vec();
                if let Some(cache) = query_cache {
                    cache.insert(cache_key, q.clone());
                }
                q
            }
        };

        // Persist newly embedded dirty nodes in one short transaction and keep blobs in memory
        // so we don't have to re-open `vectors.sqlite` if it didn't exist before.
        for (doc, unit_vec) in dirty_docs.iter().zip(doc_vecs.iter()) {
            if eligible_node_ids.contains(&doc.node_id)
                && snap.active_branch_hashes.get(&doc.node_id) == Some(&doc.text_hash)
            {
                inline_blobs.insert(
                    doc.node_id.clone(),
                    (unit_vec.len(), encode_unit_f16_le(unit_vec)),
                );
            }
        }

        if let Ok(mut index) = VectorIndex::open(project_root) {
            let _ = index.write_batch(&model_key, &dirty_docs, doc_vecs);
        }
    } else {
        if !read_only_newer && !dirty_docs.is_empty() && cfg.auto_index {
            needs_background_sync = true;
        }
        if !existing_eligible_for_model {
            return Ok((Vec::new(), needs_background_sync, false));
        }
        query_vecs = match query_cache
            .as_deref()
            .and_then(|c| c.get(&cache_key).cloned())
        {
            Some(cached) => cached,
            None => {
                let q = client.embed_for_recall(&phrases)?;
                if let Some(cache) = query_cache {
                    cache.insert(cache_key, q.clone());
                }
                q
            }
        };
    }

    let Some(q_dims) = query_vecs.first().map(Vec::len) else {
        return Ok((Vec::new(), needs_background_sync, false));
    };

    // Detect silent dimension drift under an unchanged `model_key` (e.g. an updated Ollama tag
    // producing different vector dimensions) and trigger a full background rebuild (P2-3).
    if !read_only_newer
        && cfg.auto_index
        && existing_meta.iter().any(|((nid, bid), m)| {
            m.model_key == model_key
                && m.dims > 0
                && m.dims != q_dims
                && (bid == effective_branch || bid == MAIN_BRANCH)
                && snap.active_branch_hashes.get(nid) == Some(&m.text_hash)
        })
    {
        needs_background_sync = true;
        needs_force_rebuild = true;
    }

    // Load candidate vectors for eligible nodes in `effective_branch` (falling back to `main` for
    // unchanged what-if nodes), overlaying any freshly computed `inline_blobs`.

    let mut candidate_blobs = match read_index {
        Some(index) => index.candidates(
            effective_branch,
            &model_key,
            q_dims,
            &eligible_node_ids,
            &snap.active_branch_hashes,
        )?,
        None => Default::default(),
    };
    for (nid, (d, blob)) in inline_blobs {
        if d == q_dims {
            candidate_blobs.insert(nid, blob);
        }
    }

    // Score case nodes and principles in separate buckets so principles never crowd out case seeds
    // under the `top_k` cap. When `hop_depth > 0` and facet filters (`classes` / `maturity`) are
    // set, prioritize facet-matching case nodes ahead of bridge nodes (matching `recall.rs`).
    let has_facet_filter = !req.classes.is_empty() || !req.maturity.is_empty();
    let mut scored_cases_facet: Vec<(String, f64)> = Vec::new();
    let mut scored_cases_bridge: Vec<(String, f64)> = Vec::new();
    let mut scored_principles: Vec<(String, f64)> = Vec::new();
    for (node_id, blob) in candidate_blobs {
        let mut best = f32::NEG_INFINITY;
        for qv in &query_vecs {
            let s = dot_unit_f32_f16_le(qv, &blob);
            if s > best {
                best = s;
            }
        }
        let best_f64 = f64::from(best);
        if best_f64.is_finite() && best_f64 >= cfg.min_score {
            if let Some(meta) = snap.active_branch_meta.get(&node_id) {
                if meta.tier == "principle" {
                    scored_principles.push((node_id, best_f64));
                } else if has_facet_filter {
                    let facets_ok = (req.classes.is_empty() || req.classes.contains(&meta.class))
                        && (req.maturity.is_empty() || req.maturity.contains(&meta.maturity));
                    if facets_ok {
                        scored_cases_facet.push((node_id, best_f64));
                    } else {
                        scored_cases_bridge.push((node_id, best_f64));
                    }
                } else {
                    scored_cases_facet.push((node_id, best_f64));
                }
            }
        }
    }

    let sort_desc = |v: &mut Vec<(String, f64)>| {
        v.sort_by(|a, b| {
            b.1.partial_cmp(&a.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.0.cmp(&b.0))
        });
    };
    sort_desc(&mut scored_cases_facet);
    sort_desc(&mut scored_cases_bridge);
    sort_desc(&mut scored_principles);

    let effective_limit = limit_override
        .unwrap_or(cfg.top_k)
        .clamp(1, cfg.top_k.clamp(1, MAX_SEMANTIC_TOP_K));
    let mut scored_cases = scored_cases_facet;
    if scored_cases.len() < effective_limit {
        scored_cases.extend(scored_cases_bridge);
    }
    scored_cases.truncate(effective_limit);
    scored_principles.truncate(effective_limit.min(4));

    let mut seeds: Vec<ExternalRecallSeed> = scored_cases
        .into_iter()
        .chain(scored_principles)
        .map(|(node_id, score)| ExternalRecallSeed {
            node_id,
            score,
            provider: SEMANTIC_RECALL_PLUGIN_ID.to_string(),
            max_hops: Some(1),
        })
        .collect();
    seeds.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.node_id.cmp(&b.node_id))
    });

    Ok((seeds, needs_background_sync, needs_force_rebuild))
}
