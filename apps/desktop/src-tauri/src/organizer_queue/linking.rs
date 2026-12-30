//! Second pass over stable, extracted points. No model requests during candidate
//! discovery. Only the leased pairs can be accepted or rejected by the model.
use super::*;
mod resolutions;
use crate::{
    organizer_index::{IndexStatus, Rows, MODEL},
    TauriHostBridge, WriteOrigin,
};
use keystave_core::vault::{CorrectionDecision, OrganizerCauseReview};
use keystave_core::{
    semantic::{organizer_pairs, organizer_pairs_local_with_spans, organizer_vector_stamp},
    vault::{organizer_revision, OrganizerContextNode, OrganizerLink, OrganizerResult},
};
pub(crate) use resolutions::{Finding, Reviews};
use std::ops::Range;

// Batching limits one reply, never the number of pairs the queue can check.
const BATCH: usize = 16;
// Changing how candidates are ranked must wake idle projects without
// re-embedding points or reopening decisions about unchanged evidence.
const RANKING_VERSION: u8 = 5;
// Negative and positive decisions share the same ledger across this
// temporary keyword pass and the final pass with local vectors.
const WAITING_MODEL: &str = "awaiting-local-model";
const FAILED_INDEX: &str = "local-unavailable";
type Concepts = BTreeMap<String, Vec<String>>;
type States = BTreeMap<String, OrganizerState>;

#[derive(Default, Serialize, Deserialize)]
pub(super) struct LinkProgress {
    // Ranking, local candidates and outstanding link leases all depend
    // on the same interpretation of a handoff. Decisions do not.
    #[serde(default)]
    ranking: u8,
    plan: Option<Plan>,
    // Local nominations survive a pause or a missing ranking pass. An absent
    // snapshot means the current graph and authorized sources need checking.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    joins: Option<LocalJoins>,
    #[serde(default)]
    linked_at: BTreeMap<String, u64>,
    // Canonical pair -> last revision checked. This limits provider work.
    // It cannot settle a local continuation on behalf of the user.
    decided: BTreeMap<String, String>,
    #[serde(default, rename = "manual", skip_serializing_if = "BTreeMap::is_empty")]
    handoffs: BTreeMap<String, HandoffDecision>,
    failures: BTreeMap<String, Failure>,
}

#[derive(Serialize, Deserialize)]
struct Plan {
    graph: u64,
    stamp: Option<String>,
    vectors: Option<(usize, usize)>,
    links: usize,
    checked: usize,
    pending: Vec<Pair>,
}

#[derive(Serialize, Deserialize)]
struct LocalJoins {
    graph: u64,
    pairs: Vec<Pair>,
}

impl Plan {
    fn building(&self) -> bool {
        self.stamp
            .as_deref()
            .and_then(|s| s.strip_prefix(MODEL))
            .is_some_and(|s| s.starts_with(':'))
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Pair {
    a: String,
    b: String,
    revision: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    previous: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    correction: Option<OrganizerCauseReview>,
    // Continuations lease a directed pair (a = effect, b = cause) and
    // verify the other occurrence of the shared event before writing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    via: Option<String>,
    // Positions only. Re-read the scoped, revision-checked bodies on lease.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    a_span: Option<Range<usize>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    b_span: Option<Range<usize>>,
}

fn key(a: &str, b: &str) -> String {
    if a < b {
        format!("{a}\0{b}")
    } else {
        format!("{b}\0{a}")
    }
}

fn revision(first: &str, second: &str) -> String {
    digest(format!("{first}{second}").as_bytes())
}

// A written continuation can be undone by restoring its exact author.
// Legacy stamps lack an undo record and retain their original manual veto.
#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum HandoffDecision {
    Connected { automatic: bool },
    Rejected(Handoff),
}

// X → B and B′ → Y can justify either B → Y or X → B′. Pin one
// observation on each side so an unrelated branch cannot reopen a choice.
#[derive(Serialize, Deserialize, PartialEq)]
struct Handoff {
    peer: String,
    evidence: String,
}

fn handoff(
    effect: &str,
    cause: &str,
    via: &str,
    proofs: &BTreeMap<(String, String), String>,
    previous: Option<&Handoff>,
) -> Option<Handoff> {
    let prior = previous.map(|p| p.peer.as_str());
    let (peer, left, right) = if let Some(right) = proofs.get(&(via.into(), effect.into())) {
        let peer = prior.or_else(|| {
            proofs
                .keys()
                .find(|(_, end)| end == cause)
                .map(|x| x.0.as_str())
        })?;
        (peer, proofs.get(&(peer.into(), cause.into()))?, right)
    } else {
        let peer = prior.or_else(|| {
            proofs
                .keys()
                .find(|(start, _)| start == effect)
                .map(|x| x.1.as_str())
        })?;
        (
            peer,
            proofs.get(&(cause.into(), via.into()))?,
            proofs.get(&(effect.into(), peer.into()))?,
        )
    };
    Some(Handoff {
        peer: peer.into(),
        evidence: digest(format!("{cause}\0{effect}\0{via}\0{left}{right}").as_bytes()),
    })
}

impl Pair {
    fn key(&self) -> String {
        key(&self.a, &self.b)
    }
    fn new(a: String, b: String, versions: &BTreeMap<String, String>) -> Self {
        let (x, y) = if a < b { (&a, &b) } else { (&b, &a) };
        let revision = revision(&versions[x], &versions[y]);
        Self {
            a,
            b,
            revision,
            previous: None,
            correction: None,
            via: None,
            a_span: None,
            b_span: None,
        }
    }

    fn bind(&mut self, junctions: &BTreeMap<String, Continuation<'_>>) {
        if let Some(&Continuation::Unique { effect, via, .. }) = junctions.get(&self.key()) {
            if self.a != effect {
                std::mem::swap(&mut self.a, &mut self.b);
                std::mem::swap(&mut self.a_span, &mut self.b_span);
            }
            self.via = Some(via.into());
        }
    }

    fn accepts(&self, link: &OrganizerLink, manual: bool) -> bool {
        self.via.is_none()
            || link.from == self.a
                && (link.relation == "causes" || manual && link.relation == "none")
    }

    fn evidence(&self, id: &str) -> Option<Range<usize>> {
        if id == self.a {
            self.a_span.clone()
        } else if id == self.b {
            self.b_span.clone()
        } else {
            None
        }
    }
}

#[derive(Serialize, Deserialize)]
pub(super) struct LinkClaim {
    pairs: Vec<Pair>,
    // Trailing pairs opportunistically added to an ordinary request.
    #[serde(default)]
    extra: usize,
    expected: BTreeMap<String, String>,
    paths: BTreeSet<String>,
    // A one-off manual decision leases the files shown in the review.
    // Never grant these versions to the provider or the extraction queue.
    #[serde(skip)]
    local: Option<BTreeMap<String, String>>,
}

#[derive(Serialize, Deserialize)]
struct Failure {
    path: String,
    reason: String,
    revision: String,
    attempts: usize,
    due: Option<u64>,
}

impl LinkProgress {
    pub(super) fn refresh_ranking(&mut self, claim: &mut Option<Claim>) {
        if self.ranking != RANKING_VERSION {
            self.ranking = RANKING_VERSION;
            self.reset_plan();
            claim.take_if(|c| c.linking.is_some());
        }
    }

    pub(super) fn reset_plan(&mut self) {
        self.plan = None;
        self.joins = None;
    }

    // A local folder rename changes the citation part of an endpoint revision.
    // Carry a decision forward only if the original pair still matches exactly
    // after reversing that specific prefix change. This includes rejections.
    pub(super) fn follow_folder(&mut self, vault: &Vault, old: &str, new: &str) -> Result<()> {
        self.follow_prefix(
            vault,
            &format!("sources/{old}/"),
            &format!("sources/{new}/"),
        )
    }

    fn follow_prefix(&mut self, vault: &Vault, before: &str, after: &str) -> Result<()> {
        if self.decided.is_empty() {
            return Ok(());
        }
        let mut versions = BTreeMap::new();
        for mut n in vault.organizer_graph()? {
            let current = organizer_revision(&n);
            for source in &mut n.sources {
                if let Some(rest) = source.strip_prefix(after) {
                    *source = format!("{before}{rest}");
                }
            }
            versions.insert(n.id.clone(), (organizer_revision(&n), current));
        }
        for (ids, hash) in &mut self.decided {
            let Some((a, b)) = ids.split_once('\0') else {
                continue;
            };
            let (Some((x, from)), Some((y, to))) = (versions.get(a), versions.get(b)) else {
                continue;
            };
            if (x != from || y != to) && *hash == revision(x, y) {
                *hash = revision(from, to);
            }
        }
        Ok(())
    }

    pub(super) fn retry(&mut self) {
        self.failures.clear();
        if self.plan.as_ref().and_then(|p| p.stamp.as_deref()) == Some(FAILED_INDEX) {
            self.plan = None;
        }
    }

    fn needs_review(&self, id: &str, pair: &Pair) -> bool {
        matches!(
            self.handoffs.get(id),
            None | Some(HandoffDecision::Connected { automatic: true })
        ) && self.decided.get(id) != Some(&pair.revision)
    }

    fn replan(
        &mut self,
        graph: u64,
        stamp: Option<String>,
        found: keystave_core::semantic::OrganizerPairs,
        existing: &[(&str, &str, &str)],
        owners: &BTreeMap<String, String>,
        versions: &BTreeMap<String, String>,
    ) {
        // Existing edges are excluded from the shortlist. Count the reviewed
        // pairs that still have the same evidence, including accepted ones.
        // Keep out-of-scope decisions for when their folder is re-enabled.
        let checked = self
            .decided
            .iter()
            .filter(|(name, hash)| {
                let Some((a, b)) = name.split_once('\0') else {
                    return false;
                };
                versions
                    .get(a)
                    .zip(versions.get(b))
                    .is_some_and(|(x, y)| revision(x, y) == hash.as_str())
            })
            .count();
        let mut pending: Vec<_> = found
            .pairs
            .into_iter()
            .map(|(a, b)| Pair::new(a, b, versions))
            .filter(|p| self.needs_review(&p.key(), p))
            .collect();
        // Only the verified writable author can revise an existing edge.
        // Revisit changed evidence even if it no longer matches any search.
        for &(from, target, relation) in existing {
            if !owners.contains_key(from)
                || !matches!(relation, "links" | "supports" | "depends_on")
            {
                continue;
            }
            let mut p = Pair::new(from.to_owned(), target.to_owned(), versions);
            if self.needs_review(&p.key(), &p) {
                p.previous = Some(relation.to_owned());
                pending.push(p);
            }
        }
        for p in &mut pending {
            p.a_span = found.evidence.get(&p.a).and_then(|e| e.get(&p.b)).cloned();
            p.b_span = found.evidence.get(&p.b).and_then(|e| e.get(&p.a)).cloned();
        }
        let current: BTreeMap<_, _> = pending.iter().map(|p| (p.key(), &p.revision)).collect();
        self.failures
            .retain(|name, f| current.get(name).is_some_and(|v| **v == f.revision));
        self.plan = Some(Plan {
            graph,
            stamp,
            vectors: found.vectors,
            links: existing.len(),
            checked,
            pending,
        });
    }

    fn joins(&self, graph: u64) -> &[Pair] {
        self.joins
            .as_ref()
            .filter(|j| j.graph == graph)
            .map_or(&[], |j| &j.pairs)
    }

    fn pending(&self) -> impl Iterator<Item = &Pair> {
        self.plan.iter().flat_map(|p| &p.pending)
    }
}

use keystave_core::vault::{
    OrganizerContinuation as Continuation, OrganizerJunctions as Junctions,
};

impl Task {
    fn has_checkpoint(&self) -> bool {
        self.blocked.is_none() && !self.completed.is_empty()
    }

    fn extracted(&self) -> bool {
        self.has_checkpoint()
            && self.failures == 0
            && self.due.is_none()
            && self.digest == self.completed
    }

    // A local review leases today's bytes separately. A provider must
    // wait until that exact version has completed extraction.
    fn can_join(&self) -> bool {
        self.has_checkpoint() && self.state.source_digest() == self.completed
    }

    fn can_link(&self) -> bool {
        self.extracted() && self.state.source_digest() == self.completed
    }

    fn keep_junctions(&mut self, result: &mut OrganizerResult) {
        // A changed passage may still describe the same handoff. Keep the
        // IDs until the live graph can check the evidence and both roles.
        if !result.preserve_evidence && !self.junctions.is_empty() {
            let active: BTreeSet<_> = result.aliases.values().collect();
            self.junctions
                .retain(|(id, _)| active.contains(id) || result.retained.contains(id));
        }
        // A replay can resolve both boundaries to local IDs. Carry over
        // only missing hints. Repeated nominations already supply their
        // own review IDs and must not turn them into unrelated findings.
        let mut hints = BTreeSet::new();
        for (a, b) in self.junctions.difference(&result.junctions) {
            hints.insert(a.clone());
            hints.insert(b.clone());
        }
        self.independent_reviews = result
            .review
            .iter()
            .filter(|id| hints.contains(*id))
            .cloned()
            .collect();
        if !hints.is_empty() {
            result.review.extend(hints);
            result.review.sort_unstable();
            result.review.dedup();
        }
        self.junctions.append(&mut result.junctions);
    }

    fn remove_junctions(&mut self, done: impl Fn(&str) -> bool) {
        let mut resolved = BTreeSet::new();
        self.junctions.retain(|(a, b)| {
            if done(&key(a, b)) {
                resolved.insert(a.clone());
                resolved.insert(b.clone());
                return false;
            }
            true
        });
        if resolved.is_empty() {
            return;
        }
        for (a, b) in &self.junctions {
            resolved.remove(a);
            resolved.remove(b);
        }
        self.review.retain(|reason| {
            reason
                .strip_prefix('#')
                .is_none_or(|id| !resolved.contains(id) || self.independent_reviews.contains(id))
        });
        self.independent_reviews.retain(|id| !resolved.contains(id));
    }

    // Older checkpoints identify unsupported points by their review reason.
    fn supports(&self, id: &str) -> bool {
        self.supported.as_ref().map_or_else(
            || !self.review.iter().any(|s| s.strip_prefix('#') == Some(id)),
            |ids| ids.contains(id),
        )
    }
}

impl Queue {
    // An older provider may not emit retrieval hints. Do not discard a
    // usable extraction just because the optional local index is empty.
    pub(crate) fn take_concepts(input: &mut Value) -> Result<Concepts> {
        let mut result = Concepts::new();
        for node in input
            .get_mut("nodes")
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
        {
            let Some(fields) = node.as_object_mut() else {
                continue;
            };
            let Some(raw) = fields.remove("concepts") else {
                continue;
            };
            let Some(key) = fields.get("key").and_then(Value::as_str) else {
                continue;
            };
            let words: Vec<String> = serde_json::from_value(raw)?;
            let words: BTreeSet<_> = words
                .into_iter()
                .map(|s| {
                    s.split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ")
                        .to_lowercase()
                })
                .filter(|s| !s.is_empty())
                .collect();
            if !words.is_empty() {
                result.insert(key.to_string(), words.into_iter().collect());
            }
        }
        Ok(result)
    }

    pub(crate) fn record_evidence(
        &mut self,
        vault: &Vault,
        token: &str,
        result: &mut OrganizerResult,
        hints: Concepts,
    ) -> Result<()> {
        let path = self.claim_path(token)?.to_owned();
        self.record_changes(vault, &path, result)?;
        let task = self.progress.files.get_mut(&path).context("Missing task")?;
        let old = task.state.path();
        if !old.is_empty() && old != path && task.completed == task.digest {
            // Unambiguous external rename with identical bytes. Only reuse
            // decisions whose complete point revisions still match.
            self.progress
                .linking
                .follow_prefix(vault, &format!("{old}#"), &format!("{path}#"))?;
        }
        task.keep_junctions(result);
        if result.preserve_evidence {
            return Ok(());
        }
        let retained = &result.retained;
        // Only accept new metadata for points actually committed. For
        // held endpoints keep the previous support, terms and nominations.
        let mut supported = result
            .aliases
            .values()
            .filter(|id| !retained.contains(*id))
            .cloned()
            .collect::<BTreeSet<_>>();
        supported.extend(retained.iter().filter(|id| task.supports(id)).cloned());
        task.supported = Some(supported);
        task.candidates.retain(|(id, _)| retained.contains(id));
        task.candidates.append(&mut result.candidates);
        task.concepts.retain(|id, _| retained.contains(id));
        task.concepts.extend(
            hints
                .into_iter()
                .filter_map(|(k, v)| Some((result.aliases.get(&k)?.clone(), v)))
                .filter(|(id, _)| !retained.contains(id)),
        );
        Ok(())
    }

    pub(super) fn link_inputs(&self) -> Vec<(String, String)> {
        self.progress
            .files
            .iter()
            .filter(|(path, t)| self.grant.eligible(path) && t.can_link())
            .map(|(path, t)| (path.clone(), t.completed.clone()))
            .collect()
    }

    // An extraction may notice something outside the search shortlist.
    // Its proposed relation is discarded. Only the two eligible IDs enter
    // the same independent review as text and vector candidates.
    fn include_suggestions(
        &self,
        nodes: &[OrganizerContextNode],
        owners: &BTreeMap<String, String>,
        pairs: &mut Vec<(String, String)>,
    ) {
        if !self
            .progress
            .files
            .values()
            .any(|t| !t.candidates.is_empty())
        {
            return;
        }
        let by_id: BTreeMap<_, _> = nodes.iter().map(|n| (&n.id, n)).collect();
        let mut seen: BTreeSet<_> = pairs.iter().map(|(a, b)| key(a, b)).collect();
        for (path, task) in &self.progress.files {
            for (a, b) in &task.candidates {
                let (Some(left), Some(right)) = (by_id.get(a), by_id.get(b)) else {
                    continue;
                };
                if !left.owned
                    || owners.get(a) != Some(path)
                    || right.cites_source(path)
                    || left.edges.iter().any(|e| e.target == *b)
                    || right.edges.iter().any(|e| e.target == *a)
                    || !seen.insert(key(a, b))
                {
                    continue;
                }
                pairs.push((a.clone(), b.clone()));
            }
        }
    }

    // Evidence-only changes cannot spend a request or retry on their own.
    // A visible finding survives until this exact relation is reconsidered.
    fn fill_corrections(
        &self,
        nodes: &[OrganizerContextNode],
        owners: &BTreeMap<String, String>,
        versions: &BTreeMap<String, String>,
        batch: &mut Vec<Pair>,
    ) {
        if batch.is_empty() || batch.len() >= BATCH {
            return;
        }
        if self.progress.reviews.is_empty() {
            return;
        }
        let existing: BTreeMap<_, _> = cross_links(nodes, owners)
            .into_iter()
            .map(|(a, b, r)| (key(a, b), (a, b, r)))
            .collect();
        let mut seen: BTreeSet<_> = self.progress.linking.pending().map(Pair::key).collect();
        for finding in self.progress.reviews.entries.values() {
            let r = &finding.claim;
            let (a, b) = (&r.effect, &r.cause);
            if r.suspended
                || r.deferred
                || r.decision != CorrectionDecision::Confirm
                || finding.offered
                || !owners.contains_key(a)
                || !owners.contains_key(b)
                || !versions.contains_key(a)
                || !versions.contains_key(b)
                || owners[a] == owners[b]
                || !seen.insert(finding.key())
            {
                continue;
            }
            let mut pair = Pair::new(a.clone(), b.clone(), versions);
            pair.correction = Some(r.clone());
            if let Some(&(from, to, rel)) = existing.get(&finding.key()) {
                if rel != "links" || !owners.contains_key(from) {
                    continue;
                }
                pair.a = from.into();
                pair.b = to.into();
                pair.previous = Some(rel.into());
            }
            batch.push(pair);
            if batch.len() == BATCH {
                return;
            }
        }
    }

    // Resolve once against current, authorized graph evidence. Search and
    // spare-slot nominations must agree about both identity and direction.
    fn junctions<'a, 'b>(
        &mut self,
        nodes: impl IntoIterator<Item = &'a OrganizerContextNode>,
        owners: &'a BTreeMap<String, String>,
        search: impl IntoIterator<Item = (&'b str, &'b str)>,
    ) -> BTreeMap<String, Continuation<'a>> {
        let files = &self.progress.files;
        let mut result = BTreeMap::new();
        let mut search = search.into_iter().peekable();
        if search.peek().is_none() && files.values().all(|t| t.junctions.is_empty()) {
            return result;
        }
        let by_id: BTreeMap<_, _> = nodes.into_iter().map(|n| (n.id.as_str(), n)).collect();
        let index = Junctions::index(&by_id, owners, |path| files.get(path).map(|t| &t.state));
        // Include both spellings of a decision even when only one side
        // survived ranking. Do not materialize the product of two branches.
        let prior = self
            .progress
            .linking
            .handoffs
            .keys()
            .chain(self.progress.reviews.entries.keys())
            .filter_map(|k| k.split_once('\0'));
        let mut classify = |(a, b): (&str, &str)| {
            if owners.get(a) == owners.get(b) {
                return;
            }
            if let Some((left, right)) = by_id.get(a).zip(by_id.get(b)) {
                let verdict = index.classify(left, right);
                if verdict != Continuation::Obsolete {
                    result.insert(key(a, b), verdict);
                }
            }
        };
        search.for_each(&mut classify);
        prior.for_each(classify);
        // An unavailable file can return. Only an extraction can retire IDs.
        let retired: BTreeSet<_> = files
            .values()
            .flat_map(|t| t.state.retired_endpoints())
            .collect();
        let mut obsolete = BTreeSet::new();
        for (path, task) in files {
            for (a, b) in &task.junctions {
                let (Some(left), Some(right)) = (by_id.get(a.as_str()), by_id.get(b.as_str()))
                else {
                    if retired.contains(a) || retired.contains(b) {
                        obsolete.insert(key(a, b));
                    }
                    continue;
                };
                if left.edges.iter().any(|e| e.target == *b)
                    || right.edges.iter().any(|e| e.target == *a)
                {
                    obsolete.insert(key(a, b));
                    continue;
                }
                if !left.owned
                    || !right.owned
                    || owners.get(a) != Some(path)
                    // A corroborating citation in this note does not
                    // change who owns the earlier occurrence.
                    || owners.get(b).is_none_or(|other| other==path)
                {
                    continue;
                }
                // Absence from live adjacency is not retirement. The source
                // may recover without the nominating note ever changing.
                result.insert(key(a, b), index.classify(left, right));
            }
        }
        if !obsolete.is_empty() {
            for task in self.progress.files.values_mut() {
                task.remove_junctions(|k| obsolete.contains(k));
            }
        }
        result
    }

    fn eligible_joins(
        &mut self,
        vault: &Vault,
        junctions: &BTreeMap<String, Continuation<'_>>,
        projected: &BTreeSet<String>,
        versions: &BTreeMap<String, String>,
    ) -> Result<Vec<Pair>> {
        let linking = &self.progress.linking;
        let mut points = BTreeSet::new();
        for (id, verdict) in junctions {
            if let Some(HandoffDecision::Rejected(_)) = linking.handoffs.get(id) {
                if let Continuation::Unique {
                    effect, cause, via, ..
                } = *verdict
                {
                    points.extend([effect, cause, via]);
                }
            }
        }
        let proofs = vault.organizer_local_proofs(&points)?;
        // X → B₁ and B₂ → Y can be joined as X → B₂ or B₁ → Y. One
        // adjudication covers both spellings. A different occurrence of
        // the same words has different IDs and remains independent.
        let mut boundaries = BTreeSet::new();
        let mut settled = BTreeSet::new();
        for (id, verdict) in junctions {
            let Continuation::Unique {
                effect,
                cause,
                via,
                point,
            } = *verdict
            else {
                continue;
            };
            let decided = match linking.handoffs.get(id) {
                Some(HandoffDecision::Rejected(stamp)) => {
                    handoff(effect, cause, via, &proofs, Some(stamp)).as_ref() == Some(stamp)
                }
                Some(HandoffDecision::Connected { .. }) => true,
                None => false,
            };
            if decided || projected.contains(id) || self.progress.reviews.entries.contains_key(id) {
                settled.insert(id.as_str());
                boundaries.insert((point, via));
            }
        }
        let mut joins = Vec::new();
        for (id, verdict) in junctions {
            let Continuation::Unique {
                effect,
                cause,
                via,
                point,
            } = *verdict
            else {
                continue;
            };
            // The other spelling joins the same two observations. A separate
            // effect on the chosen side is still an independent decision.
            if settled.contains(id.as_str()) || boundaries.contains(&(via, point)) {
                settled.insert(id.as_str());
                continue;
            }
            boundaries.insert((point, via));
            let mut pair = Pair::new(effect.into(), cause.into(), versions);
            pair.via = Some(via.into());
            joins.push(pair);
        }
        if !settled.is_empty() {
            for task in self.progress.files.values_mut() {
                task.remove_junctions(|k| settled.contains(k));
            }
        }
        Ok(joins)
    }

    fn fill_junctions<'a>(&self, joins: impl IntoIterator<Item = &'a Pair>, batch: &mut Vec<Pair>) {
        if batch.is_empty() || batch.len() >= BATCH {
            return;
        }
        let seen: BTreeSet<_> = self
            .progress
            .linking
            .pending()
            .chain(batch.iter())
            .map(Pair::key)
            .collect();
        batch.extend(
            joins
                .into_iter()
                .filter(|p| {
                    let id = p.key();
                    !seen.contains(&id) && self.progress.linking.needs_review(&id, p)
                })
                .take(BATCH - batch.len())
                .cloned(),
        );
    }

    pub(super) fn link_status<'a>(
        &'a self,
        vault: Option<&Vault>,
        pending: &mut usize,
        retryable: &mut bool,
        review: &mut Vec<(u64, ReviewRow<'a>)>,
    ) -> Result<Value> {
        let mut total = 0;
        let mut done = 0;
        let mut has_link_inputs = false;
        let mut nodes = 0;
        let mut skipped = 0;
        let mut failures = 0;
        let now = now_ms();
        let mut retry_at = u64::MAX;
        let mut runnable = false;
        let automatic = self.automatic();
        let mut paired = BTreeSet::new();
        if let Some(vault) = vault {
            for pair in self
                .progress
                .linking
                .joins(vault.db().project_revision()?.graph)
            {
                paired.insert((&pair.a, &pair.b));
                review.push((0, ReviewRow::Join(pair)));
            }
        }
        for (path, t) in &self.progress.files {
            let eligible = self.grant.eligible(path);
            if !self.visible_with_grant(path, eligible) {
                continue;
            }
            let permitted = (automatic && eligible) || self.manual(path);
            *pending += usize::from(permitted && t.due.is_some());
            *retryable |= permitted && t.failures > 0;
            if let Some(reason) = &t.blocked {
                // The old size warning expires on the next authorized scan.
                if reason != "large" {
                    review.push((0, ReviewRow::Note(path, reason, None)));
                }
            } else {
                let hints = t.overlap_ids();
                let unresolved = t
                    .junctions
                    .iter()
                    .any(|(a, b)| !paired.contains(&(a, b)) && !paired.contains(&(b, a)));
                let mut shown = false;
                for reason in &t.review {
                    if reason
                        .strip_prefix('#')
                        .is_some_and(|id| hints.contains(id))
                    {
                        if unresolved && !shown {
                            review.push((t.reviewed_at_ms, ReviewRow::Overlap(path, t)));
                            shown = true;
                        }
                        continue;
                    }
                    review.push((
                        t.reviewed_at_ms,
                        ReviewRow::Note(path, reason, (t.failures == 0).then_some(t)),
                    ));
                }
            }
            if t.blocked.as_deref() != Some("missing") {
                total += 1;
                if let Some(due) = t.due {
                    runnable |= t.failures == 0 || due <= now;
                    retry_at = retry_at.min(due);
                }
                if t.extracted() {
                    has_link_inputs |= eligible && t.can_link();
                    done += 1;
                    // Each managed ID has one source owner. New checkpoints
                    // explicitly exclude omitted and protected points.
                    nodes += t.supported.as_ref().map_or_else(
                        || {
                            t.state
                                .node_ids()
                                .iter()
                                .filter(|id| t.supports(id))
                                .count()
                        },
                        BTreeSet::len,
                    );
                } else if t.failures > 0 {
                    failures += 1;
                } else if t.due.is_none() {
                    skipped += 1;
                }
            }
        }
        self.progress.reviews.rows(self, vault, review)?;
        let l = &self.progress.linking;
        let extracting = *pending > 0;
        let mut waiting = false;
        let mut failed = BTreeSet::new();
        let mut left = 0;
        for pair in l.pending().filter(|_| self.automatic()) {
            left += 1;
            if let Some(f) = l.failures.get(&pair.key()) {
                *retryable = true;
                if failed.insert((&f.path, &f.reason)) {
                    review.push((0, ReviewRow::Note(&f.path, &f.reason, None)));
                }
                let Some(due) = f.due else {
                    continue;
                };
                waiting |= due > now;
                runnable |= due <= now;
                retry_at = retry_at.min(due);
            } else {
                runnable = true;
            }
            *pending += 1;
        }
        let plan = l.plan.as_ref().filter(|_| self.automatic());
        let checked = plan.map_or(0, |p| p.checked);
        let phase = if extracting {
            "extract"
        } else if !self.automatic() {
            "idle"
        } else if has_link_inputs
            && (plan.is_none()
                || (left < BATCH
                    && self.progress.claim.is_none()
                    && plan.is_some_and(|p| p.building())))
        {
            "scan"
        } else if left > 0 && (*pending == 0 || waiting) {
            "waiting"
        } else if left > 0 {
            "link"
        } else {
            "idle"
        };
        let mut result = json!({"phase":phase,"total":total,"extracted":done,
            "nodes":nodes,"skipped":skipped,"failed":failures,
            "checked":checked,"checks":checked+left,"links":plan.map_or(0,|p|p.links)});
        // Show a countdown only when all remaining requests are backing off.
        if !runnable
            && retry_at != u64::MAX
            && self.progress.claim.is_none()
            && matches!(phase, "extract" | "waiting")
        {
            result["retry_at_ms"] = json!(retry_at);
        }
        if plan.and_then(|p| p.stamp.as_deref()) == Some(FAILED_INDEX) {
            result["index_failed"] = json!(true);
            *retryable = true;
            review.push((0, ReviewRow::Note("", "localIndex", None)));
        }
        if let Some((indexed, total)) = plan.and_then(|p| p.vectors) {
            result["vectors"] = json!({"indexed":indexed,"total":total});
        }
        Ok(result)
    }

    pub(super) fn link_claim(&self, token: &str) -> Result<Option<&LinkClaim>> {
        self.claim_path(token)?;
        Ok(self
            .progress
            .claim
            .as_ref()
            .and_then(|c| c.linking.as_ref()))
    }

    pub(crate) fn is_link_job(&self, token: &str) -> Result<bool> {
        Ok(self.link_claim(token)?.is_some())
    }

    pub(super) fn link_claim_current(&self, batch: &LinkClaim) -> bool {
        let ready = if batch.local.is_some() {
            Task::can_join
        } else {
            Task::can_link
        };
        batch
            .paths
            .iter()
            .all(|p| self.grant.eligible(p) && self.progress.files.get(p).is_some_and(ready))
    }

    fn link_version<'a>(&'a self, batch: &'a LinkClaim, path: &str) -> &'a String {
        batch
            .local
            .as_ref()
            .map_or(&self.progress.files[path].completed, |v| &v[path])
    }

    pub(super) fn validate_link_sources(&self, batch: &LinkClaim) -> Result<()> {
        ensure!(self.link_claim_current(batch), "Link inputs changed");
        ensure!(
            Vault::sources_visible(&self.root, batch.paths.iter().map(String::as_str))?,
            "Source left organizer scope"
        );
        for path in &batch.paths {
            let version = self.link_version(batch, path);
            ensure!(
                read_note(&self.root, path, None).as_ref() == Ok(version),
                "Source changed during link review"
            );
        }
        Ok(())
    }

    /// Failed retries still contribute their last verified identities to
    /// local disambiguation. Only current extractions may reach a provider.
    fn evidence(&self) -> (States, Concepts, BTreeMap<String, String>) {
        let mut states = States::new();
        let mut hints = Concepts::new();
        let mut owners = BTreeMap::new();
        for (path, t) in &self.progress.files {
            if !self.grant.eligible(path) || !t.can_join() || t.state.path() != path {
                continue;
            }
            for id in t.state.node_ids() {
                if t.supports(&id) {
                    owners.insert(id, path.clone());
                }
            }
            states.insert(path.clone(), t.state.clone());
            hints.extend(t.concepts.clone());
        }
        (states, hints, owners)
    }

    // The UI asks only while the browser is open. Send identities and
    // classification, not a second copy of the scene or any source text.
    pub(crate) fn preview(&self, vault: &Vault) -> Result<Value> {
        let (states, hints, owners) = self.evidence();
        let writable = vault.organizer_writable_nodes(&states)?;
        let mut nodes = vault.organizer_graph()?;
        nodes.retain(|n| {
            !n.id.contains("-org-") || (owners.contains_key(&n.id) && writable.contains(&n.id))
        });
        // Prefer a shared topic over a concept unique to this pair.
        let mut frequency = BTreeMap::new();
        for concept in hints.values().flatten() {
            *frequency.entry(concept).or_insert(0usize) += 1;
        }
        let mut rows = Vec::new();
        for (from, to, relation) in cross_links(&nodes, &owners) {
            let at = self
                .progress
                .linking
                .linked_at
                .get(&key(from, to))
                .copied()
                .unwrap_or_else(|| {
                    [from, to]
                        .iter()
                        .filter_map(|id| self.progress.files.get(owners.get(*id)?))
                        .map(|t| t.reviewed_at_ms)
                        .max()
                        .unwrap_or_default()
                });
            let topic = hints.get(from).zip(hints.get(to)).and_then(|(a, b)| {
                a.iter()
                    .filter(|name| b.contains(name))
                    .max_by_key(|name| frequency[name])
            });
            rows.push((
                at,
                json!({"from":from, "to":to, "relation":relation, "topic":topic}),
            ));
        }
        rows.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
        Ok(Value::Array(rows.into_iter().map(|(_, row)| row).collect()))
    }

    fn versions(nodes: &[OrganizerContextNode]) -> BTreeMap<String, String> {
        nodes
            .iter()
            .map(|n| (n.id.clone(), organizer_revision(n)))
            .collect()
    }

    fn review_graph(
        vault: &Vault,
        states: &States,
        owners: &BTreeMap<String, String>,
    ) -> Result<(u64, Vec<OrganizerContextNode>, BTreeSet<String>)> {
        let graph = vault.db().project_revision()?.graph;
        let mut nodes = vault.organizer_graph()?;
        let writable = vault.organizer_writable_nodes(states)?;
        nodes.retain_mut(|n| {
            n.owned = owners.contains_key(&n.id) && writable.contains(&n.id);
            // A hand-edited managed node cannot lend an occurrence.
            n.owned || !n.id.contains("-org-")
        });
        let projected = vault
            .organizer_projected_keys()?
            .into_iter()
            .map(|(a, b)| key(&a, &b))
            .collect();
        ensure!(
            graph == vault.db().project_revision()?.graph,
            "Graph changed during link scan"
        );
        Ok((graph, nodes, projected))
    }

    fn extracting(&self) -> bool {
        self.progress.files.iter().any(|(p, t)| {
            t.due.is_some()
                && t.failures == 0
                && (self.manual(p) || self.automatic() && self.grant.eligible(p))
        })
    }

    // No ranking, embeddings or provider access. Build the occurrence index
    // once for all nominations. While importing, coalesce changes until the
    // last note, or until the user pauses the automatic queue.
    pub(crate) fn refresh_joins(&mut self, vault: &Vault) -> Result<()> {
        let graph = vault.db().project_revision()?.graph;
        if self.untrusted_progress
            || self
                .progress
                .linking
                .joins
                .as_ref()
                .is_some_and(|j| j.graph == graph)
            || !self
                .progress
                .files
                .values()
                .any(|t| !t.junctions.is_empty())
            || self.extracting()
        {
            return Ok(());
        }
        let (states, _, owners) = self.evidence();
        let (graph, nodes, projected) = Self::review_graph(vault, &states, &owners)?;
        let junctions = self.junctions(
            &nodes,
            &owners,
            projected.iter().filter_map(|k| k.split_once('\0')),
        );
        let pairs = self.eligible_joins(vault, &junctions, &projected, &Self::versions(&nodes))?;
        self.progress.linking.joins = Some(LocalJoins { graph, pairs });
        self.persist()
    }

    pub(crate) fn poll_links(
        &mut self,
        bridge: &TauriHostBridge,
        origin: &WriteOrigin,
    ) -> Result<Option<Value>> {
        if !self.automatic()
            || self.progress.claim.is_some()
            || self.extracting()
            || !self
                .progress
                .files
                .iter()
                .any(|(p, t)| self.grant.eligible(p) && t.can_link())
        {
            return Ok(None);
        }
        // Only a completed local pass gets a durable model stamp. A worker
        // finishing (or interrupted by restart) wakes exactly one new ranking.
        let mut stamp = match self.grant.retrieval {
            Retrieval::Off => Some("terms-v2".into()),
            Retrieval::Plugin => organizer_vector_stamp(&self.root, &self.home),
            Retrieval::Local if bridge.organizer_index.download.status().is_some() => {
                Some(WAITING_MODEL.into())
            }
            Retrieval::Local => {
                let mut value = MODEL.to_owned();
                if let Some(plan) = self.progress.linking.plan.as_mut() {
                    if plan.building() {
                        let key = plan.stamp.as_deref().unwrap();
                        if let Some(done) = bridge.organizer_index.pending(key) {
                            value = key.to_owned();
                            if let Some((indexed, total)) = &mut plan.vectors {
                                *indexed = done.min(*total);
                            }
                        }
                    } else if plan.stamp.as_deref() == Some(FAILED_INDEX) {
                        value = FAILED_INDEX.to_owned();
                    }
                }
                Some(value)
            }
        };
        let graph = bridge.with_controller(|wb| {
            origin.check(wb)?;
            Ok(wb
                .vault
                .as_ref()
                .context("No project")?
                .db()
                .project_revision()?
                .graph)
        })?;
        let fresh = self
            .progress
            .linking
            .plan
            .as_ref()
            .is_some_and(|p| p.graph == graph && p.stamp == stamp);
        if fresh && !self.progress.linking.pending().any(|p| self.ready(p)) {
            return Ok(None);
        }
        let (states, mut hints, owners) = self.evidence();
        let (graph, mut nodes, projected) = bridge.with_controller(|wb| {
            origin.check(wb)?;
            Self::review_graph(wb.vault.as_ref().context("No project")?, &states, &owners)
        })?;
        // Discovery has one view of the live occurrences, including notes
        // whose last retry failed. Only current extractions may participate
        // in provider ranking, context or spare slots.
        let mut versions = Self::versions(&nodes);
        let local: Vec<_> = nodes
            .extract_if(.., |n| {
                owners
                    .get(&n.id)
                    .is_some_and(|p| !self.progress.files[p].can_link())
            })
            .collect();
        for n in &local {
            hints.remove(&n.id);
        }
        let current = self.progress.linking.plan.as_ref().is_some_and(|plan| {
            plan.graph == graph
                && plan.stamp == stamp
                && plan.pending.iter().all(|p| {
                    if projected.contains(&p.key())
                        || [&p.a, &p.b].into_iter().any(|id| {
                            owners
                                .get(id)
                                .is_some_and(|path| !self.progress.files[path].can_link())
                        })
                    {
                        return false;
                    }
                    let (a, b) = if p.a < p.b {
                        (&p.a, &p.b)
                    } else {
                        (&p.b, &p.a)
                    };
                    versions
                        .get(a)
                        .zip(versions.get(b))
                        .is_some_and(|(x, y)| revision(x, y) == p.revision)
                })
        });
        if !current {
            let reviewed =
                |a: &str, b: &str| self.progress.linking.decided.contains_key(&key(a, b));
            let mut found = if self.plugin_retrieval() {
                organizer_pairs(&self.root, &self.home, &nodes, &hints, reviewed)?
            } else {
                let mut rows = Rows::default();
                let mut progress = None;
                if self.grant.retrieval == Retrieval::Local
                    && stamp.as_deref() != Some(WAITING_MODEL)
                {
                    let total = nodes.iter().filter(|n| n.owned).count();
                    match bridge
                        .organizer_index
                        .request(&self.home, &self.root, &nodes)
                    {
                        IndexStatus::Ready(ready) => {
                            stamp = Some(MODEL.into());
                            progress = Some((ready.vectors.len(), total));
                            rows = ready;
                        }
                        IndexStatus::Pending(key, done) => {
                            stamp = Some(key);
                            progress = Some((done, total));
                        }
                        IndexStatus::NeedsModel => {
                            bridge.organizer_index.download.advance(&self.home, true);
                            stamp = Some(WAITING_MODEL.into());
                        }
                        IndexStatus::Failed => stamp = Some(FAILED_INDEX.into()),
                    }
                }
                let mut local = organizer_pairs_local_with_spans(
                    &self.root,
                    &nodes,
                    &hints,
                    reviewed,
                    &rows.vectors,
                    &rows.spans,
                )?;
                local.vectors = progress;
                local
            };
            self.include_suggestions(&nodes, &owners, &mut found.pairs);
            let mut links = cross_links(&nodes, &owners);
            // A previously generic link can be the other spelling of a
            // rejected continuation. Check it before leasing a replacement.
            let existing: BTreeSet<_> = links
                .iter()
                .filter(|(_, _, r)| *r != "causes")
                .map(|(a, b, _)| key(a, b))
                .collect();
            let search = found
                .pairs
                .iter()
                .map(|(a, b)| (a.as_str(), b.as_str()))
                .chain(
                    existing
                        .iter()
                        .chain(&projected)
                        .filter_map(|k| k.split_once('\0')),
                );
            let junctions = self.junctions(nodes.iter().chain(&local), &owners, search);
            let mut joins = bridge.with_controller(|wb| {
                origin.check(wb)?;
                self.eligible_joins(
                    wb.vault.as_ref().context("No project")?,
                    &junctions,
                    &projected,
                    &versions,
                )
            })?;
            let eligible: BTreeSet<_> = joins.iter().map(Pair::key).collect();
            let available = |a: &str, b: &str| {
                let id = key(a, b);
                !self.progress.reviews.entries.contains_key(&id)
                    && !projected.contains(&id)
                    && (!junctions.contains_key(&id) || eligible.contains(&id))
            };
            found.pairs.retain(|(a, b)| available(a, b));
            joins.retain(|p| !existing.contains(&p.key()));
            links.retain(|(a, b, relation)| *relation == "causes" || available(a, b));
            self.progress
                .linking
                .replan(graph, stamp, found, &links, &owners, &versions);
            if !junctions.is_empty() {
                for pair in self
                    .progress
                    .linking
                    .plan
                    .iter_mut()
                    .flat_map(|p| &mut p.pending)
                {
                    if pair.previous.is_none() {
                        pair.bind(&junctions);
                    }
                }
            }
            // Search may have found the other occurrence outside an earlier
            // extraction window. Preserve that nomination across graph changes.
            for pair in &joins {
                let files = &mut self.progress.files;
                if !files[&owners[&pair.b]]
                    .junctions
                    .contains(&(pair.b.clone(), pair.a.clone()))
                {
                    if let Some(task) = files.get_mut(&owners[&pair.a]) {
                        task.junctions.insert((pair.a.clone(), pair.b.clone()));
                    }
                }
            }
            self.progress.linking.joins = Some(LocalJoins {
                graph,
                pairs: joins,
            });
        }
        for n in local {
            versions.remove(&n.id);
        }
        let mut pairs: Vec<_> = self
            .progress
            .linking
            .pending()
            .filter(|p| self.ready(p))
            .take(BATCH)
            .cloned()
            .collect();
        let coalesce = pairs.len() < BATCH
            && self
                .progress
                .linking
                .plan
                .as_ref()
                .filter(|p| p.building())
                .and_then(|p| p.stamp.as_deref())
                .is_some_and(|key| bridge.organizer_index.coalescing(key));
        let scheduled = pairs.len();
        self.fill_corrections(&nodes, &owners, &versions, &mut pairs);
        pairs.retain(|pair| pair.correction.is_none() || !projected.contains(&pair.key()));
        if pairs.is_empty() || coalesce {
            if !current {
                self.persist()?;
            }
            return Ok(None);
        }
        let linking = &self.progress.linking;
        self.fill_junctions(
            linking
                .joins(graph)
                .iter()
                .filter(|p| versions.contains_key(&p.a) && versions.contains_key(&p.b)),
            &mut pairs,
        );
        // A continuation already leases its local witness. Include its bounded
        // summary in this batch without creating a new pair or write target.
        let ids: BTreeSet<_> = pairs
            .iter()
            .flat_map(|p| [&p.a, &p.b].into_iter().chain(p.via.iter()))
            .collect();
        let paths: BTreeSet<_> = ids
            .iter()
            .filter_map(|id| owners.get(*id).cloned())
            .collect();
        let path = paths.first().context("No writable endpoint")?.clone();
        let expected = versions
            .into_iter()
            .filter(|(id, _)| ids.contains(id))
            .collect::<BTreeMap<_, _>>();
        let context: Vec<_> = nodes
            .into_iter()
            .filter(|n| ids.contains(&n.id))
            .map(|mut n| {
                let spans = pairs.iter().filter_map(|p| p.evidence(&n.id)).collect();
                n.summarize_for_link(spans);
                n
            })
            .collect();
        let token = Uuid::new_v4().to_string();
        ensure!(context.len() == ids.len(), "Link targets changed");
        let inputs: Vec<_> = pairs.iter().map(|p| [&p.a, &p.b]).collect();
        let (_, mut topics) = bridge.with_controller(|wb| {
            origin.check(wb)?;
            Ok(wb
                .vault
                .as_ref()
                .context("No project")?
                .organizer_topics_for_context(&context)?)
        })?;
        let mut job = json!({"phase":"link","path":path,"token":token,"context":context,
            "pairs":inputs,"content":"","kinds":[]});
        for n in job["context"].as_array_mut().unwrap() {
            if let Some(title) = n["id"].as_str().and_then(|id| topics.remove(id)) {
                n["topic"] = title.into();
            }
        }
        let continuations: Vec<_> = pairs
            .iter()
            .filter_map(|p| {
                let via = p.via.as_ref()?;
                // from is always the effect. The other occurrence is local to
                // exactly one endpoint. Expose the direction of that proven hop.
                let local = if owners.get(via) == owners.get(&p.a) {
                    [&p.a, via]
                } else {
                    [via, &p.b]
                };
                Some(json!({"from":p.a,"target":p.b,"local":local}))
            })
            .collect();
        if !continuations.is_empty() {
            job["continuations"] = Value::Array(continuations);
        }
        let changes: Vec<_> = pairs
            .iter()
            .filter_map(|p| {
                let r = p.correction.as_ref().filter(|r| !r.summary.is_empty())?;
                let previous = p.previous.as_deref().unwrap_or("none");
                Some(json!({
                    "from": r.effect, "target": r.cause,
                    "summary": r.summary, "previous": previous,
                    "source": self.progress.reviews.entries.get(&p.key()).and_then(|f| f.change())
                }))
            })
            .collect();
        if !changes.is_empty() {
            job["corrections"] = Value::Array(changes);
        }
        let batch = LinkClaim {
            extra: pairs.len() - scheduled,
            local: None,
            pairs,
            expected,
            paths,
        };
        self.validate_link_sources(&batch)?;
        bridge.with_controller(|wb| origin.check(wb))?;
        self.progress.claim = Some(Claim {
            manual: false,
            token,
            path,
            until: now_ms() + LEASE_MS,
            matches: OrganizerMatches::default(),
            linking: Some(batch),
        });
        self.persist()?;
        Ok(Some(job))
    }

    fn ready(&self, pair: &Pair) -> bool {
        self.progress
            .linking
            .failures
            .get(&pair.key())
            .is_none_or(|f| f.due.is_some_and(|t| t <= now_ms()))
    }

    pub(crate) fn apply_links(
        &mut self,
        token: &str,
        vault: &mut Vault,
        input: Value,
    ) -> Result<()> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Reply {
            decisions: Vec<OrganizerLink>,
        }
        self.claim_path(token)?;
        let reply: Reply = serde_json::from_value(input)?;
        let batch = self
            .progress
            .claim
            .take()
            .and_then(|c| c.linking)
            .context("Expected a link job")?;
        self.commit_links(vault, batch, reply.decisions)
    }

    fn commit_links(
        &mut self,
        vault: &mut Vault,
        batch: LinkClaim,
        decisions: Vec<OrganizerLink>,
    ) -> Result<()> {
        self.validate_link_sources(&batch)?;
        let manual = batch.local.is_some();
        let mut remaining: BTreeMap<_, _> = batch.pairs.iter().map(|p| (p.key(), p)).collect();
        let mut links = Vec::new();
        let mut retired = Vec::new();
        let mut witnesses = BTreeMap::new();
        let mut unsettled = BTreeSet::new();
        for link in decisions {
            let pair = remaining
                .remove(&key(&link.from, &link.target))
                .context("Unknown or duplicate pair")?;
            // Recheck leases persisted by older hosts as well as today's plan.
            if !pair.accepts(&link, manual)
                || pair.previous.as_deref() == Some("causes")
                || pair.correction.as_ref().is_some_and(|r| {
                    r.suspended
                        || r.deferred
                        || r.decision != CorrectionDecision::Confirm
                        || link.relation != "causes"
                        || link.from != r.effect
                })
            {
                unsettled.insert(pair.key());
                continue;
            }
            if link.relation == "causes" {
                if let Some(via) = &pair.via {
                    witnesses.insert((pair.a.clone(), pair.b.clone()), via.clone());
                }
            }
            if let Some(old) = &pair.previous {
                if *old == link.relation && (pair.a == link.from || *old == "links") {
                    continue;
                }
                retired.push(OrganizerLink {
                    from: pair.a.clone(),
                    target: pair.b.clone(),
                    relation: old.clone(),
                });
            }
            if link.relation != "none" {
                links.push(link);
            }
        }
        ensure!(remaining.is_empty(), "Incomplete pair review");
        let states: States = batch
            .paths
            .iter()
            .map(|p| (p.clone(), self.progress.files[p].state.clone()))
            .collect();
        let mut handoffs: Vec<_> = witnesses
            .keys()
            .map(|(effect, cause)| {
                (
                    key(effect, cause),
                    HandoffDecision::Connected { automatic: !manual },
                )
            })
            .collect();
        if manual {
            let [pair] = batch.pairs.as_slice() else {
                bail!("Expected one continuation");
            };
            let via = pair.via.as_deref().context("Missing witness")?;
            let proofs = vault.organizer_local_proofs(&BTreeSet::from([
                pair.a.as_str(),
                pair.b.as_str(),
                via,
            ]))?;
            let stamp =
                handoff(&pair.a, &pair.b, via, &proofs, None).context("Changed continuation")?;
            if links.is_empty() {
                handoffs.push((pair.key(), HandoffDecision::Rejected(stamp)));
            }
        }
        let before = vault.db().project_revision()?;
        let next = if let Some(versions) = batch.local {
            vault.resolve_organizer_continuation(
                states,
                &batch.expected,
                &links,
                witnesses,
                versions,
            )?
        } else {
            let (next, skipped) = vault.resolve_organizer_links_with_witnesses(
                &states,
                &batch.expected,
                &links,
                &retired,
                witnesses,
            )?;
            if !skipped.is_empty() {
                unsettled.extend(skipped.iter().map(|(a, b)| key(a, b)));
                links.retain(|e| !unsettled.contains(&key(&e.from, &e.target)));
                retired.retain(|e| !unsettled.contains(&key(&e.from, &e.target)));
                handoffs.retain(|(k, _)| !unsettled.contains(k));
            }
            next
        };
        let reviewed: BTreeMap<_, _> = batch
            .pairs
            .iter()
            .map(|p| (p.key(), p.revision.clone()))
            .collect();
        for (p, state) in next {
            let task = self
                .progress
                .files
                .get_mut(&p)
                .context("Source task missing")?;
            task.remove_junctions(|k| reviewed.contains_key(k) && !unsettled.contains(k));
            task.state = state;
        }
        let book = &mut self.progress.reviews;
        for k in reviewed.keys() {
            if unsettled.contains(k) {
                if let Some(f) = book.entries.get_mut(k) {
                    f.offered = true;
                }
            } else {
                book.remove(k);
            }
        }
        let l = &mut self.progress.linking;
        l.failures.retain(|key, _| !reviewed.contains_key(key));
        if let Some(joins) = &mut l.joins {
            joins.pairs.retain(|p| {
                let id = p.key();
                !reviewed.contains_key(&id) || unsettled.contains(&id)
            });
        }
        if let Some(plan) = l.plan.as_mut() {
            plan.pending.retain(|p| !reviewed.contains_key(&p.key()));
            plan.checked += reviewed
                .iter()
                .filter(|(id, revision)| l.decided.get(*id) != Some(*revision))
                .count();
            plan.links = plan.links.saturating_sub(retired.len()) + links.len();
            // Our own edge-only mutation does not change the evidence used by
            // the remaining decisions or invalidate their endpoint versions.
            let after = vault.db().project_revision()?;
            let expected = if links.is_empty() && retired.is_empty() {
                before.graph
            } else {
                before.generation + 1
            };
            // Another writer may have changed unrelated nodes since polling.
            // Leave the old revision stale so the next poll reranks them.
            if before.graph == plan.graph && after.graph == expected {
                plan.graph = after.graph;
            }
        }
        for link in retired {
            l.linked_at.remove(&key(&link.from, &link.target));
        }
        for link in links {
            l.linked_at.insert(key(&link.from, &link.target), now_ms());
        }
        l.decided.extend(reviewed);
        l.handoffs.extend(handoffs);
        if manual {
            // A pending search hit can describe the other side of the
            // decision. Reuse the decision ledger, never its old lease.
            l.reset_plan();
        }
        self.progress.claim = None;
        self.persist()
    }

    pub(super) fn fail_links(&mut self, reason: &str) -> Result<()> {
        let claim = self.progress.claim.take().context("Missing link job")?;
        let batch = claim.linking.context("Expected a link job")?;
        // Only ordinary pairs own retries or failures. A junction may
        // travel along again, but can never wake the queue by itself.
        let scheduled = batch.pairs.len().saturating_sub(batch.extra);
        for pair in batch.pairs.into_iter().take(scheduled) {
            let failures = &mut self.progress.linking.failures;
            let attempts = failures.get(&pair.key()).map_or(0, |f| f.attempts);
            let due = matches!(reason, "failed" | "timeout")
                .then(|| now_ms() + [10, 30, 120, 600, 3600][attempts.min(4)] * 1000);
            failures.insert(
                pair.key(),
                Failure {
                    path: claim.path.clone(),
                    reason: reason.to_owned(),
                    revision: pair.revision,
                    attempts: attempts + 1,
                    due,
                },
            );
        }
        self.persist()
    }
}

fn cross_links<'a>(
    nodes: &'a [OrganizerContextNode],
    owners: &BTreeMap<String, String>,
) -> Vec<(&'a str, &'a str, &'a str)> {
    let visible: BTreeSet<_> = nodes.iter().map(|n| &n.id).collect();
    let mut seen = BTreeSet::new();
    let mut pairs = Vec::new();
    for n in nodes {
        for e in &n.edges {
            if owners.get(&n.id) != owners.get(&e.target)
                && visible.contains(&e.target)
                && seen.insert(key(&n.id, &e.target))
            {
                pairs.push((n.id.as_str(), e.target.as_str(), e.relation.as_str()));
            }
        }
    }
    pairs
}

#[test]
fn ranking_upgrade_expires_both_candidate_caches_but_keeps_decisions() {
    let mut checkpoint: LinkProgress = serde_json::from_value(json!({
        "plan": { "ranking": 4, "graph": 23, "stamp": MODEL, "vectors": [2, 2], "checked": 1, "links": 0, "pending": [] },
        "joins": { "graph": 23, "pairs": [] },
        "decided": { (key("a", "b")): "same-evidence" },
        "failures": {}
    })).unwrap();
    checkpoint.handoffs.insert(
        key("x", "y"),
        HandoffDecision::Connected { automatic: false },
    );
    checkpoint.refresh_ranking(&mut None);
    assert!(checkpoint.plan.is_none() && checkpoint.joins.is_none());
    assert!(checkpoint.handoffs.contains_key(&key("x", "y")));
    assert_eq!(checkpoint.decided[&key("a", "b")], "same-evidence");
}

#[test]
fn scheduling_never_leases_an_existing_cause_for_replacement() {
    let owners = BTreeMap::from([("a".into(), "first".into()), ("b".into(), "second".into())]);
    let versions = BTreeMap::from([("a".into(), "pressure".into()), ("b".into(), "stop".into())]);
    for relation in ["causes", "links", "supports", "depends_on"] {
        let mut progress = LinkProgress::default();
        progress
            .decided
            .insert(key("a", "b"), revision("drop", "shutdown"));
        progress.replan(
            1,
            None,
            Default::default(),
            &[("b", "a", relation)],
            &owners,
            &versions,
        );
        assert_eq!(progress.pending().next().is_none(), relation == "causes");
    }
}

#[cfg(test)]
fn junction_node(id: &str, note: &str, content: &str, causes: &[&str]) -> OrganizerContextNode {
    OrganizerContextNode {
        id: id.into(),
        kind: "fact".into(),
        content: content.into(),
        owned: true,
        sources: vec![format!("sources/{note}.md#L1")],
        edges: causes
            .iter()
            .map(|id| keystave_core::vault::OrganizerEdge {
                relation: "causes".into(),
                target: (*id).into(),
            })
            .collect(),
    }
}

#[cfg(test)]
fn junction_owners(nodes: &[OrganizerContextNode]) -> BTreeMap<String, String> {
    nodes
        .iter()
        .map(|n| {
            (
                n.id.clone(),
                n.sources[0].split_once('#').unwrap().0.to_owned(),
            )
        })
        .collect()
}

#[test]
fn a_handoff_pins_both_observations_without_freezing_other_branches() {
    let first = ("x".to_owned(), "b".to_owned());
    let second = ("b2".to_owned(), "y".to_owned());
    let proofs = BTreeMap::from([(first.clone(), "one".into()), (second, "two".into())]);
    for (effect, cause, via) in [("y", "b", "b2"), ("b2", "x", "b")] {
        let prior = handoff(effect, cause, via, &proofs, None).unwrap();
        let mut changed = proofs.clone();
        changed.insert(("a".into(), "b".into()), "extra".into());
        changed.insert(("b2".into(), "a".into()), "extra".into());
        let same = |current: &BTreeMap<(String, String), String>| {
            handoff(effect, cause, via, current, Some(&prior)).as_ref() == Some(&prior)
        };
        assert!(same(&changed));
        changed.insert(first.clone(), "correction".into());
        assert!(!same(&changed));
        changed.remove(&first);
        assert!(!same(&changed));
    }
}

#[test]
fn settling_one_branch_blocks_the_opposite_crossing_but_not_a_second_effect() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("project");
    fs::create_dir_all(&root).unwrap();
    let vault = Vault::init_bare(&root).unwrap();
    let mut queue = Queue::open(&tmp.path().join("home"), &root, "p", "provider").unwrap();
    let nodes = [
        junction_node("x", "a", "short", &[]),
        junction_node("b1", "a", "fuse", &["x"]),
        junction_node("b2", "b", "fuse", &[]),
        junction_node("y", "b", "alarm", &["b2"]),
        junction_node("z", "b", "power loss", &["b2"]),
    ];
    let owners = junction_owners(&nodes);
    let versions = owners.keys().map(|id| (id.clone(), id.clone())).collect();
    let hits = [("x", "b2"), ("b1", "y"), ("b1", "z")];
    let junctions = queue.junctions(&nodes, &owners, hits);
    let open = |q: &mut Queue, held: &BTreeSet<_>| {
        q.eligible_joins(&vault, &junctions, held, &versions)
            .unwrap()
            .into_iter()
            .map(|p| p.a)
            .collect::<Vec<_>>()
    };
    assert_eq!(open(&mut queue, &BTreeSet::new()), ["y", "z"]);
    assert_eq!(open(&mut queue, &BTreeSet::from([key("b1", "y")])), ["z"]);
    queue.progress.linking.handoffs.insert(
        key("b1", "y"),
        HandoffDecision::Connected { automatic: false },
    );
    assert_eq!(open(&mut queue, &BTreeSet::new()), ["z"]);
}

#[test]
fn junctions_use_only_spare_batch_slots_without_revisiting_decisions() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("project");
    fs::create_dir_all(&root).unwrap();
    let vault = Vault::init_bare(&root).unwrap();
    let mut queue = Queue::open(&tmp.path().join("home"), &root, "p", "provider").unwrap();
    let mut nodes = vec![
        junction_node("a", "a", "alarm", &["b2", "c2"]),
        junction_node("b", "b", "fuse", &["d"]),
        junction_node("c", "c", "leak", &["e"]),
        junction_node("b2", "a", "fuse", &[]),
        junction_node("c2", "a", "leak", &[]),
        junction_node("d", "b", "short", &[]),
        junction_node("e", "c", "crack", &[]),
    ];
    nodes[2].sources.push("sources/a.md#L1".into());
    let owners = junction_owners(&nodes);
    let versions = owners.keys().map(|id| (id.clone(), id.clone())).collect();
    let task = queue
        .progress
        .files
        .entry("sources/a.md".into())
        .or_default();
    task.junctions.insert(("a".into(), "b".into()));
    task.junctions.insert(("a".into(), "c".into()));
    queue
        .progress
        .linking
        .decided
        .insert(key("b", "a"), revision("a", "b"));
    let normal = Pair::new("d".into(), "c".into(), &versions);
    for (count, expected) in [(0, 0), (1, 2), (BATCH - 1, BATCH), (BATCH, BATCH)] {
        let mut batch = vec![normal.clone(); count];
        let junctions = queue.junctions(&nodes, &owners, []);
        let joins = queue
            .eligible_joins(&vault, &junctions, &BTreeSet::new(), &versions)
            .unwrap();
        assert_eq!(joins.len(), 2, "both remain locally reviewable");
        queue.fill_junctions(&joins, &mut batch);
        assert_eq!(batch.len(), expected);
        if count < expected {
            let pair = batch.last().unwrap();
            assert_eq!(pair.key(), key("a", "c"));
            assert_eq!(pair.via.as_deref(), Some("c2"));
            for (from, target, allowed) in [("a", "c", true), ("c", "a", false)] {
                assert_eq!(
                    pair.accepts(
                        &OrganizerLink {
                            from: from.into(),
                            target: target.into(),
                            relation: "causes".into()
                        },
                        false
                    ),
                    allowed
                );
            }
        }
        assert!(queue.progress.linking.pending().next().is_none());
    }
    nodes[2].owned = false;
    let mut batch = vec![normal];
    let junctions = queue.junctions(&nodes, &owners, []);
    let joins = queue
        .eligible_joins(&vault, &junctions, &BTreeSet::new(), &versions)
        .unwrap();
    queue.fill_junctions(&joins, &mut batch);
    assert_eq!(batch.len(), 1);
}

#[test]
fn later_reports_cannot_lend_an_ambiguous_or_corrected_step_to_an_earlier_junction() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("project");
    fs::create_dir_all(&root).unwrap();
    let vault = Vault::init_bare(&root).unwrap();
    let mut queue = Queue::open(&tmp.path().join("home"), &root, "p", "provider").unwrap();
    let mut nodes = vec![
        junction_node("x", "a", "short", &[]),
        junction_node("b1", "a", "fuse", &["x"]),
        junction_node("b2", "b", "fuse", &[]),
        junction_node("c", "b", "power loss", &["b2"]),
        junction_node("y", "c", "heat", &[]),
        junction_node("b3", "c", "fuse", &["y"]),
    ];
    let owners = junction_owners(&nodes);
    let versions = owners.keys().map(|id| (id.clone(), id.clone())).collect();
    let mut batch = vec![Pair::new("x".into(), "y".into(), &versions)];
    for (a, b) in [("c", "b1"), ("b3", "c")] {
        let task = queue.progress.files.entry(owners[a].clone()).or_default();
        task.junctions.insert((a.into(), b.into()));
        task.review = vec![format!("#{a}"), format!("#{b}")];
    }
    // Each candidate was unique when its own note was processed.
    let junctions = queue.junctions(&nodes, &owners, []);
    let joins = queue
        .eligible_joins(&vault, &junctions, &BTreeSet::new(), &versions)
        .unwrap();
    queue.fill_junctions(&joins, &mut batch);
    assert_eq!(batch.len(), 1);
    for task in queue.progress.files.values() {
        assert_eq!(task.review.len(), 2);
    }
    let first = queue.progress.files.get_mut(&owners["c"]).unwrap();
    first.independent_reviews.insert("c".into());
    nodes[1].content = "damaged lamp".into();
    queue.junctions(&nodes, &owners, []);
    let first = &queue.progress.files[&owners["c"]];
    // A revised label can be undone. Keep the nomination dormant.
    assert_eq!(first.junctions.len(), 1);
    assert_eq!(first.review.len(), 2);
    let junctions = queue.junctions(&nodes, &owners, []);
    let joins = queue
        .eligible_joins(&vault, &junctions, &BTreeSet::new(), &versions)
        .unwrap();
    queue.fill_junctions(&joins, &mut batch);
    assert_eq!(batch.len(), 2);
    assert_eq!(batch[1].key(), key("b3", "c"));
}

#[test]
fn both_directions_of_a_multi_step_overlap_require_live_within_note_causes() {
    let mut nodes = vec![
        junction_node("x", "a", "short", &[]),
        junction_node("a1", "a", "fuse", &["x"]),
        junction_node("b1", "a", "power loss", &["a1"]),
        junction_node("a2", "b", "fuse", &[]),
        junction_node("b2", "b", "power loss", &["a2"]),
        junction_node("c", "b", "alarm", &["b2"]),
    ];
    let owners = junction_owners(&nodes);
    let check = |nodes: &[OrganizerContextNode], live| {
        let by_id = nodes.iter().map(|n| (n.id.as_str(), n)).collect();
        let index = Junctions::index(&by_id, &owners, |_| None);
        for (a, b, effect, cause, via) in [(2, 5, "c", "b1", "b2"), (0, 3, "a2", "x", "a1")] {
            let expected = if live {
                Continuation::Unique {
                    effect,
                    cause,
                    via,
                    point: if via == "b2" { cause } else { effect },
                }
            } else {
                Continuation::Obsolete
            };
            for (first, second) in [(a, b), (b, a)] {
                assert_eq!(index.classify(&nodes[first], &nodes[second]), expected);
            }
        }
    };
    check(&nodes, true);
    nodes[2].edges[0].relation = "supports".into();
    nodes[4].edges.clear();
    check(&nodes, false);
}

#[test]
fn prefix_edits_keep_live_junctions_but_an_omission_drops_the_candidate() {
    let mut task = Task {
        junctions: BTreeSet::from([("a".into(), "b".into())]),
        ..Task::default()
    };
    // Editing the source prefix invalidates the old passage hash, while
    // the freshly extracted account still includes the same event.
    let mut result: OrganizerResult = serde_json::from_value(json!({
        "state":OrganizerState::default(), "node_ids":["a"],
        "aliases":{"first":"a"}, "edges":1, "review":[]
    }))
    .unwrap();
    task.keep_junctions(&mut result);
    assert_eq!(result.review, ["a", "b"]);
    result.junctions.clone_from(&task.junctions);
    task.keep_junctions(&mut result);
    assert!(task.independent_reviews.is_empty());
    result.aliases.clear();
    result.review.clear();
    task.keep_junctions(&mut result);
    assert!(task.junctions.is_empty() && result.review.is_empty());
}

#[test]
fn a_conflicting_incident_cannot_be_leased_via_an_unrelated_search_hit() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("project");
    fs::create_dir_all(&root).unwrap();
    let vault = Vault::init_bare(&root).unwrap();
    let mut queue = Queue::open(&tmp.path().join("home"), &root, "p", "provider").unwrap();
    let nodes = vec![
        junction_node("a", "a", "alarm", &["b2"]),
        junction_node("b2", "a", "fuse", &[]),
        junction_node("b", "b", "fuse", &["d"]),
        junction_node("d", "b", "short", &[]),
    ];
    let owners = junction_owners(&nodes);
    let versions = owners.keys().map(|id| (id.clone(), id.clone())).collect();
    for (id, site) in [("a", 1), ("b", 2)] {
        let task = queue.progress.files.entry(owners[id].clone()).or_default();
        let mut state = serde_json::to_value(&task.state).unwrap();
        state["events"] = json!({(id):[site,0,0,0]});
        task.state = serde_json::from_value(state).unwrap();
        if id == "a" {
            task.junctions.insert(("a".into(), "b".into()));
        }
    }
    let junctions = queue.junctions(&nodes, &owners, []);
    assert_eq!(
        junctions.get(&key("b", "a")),
        Some(&Continuation::Ambiguous)
    );
    assert!(!junctions.contains_key(&key("d", "a")));
    let mut batch = vec![Pair::new("d".into(), "a".into(), &versions)];
    let joins = queue
        .eligible_joins(&vault, &junctions, &BTreeSet::new(), &versions)
        .unwrap();
    queue.fill_junctions(&joins, &mut batch);
    assert_eq!(batch.len(), 1);
    // The alarm is on another line. Only the repeated fuse has a site.
    let task = queue.progress.files.get_mut(&owners["a"]).unwrap();
    let mut state = serde_json::to_value(&task.state).unwrap();
    state["events"] = json!({"b2":[1,0,0,0]});
    task.state = serde_json::from_value(state).unwrap();
    let junctions = queue.junctions(&nodes, &owners, []);
    assert_eq!(
        junctions.get(&key("b", "a")),
        Some(&Continuation::Ambiguous)
    );
    // The search route still checks the same pair without a stored hint.
    let saved = std::mem::take(
        &mut queue
            .progress
            .files
            .get_mut(&owners["a"])
            .unwrap()
            .junctions,
    );
    let ordinary = queue.junctions(&nodes, &owners, [("b", "a")]);
    assert_eq!(ordinary.get(&key("b", "a")), Some(&Continuation::Ambiguous));
    queue
        .progress
        .files
        .get_mut(&owners["a"])
        .unwrap()
        .junctions = saved;
    // A temporarily unavailable source isn't proof of a withdrawal.
    queue.junctions(&nodes[..2], &owners, []);
    assert_eq!(queue.progress.files[&owners["a"]].junctions.len(), 1);
    let task = queue.progress.files.get_mut(&owners["b"]).unwrap();
    let mut state = serde_json::to_value(&task.state).unwrap();
    state["omitted"] = json!(["b"]);
    task.state = serde_json::from_value(state).unwrap();
    queue.junctions(&nodes[..2], &owners, []);
    assert!(queue.progress.files[&owners["a"]].junctions.is_empty());
}

#[test]
fn completing_one_junction_keeps_other_hints_and_independent_findings() {
    let mut task = Task {
        junctions: BTreeSet::from([("a".into(), "b".into()), ("a".into(), "c".into())]),
        review: vec!["#a".into(), "#b".into(), "#c".into(), "note".into()],
        independent_reviews: BTreeSet::from(["c".into()]),
        ..Task::default()
    };
    task.remove_junctions(|k| k == key("b", "a"));
    assert_eq!(task.review, ["#a", "#c", "note"]);
    task.remove_junctions(|k| k == key("a", "c"));
    assert_eq!(task.review, ["#c", "note"]);
    assert!(task.junctions.is_empty());
    assert!(task.independent_reviews.is_empty());
}
