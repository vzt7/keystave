//! Project graph input for the vector index. A single read transaction pins
//! node text, tags, entities and what-if deltas to the same SQLite snapshot.

use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::ops::Range;
use std::path::Path;

use rusqlite::Connection;

use super::{split_embedding_text_with_limit, EMBEDDING_CHUNK_CHARS, EMBEDDING_OVERLAP_CHARS};
use crate::error::{KeystaveError, Result};
use crate::graph::{GraphDb, MAIN_BRANCH};
use crate::mode::{NodeClass, NodeMaturity};
use crate::vault::{Vault, ORGANIZER_SUMMARY_CHARS};

#[derive(Debug, Clone)]
pub(super) struct IndexableNodeDoc {
    pub(super) node_id: String,
    pub(super) branch_id: String,
    pub(super) tier: String,
    pub(super) chunks: Vec<String>,
    pub(super) text_hash: String,
    // Byte ranges relative to the corresponding chunks. Omitted for short
    // cases where the organizer already includes the complete node.
    body_spans: Vec<BodySpan>,
}

#[derive(Debug, Clone)]
struct BodySpan {
    chunk: Range<usize>,
    /// Byte position in the original trimmed body, before adding metadata.
    offset: usize,
}

impl IndexableNodeDoc {
    pub(super) fn local_point(id: String, content: String) -> Self {
        Self {
            node_id: id,
            branch_id: MAIN_BRANCH.into(),
            tier: "case".into(),
            text_hash: blake3::hash(content.as_bytes()).to_hex().to_string(),
            chunks: vec![content],
            body_spans: Vec::new(),
        }
    }

    pub(super) fn excerpt(&self, window: usize) -> &str {
        self.body_spans
            .get(window)
            .and_then(|span| self.chunks[window].get(span.chunk.clone()))
            .unwrap_or_default()
            .trim()
    }

    pub(super) fn body_range(&self, window: usize, content: &str) -> Option<Range<usize>> {
        let span = self.body_spans.get(window)?;
        let start = content.len() - content.trim_start().len() + span.offset;
        let range = start..start + span.chunk.len();
        // The graph snapshot and scoped host input may have been read at
        // different times. Never attach stale offsets to a changed body.
        (!range.is_empty()
            && content.get(range.clone())? == &self.chunks[window][span.chunk.clone()])
            .then_some(range)
    }
}

#[derive(Debug, Clone)]
pub(super) struct NodeFilterMeta {
    pub(super) case_id: String,
    pub(super) tier: String,
    pub(super) class: NodeClass,
    pub(super) maturity: NodeMaturity,
    pub(super) event_time: Option<String>,
    pub(super) recorded_at: String,
    pub(super) status: String,
    pub(super) is_folded: bool,
}

pub(super) struct GraphIndexSnapshot {
    /// Storage rows to persist in `vectors.sqlite` (`main` + delta overrides for `what-if/*`).
    pub(super) desired_docs: Vec<IndexableNodeDoc>,
    /// Active `(node_id -> text_hash)` for `only_branch` (or `main` when `only_branch` is `None`).
    pub(super) active_branch_hashes: HashMap<String, String>,
    /// Active `(node_id -> NodeFilterMeta)` for `only_branch` (populated when `only_branch.is_some()`).
    pub(super) active_branch_meta: HashMap<String, NodeFilterMeta>,
    /// `case_id -> lowercase tags` for scoped `tags` pre-filtering.
    pub(super) case_tags_lower: HashMap<String, BTreeSet<String>>,
}

/// Use the vault's forward-format guard without opening the vault for writes.
pub(super) fn project_read_only(project_root: &Path) -> Result<bool> {
    let path = project_root.join(".keystave/config.toml");
    let config = match fs::read_to_string(path) {
        // A TOML parse error may include the offending line from a legacy config.
        Ok(raw) => toml::from_str(&raw).map_err(|_| {
            KeystaveError::InvalidInput("Unable to read the project configuration".into())
        })?,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            toml::from_str(crate::templates::DEFAULT_CONFIG_TOML)?
        }
        Err(err) => return Err(err.into()),
    };
    Ok(Vault::project_uses_newer_format(project_root, &config))
}

impl GraphIndexSnapshot {
    pub(super) fn read(
        project_root: &Path,
        only_branch: Option<&str>,
        max_chunk_chars: usize,
    ) -> Result<Self> {
        let db = GraphDb::open_read_only(&project_root.join(".keystave/graph.sqlite"))?;
        let tx = db.connection().unchecked_transaction()?;
        let snapshot = collect_indexable_docs_from_graph(&tx, only_branch, max_chunk_chars)?;
        tx.commit()?;
        Ok(snapshot)
    }
}

fn format_case_node_text(
    case_title: &str,
    tags: &[String],
    kind: &str,
    content: &str,
    entities: &[String],
) -> (String, Option<Range<usize>>) {
    let mut parts = Vec::with_capacity(5);
    let t = case_title.trim();
    if !t.is_empty() {
        parts.push(format!("[case: {t}]"));
    }
    let clean_tags: Vec<&str> = tags
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if !clean_tags.is_empty() {
        parts.push(format!("[tags: {}]", clean_tags.join(", ")));
    }
    let k = kind.trim();
    if !k.is_empty() {
        parts.push(format!("[{k}]"));
    }
    let mut text = parts.join(" ");
    let body = content.trim();
    if !body.is_empty() && !text.is_empty() {
        text.push(' ');
    }
    let start = text.len();
    text.push_str(body);
    let body_range = content
        .chars()
        .nth(ORGANIZER_SUMMARY_CHARS)
        .map(|_| start..text.len());
    if !entities.is_empty() {
        if !text.is_empty() {
            text.push(' ');
        }
        text.push_str(&format!("[entities: {}]", entities.join(", ")));
    }
    (text, body_range)
}

fn format_principle_text(title: &str, tags: &[String], content: &str) -> String {
    let mut parts = Vec::with_capacity(3);
    let t = title.trim();
    if !t.is_empty() {
        parts.push(format!("[principle: {t}]"));
    }
    let clean_tags: Vec<&str> = tags
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if !clean_tags.is_empty() {
        parts.push(format!("[tags: {}]", clean_tags.join(", ")));
    }
    let body = content.trim();
    if !body.is_empty() {
        parts.push(body.to_string());
    }
    parts.join(" ")
}

fn node_chunks(
    text: String,
    body: Option<Range<usize>>,
    max_chunk_chars: usize,
) -> (Vec<String>, String, Vec<BodySpan>) {
    let overlap_chars = if max_chunk_chars == EMBEDDING_CHUNK_CHARS {
        EMBEDDING_OVERLAP_CHARS
    } else {
        (max_chunk_chars / 20).max(16).min(max_chunk_chars / 2)
    };
    // Hash the whole document before splitting, so edits beyond the first
    // window invalidate both the vector row and any what-if inheritance.
    let hash = blake3::hash(text.as_bytes()).to_hex();
    let windows = split_embedding_text_with_limit(&text, max_chunk_chars, overlap_chars);
    if windows.len() == 1 {
        let spans = body
            .into_iter()
            .map(|chunk| BodySpan { chunk, offset: 0 })
            .collect();
        return (vec![text], hash.to_string(), spans);
    }
    // A legacy single-vector row can have the same full-text hash for text
    // between the new window size and the former prefix cutoff.
    let key = format!("chunks-{max_chunk_chars}-{overlap_chars}:{hash}");
    let mut chunks = Vec::with_capacity(windows.len());
    let mut body_spans = Vec::new();
    for window in windows.into_iter().filter(|s| !s.trim().is_empty()) {
        if let Some(range) = &body {
            // Every window is a slice of this exact string. Intersect its
            // bytes with the body, excluding the title, tags, kind and entities.
            let offset = window.as_ptr() as usize - text.as_ptr() as usize;
            let start = range.start.saturating_sub(offset).min(window.len());
            let end = range.end.saturating_sub(offset).min(window.len());
            body_spans.push(BodySpan {
                chunk: start..end,
                offset: offset.saturating_sub(range.start),
            });
        }
        chunks.push(window.to_owned());
    }
    (chunks, key, body_spans)
}

/// Reads indexable nodes (Tier-2 `case` and Tier-3 `principle`) from `graph.sqlite` (read-only).
/// For `what-if/*` branches, emits only nodes whose `(node_id, text_hash)` differs from `main`
/// so sandbox branches never pay to re-embed unchanged mainline baseline nodes.
fn collect_indexable_docs_from_graph(
    graph_conn: &Connection,
    only_branch: Option<&str>,
    max_chunk_chars: usize,
) -> Result<GraphIndexSnapshot> {
    let mut case_meta: HashMap<String, (String, Vec<String>)> = HashMap::new();
    let mut case_tags_lower: HashMap<String, BTreeSet<String>> = HashMap::new();
    {
        let mut stmt = graph_conn.prepare_cached("SELECT case_id, title, tags_json FROM cases")?;
        let rows = stmt.query_map([], |r| {
            let tags_str: String = r.get(2)?;
            let tags: Vec<String> = serde_json::from_str(&tags_str).unwrap_or_default();
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, tags))
        })?;
        for row in rows {
            let (cid, title, tags) = row?;
            let lowered: BTreeSet<String> = tags
                .iter()
                .map(|t| t.trim().to_ascii_lowercase())
                .filter(|t| !t.is_empty())
                .collect();
            case_tags_lower.insert(cid.clone(), lowered);
            case_meta.insert(cid, (title, tags));
        }
    }

    let mut prin_meta: HashMap<String, (String, Vec<String>, String)> = HashMap::new();
    {
        let mut stmt =
            graph_conn.prepare_cached("SELECT id, title, tags_json, content FROM principles")?;
        let rows = stmt.query_map([], |r| {
            let tags_str: String = r.get(2)?;
            let tags: Vec<String> = serde_json::from_str(&tags_str).unwrap_or_default();
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                tags,
                r.get::<_, String>(3)?,
            ))
        })?;
        for row in rows {
            let (pid, title, tags, content) = row?;
            prin_meta.insert(pid, (title, tags, content));
        }
    }

    let mut entities_by_node: HashMap<(String, String), Vec<String>> = HashMap::new();
    {
        let mut stmt = graph_conn.prepare_cached(
            "SELECT branch_id, node_id, entity_name FROM node_entities ORDER BY branch_id, node_id, entity_name",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })?;
        for row in rows {
            let (b, nid, ent) = row?;
            if let Some(target_b) = only_branch {
                if b != target_b && b != MAIN_BRANCH {
                    continue;
                }
            }
            entities_by_node.entry((b, nid)).or_default().push(ent);
        }
    }

    let mut main_docs: Vec<IndexableNodeDoc> = Vec::new();
    let mut main_hashes: HashMap<String, String> = HashMap::new();
    let mut branch_raw_docs: Vec<IndexableNodeDoc> = Vec::new();
    let mut active_branch_hashes: HashMap<String, String> = HashMap::new();
    let mut active_branch_meta: HashMap<String, NodeFilterMeta> = HashMap::new();

    {
        let mut stmt = graph_conn.prepare_cached(
            "SELECT id, branch_id, case_id, tier, kind, class, maturity, content, event_time, recorded_at, status, is_folded FROM nodes WHERE tier IN ('case', 'principle') ORDER BY branch_id, id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, Option<String>>(8)?,
                r.get::<_, String>(9)?,
                r.get::<_, String>(10)?,
                r.get::<_, i64>(11)? != 0,
            ))
        })?;
        for row in rows {
            let (
                node_id,
                branch_id,
                case_id,
                tier,
                kind,
                class_str,
                maturity_str,
                content,
                event_time,
                recorded_at,
                status,
                is_folded,
            ) = row?;
            if let Some(target_b) = only_branch {
                if branch_id != target_b && branch_id != MAIN_BRANCH {
                    continue;
                }
            }
            let (text, body) = if tier == "principle" {
                let formatted = if let Some((ptitle, ptags, pcontent)) = prin_meta.get(&node_id) {
                    format_principle_text(ptitle, ptags, pcontent)
                } else {
                    format_principle_text("", &[], &content)
                };
                (formatted, None)
            } else {
                let (ctitle, ctags) = case_meta
                    .get(&case_id)
                    .map(|(t, tags)| (t.as_str(), tags.as_slice()))
                    .unwrap_or(("", &[]));
                let ents = entities_by_node
                    .get(&(branch_id.clone(), node_id.clone()))
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                format_case_node_text(ctitle, ctags, &kind, &content, ents)
            };
            if text.trim().is_empty() {
                continue;
            }
            let (chunks, text_hash, body_spans) = node_chunks(text, body, max_chunk_chars);
            if only_branch == Some(branch_id.as_str()) {
                active_branch_hashes.insert(node_id.clone(), text_hash.clone());
                active_branch_meta.insert(
                    node_id.clone(),
                    NodeFilterMeta {
                        case_id: case_id.clone(),
                        tier: tier.clone(),
                        class: NodeClass::parse_any(&class_str),
                        maturity: NodeMaturity::parse_opt(&maturity_str)
                            .unwrap_or(NodeMaturity::Working),
                        event_time,
                        recorded_at,
                        status,
                        is_folded,
                    },
                );
            }
            let doc = IndexableNodeDoc {
                node_id: node_id.clone(),
                branch_id: branch_id.clone(),
                tier,
                chunks,
                body_spans,
                text_hash: text_hash.clone(),
            };
            if branch_id == MAIN_BRANCH {
                main_hashes.insert(node_id, text_hash);
                main_docs.push(doc);
            } else {
                branch_raw_docs.push(doc);
            }
        }
    }

    // When inspecting a specific `what-if/*` branch, only include `main` docs that are actually
    // inherited by that branch (matching `text_hash`), plus the branch's own delta overrides, so
    // unrelated `main` changes never eat into the branch's inline catch-up budget.
    let mut desired_docs = Vec::with_capacity(main_docs.len() + branch_raw_docs.len());
    if let Some(target_b) = only_branch {
        if target_b == MAIN_BRANCH {
            desired_docs.extend(main_docs);
        } else {
            for doc in main_docs {
                if active_branch_hashes.get(&doc.node_id) == Some(&doc.text_hash) {
                    desired_docs.push(doc);
                }
            }
            for doc in branch_raw_docs {
                if main_hashes.get(&doc.node_id) != Some(&doc.text_hash) {
                    desired_docs.push(doc);
                }
            }
        }
    } else {
        desired_docs.extend(main_docs);
        for doc in branch_raw_docs {
            if main_hashes.get(&doc.node_id) != Some(&doc.text_hash) {
                desired_docs.push(doc);
            }
        }
    }

    let final_hashes = if only_branch.is_none() || only_branch == Some(MAIN_BRANCH) {
        main_hashes
    } else {
        active_branch_hashes
    };

    Ok(GraphIndexSnapshot {
        desired_docs,
        active_branch_hashes: final_hashes,
        active_branch_meta,
        case_tags_lower,
    })
}
