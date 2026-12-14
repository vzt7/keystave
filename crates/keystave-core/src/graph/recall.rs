use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};

use rusqlite::{params, OptionalExtension};

use crate::ast::normalize_node_id;
use crate::error::Result;
use crate::mode::{NodeClass, NodeMaturity};

use super::types::{
    EntityStat, EntityTrajectoryPoint, ExternalRecallSeed, MatchedPrinciple, RecallRequest,
    RecallResponse, RecallVaultHints, RecalledEdge, RecalledNode, RelatedCaseSummary,
};
use super::{compute_effective_status, is_visible_at_time, GraphDb, MAIN_BRANCH};

const DEFAULT_QUERY_SEED_LIMIT: usize = 24;
const MAX_QUERY_SEED_LIMIT: usize = 256;
const MAX_HOP_DEPTH: usize = 6;
const MAX_RAW_QUERIES: usize = 16;
const PER_CHANNEL_CANDIDATE_LIMIT: usize = 64;
const RRF_K: f64 = 60.0;
const VAULT_HINTS_MAX_CASES: usize = 30;
const VAULT_HINTS_MAX_ENTITIES: usize = 30;
const VAULT_HINTS_MAX_TAGS: usize = 40;
const VAULT_HINTS_SUMMARY_MAX_CHARS: usize = 160;
const MAX_CJK_NGRAMS_PER_RUN: usize = 8;

/// Column weights for `nodes_fts` / `nodes_fts_words` BM25 ranking:
/// `(node_id, branch_id, case_id, kind, class, entities, tags, case_title, case_summary, content)`.
const FTS_BM25_WEIGHTS: &str = "0.0, 0.0, 1.5, 1.0, 0.5, 3.0, 2.5, 2.5, 1.5, 2.0";

const EN_STOPWORDS: &[&str] = &[
    "a", "an", "and", "are", "as", "at", "be", "been", "being", "but", "by", "can", "could", "did",
    "do", "does", "for", "from", "had", "has", "have", "how", "i", "if", "in", "into", "is", "it",
    "its", "may", "might", "no", "not", "of", "on", "or", "our", "should", "so", "some", "such",
    "than", "that", "the", "their", "them", "then", "there", "these", "they", "this", "those",
    "to", "was", "we", "were", "what", "when", "where", "which", "who", "why", "will", "with",
    "would", "you", "your",
];

const CJK_STOP_BIGRAMS: &[&str] = &[
    "什么", "如何", "怎么", "为什", "是否", "可以", "应该", "已经", "没有", "一个", "这个", "那个",
    "关于", "以及", "或者", "因为", "所以", "如果", "但是", "还是", "进行", "相关", "一下", "的是",
    "问题", "原因",
];

/// Host/plugin seam for external or semantic seed providers (e.g. Ollama or cloud vector APIs).
///
/// Providers return ranked candidate `(node_id, score)` seeds for `req`. [`GraphDb::recall_with_providers`]
/// fuses them with `@entity` and lexical seeds via Reciprocal Rank Fusion (RRF), enforces
/// `branch_id` / `case_ids` / `tags` / `as_of_time` pre-filtering, and expands causal hops.
pub trait RecallSeedProvider: Send + Sync {
    fn provider_id(&self) -> &str;
    fn find_seeds(&self, req: &RecallRequest, branch_id: &str) -> Result<Vec<ExternalRecallSeed>>;
}

#[derive(Debug, Default)]
struct FusedSeedEntry {
    rrf_score: f64,
    channels_hit: usize,
    max_hops: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SeedEligibility {
    Ineligible,
    CaseNode,
    PrincipleNode,
}

#[derive(Debug, Clone)]
struct SeedMeta {
    case_id: String,
    tier: String,
    event_time: Option<String>,
    recorded_at: String,
    status: String,
    is_folded: bool,
}

fn is_cjk_char(c: char) -> bool {
    matches!(
        c as u32,
        0x3040..=0x30FF
            | 0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xAC00..=0xD7AF
            | 0xF900..=0xFAFF
    )
}

fn is_query_separator(c: char) -> bool {
    c.is_whitespace()
        || matches!(
            c,
            ',' | '，'
                | '、'
                | ';'
                | '；'
                | ':'
                | '：'
                | '?'
                | '？'
                | '!'
                | '！'
                | '。'
                | '('
                | ')'
                | '（'
                | '）'
                | '['
                | ']'
                | '"'
                | '\''
                | '“'
                | '”'
                | '/'
                | '|'
        )
}

fn is_en_stopword(word: &str) -> bool {
    let lower = word.to_ascii_lowercase();
    EN_STOPWORDS.binary_search(&lower.as_str()).is_ok()
}

fn is_cjk_stop_bigram(bg: &str) -> bool {
    CJK_STOP_BIGRAMS.contains(&bg)
}

fn escape_fts_phrase(term: &str) -> String {
    format!("\"{}\"", term.replace('"', "\"\""))
}

fn escape_sql_like(term: &str) -> String {
    let mut out = String::with_capacity(term.len() + 4);
    for ch in term.chars() {
        match ch {
            '\\' | '%' | '_' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

fn extract_ascii_words(phrase: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut cur = String::new();
    for ch in phrase.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            cur.push(ch.to_ascii_lowercase());
        } else if !cur.is_empty() {
            words.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        words.push(cur);
    }
    let filtered: Vec<String> = words
        .iter()
        .filter(|w| w.len() >= 2 && !is_en_stopword(w))
        .cloned()
        .collect();
    if !filtered.is_empty() {
        dedup_preserve_order(filtered)
    } else {
        // If every token was a stopword (e.g. a very short literal query), fall back to non-empty words.
        dedup_preserve_order(words.into_iter().filter(|w| w.len() >= 2).collect())
    }
}

fn extract_cjk_runs(term: &str) -> Vec<String> {
    let mut runs = Vec::new();
    let mut cur = String::new();
    for ch in term.chars() {
        if is_cjk_char(ch) {
            cur.push(ch);
        } else if !cur.is_empty() {
            runs.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        runs.push(cur);
    }
    runs
}

fn cjk_ngrams(run: &str, n: usize, max_count: usize, skip_stop_bigrams: bool) -> Vec<String> {
    let chars: Vec<char> = run.chars().collect();
    if chars.len() < n {
        return Vec::new();
    }
    let mut out = Vec::new();
    for win in chars.windows(n) {
        let gram: String = win.iter().collect();
        if n == 2 && skip_stop_bigrams && is_cjk_stop_bigram(&gram) {
            continue;
        }
        if !out.contains(&gram) {
            out.push(gram);
            if out.len() >= max_count {
                break;
            }
        }
    }
    out
}

fn dedup_preserve_order(items: Vec<String>) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        if seen.insert(item.clone()) {
            out.push(item);
        }
    }
    out
}

fn clip_chars(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    let mut iter = trimmed.chars();
    let collected: String = iter.by_ref().take(max_chars).collect();
    if iter.next().is_some() {
        format!("{collected}…")
    } else {
        collected
    }
}

fn collect_raw_queries(req: &RecallRequest) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(ref q) = req.query {
        let trimmed = q.trim();
        if !trimmed.is_empty() {
            out.push(trimmed.to_string());
        }
    }
    for q in &req.queries {
        let trimmed = q.trim();
        if !trimmed.is_empty() && !out.iter().any(|existing| existing == trimmed) {
            out.push(trimmed.to_string());
            if out.len() >= MAX_RAW_QUERIES {
                break;
            }
        }
    }
    out
}

fn record_ranked_list(
    fused: &mut HashMap<String, FusedSeedEntry>,
    ranked_ids: &[String],
    weight: f64,
    hop_budget: usize,
) {
    let mut seen_in_list = BTreeSet::new();
    let mut rank_idx = 0usize;
    for node_id in ranked_ids {
        if !seen_in_list.insert(node_id.as_str()) {
            continue;
        }
        let delta = weight / (RRF_K + (rank_idx as f64) + 1.0);
        let entry = fused.entry(node_id.clone()).or_default();
        entry.rrf_score += delta;
        entry.channels_hit += 1;
        entry.max_hops = entry.max_hops.max(hop_budget);
        rank_idx += 1;
    }
}

fn principle_matches_phrase(p: &MatchedPrinciple, phrase: &str) -> bool {
    let title_lower = p.title.to_lowercase();
    let content_lower = p.content.to_lowercase();
    let tags_lower: Vec<String> = p.tags.iter().map(|t| t.to_lowercase()).collect();

    let contains_ci = |needle: &str| -> bool {
        let lower = needle.to_lowercase();
        title_lower.contains(&lower)
            || content_lower.contains(&lower)
            || tags_lower.iter().any(|t| t.contains(&lower))
    };

    for raw_term in phrase.split(is_query_separator).filter(|s| !s.is_empty()) {
        let term = raw_term.trim_start_matches('#');
        if term.is_empty() {
            continue;
        }
        if term.is_ascii() && is_en_stopword(term) {
            continue;
        }
        if contains_ci(term) {
            return true;
        }
        // English simple plural/stem prefix fallback on principles
        if term.is_ascii() && term.len() >= 5 {
            if let Some(stem) = term.strip_suffix('s') {
                if contains_ci(stem) {
                    return true;
                }
            }
        }
        // Unspaced CJK 2-gram fallback on principles
        for run in extract_cjk_runs(term) {
            if run.chars().count() >= 3 {
                for bg in cjk_ngrams(&run, 2, 6, true) {
                    if contains_ci(&bg) {
                        return true;
                    }
                }
            }
        }
    }
    false
}

impl GraphDb {
    pub fn recall(&self, req: &RecallRequest) -> Result<RecallResponse> {
        self.recall_with_providers(req, &[])
    }

    pub fn recall_with_providers(
        &self,
        req: &RecallRequest,
        providers: &[&dyn RecallSeedProvider],
    ) -> Result<RecallResponse> {
        let branch_id = if req.branch_id.is_empty() {
            MAIN_BRANCH
        } else {
            req.branch_id.as_str()
        };

        let hop_depth = req.hop_depth.min(MAX_HOP_DEPTH);
        let raw_queries = collect_raw_queries(req);
        let has_query = !raw_queries.is_empty();

        let case_id_filter: BTreeSet<String> = req
            .case_ids
            .iter()
            .map(|c| c.trim().to_string())
            .filter(|c| !c.is_empty())
            .collect();
        let tag_filter: BTreeSet<String> = req
            .tags
            .iter()
            .map(|t| t.trim().to_ascii_lowercase())
            .filter(|t| !t.is_empty())
            .collect();

        // Pre-resolve the set of case_ids matching `req.tags` once when tag filtering is requested.
        let tag_allowed_case_ids: Option<BTreeSet<String>> = if tag_filter.is_empty() {
            None
        } else {
            Some(self.case_ids_matching_tags(&tag_filter)?)
        };

        // Cache seed node metadata lookups across all channels during this recall call.
        let mut seed_meta_cache: HashMap<String, Option<SeedMeta>> = HashMap::new();
        let mut classify_seed = |node_id: &str| -> Result<SeedEligibility> {
            if !seed_meta_cache.contains_key(node_id) {
                let mut stmt = self.conn.prepare_cached(
                    "SELECT case_id, tier, event_time, recorded_at, status, is_folded FROM nodes WHERE branch_id = ?1 AND id = ?2",
                )?;
                let meta = stmt
                    .query_row(params![branch_id, node_id], |r| {
                        Ok(SeedMeta {
                            case_id: r.get(0)?,
                            tier: r.get(1)?,
                            event_time: r.get(2)?,
                            recorded_at: r.get(3)?,
                            status: r.get(4)?,
                            is_folded: r.get::<_, i64>(5)? != 0,
                        })
                    })
                    .optional()?;
                seed_meta_cache.insert(node_id.to_string(), meta);
            }
            let Some(meta) = seed_meta_cache.get(node_id).and_then(|m| m.as_ref()) else {
                return Ok(SeedEligibility::Ineligible);
            };
            if meta.tier == "principle" {
                return Ok(SeedEligibility::PrincipleNode);
            }
            if !case_id_filter.is_empty() && !case_id_filter.contains(&meta.case_id) {
                return Ok(SeedEligibility::Ineligible);
            }
            if let Some(ref allowed) = tag_allowed_case_ids {
                if !allowed.contains(&meta.case_id) {
                    return Ok(SeedEligibility::Ineligible);
                }
            }
            if !is_visible_at_time(
                req.as_of_time.as_deref(),
                meta.event_time.as_deref(),
                &meta.recorded_at,
            ) {
                return Ok(SeedEligibility::Ineligible);
            }
            if meta.is_folded
                && !req.include_folded
                && meta.status == "active"
                && req.as_of_time.is_none()
            {
                return Ok(SeedEligibility::Ineligible);
            }
            Ok(SeedEligibility::CaseNode)
        };

        let mut entity_seed_ids: BTreeSet<String> = BTreeSet::new();
        let mut entity_trajectories: BTreeMap<String, Vec<EntityTrajectoryPoint>> = BTreeMap::new();

        // 1. Entity lookup & trajectories (`@entity`)
        let mut entity_stmt = self.conn.prepare_cached(
            r#"
            SELECT n.case_id, n.id, n.kind, n.class, n.event_time, n.recorded_at, n.invalidated_at, n.status, n.content
            FROM node_entities ne
            JOIN nodes n ON n.id = ne.node_id AND n.branch_id = ne.branch_id
            WHERE ne.branch_id = ?1 AND ne.entity_name = ?2
            ORDER BY COALESCE(n.event_time, ''), n.line_number, n.id
            "#,
        )?;
        for raw_entity in &req.entities {
            let ent = raw_entity
                .trim()
                .trim_start_matches('@')
                .trim_start_matches('[')
                .trim_end_matches(']')
                .trim();
            if ent.is_empty() {
                continue;
            }
            let rows = entity_stmt.query_map(params![branch_id, ent], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, String>(8)?,
                ))
            })?;

            let mut points = Vec::new();
            for r in rows {
                let (
                    case_id,
                    node_id,
                    kind,
                    class_str,
                    event_time,
                    recorded_at,
                    invalidated_at,
                    status,
                    content,
                ) = r?;
                if !case_id_filter.is_empty() && !case_id_filter.contains(&case_id) {
                    continue;
                }
                if let Some(ref allowed) = tag_allowed_case_ids {
                    if !allowed.contains(&case_id) {
                        continue;
                    }
                }
                if !is_visible_at_time(
                    req.as_of_time.as_deref(),
                    event_time.as_deref(),
                    &recorded_at,
                ) {
                    continue;
                }
                let effective_status = compute_effective_status(
                    req.as_of_time.as_deref(),
                    &status,
                    invalidated_at.as_deref(),
                );
                let effective_inv = if effective_status == "falsified" {
                    invalidated_at
                } else {
                    None
                };
                entity_seed_ids.insert(node_id.clone());
                points.push(EntityTrajectoryPoint {
                    project_id: None,
                    case_id,
                    node_id,
                    kind,
                    class: NodeClass::parse_any(&class_str),
                    event_time,
                    status: effective_status,
                    invalidated_at: effective_inv,
                    content,
                });
            }
            entity_trajectories.insert(ent.to_string(), points);
        }

        // 2. Lexical search (`nodes_fts_words` Porter + `nodes_fts` Trigram + CJK n-gram / short-term fallback)
        let mut fused_seeds: HashMap<String, FusedSeedEntry> = HashMap::new();
        let mut principle_seed_ids: BTreeSet<String> = BTreeSet::new();
        for ent_id in &entity_seed_ids {
            let entry = fused_seeds.entry(ent_id.clone()).or_default();
            entry.rrf_score += 2.0 / (RRF_K + 1.0);
            entry.channels_hit += 1;
            entry.max_hops = hop_depth;
        }

        for phrase in &raw_queries {
            self.score_lexical_phrase(
                branch_id,
                phrase,
                hop_depth,
                &mut classify_seed,
                &mut fused_seeds,
                &mut principle_seed_ids,
            )?;
        }

        // 3. External / Plugin Semantic Seeds (Route 3 seam: inline `external_seeds` + registered `RecallSeedProvider`s)
        let mut external_groups: BTreeMap<String, Vec<ExternalRecallSeed>> = BTreeMap::new();
        for seed in &req.external_seeds {
            if seed.score.is_finite()
                && seed.score > 0.0
                && !normalize_node_id(&seed.node_id).is_empty()
            {
                let key = if seed.provider.trim().is_empty() {
                    "external".to_string()
                } else {
                    seed.provider.trim().to_string()
                };
                external_groups.entry(key).or_default().push(seed.clone());
            }
        }
        for provider in providers {
            // Fail-open: a failing or unavailable semantic provider must never break lexical recall.
            if let Ok(seeds) = provider.find_seeds(req, branch_id) {
                let key = provider.provider_id().trim().to_string();
                let group_key = if key.is_empty() {
                    "provider".to_string()
                } else {
                    key
                };
                for seed in seeds {
                    if seed.score.is_finite()
                        && seed.score > 0.0
                        && !normalize_node_id(&seed.node_id).is_empty()
                    {
                        external_groups
                            .entry(group_key.clone())
                            .or_default()
                            .push(seed);
                    }
                }
            }
        }
        let has_external_seeds = !external_groups.is_empty();

        for (_provider_key, mut seeds) in external_groups {
            // Keep max score per normalized node_id within one provider, then rank descending.
            let mut deduped: HashMap<String, (f64, usize)> = HashMap::new();
            for seed in seeds.drain(..) {
                let clean_id = normalize_node_id(&seed.node_id);
                if clean_id.is_empty() {
                    continue;
                }
                let hop_cap = seed.max_hops.unwrap_or(1).min(hop_depth);
                deduped
                    .entry(clean_id)
                    .and_modify(|(best_score, best_hops)| {
                        if seed.score > *best_score {
                            *best_score = seed.score;
                        }
                        *best_hops = (*best_hops).max(hop_cap);
                    })
                    .or_insert((seed.score, hop_cap));
            }
            let mut ranked: Vec<(String, f64, usize)> = deduped
                .into_iter()
                .map(|(id, (score, hops))| (id, score, hops))
                .collect();
            ranked.sort_by(|a, b| {
                b.1.partial_cmp(&a.1)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| a.0.cmp(&b.0))
            });
            let mut rank_idx = 0usize;
            for (node_id, _score, hop_cap) in ranked {
                match classify_seed(&node_id)? {
                    SeedEligibility::Ineligible => continue,
                    SeedEligibility::PrincipleNode => {
                        principle_seed_ids.insert(node_id);
                        continue;
                    }
                    SeedEligibility::CaseNode => {}
                }
                let delta = 1.0 / (RRF_K + (rank_idx as f64) + 1.0);
                let entry = fused_seeds.entry(node_id).or_default();
                entry.rrf_score += delta;
                entry.channels_hit += 1;
                entry.max_hops = entry.max_hops.max(hop_cap);
                rank_idx += 1;
            }
        }

        // Filter fused seeds by branch/case_ids/tags/as_of_time and cap query/external Tier-2 case
        // seeds before N-hop expansion so noisy terms never explode the graph and Tier-3 principle
        // hits never evict case seeds.
        let mut active_seeds: Vec<(String, usize, f64)> = Vec::new();
        let is_search_driven = has_query || !req.entities.is_empty() || has_external_seeds;
        if is_search_driven {
            let mut scored_non_entity: Vec<(String, f64, usize)> = Vec::new();
            let mut kept_entity_seeds: Vec<(String, usize, f64)> = Vec::new();

            for (node_id, entry) in &fused_seeds {
                match classify_seed(node_id)? {
                    SeedEligibility::Ineligible => continue,
                    SeedEligibility::PrincipleNode => {
                        principle_seed_ids.insert(node_id.clone());
                        continue;
                    }
                    SeedEligibility::CaseNode => {}
                }
                let combined_score = entry.rrf_score + 0.005 * (entry.channels_hit as f64);
                if entity_seed_ids.contains(node_id) {
                    kept_entity_seeds.push((node_id.clone(), hop_depth, combined_score));
                } else {
                    scored_non_entity.push((node_id.clone(), combined_score, entry.max_hops));
                }
            }

            kept_entity_seeds.sort_by(|a, b| {
                b.2.partial_cmp(&a.2)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| a.0.cmp(&b.0))
            });
            scored_non_entity.sort_by(|a, b| {
                b.1.partial_cmp(&a.1)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| a.0.cmp(&b.0))
            });

            let seed_limit = req
                .seed_limit
                .filter(|&n| n > 0)
                .map(|n| n.min(MAX_QUERY_SEED_LIMIT))
                .unwrap_or(DEFAULT_QUERY_SEED_LIMIT);

            active_seeds.extend(kept_entity_seeds);
            for (node_id, score, hop_budget) in scored_non_entity.into_iter().take(seed_limit) {
                active_seeds.push((node_id, hop_budget, score));
            }
            for pid in principle_seed_ids {
                active_seeds.push((pid, hop_depth, 0.0));
            }
        } else {
            // 4. Structural fallback when neither `query`/`queries`, `entities`, nor `external_seeds` was given
            let mut structural_ids: BTreeSet<String> = BTreeSet::new();
            for cid in &case_id_filter {
                let mut stmt = self
                    .conn
                    .prepare_cached("SELECT id FROM nodes WHERE branch_id = ?1 AND case_id = ?2")?;
                let ids = stmt.query_map(params![branch_id, cid], |r| r.get::<_, String>(0))?;
                for id in ids {
                    structural_ids.insert(id?);
                }
            }

            if let Some(ref allowed) = tag_allowed_case_ids {
                for cid in allowed {
                    if !case_id_filter.is_empty() && !case_id_filter.contains(cid) {
                        continue;
                    }
                    let mut stmt = self.conn.prepare_cached(
                        "SELECT id FROM nodes WHERE branch_id = ?1 AND case_id = ?2",
                    )?;
                    let ids = stmt.query_map(params![branch_id, cid], |r| r.get::<_, String>(0))?;
                    for id in ids {
                        structural_ids.insert(id?);
                    }
                }
            }

            if structural_ids.is_empty()
                && case_id_filter.is_empty()
                && tag_filter.is_empty()
                && !req.classes.is_empty()
            {
                for cls in &req.classes {
                    let mut stmt = self.conn.prepare_cached(
                        "SELECT id FROM nodes WHERE branch_id = ?1 AND tier = 'case' AND class = ?2",
                    )?;
                    let ids = stmt
                        .query_map(params![branch_id, cls.as_str()], |r| r.get::<_, String>(0))?;
                    for id in ids {
                        structural_ids.insert(id?);
                    }
                }
            }

            if structural_ids.is_empty()
                && case_id_filter.is_empty()
                && tag_filter.is_empty()
                && req.classes.is_empty()
            {
                let mut stmt = self
                    .conn
                    .prepare_cached("SELECT id FROM nodes WHERE branch_id = ?1")?;
                let ids = stmt.query_map(params![branch_id], |r| r.get::<_, String>(0))?;
                for id in ids {
                    structural_ids.insert(id?);
                }
            }

            for id in structural_ids {
                active_seeds.push((id, hop_depth, 0.0));
            }
        }

        // 5. Expand causal hops across positive and negative edges in `branch_id`
        let mut min_distance: HashMap<String, usize> = HashMap::new();
        let mut best_remaining_hops: HashMap<String, usize> = HashMap::new();
        let mut seed_scores: HashMap<String, f64> = HashMap::new();
        let mut queue: VecDeque<(String, usize, usize)> = VecDeque::new();

        for (id, hop_budget, score) in active_seeds {
            seed_scores
                .entry(id.clone())
                .and_modify(|s| *s = s.max(score))
                .or_insert(score);
            min_distance.insert(id.clone(), 0);
            let prev = best_remaining_hops.get(&id).copied();
            if prev.is_none_or(|p| hop_budget > p) {
                best_remaining_hops.insert(id.clone(), hop_budget);
                queue.push_back((id, 0, hop_budget));
            }
        }

        let mut hop_stmt = self.conn.prepare_cached(
            r#"
            SELECT target_id FROM edges WHERE branch_id = ?1 AND source_id = ?2
            UNION
            SELECT source_id FROM edges WHERE branch_id = ?1 AND target_id = ?2
            "#,
        )?;
        while let Some((curr_id, depth, remaining)) = queue.pop_front() {
            if remaining == 0 {
                continue;
            }
            if best_remaining_hops
                .get(&curr_id)
                .is_some_and(|&best| remaining < best)
            {
                continue;
            }
            let next_remaining = remaining - 1;
            let next_depth = depth + 1;
            let neighbors =
                hop_stmt.query_map(params![branch_id, curr_id], |r| r.get::<_, String>(0))?;
            for nb in neighbors {
                let nb_id = nb?;
                min_distance
                    .entry(nb_id.clone())
                    .and_modify(|d| *d = (*d).min(next_depth))
                    .or_insert(next_depth);
                let prev = best_remaining_hops.get(&nb_id).copied();
                if prev.is_none_or(|p| next_remaining > p) {
                    best_remaining_hops.insert(nb_id.clone(), next_remaining);
                    queue.push_back((nb_id, next_depth, next_remaining));
                }
            }
        }

        let mut ordered_visited_ids: Vec<String> = min_distance.keys().cloned().collect();
        if is_search_driven {
            ordered_visited_ids.sort_by(|a, b| {
                let da = min_distance.get(a).copied().unwrap_or(usize::MAX);
                let db = min_distance.get(b).copied().unwrap_or(usize::MAX);
                let sa = seed_scores.get(a).copied().unwrap_or(0.0);
                let sb = seed_scores.get(b).copied().unwrap_or(0.0);
                da.cmp(&db)
                    .then_with(|| sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal))
                    .then_with(|| a.cmp(b))
            });
        } else {
            ordered_visited_ids.sort();
        }

        // 6. Fetch recalled nodes, separating Tier-3 `principles/*.md` rows from Tier-2 case nodes
        let mut recalled_nodes = Vec::new();
        let mut visible_node_ids = BTreeSet::new();
        let mut touched_case_ids = BTreeSet::new();
        let mut linked_principle_ids = BTreeSet::new();

        let mut node_stmt = self.conn.prepare_cached(
            r#"
            SELECT id, case_id, branch_id, tier, kind, class, maturity,
                   event_time, recorded_at, invalidated_at, status, is_folded, content, COALESCE(sources_json, '[]')
            FROM nodes
            WHERE branch_id = ?1 AND id = ?2
            "#,
        )?;
        let mut ent_stmt = self.conn.prepare_cached(
            "SELECT entity_name FROM node_entities WHERE branch_id = ?1 AND node_id = ?2 ORDER BY entity_name",
        )?;

        for node_id in &ordered_visited_ids {
            let row_opt = node_stmt
                .query_row(params![branch_id, node_id], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, String>(6)?,
                        row.get::<_, Option<String>>(7)?,
                        row.get::<_, String>(8)?,
                        row.get::<_, Option<String>>(9)?,
                        row.get::<_, String>(10)?,
                        row.get::<_, i64>(11)? != 0,
                        row.get::<_, String>(12)?,
                        row.get::<_, String>(13)?,
                    ))
                })
                .optional()?;

            if let Some((
                id,
                case_id,
                b_id,
                tier,
                kind,
                class_str,
                maturity_str,
                event_time,
                recorded_at,
                invalidated_at,
                status,
                is_folded,
                content,
                sources_json,
            )) = row_opt
            {
                // Tier-3 principle rows live in `principles` table and surface via `matched_principles`.
                // Tier-2 `class == 'principle'` rows inside `cases/*.md` are principle candidates and stay recalled!
                if tier == "principle" {
                    linked_principle_ids.insert(id);
                    continue;
                }

                let class = NodeClass::parse_any(&class_str);
                let maturity =
                    NodeMaturity::parse_opt(&maturity_str).unwrap_or(NodeMaturity::Working);

                if !req.classes.is_empty() && !req.classes.contains(&class) {
                    continue;
                }
                if !req.maturity.is_empty() && !req.maturity.contains(&maturity) {
                    continue;
                }

                if !is_visible_at_time(
                    req.as_of_time.as_deref(),
                    event_time.as_deref(),
                    &recorded_at,
                ) {
                    continue;
                }

                let effective_status = compute_effective_status(
                    req.as_of_time.as_deref(),
                    &status,
                    invalidated_at.as_deref(),
                );

                if is_folded
                    && !req.include_folded
                    && effective_status == "active"
                    && req.as_of_time.is_none()
                {
                    continue;
                }

                let entities: Vec<String> = ent_stmt
                    .query_map(params![branch_id, id], |r| r.get(0))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                let sources: Vec<String> = serde_json::from_str(&sources_json).unwrap_or_default();

                visible_node_ids.insert(id.clone());
                touched_case_ids.insert(case_id.clone());

                recalled_nodes.push(RecalledNode {
                    project_id: None,
                    id,
                    case_id,
                    branch_id: b_id,
                    kind,
                    class,
                    maturity,
                    is_principle_candidate: class == NodeClass::Principle,
                    event_time,
                    recorded_at,
                    invalidated_at: if effective_status == "falsified" {
                        invalidated_at
                    } else {
                        None
                    },
                    status: effective_status,
                    is_folded,
                    entities,
                    content,
                    sources,
                });
            }
        }

        if req.as_of_time.is_some() {
            let falsified_at_time: BTreeSet<String> = recalled_nodes
                .iter()
                .filter(|n| n.status == "falsified")
                .map(|n| n.id.clone())
                .collect();
            let mut stale_at_time = BTreeSet::new();
            for fid in &falsified_at_time {
                for dep in self.find_downstream_dependent_nodes(branch_id, fid)? {
                    stale_at_time.insert(dep);
                }
            }
            for node in &mut recalled_nodes {
                if node.status != "falsified" {
                    if stale_at_time.contains(&node.id) {
                        node.status = "stale".to_string();
                    } else {
                        node.status = "active".to_string();
                    }
                }
            }
        }

        // 7. Collect edges between visible nodes (or linking to principles)
        let mut recalled_edges = Vec::new();
        let mut edge_stmt = self.conn.prepare_cached(
            "SELECT source_id, target_id, polarity, relation FROM edges WHERE branch_id = ?1 AND source_id = ?2 ORDER BY target_id, relation",
        )?;
        for src_id in &visible_node_ids {
            let rows = edge_stmt.query_map(params![branch_id, src_id], |r| {
                Ok(RecalledEdge {
                    project_id: None,
                    source_id: r.get(0)?,
                    target_id: r.get(1)?,
                    polarity: r.get(2)?,
                    relation: r.get(3)?,
                })
            })?;
            for e in rows {
                let edge = e?;
                if visible_node_ids.contains(&edge.target_id)
                    || linked_principle_ids.contains(&edge.target_id)
                {
                    recalled_edges.push(edge);
                }
            }
        }

        // 8. Fetch related case summaries
        let mut related_cases = Vec::new();
        for cid in &touched_case_ids {
            if let Some(c) = self
                .conn
                .query_row(
                    "SELECT case_id, title, track, tags_json, status, summary FROM cases WHERE case_id = ?1",
                    params![cid],
                    |row| {
                        let tags_str: String = row.get(3)?;
                        let tags: Vec<String> = serde_json::from_str(&tags_str).unwrap_or_default();
                        Ok(RelatedCaseSummary {
                            project_id: None,
                            case_id: row.get(0)?,
                            title: row.get(1)?,
                            track: row.get(2)?,
                            tags,
                            status: row.get(4)?,
                            summary: row.get(5)?,
                        })
                    },
                )
                .optional()?
            {
                related_cases.push(c);
            }
        }

        // 9. Recall matched principles (`principles/*.md`)
        let mut matched_principles = Vec::new();
        if req.include_principles {
            let case_tag_set: BTreeSet<String> = related_cases
                .iter()
                .flat_map(|c| c.tags.iter().map(|t| t.to_ascii_lowercase()))
                .chain(tag_filter.iter().cloned())
                .collect();

            let mut p_stmt = self.conn.prepare(
                "SELECT id, kind, title, content, tags_json, derived_from_json FROM principles ORDER BY id",
            )?;
            let p_rows = p_stmt.query_map([], |row| {
                let tags_str: String = row.get(4)?;
                let df_str: String = row.get(5)?;
                Ok(MatchedPrinciple {
                    project_id: None,
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    title: row.get(2)?,
                    content: row.get(3)?,
                    tags: serde_json::from_str(&tags_str).unwrap_or_default(),
                    derived_from: serde_json::from_str(&df_str).unwrap_or_default(),
                })
            })?;

            let mut all_principles = Vec::new();
            for pr in p_rows {
                let p = pr?;
                let mut is_match = linked_principle_ids.contains(&p.id)
                    || p.derived_from.iter().any(|d| {
                        let clean_d = normalize_node_id(d);
                        touched_case_ids.contains(&clean_d) || visible_node_ids.contains(&clean_d)
                    })
                    || p.tags
                        .iter()
                        .any(|t| case_tag_set.contains(&t.to_ascii_lowercase()));

                if !is_match {
                    for phrase in &raw_queries {
                        if principle_matches_phrase(&p, phrase) {
                            is_match = true;
                            break;
                        }
                    }
                }
                if is_match {
                    matched_principles.push(p.clone());
                }
                all_principles.push(p);
            }

            if matched_principles.is_empty() && !all_principles.is_empty() {
                matched_principles = all_principles;
            }
        }

        // 10. Zero-hit catalog fallback (`vault_hints`) so agents can immediately pivot via `case_ids` / `entities`
        let has_any_selector = is_search_driven
            || !case_id_filter.is_empty()
            || !tag_filter.is_empty()
            || !req.classes.is_empty()
            || !req.maturity.is_empty();
        let vault_hints = if recalled_nodes.is_empty() && has_any_selector {
            self.build_vault_hints(branch_id, req.as_of_time.as_deref())?
        } else {
            None
        };

        Ok(RecallResponse {
            project_id: None,
            searched_projects: Vec::new(),
            matched_principles,
            entity_trajectories,
            nodes: recalled_nodes,
            edges: recalled_edges,
            related_cases,
            vault_hints,
        })
    }

    fn case_ids_matching_tags(
        &self,
        tag_filter_lower: &BTreeSet<String>,
    ) -> Result<BTreeSet<String>> {
        let mut stmt = self
            .conn
            .prepare_cached("SELECT case_id, tags_json FROM cases")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut allowed = BTreeSet::new();
        for row in rows {
            let (case_id, tags_json) = row?;
            let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
            if tags
                .iter()
                .any(|t| tag_filter_lower.contains(&t.trim().to_ascii_lowercase()))
            {
                allowed.insert(case_id);
            }
        }
        Ok(allowed)
    }

    fn score_lexical_phrase<F>(
        &self,
        branch_id: &str,
        phrase: &str,
        hop_depth: usize,
        classify_seed: &mut F,
        fused: &mut HashMap<String, FusedSeedEntry>,
        principle_seeds: &mut BTreeSet<String>,
    ) -> Result<()>
    where
        F: FnMut(&str) -> Result<SeedEligibility>,
    {
        // Channel A: Porter-stemmed word-boundary FTS5 (`nodes_fts_words`) for Latin/English terms.
        let ascii_words = extract_ascii_words(phrase);
        if !ascii_words.is_empty() {
            if ascii_words.len() >= 2 {
                let and_expr = ascii_words
                    .iter()
                    .map(|w| escape_fts_phrase(w))
                    .collect::<Vec<_>>()
                    .join(" AND ");
                let hits = self.query_fts_ranked(
                    "nodes_fts_words",
                    branch_id,
                    &and_expr,
                    PER_CHANNEL_CANDIDATE_LIMIT,
                    classify_seed,
                    principle_seeds,
                )?;
                if !hits.is_empty() {
                    record_ranked_list(fused, &hits, 2.0, hop_depth);
                }
            }
            let or_expr = ascii_words
                .iter()
                .map(|w| escape_fts_phrase(w))
                .collect::<Vec<_>>()
                .join(" OR ");
            let hits = self.query_fts_ranked(
                "nodes_fts_words",
                branch_id,
                &or_expr,
                PER_CHANNEL_CANDIDATE_LIMIT,
                classify_seed,
                principle_seeds,
            )?;
            if !hits.is_empty() {
                record_ranked_list(fused, &hits, 1.25, hop_depth);
            }
        }

        // Channel B: Exact `#node-id` direct lookup, trigram FTS5 (`nodes_fts`), and CJK n-gram / short-term fallback.
        let raw_terms: Vec<&str> = phrase
            .split(is_query_separator)
            .filter(|s| !s.is_empty())
            .collect();
        let non_stop_terms: Vec<&str> = raw_terms
            .iter()
            .copied()
            .filter(|t| {
                let clean = t.trim_start_matches('#');
                !clean.is_empty() && !(clean.is_ascii() && is_en_stopword(clean))
            })
            .collect();
        let terms = if non_stop_terms.is_empty() {
            raw_terms
        } else {
            non_stop_terms
        };

        for raw_term in terms {
            let trimmed = raw_term.trim();
            if trimmed.is_empty() {
                continue;
            }

            // Direct `#node-id` or bare node-id lookup
            let clean_id = trimmed.trim_start_matches('#');
            if trimmed.starts_with('#') || clean_id.contains('-') {
                let mut id_stmt = self.conn.prepare_cached(
                    "SELECT id FROM nodes WHERE branch_id = ?1 AND LOWER(id) = LOWER(?2) LIMIT 1",
                )?;
                if let Some(exact_id) = id_stmt
                    .query_row(params![branch_id, clean_id], |r| r.get::<_, String>(0))
                    .optional()?
                {
                    match classify_seed(&exact_id)? {
                        SeedEligibility::CaseNode => {
                            record_ranked_list(fused, &[exact_id], 3.0, hop_depth);
                        }
                        SeedEligibility::PrincipleNode => {
                            principle_seeds.insert(exact_id);
                        }
                        SeedEligibility::Ineligible => {}
                    }
                }
            }

            let term = clean_id;
            let char_len = term.chars().count();
            let has_cjk = term.chars().any(is_cjk_char);

            let mut term_hits = 0usize;
            if char_len >= 3 {
                let trigram_expr = escape_fts_phrase(term);
                let hits = self.query_fts_ranked(
                    "nodes_fts",
                    branch_id,
                    &trigram_expr,
                    PER_CHANNEL_CANDIDATE_LIMIT,
                    classify_seed,
                    principle_seeds,
                )?;
                if !hits.is_empty() {
                    term_hits += hits.len();
                    let weight = if has_cjk { 1.8 } else { 1.2 };
                    record_ranked_list(fused, &hits, weight, hop_depth);
                }
            }

            // Unspaced CJK phrase fallback (e.g. "冷启动慢" -> 3-grams "冷启动" / "启动慢", then 2-grams "冷启" / "启动")
            if term_hits == 0 && has_cjk {
                for run in extract_cjk_runs(term) {
                    let run_len = run.chars().count();
                    let mut run_hits = 0usize;

                    if run_len >= 3 && run != term {
                        let hits = self.query_fts_ranked(
                            "nodes_fts",
                            branch_id,
                            &escape_fts_phrase(&run),
                            PER_CHANNEL_CANDIDATE_LIMIT,
                            classify_seed,
                            principle_seeds,
                        )?;
                        if !hits.is_empty() {
                            run_hits += hits.len();
                            record_ranked_list(fused, &hits, 1.5, hop_depth);
                        }
                    }

                    if run_hits == 0 && run_len >= 4 {
                        let trigrams = cjk_ngrams(&run, 3, MAX_CJK_NGRAMS_PER_RUN, false);
                        if !trigrams.is_empty() {
                            let expr = trigrams
                                .iter()
                                .map(|g| escape_fts_phrase(g))
                                .collect::<Vec<_>>()
                                .join(" OR ");
                            let hits = self.query_fts_ranked(
                                "nodes_fts",
                                branch_id,
                                &expr,
                                PER_CHANNEL_CANDIDATE_LIMIT,
                                classify_seed,
                                principle_seeds,
                            )?;
                            if !hits.is_empty() {
                                run_hits += hits.len();
                                record_ranked_list(fused, &hits, 1.2, hop_depth);
                            }
                        }
                    }

                    if run_hits == 0 && run_len >= 2 {
                        let bigrams = if run_len == 2 {
                            vec![run.clone()]
                        } else {
                            let filtered = cjk_ngrams(&run, 2, MAX_CJK_NGRAMS_PER_RUN, true);
                            if filtered.is_empty() {
                                cjk_ngrams(&run, 2, MAX_CJK_NGRAMS_PER_RUN, false)
                            } else {
                                filtered
                            }
                        };
                        for bg in bigrams {
                            let hits = self.query_like_ranked(
                                branch_id,
                                &bg,
                                PER_CHANNEL_CANDIDATE_LIMIT,
                                classify_seed,
                                principle_seeds,
                            )?;
                            if !hits.is_empty() {
                                run_hits += hits.len();
                                let weight = if run_len == 2 { 1.4 } else { 0.85 };
                                record_ranked_list(fused, &hits, weight, hop_depth);
                            }
                        }
                    }

                    term_hits += run_hits;
                }
            }

            // Short-term fallback:
            // - For 1-2 char non-CJK or 1-char CJK terms (below FTS5 trigram's 3-char floor), run full LIKE.
            // - For >= 3-char non-CJK terms that missed `nodes_fts` (which already covers content/title/summary/tags/entities),
            //   only check partial `nodes.id` matches so zero-hit queries stay fast on large vaults.
            if term_hits == 0 && !has_cjk && (1..3).contains(&char_len) {
                let hits = self.query_like_ranked(
                    branch_id,
                    term,
                    PER_CHANNEL_CANDIDATE_LIMIT,
                    classify_seed,
                    principle_seeds,
                )?;
                if !hits.is_empty() {
                    let weight = if char_len == 1 { 0.8 } else { 0.9 };
                    record_ranked_list(fused, &hits, weight, hop_depth);
                }
            } else if term_hits == 0 && !has_cjk && char_len >= 3 {
                let hits = self.query_node_id_like(
                    branch_id,
                    term,
                    PER_CHANNEL_CANDIDATE_LIMIT,
                    classify_seed,
                    principle_seeds,
                )?;
                if !hits.is_empty() {
                    record_ranked_list(fused, &hits, 1.0, hop_depth);
                }
            } else if term_hits == 0 && has_cjk && char_len == 1 {
                let hits = self.query_like_ranked(
                    branch_id,
                    term,
                    PER_CHANNEL_CANDIDATE_LIMIT,
                    classify_seed,
                    principle_seeds,
                )?;
                if !hits.is_empty() {
                    record_ranked_list(fused, &hits, 0.8, hop_depth);
                }
            }
        }

        Ok(())
    }

    fn query_fts_ranked<F>(
        &self,
        table: &str,
        branch_id: &str,
        match_expr: &str,
        limit: usize,
        classify_seed: &mut F,
        principle_seeds: &mut BTreeSet<String>,
    ) -> Result<Vec<String>>
    where
        F: FnMut(&str) -> Result<SeedEligibility>,
    {
        let sql = format!(
            "SELECT node_id FROM {table} WHERE branch_id = ?1 AND {table} MATCH ?2 ORDER BY bm25({table}, {FTS_BM25_WEIGHTS}) ASC"
        );
        let Ok(mut stmt) = self.conn.prepare_cached(&sql) else {
            return Ok(Vec::new());
        };
        let Ok(rows) = stmt.query_map(params![branch_id, match_expr], |r| r.get::<_, String>(0))
        else {
            return Ok(Vec::new());
        };
        let mut eligible = Vec::new();
        for node_id in rows.flatten() {
            match classify_seed(&node_id)? {
                SeedEligibility::Ineligible => continue,
                SeedEligibility::PrincipleNode => {
                    principle_seeds.insert(node_id);
                }
                SeedEligibility::CaseNode => {
                    eligible.push(node_id);
                    if eligible.len() >= limit {
                        break;
                    }
                }
            }
        }
        Ok(eligible)
    }

    fn query_like_ranked<F>(
        &self,
        branch_id: &str,
        term: &str,
        limit: usize,
        classify_seed: &mut F,
        principle_seeds: &mut BTreeSet<String>,
    ) -> Result<Vec<String>>
    where
        F: FnMut(&str) -> Result<SeedEligibility>,
    {
        let escaped = escape_sql_like(term);
        let like_pat = format!("%{escaped}%");
        let mut stmt = self.conn.prepare_cached(
            r#"
            SELECT node_id FROM (
                SELECT node_id, 1 AS prio FROM node_entities
                WHERE branch_id = ?1 AND entity_name LIKE ?2 ESCAPE '\'
                UNION ALL
                SELECT id AS node_id, 2 AS prio FROM nodes
                WHERE branch_id = ?1 AND (
                    content LIKE ?2 ESCAPE '\'
                    OR id LIKE ?2 ESCAPE '\'
                    OR case_id LIKE ?2 ESCAPE '\'
                    OR kind LIKE ?2 ESCAPE '\'
                )
                UNION ALL
                SELECT n.id AS node_id, 3 AS prio FROM nodes n
                JOIN cases c ON c.case_id = n.case_id
                WHERE n.branch_id = ?1 AND (
                    c.title LIKE ?2 ESCAPE '\'
                    OR c.summary LIKE ?2 ESCAPE '\'
                    OR c.tags_json LIKE ?2 ESCAPE '\'
                )
            )
            GROUP BY node_id
            ORDER BY MIN(prio) ASC, node_id ASC
            "#,
        )?;
        let rows = stmt.query_map(params![branch_id, like_pat], |r| r.get::<_, String>(0))?;
        let mut eligible = Vec::new();
        for id in rows {
            let node_id = id?;
            match classify_seed(&node_id)? {
                SeedEligibility::Ineligible => continue,
                SeedEligibility::PrincipleNode => {
                    principle_seeds.insert(node_id);
                }
                SeedEligibility::CaseNode => {
                    eligible.push(node_id);
                    if eligible.len() >= limit {
                        break;
                    }
                }
            }
        }
        Ok(eligible)
    }

    fn query_node_id_like<F>(
        &self,
        branch_id: &str,
        term: &str,
        limit: usize,
        classify_seed: &mut F,
        principle_seeds: &mut BTreeSet<String>,
    ) -> Result<Vec<String>>
    where
        F: FnMut(&str) -> Result<SeedEligibility>,
    {
        let escaped = escape_sql_like(term);
        let like_pat = format!("%{escaped}%");
        let mut stmt = self.conn.prepare_cached(
            "SELECT id FROM nodes WHERE branch_id = ?1 AND id LIKE ?2 ESCAPE '\\' ORDER BY id ASC",
        )?;
        let rows = stmt.query_map(params![branch_id, like_pat], |r| r.get::<_, String>(0))?;
        let mut eligible = Vec::new();
        for id in rows {
            let node_id = id?;
            match classify_seed(&node_id)? {
                SeedEligibility::Ineligible => continue,
                SeedEligibility::PrincipleNode => {
                    principle_seeds.insert(node_id);
                }
                SeedEligibility::CaseNode => {
                    eligible.push(node_id);
                    if eligible.len() >= limit {
                        break;
                    }
                }
            }
        }
        Ok(eligible)
    }

    fn build_vault_hints(
        &self,
        branch_id: &str,
        as_of_time: Option<&str>,
    ) -> Result<Option<RecallVaultHints>> {
        let has_as_of = as_of_time.is_some_and(|t| !t.trim().is_empty());
        let mut visible_case_ids: BTreeSet<String> = BTreeSet::new();
        let total_active_nodes: usize = {
            let mut stmt = self.conn.prepare_cached(
                "SELECT case_id, event_time, recorded_at, invalidated_at, status FROM nodes WHERE branch_id = ?1 AND tier = 'case'",
            )?;
            let rows = stmt.query_map(params![branch_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, String>(4)?,
                ))
            })?;
            let mut count = 0usize;
            for r in rows {
                let (case_id, et, rec, inv, status) = r?;
                if !is_visible_at_time(as_of_time, et.as_deref(), &rec) {
                    continue;
                }
                visible_case_ids.insert(case_id);
                let eff = compute_effective_status(as_of_time, &status, inv.as_deref());
                if eff == "active" {
                    count += 1;
                }
            }
            count
        };

        let mut case_stmt = self.conn.prepare_cached(
            "SELECT case_id, title, track, tags_json, status, summary FROM cases ORDER BY case_id",
        )?;
        let case_rows = case_stmt.query_map([], |row| {
            let tags_str: String = row.get(3)?;
            let tags: Vec<String> = serde_json::from_str(&tags_str).unwrap_or_default();
            let raw_summary: String = row.get(5)?;
            Ok(RelatedCaseSummary {
                project_id: None,
                case_id: row.get(0)?,
                title: row.get(1)?,
                track: row.get(2)?,
                tags,
                status: row.get(4)?,
                summary: clip_chars(&raw_summary, VAULT_HINTS_SUMMARY_MAX_CHARS),
            })
        })?;

        let mut total_cases = 0usize;
        let mut cases = Vec::new();
        let mut tag_set = BTreeSet::new();
        let scope_to_visible_cases = has_as_of || branch_id != MAIN_BRANCH;
        for c in case_rows {
            let case = c?;
            if scope_to_visible_cases && !visible_case_ids.contains(&case.case_id) {
                continue;
            }
            total_cases += 1;
            for tag in &case.tags {
                let t = tag.trim();
                if !t.is_empty() {
                    tag_set.insert(t.to_string());
                }
            }
            if cases.len() < VAULT_HINTS_MAX_CASES {
                cases.push(case);
            }
        }
        if total_cases == 0 && total_active_nodes == 0 {
            return Ok(None);
        }
        let available_tags: Vec<String> = tag_set.into_iter().take(VAULT_HINTS_MAX_TAGS).collect();

        // Top entities in `branch_id` (respecting `as_of_time` visibility when set)
        let mut ent_stmt = self.conn.prepare_cached(
            r#"
            SELECT ne.entity_name, ne.node_id, ne.case_id, n.event_time, n.recorded_at
            FROM node_entities ne
            JOIN nodes n ON n.id = ne.node_id AND n.branch_id = ne.branch_id
            WHERE ne.branch_id = ?1
            "#,
        )?;
        let ent_rows = ent_stmt.query_map(params![branch_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, String>(4)?,
            ))
        })?;
        let mut ent_counts: BTreeMap<String, (BTreeSet<String>, BTreeSet<String>)> =
            BTreeMap::new();
        for row in ent_rows {
            let (ent_name, node_id, case_id, et, rec) = row?;
            if !is_visible_at_time(as_of_time, et.as_deref(), &rec) {
                continue;
            }
            let entry = ent_counts.entry(ent_name).or_default();
            entry.0.insert(node_id);
            entry.1.insert(case_id);
        }
        let mut top_entities: Vec<EntityStat> = ent_counts
            .into_iter()
            .map(|(entity_name, (node_set, case_set))| EntityStat {
                entity_name,
                node_count: node_set.len(),
                case_count: case_set.len(),
            })
            .collect();
        top_entities.sort_by(|a, b| {
            b.node_count
                .cmp(&a.node_count)
                .then_with(|| a.entity_name.cmp(&b.entity_name))
        });
        top_entities.truncate(VAULT_HINTS_MAX_ENTITIES);

        let reason = if as_of_time.is_some_and(|t| !t.trim().is_empty()) {
            "no_matching_nodes_at_as_of_time".to_string()
        } else {
            "no_matching_nodes".to_string()
        };

        Ok(Some(RecallVaultHints {
            reason,
            total_cases,
            total_active_nodes,
            cases,
            top_entities,
            available_tags,
        }))
    }
}
