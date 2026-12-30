//! Background organization is an intentionally smaller surface than a normal
//! upsert. A proposal is data, not a write command. The source, destination,
//! ownership records and target IDs come from the host and current Markdown.

use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::ops::Range;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::{batch::read_optional, UpsertCaseRequest, Vault};
use crate::{
    is_valid_node_id, local_today, normalize_kind, parse_case_markdown, AstNode, CaseMetaPatch,
    KeystaveError, NodeClass, NodeStatus, RecallRequest, Result, UpsertNodeInput,
};

mod assertions;
pub(super) use assertions::Assertions;
mod causality;
mod claims;
mod decisions;
mod evidence;
mod freshness;
pub use freshness::OrganizerReviewEvidence;
mod links;
use decisions::Changes;
pub use decisions::{
    CorrectionDecision, OrganizerCauseReview, OrganizerCorrection, OrganizerEvidence,
};
mod occurrences;
pub use occurrences::{OrganizerContinuation, OrganizerJunctions};
mod reconciliation;
mod structure;
mod support;
mod topics;
use evidence::{Evidence, SourceLines};
pub use links::{organizer_revision, OrganizerLink};
use topics::Cases;

pub(crate) const ORGANIZER_SUMMARY_CHARS: usize = 800;
const CASE: &str = "organized-notes";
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
    /// Human-readable topic title. Earlier providers omitted this field.
    #[serde(default)]
    pub topic: String,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    evidence: Option<Evidence>,
    fingerprints: BTreeMap<String, String>,
    // Previously observed denials cannot challenge a human decision again
    // on an unrelated edit. Keep only their scoped, directed evidence digests.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    denials: BTreeSet<String>,
    // Verified accounts waiting for an unavailable author. These never
    // grant write access to the reported claim.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    deferred_reports: Vec<support::Report>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    events: BTreeMap<String, occurrences::Scope>,
    // Only for matching a still-signed incident after a date is erased.
    // Never used for attestation or point ownership.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    dated_events: BTreeMap<String, occurrences::Scope>,
    // A retired point remains in Markdown and keeps its ownership check.
    // Its old edges no longer describe the latest source revision.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    omitted: BTreeSet<String>,
    // Only a byte-identical author from a previous pending decision may
    // recover ownership after undo. A new extraction retires these hashes.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pending_undo: BTreeMap<String, BTreeSet<String>>,
    // New directed statements have no pending marker in the prior Markdown.
    // Keep them by effect. Only pending_undo can authenticate a restored author.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    undo_nominations: BTreeMap<String, Vec<OrganizerCauseReview>>,
}

impl OrganizerState {
    pub fn has_deferred_reports(&self) -> bool {
        !self.deferred_reports.is_empty()
    }

    pub fn node_ids(&self) -> Vec<String> {
        self.fingerprints.keys().cloned().collect()
    }

    pub fn path(&self) -> &str {
        &self.path
    }

    pub fn source_digest(&self) -> &str {
        &self.source_digest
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
    #[serde(default)]
    pub topics: Vec<String>,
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
    /// A rejected replay supplied no new evidence. Keep the host's last
    /// verified retrieval terms, nominations and list of supported points.
    #[serde(skip)]
    pub preserve_evidence: bool,
    /// Prior revisions of reworded points with unchanged source evidence.
    #[serde(skip)]
    pub unchanged_evidence: BTreeMap<String, String>,
    #[serde(skip)]
    pub cause_reviews: Vec<OrganizerCauseReview>,
    #[serde(skip)]
    pub related_states: BTreeMap<String, OrganizerState>,
    /// Prior endpoints retained while applying unrelated changes.
    #[serde(skip)]
    pub retained: BTreeSet<String>,
    /// Ambiguous continuations may use spare capacity in an existing review.
    #[serde(skip)]
    pub junctions: BTreeSet<(String, String)>,
}

impl OrganizerResult {
    fn held(state: &OrganizerState, review: BTreeSet<String>) -> Self {
        Self {
            state: state.clone(),
            mutation_id: None,
            topics: Vec::new(),
            node_ids: Vec::new(),
            aliases: BTreeMap::new(),
            candidates: BTreeSet::new(),
            edges: 0,
            review: review.into_iter().collect(),
            preserve_evidence: true,
            unchanged_evidence: BTreeMap::new(),
            cause_reviews: Vec::new(),
            related_states: BTreeMap::new(),
            retained: BTreeSet::new(),
            junctions: BTreeSet::new(),
        }
    }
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
fn fingerprint(node: &AstNode, path: &str, case: &str) -> Result<Option<String>> {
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
    // Retain the original digest for legacy checkpoints. A point moved
    // between topic files by hand must never retain write ownership.
    let bytes = if case == CASE {
        serde_json::to_vec(&canonical)?
    } else {
        serde_json::to_vec(&(case, canonical))?
    };
    Ok(Some(digest(&bytes)))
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

pub type PendingClaims<'a> = &'a dyn Fn(&str) -> Vec<&'a OrganizerCauseReview>;

/// Historical checkpoints can identify a previously authored claim even
/// when its author cannot currently accept a correction or citation.
pub struct OrganizerHistory<'a> {
    pub recorded: &'a dyn Fn(&str) -> Option<&'a OrganizerState>,
    pub deferred: &'a [OrganizerCauseReview],
    /// Unresolved nominations, indexed by either endpoint's source.
    /// They reserve a decision but have no authority to establish a link.
    pub pending: PendingClaims<'a>,
}

struct Baseline {
    cases: Cases,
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
        self.sync_for_extraction(path)?;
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

    pub fn organizer_candidate(&self, id: &str) -> Result<Option<OrganizerContextNode>> {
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
        let cases = Cases::load(self, state.fingerprints.keys().map(String::as_str))?;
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
        for (id, (case, node)) in &cases.nodes {
            let hash = &state.fingerprints[id];
            let owned = id.contains("-org-")
                && !state.path.is_empty()
                && (fingerprint(node, path, case)?.as_ref() == Some(hash)
                    || (same_bytes
                        && fingerprint(node, &state.path, case)?.as_ref() == Some(hash)));
            if owned {
                review.remove(id);
            }
            seen.insert(id.clone());
            context.push(OrganizerContextNode::from_case(node, owned));
        }

        // Never duplicate an extraction after undo, a crash between the case
        // commit and host checkpoint, a manual correction or a lost checkpoint.
        let mut blocked = !review.is_empty();
        let mut cited = self.db.connection().prepare_cached(
            "SELECT n.id,n.kind,n.content,n.sources_json,
                    EXISTS (SELECT 1 FROM json_each(c.tags_json) WHERE value=?2),
                    EXISTS (SELECT 1 FROM cause_sources s WHERE s.path=?1 AND s.effect=n.id)
             FROM nodes n JOIN cases c ON c.case_id=n.case_id
             WHERE n.branch_id='main' AND n.tier='case'
             AND EXISTS (SELECT 1 FROM json_each(sources_json)
               WHERE value=?1 OR substr(value,1,length(?1)+1)=?1||'#'
                  OR substr(value,1,length(?1)+2)=?1||' \"')
             ORDER BY id",
        )?;
        let mut rows = cited.query([path, MARKER])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            if !seen.insert(id.clone()) {
                continue;
            }
            // A supplemental citation is read-only context for this
            // source. Only its primary account can hold write ownership.
            if !row.get::<_, bool>(5)? {
                blocked |= row.get::<_, bool>(4)?;
                review.insert(id.clone());
            }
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

        let mut recent = self.db.connection().prepare_cached(
            "SELECT n.id FROM nodes n JOIN cases c ON c.case_id=n.case_id
             WHERE n.branch_id='main' AND n.tier='case' AND n.status='active' AND n.is_folded=0
             AND EXISTS (SELECT 1 FROM json_each(c.tags_json) WHERE value=?1)
             AND n.id NOT IN (SELECT value FROM json_each(?2))
             ORDER BY n.rowid DESC LIMIT 12",
        )?;
        let mut rows = recent.query(rusqlite::params![MARKER, serde_json::to_string(&seen)?])?;
        while let Some(row) = rows.next()? {
            if let Some(node) = self.organizer_candidate(&row.get::<_, String>(0)?)? {
                context.push(node);
            }
        }
        Ok(Baseline {
            cases,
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
        self.apply_organizer_evidence(
            path,
            expected_source,
            state,
            proposal,
            OrganizerEvidence {
                matches,
                corrections: &[],
                peer: &|_| None,
            },
        )
    }

    /// Additional evidence can only select already known endpoints. A peer
    /// grant comes from the host and is verified against the effect's Markdown.
    pub fn apply_organizer_evidence(
        &mut self,
        path: &str,
        expected_source: &str,
        state: &OrganizerState,
        proposal: OrganizerProposal,
        scope: OrganizerEvidence<'_>,
    ) -> Result<OrganizerResult> {
        self.apply_organizer_with_deferred(path, expected_source, state, proposal, scope, &[])
    }

    /// Carry prior corrections across queue order without authorizing an
    /// edit to a stale peer. They are rechecked against the current author.
    pub fn apply_organizer_with_deferred(
        &mut self,
        path: &str,
        expected_source: &str,
        state: &OrganizerState,
        proposal: OrganizerProposal,
        scope: OrganizerEvidence<'_>,
        deferred: &[OrganizerCauseReview],
    ) -> Result<OrganizerResult> {
        let peer = scope.peer;
        self.apply_organizer_with_history(
            path,
            expected_source,
            state,
            proposal,
            scope,
            OrganizerHistory {
                recorded: &|path| peer(path),
                deferred,
                pending: &|_| Vec::new(),
            },
        )
    }

    /// The queue may know more authors than it can currently update.
    pub fn apply_organizer_with_history(
        &mut self,
        path: &str,
        expected_source: &str,
        state: &OrganizerState,
        proposal: OrganizerProposal,
        scope: OrganizerEvidence<'_>,
        history: OrganizerHistory<'_>,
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
            vault.sync_for_extraction(path)?;
            let mut baseline = vault.organizer_baseline(path, expected_source, state)?;
            for (id, expected) in &scope.matches.0 {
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
            let result = vault.organize_checked(
                path,
                expected_source,
                state,
                proposal,
                baseline,
                (scope, history),
            )?;
            verify(vault)?;
            Ok(result)
        })
    }

    fn organize_checked(
        &mut self,
        path: &str,
        source: &str,
        state: &OrganizerState,
        mut proposal: OrganizerProposal,
        mut baseline: Baseline,
        (scope, history): (OrganizerEvidence<'_>, OrganizerHistory<'_>),
    ) -> Result<OrganizerResult> {
        if baseline.blocked {
            return Ok(OrganizerResult::held(state, baseline.review));
        }
        let source_digest = digest(source.as_bytes());
        let mut prior_causes = BTreeMap::<&str, BTreeSet<&str>>::new();
        let lines: Vec<_> = source.trim_start_matches('\u{feff}').lines().collect();
        for node in &proposal.nodes {
            node.validate(&lines)?;
        }
        let mode = self.active_mode_schema()?;
        let evidence = SourceLines::for_path(&lines, path);
        let verified = evidence.verify(state, &baseline.cases, path, &source_digest, &lines)?;
        baseline
            .cases
            .restore_spelling(&mut proposal, &verified, path);
        // Settle the authored labels before matching occurrences, claims or
        // aliases. A proposed wording can require review, but must never
        // identify a different hop from the one that will be written.
        let changes = Changes::load(self, state)?;
        let revisions = proposal
            .nodes
            .iter()
            .filter_map(|n| {
                let old = &baseline.cases.nodes.get(&n.key)?.1;
                (old.content != n.content.trim() || old.kind != normalize_kind(&n.kind))
                    .then(|| n.key.clone())
            })
            .collect();
        let protected =
            changes.protected_labels(self, state, history.pending, &verified, &revisions)?;
        let mut disputed = BTreeSet::new();
        for n in proposal
            .nodes
            .iter_mut()
            .filter(|n| protected.contains(&n.key))
        {
            let old = &baseline.cases.nodes[&n.key].1;
            if evidence::disputed_summary(&old.content, &n.content) {
                disputed.insert(n.key.clone());
            }
            n.content.clone_from(&old.content);
            n.kind.clone_from(&old.kind);
        }
        // A temporary key can resolve to an owned point by text. Only
        // pre-bind a unique match. Repeated labels need the occurrence
        // index below, and explicit corrections can cite new evidence.
        let corrected: BTreeSet<_> = scope.corrections.iter().map(|c| c.from.as_str()).collect();
        let mut unique = BTreeMap::new();
        for (id, at) in &verified.citations {
            let old = &baseline.cases.nodes[id].1;
            unique
                .entry((old.kind.as_str(), old.content.as_str()))
                .and_modify(|slot| *slot = None)
                .or_insert(Some((id, at)));
        }
        let mut repeated = BTreeSet::new();
        let mut seen = BTreeSet::new();
        if !unique.is_empty() {
            for n in &proposal.nodes {
                let label = (
                    normalize_kind(&n.kind),
                    occurrences::batch_label(&n.content),
                );
                if !seen.insert(label.clone()) {
                    repeated.insert(label);
                }
            }
        }
        for n in &mut proposal.nodes {
            if corrected.contains(n.key.as_str()) {
                continue;
            }
            let at = verified.citations.get(&n.key).or_else(|| {
                if unique.is_empty() || state.fingerprints.contains_key(&n.key) {
                    return None;
                }
                let kind = normalize_kind(&n.kind);
                let (id, at) = (*unique.get(&(kind.as_str(), n.content.trim()))?)?;
                if !repeated.is_empty()
                    && repeated.contains(&(kind, occurrences::batch_label(&n.content)))
                {
                    return None;
                }
                (!corrected.contains(id.as_str())).then_some(at)
            });
            if let Some(at) = at {
                n.restore_anchor(at, &lines, verified.same_note)?;
            }
        }
        // A long note may have many points and links. Index the full baseline
        // once, preserving the first (highest priority) match for each text.
        let mut by_id = BTreeMap::new();
        let mut by_text = BTreeMap::new();
        // Match temporary keys against the revised text. Otherwise a new
        // observation repeating yesterday's value can claim the ID of a
        // correction later in this proposal, silently hiding the correction.
        let revisions: BTreeMap<_, _> = proposal
            .nodes
            .iter()
            .filter(|n| state.fingerprints.contains_key(&n.key))
            .map(|n| (n.key.as_str(), n))
            .collect();
        for item in &baseline.context {
            by_id.insert(item.id.as_str(), item);
            // A second reading of identical evidence cannot silently drop a
            // hop. Changed notes can still correct a previous explanation.
            if item.owned && !state.omitted.contains(&item.id) {
                for edge in &item.edges {
                    if edge.relation == "causes"
                        && state.fingerprints.contains_key(&edge.target)
                        && !state.omitted.contains(&edge.target)
                    {
                        prior_causes
                            .entry(&item.id)
                            .or_default()
                            .insert(&edge.target);
                    }
                }
            }
            let text = match revisions.get(item.id.as_str()) {
                Some(node) => (normalize_kind(&node.kind), node.content.trim()),
                None => (item.kind.clone(), item.content.as_str()),
            };
            by_text.entry(text).or_insert(item);
        }
        // An edit elsewhere in a long note cannot withdraw a cited hop.
        // Only the current evidence is authoritative for an actual correction.
        prior_causes.retain(|effect, causes| {
            causes.retain(|id| verified.citations.contains_key(*id));
            !causes.is_empty() && verified.citations.contains_key(*effect)
        });
        let events = &evidence.events;
        let deferred = history.deferred;
        let reports = occurrences::Reports::new(
            &proposal,
            &baseline.context,
            &baseline.cases,
            &verified,
            &evidence,
        );
        let local_causes = self.new_causal_occurrences(
            &proposal,
            &mut by_text,
            &by_id,
            &reports,
            events,
            &history,
        )?;
        let mut aliases = BTreeMap::new();
        let mut sources = BTreeMap::new();
        let mut ids = BTreeSet::new();
        let mut managed: Vec<(Cow<OrganizerNode>, String, Option<&OrganizerContextNode>)> =
            Vec::new();
        let mut seen_text = BTreeMap::<_, usize>::new();
        let mut reused = BTreeSet::new();
        let mut recheck = BTreeSet::new();

        for node in &proposal.nodes {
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
            let (group, matched) = reports.resolve(node, existing, by_text.get(&text).copied());
            let matched =
                matched.filter(|item| item.owned || !local_causes.contains(item.id.as_str()));
            let identity = (text.0, occurrences::batch_label(text.1), group);
            if let Some(&index) = seen_text
                .get(&identity)
                .filter(|&&i| matched.is_none_or(|previous| previous.id == managed[i].1))
            {
                // Two keys for the same point may carry different evidence.
                // Keep one anchor covering both and resolve all edges after aliasing.
                let (first, id, _) = &mut managed[index];
                let first = first.to_mut();
                recheck.insert(id.clone());
                first.line_start = first.line_start.min(node.line_start);
                first.line_end = first.line_end.max(node.line_end);
                first
                    .edges
                    .extend_from_slice(&local_causes.local_node(node).edges);
                aliases.insert(node.key.as_str(), id.clone());
                sources.insert(id.clone(), first.citation(path));
                continue;
            }
            let id = if let Some(previous) = matched {
                previous.id.clone()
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
            if matched.is_some_and(|n| !n.owned) {
                reused.insert(id);
                continue;
            }
            seen_text.insert(identity, managed.len());
            sources.insert(id.clone(), node.citation(path));
            managed.push((local_causes.local_node(node), id, matched));
        }

        let mut updates = BTreeMap::<String, Vec<_>>::new();
        let mut destinations = BTreeMap::new();
        let mut node_ids = Vec::new();
        let mut unchanged_evidence = BTreeMap::new();
        let mut changed = BTreeSet::new();
        let mut changes = Changes::collect(
            changes,
            self,
            &scope,
            &by_id,
            &aliases,
            (&verified, state),
            (&lines, &evidence),
        )?;
        // A merged range or a late alias can still change the incident.
        // Resolve that range before the final reservation and link checks.
        for (node, id, _) in &mut managed {
            if let Some(at) = verified
                .citations
                .get(id)
                .filter(|at| sources[id] != **at && !changes.has_correction(id))
            {
                node.to_mut()
                    .restore_anchor(at, &lines, verified.same_note)?;
                let final_source = node.citation(path);
                if sources[id] != final_source {
                    sources.insert(id.clone(), final_source);
                    recheck.insert(id.clone());
                }
            }
        }
        if !recheck.is_empty() {
            let points: BTreeMap<_, _> = managed
                .iter()
                .map(|(n, id, _)| {
                    (
                        id.as_str(),
                        (n.content.trim(), events.scope(n.line_start, n.line_end)),
                    )
                })
                .collect();
            let mut batch = claims::ReportBatch::default();
            for (n, id, _) in &managed {
                for edge in &n.edges {
                    let target = aliases.get(edge.target.as_str()).unwrap_or(&edge.target);
                    if !recheck.contains(id) && !recheck.contains(target) {
                        continue;
                    }
                    if let Some(&(cause, left)) = points.get(target.as_str()) {
                        let (effect, right) = points[id.as_str()];
                        batch.insert((target, id), (cause, effect), [left, right]);
                    }
                }
            }
            let repeats = batch.reserved(self, history.pending)?;
            if !repeats.is_empty() {
                for (node, id, _) in &mut managed {
                    node.to_mut().edges.retain(|edge| {
                        let target = aliases.get(edge.target.as_str()).unwrap_or(&edge.target);
                        !repeats.contains(&(target.clone(), id.clone()))
                    });
                }
            }
        }
        for (effect, cause) in changes.challenged() {
            if let Some(parents) = prior_causes.get_mut(effect) {
                parents.remove(cause);
            }
        }
        let mut retained = BTreeSet::new();
        let mut candidates = BTreeSet::new();
        let mut seen_links = self.retained_links(&sources)?;
        // Reserve pairs before resolving edges in either direction. A precise
        // local relation supersedes a proposed generic link, regardless of
        // proposal order. Leave previously recorded relationships alone.
        if managed
            .iter()
            .any(|(n, _, _)| n.edges.iter().any(|e| e.relation == "links"))
        {
            for (node, id, _) in &managed {
                for edge in &node.edges {
                    if edge.relation != "links" {
                        let target = aliases.get(edge.target.as_str()).unwrap_or(&edge.target);
                        if sources.contains_key(target) {
                            seen_links.insert(links::pair(id, target));
                        }
                    }
                }
            }
            for (_, id, old) in &managed {
                for edge in old.iter().flat_map(|n| &n.edges) {
                    if edge.relation == "links" && sources.contains_key(&edge.target) {
                        seen_links.remove(&links::pair(id, &edge.target));
                    }
                }
            }
        }
        // A directed proof lives on the effect even when only the cause
        // was rewritten. Revisit only proposed dependents of changed labels.
        let relabeled: BTreeSet<_> = managed
            .iter()
            .filter(|(node, _, old)| old.is_some_and(|p| p.content != node.content.trim()))
            .map(|(_, id, _)| id.clone())
            .collect();
        let proposed = managed.iter().flat_map(|(n, id, _)| {
            n.edges.iter().map(|e| {
                let target = aliases.get(e.target.as_str()).unwrap_or(&e.target);
                (id.as_str(), target.as_str())
            })
        });
        let inactive = baseline.cases.reserved_pairs(
            self,
            managed
                .iter()
                .map(|(n, id, _)| (id.as_str(), n.content.as_str(), sources[id].as_str())),
            proposed,
        )?;
        for (mut node, id, old) in managed {
            if !inactive.is_empty() && !node.edges.is_empty() {
                node.to_mut().edges.retain(|edge| {
                    let target = aliases.get(edge.target.as_str()).unwrap_or(&edge.target);
                    let Some(status) = inactive.get(&links::pair(&id, target)) else {
                        return true;
                    };
                    if *status == crate::ast::CauseStatus::Pending {
                        baseline.review.extend([id.clone(), target.clone()]);
                    }
                    false
                });
            }
            let case = baseline.cases.destination(self, &id, &node.topic)?;
            node_ids.push(id.clone());
            destinations.insert(id.clone(), case.clone());
            // A correction cites the relationship. It does not silently
            // change the source or identity of either endpoint.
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
                &mut changes.nominated,
            )?;
            if let Some(previous) = old {
                // Passage changes can invalidate evidence on either side.
                // They never authorize a rewrite of the reviewed identity.
                let same_evidence = previous.kind == input.kind
                    && verified.citations.get(&id) == input.sources.first();
                if same_evidence && (relabeled.contains(&id) || protected.contains(&id)) {
                    unchanged_evidence.insert(id.clone(), organizer_revision(previous));
                }
                if !same_evidence && (!verified.same_note || state.omitted.contains(&id)) {
                    changed.insert(id.clone());
                }
                if protected.contains(&id) {
                    if !same_evidence {
                        baseline.review.insert(id.clone());
                    } else if disputed.contains(&id) {
                        retained.insert(id.clone());
                    }
                }
            }
            if let Some(previous) = prior_causes.get_mut(id.as_str()) {
                for cause in &input.causes {
                    if sources.contains_key(cause) {
                        previous.remove(cause.as_str());
                    }
                }
            }
            // Only the link reviewer can change cross-note decisions. Keep
            // existing references even if extraction omits or retypes them.
            for edge in old.into_iter().flat_map(|n| &n.edges) {
                if !state.fingerprints.contains_key(&edge.target)
                    && targets.insert((edge.relation.clone(), edge.target.clone()))
                {
                    positive_group(&mut input, &edge.relation)?.push(edge.target.clone());
                }
            }
            if old.is_some_and(|previous| {
                previous.content == input.content
                    && !input
                        .causes
                        .iter()
                        .any(|id| relabeled.contains(id.trim_start_matches('#')))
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
            updates.entry(case).or_default().push(input);
        }

        verified.protect_identities(&baseline.cases, &updates, &lines, &mut retained)?;

        // Missing nodes may still be referenced elsewhere. Keep their text
        // and IDs, and flag the ambiguous evidence for human review.
        let mut omitted: BTreeSet<_> = state
            .fingerprints
            .keys()
            .filter(|id| !ids.contains(*id))
            .cloned()
            .collect();
        baseline.review.extend(omitted.iter().cloned());
        // Compare resolved IDs in order, including omitted endpoints.
        prior_causes.retain(|_, causes| !causes.is_empty());
        if !prior_causes.is_empty() {
            causality::accept_refinements(
                &mut prior_causes,
                &updates,
                &sources,
                state,
                &baseline.cases,
            );
        }
        let identities = retained.clone();
        for (&effect, causes) in &prior_causes {
            retained.insert(effect.to_owned());
            retained.extend(causes.iter().copied().map(str::to_owned));
        }
        baseline.review.extend(retained.iter().cloned());
        if !retained.is_empty() && verified.same_note && changes.is_empty() && deferred.is_empty() {
            baseline.review.extend(reused);
            let mut held = OrganizerResult::held(state, baseline.review);
            held.refresh_citations(
                self,
                &mut baseline.cases,
                path,
                source_digest,
                evidence,
                &verified,
            )?;
            return Ok(held);
        }

        local_causes.review(&aliases, reused, &mut baseline.review);
        let mut junctions = local_causes.bridges(&aliases);
        if !retained.is_empty() {
            // On a partial edit retain disputed endpoints including omitted
            // ones. Still commit independent facts in the same undo batch.
            let mut restored = BTreeSet::new();
            updates.retain(|_, nodes| {
                nodes.retain_mut(|n| {
                    if !retained.contains(&n.id) {
                        return true;
                    }
                    if identities.contains(&n.id) {
                        return false;
                    }
                    restored.insert(n.id.clone());
                    reconciliation::restore(
                        n,
                        &baseline.cases.nodes[&n.id].1,
                        &verified.citations[&n.id],
                        &prior_causes,
                    )
                });
                !nodes.is_empty()
            });
            candidates.retain(|(id, _)| !retained.contains(id));
            junctions.retain(|(id, _)| !retained.contains(id));
            unchanged_evidence.retain(|id, _| !retained.contains(id));
            changed.retain(|id| !retained.contains(id));
            for id in &retained {
                if omitted.remove(id) {
                    node_ids.push(id.clone());
                }
                let (case, original) = &baseline.cases.nodes[id];
                let citation = &verified.citations[id];
                if !restored.contains(id) && citation != &original.sources[0] {
                    let mut prior = original.to_upsert_node_input();
                    prior.sources = vec![citation.clone()];
                    updates.entry(case.clone()).or_default().push(prior);
                }
                destinations.insert(id.clone(), case.clone());
            }
        }
        // The entire old node, including every edge, matched the trusted
        // fingerprint. Hand-authored relations cannot reach here.
        if !verified.same_note {
            changed.extend(
                omitted
                    .iter()
                    .filter(|id| {
                        !state.omitted.contains(*id) && !verified.citations.contains_key(*id)
                    })
                    .cloned(),
            );
        }
        let changed_causes = self.changed_cross_causes(state, &changed)?;
        changes.include_changed(
            &changed_causes,
            &changed,
            (&sources, &by_id),
            &verified,
            &baseline.cases,
            deferred,
        );
        let mut related_states = changes.stage(
            self,
            &scope,
            &mut baseline.cases,
            &mut updates,
            &mut baseline.review,
            &source_digest,
        )?;
        let mut next = state.clone();
        baseline.cases.corroborate(
            self,
            (&scope, &history),
            &mut related_states,
            &mut updates,
            local_causes,
            (
                path,
                &evidence,
                &changes.assertions,
                &mut next.deferred_reports,
            ),
        )?;
        let cause_reviews = changes.reviews;

        let mutation_id = baseline.cases.write(self, updates, true)?;
        let topics = baseline.cases.titles(&destinations);
        decisions::finish_peers(self, &mut baseline.cases, &mut related_states, state)?;

        for id in &omitted {
            if let Some((case, node)) = baseline.cases.nodes.get(id) {
                if baseline.cases.records.inactive.contains_key(id) {
                    next.fingerprints.insert(
                        id.clone(),
                        fingerprint(node, path, case)?
                            .ok_or_else(|| invalid("changed omitted node"))?,
                    );
                }
            }
        }
        next.denials = changes.denials;
        next.omitted = omitted;
        next.events = events.checkpoint(&baseline.cases, &next.omitted, path);
        for (id, &event) in &state.events {
            if event.numbered()
                && event != event.without_date()
                && next.events.get(id) != Some(&event)
                && baseline.cases.nodes.get(id).is_some_and(|(_, n)| {
                    !n.cause_proofs.is_empty() || !n.inactive_causes.is_empty()
                })
            {
                next.dated_events.entry(id.clone()).or_insert(event);
            }
        }
        next.path = path.to_owned();
        next.source_digest = source_digest;
        next.evidence = if baseline.cases.nodes.is_empty() {
            None
        } else {
            Some(evidence.checkpoint(&baseline.cases, &next, self)?)
        };
        if state.source_digest != next.source_digest {
            next.pending_undo.clear();
            next.undo_nominations.clear();
        }
        let mut edges = 0;
        for (id, case) in destinations {
            let (_, node) = baseline
                .cases
                .nodes
                .get(&id)
                .filter(|(actual, _)| actual == &case)
                .ok_or_else(|| invalid("missing resulting node"))?;
            edges += node
                .edge_groups
                .iter()
                .map(|group| group.target_ids.len())
                .sum::<usize>();
            let hash =
                fingerprint(node, path, &case)?.ok_or_else(|| invalid("unverified result"))?;
            next.fingerprints.insert(id, hash);
        }
        Ok(OrganizerResult {
            state: next,
            mutation_id,
            topics,
            node_ids,
            candidates,
            aliases: aliases
                .into_iter()
                .filter(|(_, id)| sources.contains_key(id))
                .map(|(key, id)| (key.to_owned(), id))
                .collect(),
            edges,
            review: baseline.review.into_iter().collect(),
            preserve_evidence: false,
            unchanged_evidence,
            cause_reviews,
            related_states,
            retained,
            junctions,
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
    fn validate(&self, lines: &[&str]) -> Result<()> {
        if !is_valid_node_id(&self.key)
            || self.key.contains('/')
            // The Markdown parser only recognizes tags up to 24 characters.
            || self.kind.chars().count() > 24
            || self.kind.chars().any(char::is_control)
            || self.content.trim().is_empty()
            || self.content.trim().starts_with('@')
            || self.content.chars().any(char::is_control)
            || self.edges.iter().any(|edge| edge.target == self.key)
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
        Ok(())
    }

    fn restore_anchor(&mut self, verified: &str, lines: &[&str], same_note: bool) -> Result<()> {
        if same_note
            || !lines[self.line_start - 1..self.line_end]
                .iter()
                .any(|s| s.contains(self.content.trim()))
        {
            if let Some((_, range)) = verified.rsplit_once('#') {
                (self.line_start, self.line_end) =
                    crate::vault::source_line_bounds(range, lines.len())?;
            }
        }
        Ok(())
    }

    fn citation(&self, path: &str) -> String {
        let range = freshness::citation(self.line_start, self.line_end);
        format!("{path}#{range}")
    }

    fn resolve_edges(
        &self,
        aliases: &BTreeMap<&str, String>,
        by_id: &BTreeMap<&str, &OrganizerContextNode>,
        input: &mut UpsertNodeInput,
        links: &mut BTreeSet<(String, String)>,
        candidates: &mut BTreeSet<(String, String)>,
        nominated: &mut BTreeSet<(String, String)>,
    ) -> Result<BTreeSet<(String, String)>> {
        let mut seen = BTreeSet::new();
        for edge in &self.edges {
            let target = aliases.get(edge.target.as_str()).unwrap_or(&edge.target);
            // Exact copies can refer to each other. Their generic association
            // vanishes when both keys resolve to a single node.
            if target == &input.id
                && edge.relation == "links"
                && aliases.contains_key(edge.target.as_str())
            {
                continue;
            }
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
                if edge.relation == "causes" {
                    nominated.insert((input.id.clone(), target.clone()));
                }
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
