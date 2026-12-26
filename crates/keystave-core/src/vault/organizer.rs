//! Background organization is an intentionally smaller surface than a normal
//! upsert. A proposal is data, not a write command. The source, destination,
//! ownership records and target IDs come from the host and current Markdown.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::ops::Range;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{batch::read_optional, mutations::CaseWrite, UpsertCaseRequest, Vault};
use crate::{
    is_valid_node_id, local_today, normalize_kind, parse_case_markdown, AstNode, CaseMetaPatch,
    KeystaveError, NodeClass, NodeStatus, RecallRequest, Result, UpsertNodeInput,
};

mod links;
pub use links::{organizer_revision, OrganizerLink};

pub(crate) const ORGANIZER_SUMMARY_CHARS: usize = 800;
const CASE: &str = "organized-notes";
const CASE_PATH: &str = "cases/organized-notes.md";
const MARKER: &str = "keystave-organizer-v1";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OrganizerProposal {
    pub nodes: Vec<OrganizerNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OrganizerNode {
    /// Temporary key in this proposal, or a previous owned ID to revise.
    pub key: String,
    pub kind: String,
    pub content: String,
    pub line_start: usize,
    pub line_end: usize,
    #[serde(default)]
    pub edges: Vec<OrganizerEdge>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OrganizerEdge {
    pub relation: String,
    pub target: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrganizerContextNode {
    pub id: String,
    pub owned: bool,
    pub kind: String,
    pub content: String,
    pub sources: Vec<String>,
    pub edges: Vec<OrganizerEdge>,
}

/// Additional read-only targets shown for one job. Only their ids and
/// fingerprints travel through the authenticated host checkpoint. The model
/// cannot supply candidates or grant itself permission to edit them.
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct OrganizerMatches(Vec<(String, String)>);

impl OrganizerMatches {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

/// Trusted host bookkeeping. Never populate it from a model response. Every
/// field is rechecked against the current source or the parsed destination.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrganizerState {
    path: String,
    source_digest: String,
    fingerprints: BTreeMap<String, String>,
}

impl OrganizerState {
    pub fn node_ids(&self) -> Vec<String> {
        self.fingerprints.keys().cloned().collect()
    }

    pub fn path(&self) -> &str {
        &self.path
    }

    /// Only for a committed vault move that rewrote the citations. The
    /// fingerprint keeps the anchor and all node fields except this prefix.
    pub fn follow_source_move(&mut self, old: &str, new: &str) {
        if self.path == old {
            self.path = new.to_owned();
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrganizerResult {
    pub state: OrganizerState,
    pub mutation_id: Option<String>,
    pub node_ids: Vec<String>,
    /// Local proposal keys mapped to the verified IDs managed by this note.
    #[serde(default)]
    pub aliases: BTreeMap<String, String>,
    /// Cross-note nominations only. The host must lease both current
    /// endpoints for independent review before adding a relationship.
    #[serde(default)]
    pub candidates: BTreeSet<(String, String)>,
    pub edges: usize,
    /// IDs requiring human review. Omission does not mean deletion.
    pub review: Vec<String>,
}

fn invalid(message: &str) -> KeystaveError {
    KeystaveError::InvalidInput(format!("Organizer: {message}"))
}

fn digest(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex().to_string()
}

fn cites(sources: &[String], path: &str) -> bool {
    sources.iter().any(|s| {
        s.strip_prefix(path)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('#') || rest.starts_with(" \""))
    })
}

// Ignore line drift and a checked source rename. Everything else, including
// changes to the anchor, entities, status, heading or links, retires ownership.
fn fingerprint(node: &AstNode, path: &str) -> Result<Option<String>> {
    if node.sources.len() != 1 || node.status != NodeStatus::Active {
        return Ok(None);
    }
    let Some(anchor) = node.sources[0]
        .strip_prefix(path)
        .filter(|s| s.starts_with("#L"))
    else {
        return Ok(None);
    };
    let mut canonical = node.clone();
    canonical.line_number = 0;
    canonical.sources[0] = anchor.to_owned();
    Ok(Some(digest(&serde_json::to_vec(&canonical)?)))
}

fn organized_case(raw: Option<&str>) -> Result<Vec<AstNode>> {
    let Some(raw) = raw else {
        return Ok(Vec::new());
    };
    let doc = parse_case_markdown(raw)?;
    if doc.frontmatter.case_id != CASE || !doc.frontmatter.tags.iter().any(|tag| tag == MARKER) {
        return Err(invalid(
            "cases/organized-notes.md belongs to another document",
        ));
    }
    Ok(doc.nodes)
}

fn source_path_guard(path: &str) -> Result<()> {
    // These separators are significant in Markdown @source references.
    if !path.starts_with("sources/")
        || path != path.trim()
        || path.contains(['#', '"', '\\'])
        || path.chars().any(char::is_control)
    {
        return Err(invalid("expected an unambiguous local source path"));
    }
    Ok(())
}

struct Baseline {
    before: Option<String>,
    context: Vec<OrganizerContextNode>,
    review: BTreeSet<String>,
    blocked: bool,
}

impl Vault {
    /// Include prior relationships even when the related notes have fallen
    /// out of lexical recall and recent captures.
    pub fn organizer_context(
        &mut self,
        path: &str,
        state: &OrganizerState,
    ) -> Result<Vec<OrganizerContextNode>> {
        source_path_guard(path)?;
        let source = fs::read_to_string(self.mutation_path(path)?)?;
        self.sync_all()?;
        let mut context = self.organizer_baseline(path, &source, state)?.context;
        // Only summaries of other notes are shared with the model. Never use
        // shortened text for exact-match deduplication in the write path.
        for node in context.iter_mut().filter(|node| !node.owned) {
            node.summarize();
        }
        // Incoming references are for review only. They do not extend the
        // baseline of IDs eligible for a new edge or exact-text reuse.
        self.include_incoming_references(&mut context)?;
        Ok(context)
    }

    fn organizer_candidate(&self, id: &str) -> Result<Option<OrganizerContextNode>> {
        let mut stmt = self.db.connection().prepare_cached(
            "SELECT kind,content,sources_json FROM nodes WHERE id=?1 AND branch_id='main'
             AND tier='case' AND status='active' AND is_folded=0",
        )?;
        let mut rows = stmt.query([id])?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        Ok(Some(OrganizerContextNode {
            id: id.to_owned(),
            owned: false,
            kind: row.get(0)?,
            content: row.get(1)?,
            sources: serde_json::from_str(&row.get::<_, String>(2)?)?,
            edges: Vec::new(),
        }))
    }

    /// Resolve ranked vector hits through the active graph. Never treat a
    /// similarity score as evidence of a link, or as a reason to drop a
    /// lexical result. Keep the full-text fingerprint before summarizing.
    pub fn organizer_matches(
        &self,
        hits: &[crate::semantic::OrganizerHit],
    ) -> Result<(Vec<OrganizerContextNode>, OrganizerMatches)> {
        let mut matches = OrganizerMatches::default();
        let mut context = Vec::new();
        for hit in hits {
            if let Some(mut node) = self.organizer_candidate(&hit.node_id)? {
                matches
                    .0
                    .push((node.id.clone(), digest(&serde_json::to_vec(&node)?)));
                // Only show a matching passage if it is still present verbatim.
                // Never let a vector search supply text missing from the graph.
                if !hit.excerpt.is_empty() && node.content.contains(&hit.excerpt) {
                    node.content.clone_from(&hit.excerpt);
                    node.sources.truncate(4);
                } else {
                    node.summarize();
                }
                context.push(node);
            }
        }
        Ok((context, matches))
    }

    fn organizer_baseline(
        &self,
        path: &str,
        source: &str,
        state: &OrganizerState,
    ) -> Result<Baseline> {
        let before = read_optional(&self.mutation_path(CASE_PATH)?)?;
        let nodes = organized_case(before.as_deref())?;
        let moved = !state.path.is_empty() && path != state.path;
        if moved {
            source_path_guard(&state.path)?;
            if self.mutation_path(&state.path)?.try_exists()? {
                return Err(invalid("the original note still exists"));
            }
        }
        let same_bytes = moved && state.source_digest == digest(source.as_bytes());
        let mut context = Vec::new();
        let mut seen = BTreeSet::new();
        let mut review: BTreeSet<String> = state.node_ids().into_iter().collect();
        for node in &nodes {
            let expected = state.fingerprints.get(&node.id);
            if expected.is_none() && !cites(&node.sources, path) {
                continue;
            }
            let owned = if let Some(hash) = expected {
                node.id.contains("-org-")
                    && !state.path.is_empty()
                    && (fingerprint(node, path)?.as_ref() == Some(hash)
                        || (same_bytes && fingerprint(node, &state.path)?.as_ref() == Some(hash)))
            } else {
                false
            };
            if owned {
                review.remove(&node.id);
            } else {
                review.insert(node.id.clone());
            }
            seen.insert(node.id.clone());
            context.push(OrganizerContextNode::from_case(node, owned));
        }

        // Never duplicate an extraction after undo, a crash between the case
        // commit and host checkpoint, a manual correction or a lost checkpoint.
        let blocked = !review.is_empty();
        let mut cited = self.db.connection().prepare_cached(
            "SELECT id,kind,content,sources_json FROM nodes
             WHERE branch_id='main' AND tier='case' AND case_id != ?2
             AND EXISTS (SELECT 1 FROM json_each(sources_json)
               WHERE value=?1 OR substr(value,1,length(?1)+1)=?1||'#'
                  OR substr(value,1,length(?1)+2)=?1||' \"')
             ORDER BY id",
        )?;
        let mut rows = cited.query([path, CASE])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            review.insert(id.clone());
            seen.insert(id.clone());
            context.push(OrganizerContextNode {
                id,
                owned: false,
                kind: row.get(1)?,
                content: row.get(2)?,
                sources: serde_json::from_str(&row.get::<_, String>(3)?)?,
                edges: Vec::new(),
            });
        }

        // A link must survive an unrelated note entering the recent set or
        // changing a search ranking. Include previous targets explicitly.
        let mut previous = self.db.connection().prepare_cached(
            "SELECT kind,content,sources_json FROM nodes WHERE branch_id='main' AND id=?1",
        )?;
        let prior_links: BTreeSet<_> = context
            .iter()
            .filter(|n| n.owned)
            .flat_map(|n| n.edges.iter().map(|e| e.target.clone()))
            .collect();
        for id in prior_links {
            if !seen.insert(id.clone()) {
                continue;
            }
            let mut rows = previous.query([&id])?;
            if let Some(row) = rows.next()? {
                context.push(OrganizerContextNode {
                    id,
                    owned: false,
                    kind: row.get(0)?,
                    content: row.get(1)?,
                    sources: serde_json::from_str(&row.get::<_, String>(2)?)?,
                    edges: Vec::new(),
                });
            } else {
                review.insert(id);
            }
        }

        let query = source.trim();
        if !query.is_empty() {
            let recall = self.recall(&RecallRequest {
                query: Some(query.chars().take(320).collect()),
                queries: query
                    .lines()
                    .rev()
                    .take(4)
                    .map(|line| line.chars().take(160).collect())
                    .collect(),
                hop_depth: 0,
                seed_limit: Some(20),
                include_principles: false,
                ..Default::default()
            })?;
            for node in recall.nodes {
                if node.status != "active" || !seen.insert(node.id.clone()) {
                    continue;
                }
                context.push(OrganizerContextNode {
                    id: node.id,
                    owned: false,
                    content: node.content,
                    kind: node.kind,
                    sources: node.sources,
                    edges: Vec::new(),
                });
            }
        }

        for node in nodes
            .iter()
            .rev()
            .filter(|n| n.status == NodeStatus::Active && seen.insert(n.id.clone()))
            .take(12)
        {
            context.push(OrganizerContextNode::from_case(node, false));
        }
        Ok(Baseline {
            before,
            context,
            review,
            blocked,
        })
    }

    /// Commit one proposal against the same source bytes the host showed the
    /// model. This function never calls the model or modifies source text.
    pub fn apply_organizer(
        &mut self,
        path: &str,
        expected_source: &str,
        state: &OrganizerState,
        proposal: OrganizerProposal,
    ) -> Result<OrganizerResult> {
        self.apply_organizer_with_matches(
            path,
            expected_source,
            state,
            proposal,
            &OrganizerMatches::default(),
        )
    }

    /// Revalidate the host's additional candidates inside the write batch.
    /// Never repeat an embedding request while holding the writer lock.
    pub fn apply_organizer_with_matches(
        &mut self,
        path: &str,
        expected_source: &str,
        state: &OrganizerState,
        proposal: OrganizerProposal,
        matches: &OrganizerMatches,
    ) -> Result<OrganizerResult> {
        source_path_guard(path)?;
        self.with_write_batch(|vault| {
            let verify = |vault: &Vault| -> Result<()> {
                if read_optional(&vault.mutation_path(path)?)?.as_deref() != Some(expected_source) {
                    return Err(invalid("source changed during organization"));
                }
                Ok(())
            };
            verify(vault)?;
            vault.sync_all()?;
            let mut baseline = vault.organizer_baseline(path, expected_source, state)?;
            for (id, expected) in &matches.0 {
                if let Some(node) = vault.organizer_candidate(id)? {
                    if digest(&serde_json::to_vec(&node)?) == *expected {
                        if !baseline.context.iter().any(|n| n.id == *id) {
                            baseline.context.push(node);
                        }
                        continue;
                    }
                }
                // An unrelated optional candidate must not block a normal save.
                if proposal
                    .nodes
                    .iter()
                    .flat_map(|p| &p.edges)
                    .any(|e| e.target == *id)
                {
                    return Err(invalid("related node changed during organization"));
                }
            }
            let result =
                vault.organize_checked(path, expected_source, state, proposal, baseline)?;
            verify(vault)?;
            Ok(result)
        })
    }

    fn organize_checked(
        &mut self,
        path: &str,
        source: &str,
        state: &OrganizerState,
        proposal: OrganizerProposal,
        mut baseline: Baseline,
    ) -> Result<OrganizerResult> {
        if baseline.blocked {
            return Ok(OrganizerResult {
                state: state.clone(),
                mutation_id: None,
                node_ids: Vec::new(),
                aliases: BTreeMap::new(),
                candidates: BTreeSet::new(),
                edges: 0,
                review: baseline.review.into_iter().collect(),
            });
        }
        let lines: Vec<_> = source.trim_start_matches('\u{feff}').lines().collect();
        let mode = self.active_mode_schema()?;
        // A long note may have many points and links. Index the full baseline
        // once, preserving the first (highest priority) match for each text.
        let mut by_id = BTreeMap::new();
        let mut by_text = BTreeMap::new();
        for item in &baseline.context {
            by_id.insert(item.id.as_str(), item);
            by_text
                .entry((item.kind.as_str(), item.content.as_str()))
                .or_insert(item);
        }
        let mut aliases = BTreeMap::new();
        let mut sources = BTreeMap::new();
        let mut ids = BTreeSet::new();
        let mut managed = Vec::new();
        let mut seen_text = BTreeMap::<_, String>::new();

        for node in &proposal.nodes {
            let anchor = node.citation(path, &lines)?;
            let resolved = mode.resolve_kind(&node.kind);
            if resolved.class == NodeClass::Unclassified || aliases.contains_key(node.key.as_str())
            {
                return Err(invalid("unknown node kind or duplicate key"));
            }

            let existing = by_id.get(node.key.as_str()).copied();
            if existing.is_some_and(|n| !n.owned)
                || (existing.is_none() && self.main_id_exists(&node.key)?)
            {
                return Err(invalid("a proposal can revise only its own nodes"));
            }

            let text = (normalize_kind(&node.kind), node.content.trim());
            // Reuse an exact match without handing another document to the
            // model for editing. Temporary keys never become real node IDs.
            let matched = existing.or_else(|| by_text.get(&(text.0.as_str(), text.1)).copied());
            let id = if let Some(previous) = matched {
                previous.id.clone()
            } else if let Some(id) = seen_text.get(&text) {
                id.clone()
            } else {
                let fresh = format!(
                    "{}-org-{}",
                    resolved.class.id_prefix(),
                    &Uuid::new_v4().simple().to_string()[..16]
                );
                if self.main_id_exists(&fresh)? || ids.contains(&fresh) {
                    return Err(invalid("new node id already taken"));
                }
                fresh
            };
            aliases.insert(node.key.as_str(), id.clone());
            if !ids.insert(id.clone()) {
                continue;
            }
            seen_text.insert(text, id.clone());
            if matched.is_some_and(|n| !n.owned) {
                baseline.review.insert(id);
                continue;
            }
            sources.insert(id.clone(), anchor);
            managed.push((node, id, matched));
        }

        let mut updates = Vec::new();
        let mut edges = 0;
        let mut candidates = BTreeSet::new();
        let mut seen_links = self.retained_links(&sources)?;
        for (node, id, old) in managed {
            let mut input = UpsertNodeInput {
                id: id.clone(),
                kind: normalize_kind(&node.kind),
                content: node.content.trim().to_owned(),
                event_time: old.is_none().then(local_today),
                sources: vec![sources[&id].clone()],
                ..Default::default()
            };
            let mut targets = node.resolve_edges(
                &aliases,
                &by_id,
                &mut input,
                &mut seen_links,
                &mut candidates,
            )?;
            // Only the link reviewer can change cross-note decisions. Keep
            // existing references even if extraction omits or retypes them.
            for edge in old.into_iter().flat_map(|n| &n.edges) {
                if !state.fingerprints.contains_key(&edge.target)
                    && targets.insert((edge.relation.clone(), edge.target.clone()))
                {
                    positive_group(&mut input, &edge.relation)?.push(edge.target.clone());
                }
            }
            edges += targets.len();
            if old.is_some_and(|previous| {
                previous.content == input.content
                    && previous.kind == input.kind
                    && previous.sources == input.sources
                    && previous.edges.len() == targets.len()
                    && previous
                        .edges
                        .iter()
                        .all(|e| targets.contains(&(e.relation.clone(), e.target.clone())))
            }) {
                continue;
            }
            updates.push(input);
        }

        // Missing nodes may still be referenced elsewhere. Keep their text
        // and IDs, and flag the ambiguous evidence for human review.
        baseline.review.extend(
            state
                .fingerprints
                .keys()
                .filter(|id| !ids.contains(*id))
                .cloned(),
        );
        let mutation_id = if updates.is_empty() {
            None
        } else {
            let request = UpsertCaseRequest {
                case_id: CASE.into(),
                case_meta: baseline.before.is_none().then(|| CaseMetaPatch {
                    title: Some("Organized notes".into()),
                    tags: Some(vec![MARKER.into()]),
                    ..Default::default()
                }),
                section_heading: Some("Notes".into()),
                nodes: updates,
                // The entire old node, including every edge, matched the
                // trusted fingerprint. Hand-authored relations cannot reach here.
                allow_replace_edges: true,
                ..Default::default()
            };
            self.validate_tool_sources(&request)?;
            Some(
                self.upsert_checked(
                    &request,
                    "organizer",
                    false,
                    None,
                    CaseWrite::Organizer(baseline.before.as_deref()),
                )?
                .mutation_id,
            )
        };

        let mut next = state.clone();
        next.path = path.to_owned();
        next.source_digest = digest(source.as_bytes());
        let raw = read_optional(&self.mutation_path(CASE_PATH)?)?;
        if mutation_id.is_none() && raw != baseline.before {
            return Err(invalid("organization target changed during verification"));
        }
        let mut node_ids = Vec::new();
        for node in organized_case(raw.as_deref())? {
            if sources.contains_key(&node.id) {
                let hash = fingerprint(&node, path)?.ok_or_else(|| invalid("unverified result"))?;
                next.fingerprints.insert(node.id.clone(), hash);
                node_ids.push(node.id);
            }
        }
        if node_ids.len() != sources.len() {
            return Err(invalid("missing resulting node"));
        }
        Ok(OrganizerResult {
            state: next,
            mutation_id,
            node_ids,
            candidates,
            aliases: aliases
                .into_iter()
                .filter(|(_, id)| sources.contains_key(id))
                .map(|(key, id)| (key.to_owned(), id))
                .collect(),
            edges,
            review: baseline.review.into_iter().collect(),
        })
    }
}

impl OrganizerContextNode {
    /// Only truncated nodes need additional context from a matched window.
    pub fn needs_summary(&self) -> bool {
        self.content.chars().nth(ORGANIZER_SUMMARY_CHARS).is_some()
    }

    /// Check the full logical source path, allowing anchors and quoted text.
    pub fn cites_source(&self, path: &str) -> bool {
        cites(&self.sources, path)
    }

    /// Limit model-facing text and citations and drop all outgoing references.
    pub fn summarize(&mut self) {
        if let Some((end, _)) = self.content.char_indices().nth(ORGANIZER_SUMMARY_CHARS) {
            self.content.truncate(end);
            self.content.push('…');
        }
        self.sources.truncate(4);
        self.edges.clear();
    }

    /// One shared budget per point, regardless of how many leased pairs
    /// mention it. Repeated hits share a slot. Show both ends of an oversized
    /// window so the last fact in a long body can reach the reviewer.
    pub fn summarize_for_link(&mut self, mut spans: Vec<Range<usize>>) {
        if !spans.is_empty() && self.needs_summary() {
            let text = &self.content;
            spans.retain(|r| text.get(r.clone()).is_some_and(|s| !s.trim().is_empty()));
            spans.sort_unstable_by_key(|r| (r.start, r.end));
            spans.dedup();
            const PREFIX: usize = 96;
            let share = (ORGANIZER_SUMMARY_CHARS - PREFIX - 1) / spans.len().max(1);
            if !spans.is_empty() && share >= 4 {
                // Give unused space from short hits back to the opening.
                let reserved: usize = spans
                    .iter()
                    .map(|r| 1 + text[r.clone()].chars().take(share - 1).count())
                    .sum();
                let prefix = ORGANIZER_SUMMARY_CHARS - 1 - reserved;
                let mut end = text.char_indices().nth(prefix).unwrap().0;
                let mut summary = text[..end].to_owned();
                for span in spans {
                    let start = span.start.max(end);
                    if start >= span.end {
                        continue;
                    }
                    if start > end {
                        summary.push('…');
                    }
                    let hit = &text[start..span.end];
                    if hit.chars().nth(share - 1).is_some() {
                        let head = (share - 2) / 2;
                        summary.extend(hit.chars().take(head));
                        summary.push('…');
                        let tail_len = share - 2 - head;
                        let tail = hit.char_indices().rev().nth(tail_len - 1).unwrap().0;
                        summary.push_str(&hit[tail..]);
                    } else {
                        summary.push_str(hit);
                    }
                    end = span.end;
                }
                if end < text.len() {
                    summary.push('…');
                }
                self.content = summary;
            }
        }
        self.summarize();
    }

    fn from_case(node: &AstNode, owned: bool) -> Self {
        Self {
            id: node.id.clone(),
            owned,
            kind: node.kind.clone(),
            content: node.content.clone(),
            sources: node.sources.clone(),
            edges: node
                .edge_groups
                .iter()
                .flat_map(|group| {
                    group.target_ids.iter().map(|id| OrganizerEdge {
                        relation: group.relation.as_sql_str().to_lowercase(),
                        target: id.clone(),
                    })
                })
                .collect(),
        }
    }
}

impl OrganizerNode {
    fn citation(&self, path: &str, lines: &[&str]) -> Result<String> {
        if !is_valid_node_id(&self.key)
            || self.key.contains('/')
            // The Markdown parser only recognizes tags up to 24 characters.
            || self.kind.chars().count() > 24
            || self.kind.chars().any(char::is_control)
            || self.content.trim().is_empty()
            || self.content.trim().starts_with('@')
            || self.content.chars().any(char::is_control)
        {
            return Err(invalid("malformed node"));
        }
        let start = self.line_start;
        let end = self.line_end;
        if start == 0
            || start > end
            || end > lines.len()
            || lines[start - 1..end].iter().all(|s| s.trim().is_empty())
        {
            return Err(invalid("invalid source lines"));
        }
        let range = if start == end {
            format!("L{start}")
        } else {
            format!("L{start}-L{end}")
        };
        Ok(format!("{path}#{range}"))
    }

    fn resolve_edges(
        &self,
        aliases: &BTreeMap<&str, String>,
        by_id: &BTreeMap<&str, &OrganizerContextNode>,
        input: &mut UpsertNodeInput,
        links: &mut BTreeSet<(String, String)>,
        candidates: &mut BTreeSet<(String, String)>,
    ) -> Result<BTreeSet<(String, String)>> {
        let mut seen = BTreeSet::new();
        for edge in &self.edges {
            let target = aliases.get(edge.target.as_str()).unwrap_or(&edge.target);
            // A retained incoming link can be visible only for review. Ignore
            // a redundant reverse link without authorizing any new relation.
            if edge.relation == "links" && !links.insert(links::pair(&input.id, target)) {
                continue;
            }
            if target == &input.id
                || (!aliases.contains_key(edge.target.as_str())
                    && !by_id.contains_key(target.as_str()))
            {
                return Err(invalid("unknown or circular edge target"));
            }
            if by_id.get(target.as_str()).is_some_and(|n| !n.owned) {
                positive_group(input, &edge.relation)?;
                candidates.insert((input.id.clone(), target.clone()));
                continue;
            }
            if seen.insert((edge.relation.clone(), target.clone())) {
                positive_group(input, &edge.relation)?.push(target.clone());
            }
        }
        Ok(seen)
    }
}

fn positive_group<'a>(
    input: &'a mut UpsertNodeInput,
    relation: &str,
) -> Result<&'a mut Vec<String>> {
    Ok(match relation {
        "causes" => &mut input.causes,
        "supports" => &mut input.supports,
        "depends_on" => &mut input.depends_on,
        "links" => &mut input.links,
        _ => return Err(invalid("only positive relationships can be organized")),
    })
}
