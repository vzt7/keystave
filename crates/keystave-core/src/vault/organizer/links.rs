//! Reconcile a batch of cross-document candidates. The model can name only
//! edges. Node fields and the existing edge set always come from Markdown.

mod undo;

use super::{
    digest, fingerprint, invalid, positive_group, read_optional, source_path_guard, AstNode, Cases,
    OrganizerContextNode, OrganizerEdge, OrganizerState, Result, UpsertNodeInput, Vault,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

type Witnesses = BTreeMap<(String, String), String>;
type States = BTreeMap<String, OrganizerState>;
// Only a lone generic relation is eligible for an explicit upgrade.
type Reservations = BTreeMap<(String, String), Option<OrganizerLink>>;
type BatchResult = (States, BTreeSet<(String, String)>);

// A provider lease never carries authority to settle a suspended cause.
enum Review<'a> {
    Decision(
        &'a [(super::OrganizerCauseReview, bool)],
        Option<super::PendingClaims<'a>>,
        &'a [String],
    ),
    Continuation(Witnesses, Vec<String>),
    Automatic(Witnesses, super::PendingClaims<'a>),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OrganizerLink {
    /// The node carrying the Markdown edge, including for causes and supports.
    pub from: String,
    pub target: String,
    pub relation: String,
}

/// A decision remains valid across edge additions, ownership changes and
/// renumbered source lines. Ownership is separately verified at write time.
pub fn organizer_revision(node: &OrganizerContextNode) -> String {
    let mut hash = blake3::Hasher::new();
    // Additional attestations do not change the primary event and cannot
    // create new model work for every neighbor of the same point.
    let primary = if node.id.contains("-org-") {
        1
    } else {
        node.sources.len()
    };
    let paths = node.sources.iter().take(primary).map(|citation| {
        let path = citation
            .split_once(" \"")
            .map_or(citation.as_str(), |(path, _)| path);
        path.rsplit_once("#L").map_or(path, |(source, _)| source)
    });
    for field in [node.id.as_str(), &node.kind, &node.content]
        .into_iter()
        .chain(paths)
    {
        hash.update(&(field.len() as u64).to_le_bytes());
        hash.update(field.as_bytes());
    }
    hash.finalize().to_hex().to_string()
}

pub(super) fn pair(a: &str, b: &str) -> (String, String) {
    if a < b {
        (a.to_owned(), b.to_owned())
    } else {
        (b.to_owned(), a.to_owned())
    }
}

fn owners(states: &BTreeMap<String, OrganizerState>) -> Result<BTreeMap<&str, &str>> {
    let mut owners = BTreeMap::new();
    for (path, state) in states {
        source_path_guard(path)?;
        if state.path() != path {
            return Err(invalid("link checkpoint belongs to a different note"));
        }
        for id in state.fingerprints.keys() {
            if !id.contains("-org-") || owners.insert(id.as_str(), path.as_str()).is_some() {
                return Err(invalid("invalid or ambiguous link owner"));
            }
        }
    }
    Ok(owners)
}

pub(super) fn verified(node: &AstNode, state: &OrganizerState, case: &str) -> Result<bool> {
    Ok(fingerprint(node, state.path(), case)?
        .is_some_and(|hash| state.fingerprints.get(&node.id) == Some(&hash)))
}

impl Cases {
    pub(super) fn observation(&self, id: &str) -> Option<&String> {
        self.observations
            .get(id)
            .or_else(|| self.nodes.get(id)?.1.sources.first())
    }

    fn unsupported_links(
        &self,
        vault: &Vault,
        links: &[OrganizerLink],
        current: &BTreeMap<String, String>,
        allow_hold: bool,
        pending: Option<super::PendingClaims<'_>>,
    ) -> Result<BTreeSet<(String, String)>> {
        let edges = || links.iter().filter(|e| e.relation == "causes");
        let supported = vault.checked_crossings(
            edges().map(|e| {
                let cue = self
                    .witnesses
                    .get(&(e.from.clone(), e.target.clone()))
                    .map_or(Crossing::Proposal(allow_hold), Crossing::Handoff);
                (e.from.as_str(), e.target.as_str(), cue)
            }),
            current,
            pending,
            |id| {
                let n = &self.nodes.get(id)?.1;
                let citation = self.observation(id)?;
                Some((n.content.as_str(), citation.as_str()))
            },
        )?;
        Ok(edges()
            .filter(|e| !supported.contains_key(&(e.from.clone(), e.target.clone())))
            .map(|e| pair(&e.from, &e.target))
            .collect())
    }
}

type Anchors = BTreeMap<(String, String), ([String; 2], Option<String>)>;

#[derive(Clone, Copy)]
enum Crossing<'a> {
    Proposal(bool),
    Handoff(&'a [String; 2]),
    Statement(&'a super::OrganizerCauseReview),
}

impl Vault {
    /// Shortlist only the affected recommendations. A recommendation and
    /// its acceptance must agree on both endpoints and the directed passage.
    pub fn organizer_nominations<'a>(
        &self,
        claims: impl Iterator<Item = &'a super::OrganizerCauseReview>,
        pending: Option<super::PendingClaims<'_>>,
    ) -> Result<Anchors> {
        let claims: Vec<_> = claims.filter(|c| !c.suspended).collect();
        let mut points = BTreeMap::new();
        for claim in &claims {
            for id in [&claim.effect, &claim.cause] {
                if let std::collections::btree_map::Entry::Vacant(slot) = points.entry(id.as_str())
                {
                    slot.insert(self.organizer_candidate(id)?);
                }
            }
        }
        self.checked_crossings(
            claims
                .into_iter()
                .map(|r| (r.effect.as_str(), r.cause.as_str(), Crossing::Statement(r))),
            &BTreeMap::new(),
            pending,
            |id| {
                let n = points.get(id)?.as_ref()?;
                Some((n.content.as_str(), n.sources.first()?.as_str()))
            },
        )
    }

    /// An older queue can contain multiple nominations for one event.
    /// Re-extraction may retire a missing statement, but cannot silently
    /// discard a denial attached to an otherwise live duplicate.
    pub fn organizer_nomination_dispute(
        &self,
        claim: &super::OrganizerCauseReview,
    ) -> Result<Option<String>> {
        let Some(old) = claim.incident.as_deref() else {
            return Ok(None);
        };
        let (Some(a), Some(b)) = (
            self.organizer_candidate(&claim.cause)?,
            self.organizer_candidate(&claim.effect)?,
        ) else {
            return Ok(None);
        };
        let labels = (a.content.as_str(), b.content.as_str());
        let mut scopes = [super::occurrences::Scope::default(); 2];
        let mut dispute = None;
        for (i, point) in [&a, &b].iter().enumerate() {
            let Some((path, anchor)) = point.sources.first().and_then(|s| s.rsplit_once('#'))
            else {
                return Ok(None);
            };
            let Some(text) = read_optional(&self.mutation_path(path)?)? else {
                return Ok(None);
            };
            let index = super::freshness::PassageIndex::new(&text, path);
            let Ok((first, last)) =
                crate::vault::source_line_bounds(anchor, index.lines.structure.prose.len())
            else {
                return Ok(None);
            };
            let Some(account) = index.statement_scope((first, last), (first, last), labels) else {
                return Ok(None);
            };
            scopes[i] = account.scope;
            if let Some((line, _)) = index.assertions.conflict(labels.0, labels.1, first) {
                dispute = Some(format!("{path}#L{line}"));
            }
        }
        Ok(dispute.filter(|_| {
            super::claims::nomination_key(scopes, labels)
                .is_some_and(|new| super::claims::renew_nomination(old, &new).is_some())
        }))
    }

    // A search hit or model vote is not directed evidence. Parse each note
    // once per batch. A handoff already has two signed local hops, but a
    // dispute on either side still bars the crossing.
    fn checked_crossings<'a>(
        &self,
        edges: impl Iterator<Item = (&'a str, &'a str, Crossing<'a>)>,
        current: &BTreeMap<String, String>,
        pending: Option<super::PendingClaims<'_>>,
        point: impl Fn(&str) -> Option<(&'a str, &'a str)>,
    ) -> Result<Anchors> {
        let mut checks = Vec::new();
        let mut by_path = BTreeMap::<&str, Vec<_>>::new();
        let endpoint = |id: &str| {
            let (content, source) = point(id)?;
            let (path, anchor) = source.rsplit_once('#')?;
            Some((path, anchor, content))
        };
        for (effect, cause, cue) in edges {
            let Some((a, b)) = endpoint(cause).zip(endpoint(effect)) else {
                continue;
            };
            if a.0 == b.0 {
                continue;
            }
            let ranges = match cue {
                Crossing::Handoff(pair) => pair.clone(),
                _ => [a.1.to_owned(), b.1.to_owned()],
            };
            for (i, path) in [a.0, b.0].into_iter().enumerate() {
                by_path.entry(path).or_default().push((checks.len(), i));
            }
            checks.push(((effect, cause), ranges, [None; 2], cue, (a.2, b.2)));
        }
        for (path, refs) in by_path {
            let loaded;
            let raw = if let Some(s) = current.get(path) {
                s
            } else {
                let Some(text) = read_optional(&self.mutation_path(path)?)? else {
                    continue;
                };
                loaded = text;
                &loaded
            };
            let index = super::freshness::PassageIndex::new(raw, path);
            for (at, i) in refs {
                let (_, anchors, evidence, cue, labels) = &mut checks[at];
                let (a, b) = *labels;
                let cue = *cue;
                let Ok((first, last)) = crate::vault::source_line_bounds(
                    &anchors[i],
                    index.lines.structure.prose.len(),
                ) else {
                    continue;
                };
                let disputed = index.assertions.conflict(a, b, first).is_some();
                if (disputed && !matches!(cue, Crossing::Proposal(true)))
                    || index.assertions.vetoes(a, b, first, last)
                {
                    continue;
                }
                let observed = (first, last);
                let mut statement = observed;
                let supported = match cue {
                    Crossing::Handoff(_) => true,
                    Crossing::Proposal(_) => {
                        disputed || index.assertions.supports(a, b, first, last)
                    }
                    Crossing::Statement(_) if i == 0 => false,
                    Crossing::Statement(r) => {
                        // Bind the relation to the reviewed statement independently
                        // of the line identifying the original observation.
                        let Some((start, end)) =
                            index
                                .assertions
                                .statement(a, b, first, (r.line_start, r.line_end))
                        else {
                            continue;
                        };
                        statement = (start, end);
                        anchors[i] = super::freshness::citation(start, end);
                        true
                    }
                };
                evidence[i] = index
                    .statement_scope(observed, statement, (a, b))
                    .map(|account| (account, supported));
            }
        }
        // A search hit and a direct correction can name different IDs for
        // the same step. Both must respect the existing author's decision.
        let mut batch = super::claims::ReportBatch::default();
        let mut supported: Anchors = checks
            .into_iter()
            .filter_map(|((effect, cause), anchors, [a, b], cue, labels)| {
                let (left, p) = a?;
                let (right, q) = b?;
                if !(p || q) || !left.compatible(right) {
                    return None;
                }
                let (left, right) = (left.scope, right.scope);
                let key = if let Crossing::Statement(claim) = cue {
                    let key = super::claims::nomination_key([left, right], labels);
                    if let Some(old) = claim.incident.as_deref() {
                        let new = key.as_deref()?;
                        let restored = super::claims::renew_nomination(old, new).or_else(|| {
                            if old.contains('+') || new.contains('+') {
                                return None;
                            }
                            // A single legacy signature has no date-free
                            // lookup. Both hashes must name this very edit.
                            [cause, effect].into_iter().find_map(|id| {
                                let (_, src) = point(id)?;
                                let (path, r) = src.rsplit_once('#')?;
                                let (first, last) =
                                    crate::vault::source_line_bounds(r, usize::MAX).ok()?;
                                let scope = self.previous_events(path, None)?.scope(first, last);
                                (scope != scope.without_date()
                                    && super::claims::incident_key(scope, labels.0, labels.1)
                                        == old
                                    && super::claims::incident_key(
                                        scope.without_date(),
                                        labels.0,
                                        labels.1,
                                    ) == new)
                                    .then(|| format!("{old}+~{new}"))
                            })
                        })?;
                        Some(restored)
                    } else {
                        key
                    }
                } else {
                    None
                };
                // A handoff deliberately spans two occurrences of the same
                // local claim. Its two verified witnesses identify the join.
                if !matches!(cue, Crossing::Handoff(_))
                    && !batch.insert((cause, effect), labels, [left, right])
                {
                    return None;
                }
                Some(((effect.to_owned(), cause.to_owned()), (anchors, key)))
            })
            .collect();
        for (cause, effect) in batch.crossings(self, pending)?.into_keys() {
            supported.remove(&(effect.to_owned(), cause.to_owned()));
        }
        Ok(supported)
    }

    /// Reuse the signed local observations that made a handoff possible.
    /// Query only nominated points. A cross-note decision must never change
    /// its own evidence or inherit another incident's identical labels.
    pub fn organizer_local_proofs(
        &self,
        points: &BTreeSet<&str>,
    ) -> Result<BTreeMap<(String, String), String>> {
        if points.is_empty() {
            return Ok(BTreeMap::new());
        }
        let mut query = self.db.connection().prepare_cached(
            "SELECT p.cause,p.effect,p.lhs,p.rhs
             FROM cause_proofs p
             CROSS JOIN cause_points a ON a.id=p.cause
             CROSS JOIN cause_points b ON b.id=p.effect AND b.path=a.path
             WHERE (p.cause IN (SELECT value FROM json_each(?1))
                    OR p.effect IN (SELECT value FROM json_each(?1)))
               AND p.blocked=0",
        )?;
        let mut rows = query.query([serde_json::to_string(points)?])?;
        let mut out = BTreeMap::new();
        while let Some(r) = rows.next()? {
            let cause: String = r.get(0)?;
            let effect: String = r.get(1)?;
            let left: String = r.get(2)?;
            let right: String = r.get(3)?;
            let stamp = digest(&serde_json::to_vec(&(&cause, &effect, left, right))?);
            out.insert((cause, effect), stamp);
        }
        Ok(out)
    }

    // A changed passage can be on either side of an existing cross-note
    // cause. The other author need not be in this note's recall window.
    pub(super) fn changed_cross_causes(
        &self,
        state: &OrganizerState,
        changed: &BTreeSet<String>,
    ) -> Result<BTreeSet<(String, String)>> {
        let mut pairs = BTreeSet::new();
        if changed.is_empty() {
            return Ok(pairs);
        }
        let mut sql = self.db.connection().prepare_cached(
            "SELECT target_id, source_id FROM organizer_edges
             WHERE branch_id='main' AND polarity='positive' AND relation='CAUSES'
             AND source_id IN (SELECT value FROM json_each(?1))
             UNION ALL SELECT target_id, source_id FROM organizer_edges
             WHERE branch_id='main' AND polarity='positive' AND relation='CAUSES'
             AND target_id IN (SELECT value FROM json_each(?1))",
        )?;
        let mut rows = sql.query([serde_json::to_string(changed)?])?;
        while let Some(row) = rows.next()? {
            let effect: String = row.get(0)?;
            let cause: String = row.get(1)?;
            if state.fingerprints.contains_key(&effect) != state.fingerprints.contains_key(&cause) {
                pairs.insert((effect, cause));
            }
        }
        Ok(pairs)
    }

    /// Add only the positive Markdown references to this note's verified
    /// nodes. Use each endpoint index directly instead of loading the graph.
    pub(super) fn include_incoming_references(
        &self,
        context: &mut Vec<OrganizerContextNode>,
    ) -> Result<()> {
        let owned: Vec<_> = context.iter().filter(|n| n.owned).map(|n| &n.id).collect();
        if owned.is_empty() {
            return Ok(());
        }
        // Causes and supports are stored from the cited evidence to the
        // conclusion, which is the node carrying the Markdown reference.
        let mut stmt = self.db.connection().prepare_cached(
            "SELECT target_id AS owner, lower(relation) AS kind, source_id AS ref
             FROM organizer_edges WHERE branch_id='main' AND polarity='positive'
               AND relation IN ('CAUSES','SUPPORTS')
               AND source_id IN (SELECT value FROM json_each(?1))
             UNION ALL
             SELECT source_id, lower(relation), target_id
             FROM organizer_edges WHERE branch_id='main' AND polarity='positive'
               AND relation IN ('DEPENDS_ON','LINKS')
               AND target_id IN (SELECT value FROM json_each(?1))
             ORDER BY owner, kind, ref",
        )?;
        let mut rows = stmt.query([serde_json::to_string(&owned)?])?;
        let mut incoming = BTreeMap::<String, Vec<_>>::new();
        while let Some(row) = rows.next()? {
            incoming
                .entry(row.get(0)?)
                .or_default()
                .push(OrganizerEdge {
                    relation: row.get(1)?,
                    target: row.get(2)?,
                });
        }
        for node in context.iter_mut() {
            if let Some(edges) = incoming.remove(&node.id) {
                if !node.owned {
                    node.edges = edges;
                }
            }
        }
        for (id, edges) in incoming {
            if let Some(mut node) = self.organizer_candidate(&id)? {
                node.summarize();
                node.edges = edges;
                context.push(node);
            }
        }
        Ok(())
    }

    /// One SQLite snapshot, with edges in the same direction as the original
    /// Markdown fields. Only the host can mark selected nodes as writable.
    pub fn organizer_graph(&self) -> Result<Vec<OrganizerContextNode>> {
        let mut stmt = self.db.connection().prepare_cached(
            "WITH authored AS (
                SELECT CASE WHEN relation IN ('CAUSES','SUPPORTS') THEN target_id ELSE source_id END AS owner,
                       CASE WHEN relation IN ('CAUSES','SUPPORTS') THEN source_id ELSE target_id END AS ref,
                       lower(relation) AS kind
                FROM edges WHERE branch_id = 'main'
             ), grouped AS (
                 SELECT owner, json_group_array(json_array(kind,ref)) AS items
                 FROM authored GROUP BY owner
             )
             SELECT n.id,n.kind,n.content,n.sources_json,coalesce(g.items,'[]')
             FROM nodes n LEFT JOIN grouped g ON g.owner=n.id
             WHERE n.branch_id='main' AND n.tier='case' AND n.status='active' AND n.is_folded=0
             ORDER BY n.id",
        )?;
        let mut rows = stmt.query([])?;
        let mut nodes = Vec::new();
        while let Some(row) = rows.next()? {
            let edges: Vec<(String, String)> = serde_json::from_str(&row.get::<_, String>(4)?)?;
            nodes.push(OrganizerContextNode {
                id: row.get(0)?,
                kind: row.get(1)?,
                content: row.get(2)?,
                owned: false,
                sources: serde_json::from_str(&row.get::<_, String>(3)?)?,
                edges: edges
                    .into_iter()
                    .map(|(relation, target)| OrganizerEdge { relation, target })
                    .collect(),
            });
        }
        Ok(nodes)
    }

    /// Preflight the organizer's files once, before requesting link
    /// judgments. Source bytes are checked again inside the write transaction.
    pub fn organizer_writable_nodes(
        &self,
        states: &BTreeMap<String, OrganizerState>,
    ) -> Result<BTreeSet<String>> {
        let paths = owners(states)?;
        let cases = Cases::load(self, paths.keys().copied())?;
        let mut writable = BTreeSet::new();
        for (id, (case, node)) in cases.nodes {
            if verified(&node, &states[paths[id.as_str()]], &case)? {
                writable.insert(id);
            }
        }
        Ok(writable)
    }

    /// During ordinary extraction only links on nodes outside the replacement
    /// set survive implicitly. Reserve those pairs before resolving aliases.
    pub(super) fn retained_links(
        &self,
        sources: &BTreeMap<String, String>,
    ) -> Result<BTreeSet<(String, String)>> {
        let ids = serde_json::to_string(&sources.keys().collect::<Vec<_>>())?;
        let mut stmt = self.db.connection().prepare_cached(
            "SELECT source_id,target_id FROM edges WHERE branch_id='main' AND relation='LINKS'
             AND target_id IN (SELECT value FROM json_each(?1))",
        )?;
        let mut rows = stmt.query([ids])?;
        let mut reserved = BTreeSet::new();
        while let Some(row) = rows.next()? {
            let from: String = row.get(0)?;
            if !sources.contains_key(&from) {
                reserved.insert(pair(&from, &row.get::<_, String>(1)?));
            }
        }
        Ok(reserved)
    }

    pub(super) fn check_link_sources(
        &self,
        states: &BTreeMap<String, OrganizerState>,
    ) -> Result<()> {
        for (path, state) in states {
            let raw = read_optional(&self.mutation_path(path)?)?;
            if !raw.is_some_and(|text| digest(text.as_bytes()) == state.source_digest) {
                return Err(invalid("source changed during link review"));
            }
        }
        Ok(())
    }

    // Reserve both orientations, including links on read-only nodes. Even
    // two accepted proposals in the same batch may refer to the same pair.
    fn linked_pairs(&self, expected: &BTreeMap<String, String>) -> Result<Reservations> {
        let mut stmt = self.db.connection().prepare_cached(
            "SELECT source_id,target_id,relation FROM organizer_edges WHERE branch_id='main' AND polarity='positive'
             AND source_id IN (SELECT key FROM json_each(?1))
             AND target_id IN (SELECT key FROM json_each(?1))",
        )?;
        let mut rows = stmt.query([serde_json::to_string(expected)?])?;
        let mut reserved = Reservations::new();
        while let Some(row) = rows.next()? {
            let (from, target): (String, String) = (row.get(0)?, row.get(1)?);
            reserved
                .entry(pair(&from, &target))
                .and_modify(|link| *link = None)
                .or_insert((row.get_ref(2)?.as_str().ok() == Some("LINKS")).then(|| {
                    OrganizerLink {
                        from,
                        target,
                        relation: "links".into(),
                    }
                }));
        }
        Ok(reserved)
    }

    /// The host limits links to the exact candidate pairs on its lease.
    /// Recheck all endpoints here, including those judged unrelated, so a
    /// concurrent revision cannot be recorded as already reviewed.
    pub fn apply_organizer_links(
        &mut self,
        states: &BTreeMap<String, OrganizerState>,
        expected: &BTreeMap<String, String>,
        links: &[OrganizerLink],
    ) -> Result<BTreeMap<String, OrganizerState>> {
        self.reconcile_organizer_links(states, expected, links, &[])
    }

    /// The host supplies the exact old edges from a leased review, never
    /// the model. Replacing or withdrawing them requires the same verified
    /// managed owner and current source as adding a new edge.
    pub fn reconcile_organizer_links(
        &mut self,
        states: &BTreeMap<String, OrganizerState>,
        expected: &BTreeMap<String, String>,
        links: &[OrganizerLink],
        retired: &[OrganizerLink],
    ) -> Result<BTreeMap<String, OrganizerState>> {
        self.resolve_organizer_links(states, expected, links, retired, &[])
    }

    /// Decide the exact suspended version in the same transaction as any
    /// replacement links. A normal link lease can never reactivate it.
    pub fn resolve_organizer_links(
        &mut self,
        states: &BTreeMap<String, OrganizerState>,
        expected: &BTreeMap<String, String>,
        links: &[OrganizerLink],
        retired: &[OrganizerLink],
        decisions: &[(super::OrganizerCauseReview, bool)],
    ) -> Result<BTreeMap<String, OrganizerState>> {
        self.resolve_batch(
            states,
            expected,
            links,
            retired,
            Review::Decision(decisions, None, &[]),
        )
        .map(|(next, _)| next)
    }

    /// Recheck a selected nomination under the writer lock. Only the
    /// selected revision itself can be excluded from the pending set.
    pub fn resolve_organizer_review(
        &mut self,
        states: &BTreeMap<String, OrganizerState>,
        expected: &BTreeMap<String, String>,
        decision: (super::OrganizerCauseReview, bool),
        pending: super::PendingClaims<'_>,
    ) -> Result<BTreeMap<String, OrganizerState>> {
        self.resolve_organizer_review_with_reports(states, expected, decision, pending, &[])
    }

    /// Older pending copies are shown together. Verify their additional
    /// statements under the same write lock before signing the primary.
    pub fn resolve_organizer_review_with_reports(
        &mut self,
        states: &BTreeMap<String, OrganizerState>,
        expected: &BTreeMap<String, String>,
        decision: (super::OrganizerCauseReview, bool),
        pending: super::PendingClaims<'_>,
        reports: &[String],
    ) -> Result<BTreeMap<String, OrganizerState>> {
        let others = |path: &str| {
            let mut entries = pending(path);
            entries.retain(|r| **r != decision.0);
            entries
        };
        self.resolve_batch(
            states,
            expected,
            &[],
            &[],
            Review::Decision(std::slice::from_ref(&decision), Some(&others), reports),
        )
        .map(|(next, _)| next)
    }

    /// Only the host can bind a repeated event to a directed continuation.
    /// Its node is included in the lease but never added to the model reply.
    pub fn resolve_organizer_links_with_witnesses(
        &mut self,
        states: &BTreeMap<String, OrganizerState>,
        expected: &BTreeMap<String, String>,
        links: &[OrganizerLink],
        retired: &[OrganizerLink],
        witnesses: Witnesses,
    ) -> Result<BatchResult> {
        self.resolve_organizer_link_batch(states, expected, links, retired, witnesses, &|_| {
            Vec::new()
        })
    }

    /// Apply automatic link decisions while respecting first-time reviews
    /// that the host has queued but not yet written to Markdown.
    pub fn resolve_organizer_link_batch(
        &mut self,
        states: &BTreeMap<String, OrganizerState>,
        expected: &BTreeMap<String, String>,
        links: &[OrganizerLink],
        retired: &[OrganizerLink],
        witnesses: Witnesses,
        pending: super::PendingClaims<'_>,
    ) -> Result<BatchResult> {
        self.resolve_batch(
            states,
            expected,
            links,
            retired,
            Review::Automatic(witnesses, pending),
        )
    }

    /// A local review can follow a formatting edit while extraction is
    /// paused. Bind only this write to the displayed files. Never mark the
    /// rest of an edited note extracted or advance its checkpoint.
    pub fn resolve_organizer_continuation(
        &mut self,
        mut states: BTreeMap<String, OrganizerState>,
        expected: &BTreeMap<String, String>,
        links: &[OrganizerLink],
        witnesses: BTreeMap<(String, String), String>,
        mut versions: BTreeMap<String, String>,
    ) -> Result<BTreeMap<String, OrganizerState>> {
        let mut changed = Vec::new();
        for (path, state) in &mut states {
            let version = versions
                .get_mut(path)
                .ok_or_else(|| invalid("missing continuation version"))?;
            if version != &state.source_digest {
                changed.push(path.clone());
                std::mem::swap(version, &mut state.source_digest);
            }
        }
        // External editors can race the file watcher. If either local proof
        // was lost, the host must rebuild the candidate before any decision.
        if self.sync_causal_sources(&changed)? {
            return Err(invalid("continuation evidence changed"));
        }
        let (mut next, _) = self.resolve_batch(
            &states,
            expected,
            links,
            &[],
            Review::Continuation(witnesses, changed),
        )?;
        for (path, state) in &mut next {
            state.source_digest = versions.remove(path).unwrap();
        }
        Ok(next)
    }

    fn resolve_batch(
        &mut self,
        states: &BTreeMap<String, OrganizerState>,
        expected: &BTreeMap<String, String>,
        links: &[OrganizerLink],
        retired: &[OrganizerLink],
        review: Review<'_>,
    ) -> Result<BatchResult> {
        let automatic = matches!(review, Review::Automatic(..));
        let (decisions, witnesses, changed, pending, reports) = match review {
            Review::Decision(d, pending, reports) => {
                (d, Witnesses::new(), vec![], pending, reports)
            }
            Review::Continuation(w, changed) => (&[][..], w, changed, None, &[][..]),
            Review::Automatic(w, pending) => (&[][..], w, vec![], Some(pending), &[][..]),
        };
        if automatic && retired.iter().any(|e| e.relation == "causes") {
            return Err(invalid("a link lease cannot retire an authored cause"));
        }
        use crate::ast::CauseStatus;
        let paths = owners(states)?;
        self.with_write_batch(|vault| {
            vault.check_link_sources(states)?;
            // A lease names all endpoints, including rejections and read-only
            // targets. Check those documents under the writer lock. Only an
            // external case edit can require a wider rebuild of dependencies.
            let files = {
                let mut stmt = vault.db.connection().prepare_cached(
                    "SELECT DISTINCT c.file_path FROM nodes n JOIN cases c ON c.case_id=n.case_id
                  WHERE n.branch_id='main' AND n.id IN (SELECT key FROM json_each(?1))",
                )?;
                let files = stmt.query_map([serde_json::to_string(expected)?], |r| r.get(0))?;
                files.collect::<rusqlite::Result<Vec<String>>>()?
            };
            let mut edited = false;
            for path in files {
                edited |= vault.sync_file_inner(&vault.mutation_path(&path)?, false)?;
            }
            let mut cases = Cases::load(
                vault,
                expected
                    .keys()
                    .map(String::as_str)
                    .filter(|id| paths.contains_key(*id)),
            )?;
            if edited {
                vault.refresh_all_causes(true)?;
                vault.sync_what_if_branches()?;
            } else {
                let mut sources: Vec<_> = states.keys().cloned().collect();
                // A report can disappear or return before its watcher event.
                // Recheck every citation for the selected pairs under lock.
                for (claim, _) in decisions {
                    if let Some(refs) = cases
                        .nodes
                        .get(&claim.effect)
                        .and_then(|(_, n)| n.cause_sources.get(&claim.cause))
                    {
                        sources.extend(
                            refs.keys().filter_map(|s| {
                                s.rsplit_once('#').map(|(path, _)| path.to_owned())
                            }),
                        );
                    }
                }
                vault.sync_causal_sources(&sources)?;
            }
            let mut current = BTreeMap::new();
            let mut located = BTreeMap::new();
            if !witnesses.is_empty() {
                for path in changed {
                    let text = std::fs::read_to_string(vault.mutation_path(&path)?)?;
                    if digest(text.as_bytes()) != states[&path].source_digest {
                        return Err(invalid("continuation changed during review"));
                    }
                    located.extend(vault.organizer_current_citations(&states[&path], &text)?);
                    current.insert(path, text);
                }
            }
            for (id, revision) in expected {
                let node = vault
                    .organizer_candidate(id)?
                    .ok_or_else(|| invalid("related node is no longer active"))?;
                if organizer_revision(&node) != *revision {
                    return Err(invalid("related node changed during link review"));
                }
                if let Some(path) = paths.get(id.as_str()) {
                    let (case, previous) = cases
                        .nodes
                        .get(id)
                        .ok_or_else(|| invalid("missing managed node"))?;
                    if !verified(previous, &states[*path], case)? {
                        return Err(invalid("managed node changed during link review"));
                    }
                    // Share the verified observation with the crossing check
                    // and proof writer without moving the authored citation.
                    let observation = if current.contains_key(*path) {
                        Some(
                            located
                                .remove(id)
                                .ok_or_else(|| invalid("unverified continuation citation"))?,
                        )
                    } else {
                        node.sources.into_iter().next()
                    };
                    if let Some(src) =
                        observation.filter(|src| previous.sources.first() != Some(src))
                    {
                        cases.observations.insert(id.clone(), src);
                    }
                }
            }
            cases.bind_witnesses(vault, witnesses, states, &current)?;
            if !automatic {
                cases.adjudicated.extend(cases.witnesses.keys().cloned());
            }
            let managed = &cases.nodes;
            let mut reserved = vault.linked_pairs(expected)?;
            let mut updates = BTreeMap::<String, UpsertNodeInput>::new();
            for link in retired.iter().chain(links) {
                if link.from == link.target
                    || !expected.contains_key(&link.from)
                    || !expected.contains_key(&link.target)
                    || !paths.contains_key(link.from.as_str())
                    || !matches!(
                        link.relation.as_str(),
                        "links" | "causes" | "depends_on" | "supports"
                    )
                {
                    return Err(invalid("unauthorized link or relation"));
                }
            }
            let inactive: BTreeSet<_> = cases
                .inactive_claims()
                .map(|(e, c, _)| pair(e, c))
                .collect();
            // A new observation after a negative search decision has no
            // authored edge to restore. Recheck it like a fresh proposal.
            let mut nominations = Vec::new();
            for (claim, keep) in decisions.iter().filter(|(c, _)| !c.suspended) {
                let (effect, cause) = claim.endpoints();
                if claim.deferred
                    || claim.decision != super::CorrectionDecision::Confirm
                    || !managed.contains_key(effect)
                    || !managed.contains_key(cause)
                    || inactive.contains(&pair(effect, cause))
                    || matches!(reserved.get(&pair(effect, cause)), Some(None))
                {
                    return Err(invalid("invalid causal nomination"));
                }
                if !keep {
                    continue;
                }
                nominations.push(claim);
            }
            if !nominations.is_empty() {
                let checked = vault.organizer_nominations(nominations.iter().copied(), pending)?;
                if checked.len() != nominations.len() {
                    return Err(invalid("missing directed evidence"));
                }
                cases.witnesses.extend(
                    checked
                        .into_iter()
                        .map(|(pair, (anchors, _))| (pair, anchors)),
                );
            }
            let mut skipped = if automatic || !cases.witnesses.is_empty() {
                cases.unsupported_links(vault, links, &current, automatic, pending)?
            } else {
                BTreeSet::new()
            };
            if !inactive.is_empty() {
                skipped.extend(
                    links
                        .iter()
                        .filter(|e| automatic || e.relation == "causes")
                        .map(|e| pair(&e.from, &e.target))
                        .filter(|k| inactive.contains(k)),
                );
            }
            if !skipped.is_empty() {
                if !automatic && !cases.witnesses.is_empty() {
                    return Err(invalid("continuation disputed or already decided"));
                }
                cases
                    .witnesses
                    .retain(|(a, b), _| !skipped.contains(&pair(a, b)));
            }
            // A verified manual connection can upgrade a generic link
            // owned by either endpoint. A refusal never edits that link.
            let upgrades: Vec<_> = cases
                .witnesses
                .keys()
                .filter(|_| !automatic)
                .map(|(a, b)| pair(a, b))
                .filter_map(|key| reserved.get(&key)?.clone())
                .collect();
            for edge in retired.iter().chain(&upgrades) {
                if skipped.contains(&pair(&edge.from, &edge.target)) {
                    continue;
                }
                if paths.get(edge.from.as_str()) == paths.get(edge.target.as_str()) {
                    return Err(invalid("review cannot remove a within-note edge"));
                }
                let input = updates
                    .entry(edge.from.clone())
                    .or_insert_with(|| managed[&edge.from].1.to_upsert_node_input());
                let group = positive_group(input, &edge.relation)?;
                let target = format!("#{}", edge.target);
                let Some(index) = group.iter().position(|id| id == &target) else {
                    return Err(invalid("prior link changed during review"));
                };
                group.remove(index);
                reserved.remove(&pair(&edge.from, &edge.target));
            }
            for (claim, keep) in decisions {
                let (effect, cause) = (&claim.effect, &claim.cause);
                if !expected.contains_key(effect)
                    || !expected.contains_key(cause)
                    || !paths.contains_key(effect.as_str())
                    || !paths.contains_key(cause.as_str())
                {
                    return Err(invalid("missing current causal evidence"));
                }
                let old = &managed[effect].1;
                let records = cases
                    .records
                    .inactive
                    .entry(effect.clone())
                    .or_insert_with(|| old.inactive_causes.clone());
                // The first decision on a nomination has no prior proof.
                // Even a refusal needs a durable identity for the two
                // observations. Only acceptance can establish a live edge.
                if *keep || !claim.suspended {
                    let key = (effect.clone(), cause.clone());
                    if claim.suspended && paths[effect.as_str()] != paths[cause.as_str()] {
                        let evidence =
                            vault.organizer_review_evidence(effect, cause, None, |path| {
                                states.get(path)?;
                                std::fs::read_to_string(vault.mutation_path(path).ok()?).ok()
                            })?;
                        if !evidence.complete {
                            return Err(invalid("missing or incompatible causal evidence"));
                        }
                        // Retain the separate statement when only its peer was disputed.
                        cases.witnesses.insert(key.clone(), evidence.anchors);
                    }
                    cases.adjudicated.insert(key);
                }
                if claim.is_projected() {
                    if vault.projected_revision(effect, cause)?.as_ref() != Some(&claim.revision) {
                        return Err(invalid("causal decision expired"));
                    }
                    let input = updates
                        .entry(effect.clone())
                        .or_insert_with(|| old.to_upsert_node_input());
                    if !*keep {
                        input
                            .causes
                            .retain(|id| id.trim_start_matches('#') != cause);
                        records.push(crate::ast::InactiveCause {
                            cause: cause.clone(),
                            revision: digest(claim.revision.as_bytes()),
                            status: CauseStatus::Withdrawn,
                        });
                        if states[paths[effect.as_str()]].omitted.contains(effect) {
                            input.sources.clear();
                        }
                    }
                    continue;
                }
                if claim.suspended {
                    let pos = records
                        .iter()
                        .position(|r| {
                            r.cause == *cause
                                && r.revision == claim.revision
                                && r.status == CauseStatus::Pending
                        })
                        .ok_or_else(|| invalid("causal decision expired"))?;
                    records.remove(pos);
                }
                let input = updates
                    .entry(effect.clone())
                    .or_insert_with(|| old.to_upsert_node_input());
                if *keep {
                    if reserved.insert(pair(effect, cause), None).is_some() {
                        return Err(invalid("relationship already exists"));
                    }
                    input.causes.push(cause.clone());
                } else {
                    // A rejection does not assert or move a citation.
                    if states[paths[effect.as_str()]].omitted.contains(effect) {
                        input.sources.clear();
                    }
                    records.push(crate::ast::InactiveCause {
                        cause: cause.clone(),
                        revision: if claim.suspended {
                            claim.revision.clone()
                        } else {
                            digest(&serde_json::to_vec(&claim)?)
                        },
                        status: CauseStatus::Withdrawn,
                    });
                }
            }
            for link in links {
                let key = pair(&link.from, &link.target);
                if skipped.contains(&key) {
                    continue;
                }
                if reserved.insert(key, None).is_some() {
                    if cases
                        .witnesses
                        .contains_key(&(link.from.clone(), link.target.clone()))
                    {
                        return Err(invalid("continuation already decided"));
                    }
                    continue;
                }
                let input = updates
                    .entry(link.from.clone())
                    .or_insert_with(|| managed[&link.from].1.to_upsert_node_input());
                positive_group(input, &link.relation)?.push(link.target.clone());
            }
            let mut next = states.clone();
            for effect in decisions
                .iter()
                .map(|(claim, _)| &claim.effect)
                .chain(cases.witnesses.keys().map(|(effect, _)| effect))
                .chain(upgrades.iter().map(|edge| &edge.from))
            {
                let state = next.get_mut(paths[effect.as_str()]).unwrap();
                state
                    .pending_undo
                    .entry(effect.clone())
                    .or_default()
                    .insert(state.fingerprints[effect].clone());
            }
            for (claim, _) in decisions.iter().filter(|(c, _)| !c.suspended) {
                let state = next.get_mut(paths[claim.effect.as_str()]).unwrap();
                state
                    .undo_nominations
                    .entry(claim.effect.clone())
                    .or_default()
                    .push(claim.clone());
            }
            if !updates.is_empty() {
                let mut grouped = BTreeMap::<String, Vec<_>>::new();
                let mut touched = BTreeMap::new();
                for (id, input) in updates {
                    let case = &managed[&id].0;
                    touched.insert(id, case.clone());
                    grouped.entry(case.clone()).or_default().push(input);
                }
                if !decisions.is_empty() {
                    cases.review_sources(vault, states, decisions)?;
                    if let [(claim, true)] = decisions {
                        if !claim.suspended && !reports.is_empty() {
                            cases.attest_nominations(vault, states, claim, reports)?;
                        }
                    }
                }
                cases.write(
                    vault,
                    grouped,
                    !retired.is_empty() || !upgrades.is_empty() || !decisions.is_empty(),
                )?;
                for (id, event) in cases.dated_events {
                    next.get_mut(paths[id.as_str()])
                        .unwrap()
                        .dated_events
                        .insert(id, event);
                }
                for (id, case) in touched {
                    let (_, node) = cases
                        .nodes
                        .get(&id)
                        .filter(|(actual, _)| actual == &case)
                        .ok_or_else(|| invalid("missing updated node"))?;
                    let path = paths[id.as_str()];
                    let hash = fingerprint(node, path, &case)?
                        .ok_or_else(|| invalid("missing updated fingerprint"))?;
                    next.get_mut(path).unwrap().fingerprints.insert(id, hash);
                }
            }
            vault.check_link_sources(states)?;
            Ok((next, skipped))
        })
    }
}
