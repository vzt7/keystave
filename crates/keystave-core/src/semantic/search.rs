//! Scope filtering, query embedding reuse, bounded inline catch-up and seed ranking.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;

use crate::error::Result;
use crate::graph::{is_visible_at_time, ExternalRecallSeed, RecallRequest, MAIN_BRANCH};
use crate::mode::{NodeClass, NodeMaturity};

use super::cache::CacheTarget;
use super::client::{EmbedInput, EmbeddingClient};
use super::codec::dot_unit_f32_f16_le;
use super::config::{SemanticConfigOverride, MAX_SEMANTIC_TOP_K, SEMANTIC_RECALL_PLUGIN_ID};
use super::documents::{project_read_only, GraphIndexSnapshot, IndexableNodeDoc, NodeFilterMeta};
use super::index::{NodeVectors, VectorIndex, VECTORS_DB_FILE};
use super::split_embedding_text_with_limit;

const INLINE_CATCHUP_MAX_DIRTY: usize = 8;

/// Cache of unit-normalized query embeddings keyed by `(provider, normalized_url, model_key, phrases)`
/// so cross-project MCP recalls embed identical query phrases at most once.
pub type SemanticQueryVecCache = HashMap<(String, String, String, Vec<String>), Vec<Vec<f32>>>;

#[derive(Debug)]
pub struct OrganizerHit {
    pub node_id: String,
    /// Matching body text only. Empty if the usual summary is sufficient
    /// or the winning window only contains case metadata.
    pub excerpt: String,
}

#[derive(Debug, Default)]
pub struct OrganizerSearch {
    pub hits: Vec<OrganizerHit>,
    pub needs_bg: bool,
    pub needs_force: bool,
}

// Ordinary candidates must keep their own slots. Only shortened, read-only
// summaries can benefit from a different passage of an already-known node.
#[derive(Default)]
struct OrganizerScope<'a> {
    exclude: HashSet<&'a str>,
    summaries: HashSet<&'a str>,
}

struct RankedHit {
    node_id: String,
    score: f64,
    excerpt: String,
}

pub(super) fn collect_query_phrases(req: &RecallRequest) -> Vec<&str> {
    let mut seen = HashSet::new();
    req.query
        .iter()
        .chain(&req.queries)
        .map(|text| text.trim())
        .filter(|text| !text.is_empty() && seen.insert(text.to_lowercase()))
        .collect()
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
/// - Combines small inline catch-up (`1..=8` dirty nodes) and query phrases under the same
///   recall deadline. Long inputs can span multiple provider batches.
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
    if req
        .query
        .iter()
        .chain(&req.queries)
        .all(|text| text.trim().is_empty())
    {
        return Ok((Vec::new(), false, false));
    }
    let Some(client) = EmbeddingClient::for_project(project_root, ks_home, override_cfg)? else {
        return Ok((Vec::new(), false, false));
    };
    let result = search_with_client(
        project_root,
        &client,
        req,
        branch_id,
        limit_override,
        query_cache,
        None,
    );
    if result.is_err() && client.config().provider == super::SemanticProviderKind::Builtin {
        return Ok((
            Vec::new(),
            client.can_auto_index() && !project_read_only(project_root)?,
            false,
        ));
    }
    let (hits, needs_bg, needs_force) = result?;
    let seeds = hits
        .into_iter()
        .map(|hit| ExternalRecallSeed {
            node_id: hit.node_id,
            score: hit.score,
            provider: SEMANTIC_RECALL_PLUGIN_ID.to_string(),
            max_hops: Some(1),
        })
        .collect();
    Ok((seeds, needs_bg, needs_force))
}

/// Use the source text as a semantic query only under the project's source
/// indexing consent. Use this same authorized client for the entire request.
pub fn search_organizer_seeds(
    project_root: &Path,
    ks_home: &Path,
    source: &str,
    context: &[crate::vault::OrganizerContextNode],
) -> Result<OrganizerSearch> {
    let Some(client) = EmbeddingClient::for_project(project_root, ks_home, None)? else {
        return Ok(OrganizerSearch::default());
    };
    if !client.config().index_sources {
        return Ok(OrganizerSearch::default());
    }
    let client = client.for_source();
    let mut scope = OrganizerScope::default();
    for node in context {
        if !node.owned
            && node
                .content
                .chars()
                .nth(crate::vault::ORGANIZER_SUMMARY_CHARS)
                .is_some()
        {
            scope.summaries.insert(&node.id);
        } else {
            scope.exclude.insert(&node.id);
        }
    }
    let req = RecallRequest {
        query: Some(source.to_owned()),
        include_principles: false,
        hop_depth: 0,
        ..Default::default()
    };
    let (hits, needs_bg, needs_force) = search_with_client(
        project_root,
        &client,
        &req,
        MAIN_BRANCH,
        None,
        None,
        Some(&scope),
    )?;
    Ok(OrganizerSearch {
        hits: hits
            .into_iter()
            .map(|hit| OrganizerHit {
                node_id: hit.node_id,
                excerpt: hit.excerpt,
            })
            .collect(),
        needs_bg,
        needs_force,
    })
}

fn search_with_client(
    project_root: &Path,
    client: &EmbeddingClient,
    req: &RecallRequest,
    branch_id: &str,
    limit_override: Option<usize>,
    query_cache: Option<&mut SemanticQueryVecCache>,
    organizer: Option<&OrganizerScope<'_>>,
) -> Result<(Vec<RankedHit>, bool, bool)> {
    let cfg = client.config();
    let profile = cfg.model_profile();
    let mut seen = HashSet::new();
    let phrases: Vec<String> = collect_query_phrases(req)
        .into_iter()
        .flat_map(|phrase| {
            split_embedding_text_with_limit(
                phrase,
                profile.max_chunk_chars,
                profile.overlap_chars(),
            )
        })
        .filter(|s| !s.trim().is_empty() && seen.insert(*s))
        .map(str::to_owned)
        .collect();
    if phrases.is_empty() {
        return Ok((Vec::new(), false, false));
    }
    let effective_branch = if branch_id.trim().is_empty() {
        MAIN_BRANCH
    } else {
        branch_id.trim()
    };
    let model_key = cfg.model_key();

    let target = CacheTarget::capture(project_root, VECTORS_DB_FILE);
    let read_only_newer = project_read_only(project_root)?;
    let mut snap = GraphIndexSnapshot::read(
        project_root,
        Some(effective_branch),
        profile.max_chunk_chars,
    )?;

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
        .filter(|(nid, meta)| {
            // Match the organizer's own active, unfolded case filter before
            // top-K so historical and already-known seeds cannot crowd it out.
            organizer.is_none_or(|known| {
                meta.status == "active" && !meta.is_folded && !known.exclude.contains(nid.as_str())
            }) && node_matches_recall_scope(meta, &scope_filter)
        })
        .map(|(nid, _)| nid.clone())
        .collect();

    if eligible_node_ids.is_empty() {
        return Ok((Vec::new(), false, false));
    }

    // Never fetch model files or wait for a bulk pass on the interactive path.
    if client.local_model_missing() {
        return Ok((
            Vec::new(),
            client.can_auto_index() && !read_only_newer,
            false,
        ));
    }
    let read_index = VectorIndex::read_only(project_root)?;
    let existing_meta = read_index
        .as_ref()
        .map(VectorIndex::metadata)
        .transpose()?
        .unwrap_or_default();

    let dirty_docs: Vec<IndexableNodeDoc> = snap
        .desired_docs
        .extract_if(.., |doc| {
            (organizer.is_none() || eligible_node_ids.contains(&doc.node_id))
                && !existing_meta
                    .get(&(doc.node_id.clone(), doc.branch_id.clone()))
                    .is_some_and(|m| {
                        m.model_key == model_key && m.text_hash == doc.text_hash && m.dims > 0
                    })
        })
        .collect();
    if organizer.is_none() {
        snap.desired_docs.clear();
    }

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
        && (cfg.provider != super::SemanticProviderKind::Builtin
            || dirty_docs.iter().map(|doc| doc.chunks.len()).sum::<usize>()
                <= INLINE_CATCHUP_MAX_DIRTY)
    {
        // Inline indexing shares the query's deadline and provider batches.
        let cached_q = query_cache
            .as_deref()
            .and_then(|c| c.get(&cache_key).cloned());
        let mut combined_inputs: Vec<EmbedInput<'_>> = dirty_docs
            .iter()
            .flat_map(|d| {
                d.chunks
                    .iter()
                    .map(|chunk| EmbedInput::document(&profile, chunk))
            })
            .collect();
        let dirty_len = combined_inputs.len();
        if cached_q.is_none() {
            combined_inputs.extend(
                phrases
                    .iter()
                    .map(|phrase| EmbedInput::query(&profile, phrase)),
            );
        }

        let all_vecs = client.embed_inputs_for_recall(&combined_inputs)?;
        if !client.settings_current() {
            return Ok((Vec::new(), false, false));
        }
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
        let packed = NodeVectors::pack(&dirty_docs, doc_vecs)?;
        if let Ok(mut index) =
            target.and_then(|t| VectorIndex::open(t, rusqlite::OpenFlags::default()))
        {
            let _ = index.write_batch(&model_key, &dirty_docs, &packed);
        }
        for (doc, blob) in dirty_docs.iter().zip(packed.blobs) {
            if eligible_node_ids.contains(&doc.node_id)
                && snap.active_branch_hashes.get(&doc.node_id) == Some(&doc.text_hash)
            {
                inline_blobs.insert(doc.node_id.clone(), (packed.dims, blob));
            }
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
                let q = client.embed_queries_for_recall(&phrases)?;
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
    let mut excerpts = Vec::new();
    let mut scored_cases_facet = Vec::new();
    let mut scored_cases_bridge = Vec::new();
    let mut scored_principles = Vec::new();
    for (node_id, blob) in candidate_blobs {
        // Each node contributes one score even when several windows match.
        let stride = q_dims * 2;
        if stride == 0 || !blob.len().is_multiple_of(stride) {
            continue;
        }
        let mut best = f32::NEG_INFINITY;
        let mut best_window = 0;
        for (index, window) in blob.chunks_exact(stride).enumerate() {
            for qv in &query_vecs {
                let score = dot_unit_f32_f16_le(qv, window);
                if score > best {
                    best = score;
                    best_window = index;
                }
            }
        }
        let best_f64 = f64::from(best);
        if best_f64.is_finite() && best_f64 >= cfg.min_score {
            if let Some(meta) = snap.active_branch_meta.get(&node_id) {
                let hit = (node_id, best_f64, best_window);
                if organizer.is_some_and(|scope| scope.summaries.contains(hit.0.as_str())) {
                    excerpts.push(hit);
                } else if meta.tier == "principle" {
                    scored_principles.push(hit);
                } else if has_facet_filter {
                    let facets_ok = (req.classes.is_empty() || req.classes.contains(&meta.class))
                        && (req.maturity.is_empty() || req.maturity.contains(&meta.maturity));
                    if facets_ok {
                        scored_cases_facet.push(hit);
                    } else {
                        scored_cases_bridge.push(hit);
                    }
                } else {
                    scored_cases_facet.push(hit);
                }
            }
        }
    }

    let sort_desc = |v: &mut Vec<(String, f64, usize)>| {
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

    // Refresh existing summaries independently of the top-K new candidates.
    // Each matching vector passed the same snapshot's active text-hash check.
    let docs: HashMap<_, _> = if organizer.is_some() {
        snap.desired_docs
            .iter()
            .chain(&dirty_docs)
            .map(|doc| (doc.node_id.as_str(), doc))
            .collect()
    } else {
        HashMap::new()
    };
    let mut seeds: Vec<RankedHit> = scored_cases
        .into_iter()
        .chain(scored_principles)
        .chain(excerpts)
        .map(|(node_id, score, window)| RankedHit {
            excerpt: docs
                .get(node_id.as_str())
                .map_or_else(String::new, |doc| doc.excerpt(window).to_owned()),
            node_id,
            score,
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
