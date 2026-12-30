//! A note edit may invalidate a single hop, including a cause owned by
//! another note. Remove it from the asserted graph in the same write as the
//! edit. A review lease can never keep an unsupported assertion alive.
use super::{
    digest, evidence::Verified, fingerprint, invalid, Assertions, Cases, OrganizerContextNode,
    OrganizerMatches, OrganizerState, Result, UpsertNodeInput, Vault,
};
use crate::ast::{CauseStatus, EdgeRelation, InactiveCause};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CorrectionDecision {
    Confirm,
    Withdraw,
    Uncertain,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OrganizerCorrection {
    pub(super) from: String,
    target: String,
    decision: CorrectionDecision,
    line_start: usize,
    line_end: usize,
    summary: String,
}

pub struct OrganizerEvidence<'a> {
    pub matches: &'a OrganizerMatches,
    pub corrections: &'a [OrganizerCorrection],
    /// Only a host checkpoint may authorize changes to the other author.
    pub peer: &'a dyn Fn(&str) -> Option<&'a OrganizerState>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OrganizerCauseReview {
    pub effect: String,
    pub cause: String,
    pub suspended: bool,
    /// The owner was busy during extraction. Its next accepted write
    /// rechecks this directed correction in the same transaction.
    #[serde(default)]
    pub deferred: bool,
    pub revision: String,
    /// Distinct numbered endpoints at verification, even if citations later move.
    /// This identifies a pending question and grants no authority to answer it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub incident: Option<String>,
    pub line_start: usize,
    pub line_end: usize,
    pub decision: CorrectionDecision,
    pub summary: String,
}

type Pair = (String, String);
type Inputs = BTreeMap<String, Vec<UpsertNodeInput>>;
type States = BTreeMap<String, OrganizerState>;

// A blocked edge may be disputed by another account. Its absence from
// inference cannot authorize an edit to a previously adjudicated source.
struct Claim {
    blocked: bool,
    reported: bool,
    protected: bool,
}

#[derive(Default)]
pub(super) struct Changes {
    current: BTreeMap<Pair, Claim>,
    items: BTreeMap<Pair, OrganizerCauseReview>,
    pub(super) nominated: BTreeSet<Pair>,
    pub(super) assertions: Assertions,
    pub reviews: Vec<OrganizerCauseReview>,
    pub denials: BTreeSet<String>,
}

impl OrganizerCauseReview {
    pub fn endpoints(&self) -> (&str, &str) {
        (&self.effect, &self.cause)
    }

    pub(super) fn pending(effect: &str, cause: &str, line: usize) -> Self {
        Self {
            suspended: true,
            deferred: false,
            effect: effect.into(),
            cause: cause.into(),
            revision: String::new(),
            incident: None,
            line_start: line,
            line_end: line,
            decision: CorrectionDecision::Uncertain,
            summary: String::new(),
        }
    }
}

impl Changes {
    // A model can reword its own live local steps. It cannot replace the
    // labels of another author's proof or of an existing review. The proof
    // set is already in memory. Only inactive claims need an index lookup.
    pub(super) fn protected_labels(
        &self,
        vault: &Vault,
        state: &OrganizerState,
        pending: super::PendingClaims<'_>,
        verified: &Verified,
        relabeled: &BTreeSet<String>,
    ) -> Result<BTreeSet<String>> {
        if relabeled.is_empty() {
            return Ok(BTreeSet::new());
        }
        let mut query = vault.db.connection().prepare_cached(
            "SELECT value FROM json_each(?1) j
             WHERE EXISTS (SELECT 1 FROM cause_reservations WHERE effect=j.value)
                OR EXISTS (SELECT 1 FROM cause_reservations WHERE cause=j.value)",
        )?;
        let mut ids = query
            .query_map([serde_json::to_string(relabeled)?], |r| r.get(0))?
            .collect::<rusqlite::Result<BTreeSet<String>>>()?;
        let claims = self.current.iter().flat_map(|((e, c), p)| {
            let shared = p.protected
                || !state.fingerprints.contains_key(e)
                || !state.fingerprints.contains_key(c);
            // A source edit can temporarily suspend an automatic local hop.
            // A new local statement may still replace the changed observation.
            [e, c]
                .into_iter()
                .filter(move |id| shared || p.blocked && verified.citations.contains_key(*id))
        });
        let waiting = pending(state.path())
            .into_iter()
            .flat_map(|r| [&r.effect, &r.cause]);
        ids.extend(
            claims
                .chain(waiting)
                .filter(|id| relabeled.contains(*id))
                .cloned(),
        );
        Ok(ids)
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }
    pub fn challenged(&self) -> impl Iterator<Item = (&str, &str)> {
        self.items
            .values()
            .filter(|r| r.decision != CorrectionDecision::Confirm)
            .map(|r| (r.effect.as_str(), r.cause.as_str()))
    }
    pub fn has_correction(&self, id: &str) -> bool {
        self.items
            .range((id.to_owned(), String::new())..)
            .next()
            .is_some_and(|((k, _), _)| k == id)
    }
    pub fn load(vault: &Vault, state: &OrganizerState) -> Result<Self> {
        let mut changes = Self::default();
        // Only claims touching this note. Keep the directed pair and its
        // evidence together throughout reconciliation and staging.
        if !state.fingerprints.is_empty() {
            let mut sql = vault.db.connection().prepare_cached(
                "WITH owned(id) AS MATERIALIZED (SELECT value FROM json_each(?1))
                 SELECT p.effect,p.cause,p.blocked,EXISTS(
                   SELECT 1 FROM cause_sources s WHERE s.cause=p.cause AND s.effect=p.effect AND s.status!=0),
                   p.rhs
                 FROM cause_proofs p WHERE p.effect IN owned OR p.cause IN owned",
            )?;
            let mut rows = sql.query([serde_json::to_string(
                &state.fingerprints.keys().collect::<Vec<_>>(),
            )?])?;
            while let Some(row) = rows.next()? {
                changes.current.insert(
                    (row.get(0)?, row.get(1)?),
                    Claim {
                        blocked: row.get(2)?,
                        reported: row.get(3)?,
                        protected: !super::freshness::automatic(
                            row.get_ref(4)?.as_str().unwrap_or_default(),
                        ),
                    },
                );
            }
        }
        Ok(changes)
    }

    pub fn collect(
        mut changes: Self,
        vault: &Vault,
        scope: &OrganizerEvidence<'_>,
        context: &BTreeMap<&str, &OrganizerContextNode>,
        aliases: &BTreeMap<&str, String>,
        evidence: (&Verified, &OrganizerState),
        source: (&[&str], &super::SourceLines),
    ) -> Result<Self> {
        let (verified, state) = evidence;
        let (lines, sections) = source;
        if verified.same_note && scope.corrections.is_empty() && state.denials.is_empty() {
            // Repeated reports still need their directed assertion checked,
            // even when no owned point needs correction.
            if aliases
                .values()
                .any(|id| context.get(id.as_str()).is_some_and(|n| !n.owned))
            {
                changes.assertions = Assertions::new(sections);
            }
            return Ok(changes);
        }
        let assertions = Assertions::new(sections);
        if verified.same_note {
            changes.denials.extend(state.denials.iter().cloned());
        }
        if state.fingerprints.is_empty() {
            changes.assertions = assertions;
            return Ok(changes);
        }
        // The set of existing relationships is independent of search ranking.
        // This index can authorize a challenge, never a new edge or alias.
        let mut incoming = BTreeSet::new();
        if !verified.same_note && assertions.has_denials() || !scope.corrections.is_empty() {
            let owned = state.fingerprints.keys().cloned().collect();
            incoming = vault.changed_cross_causes(state, &owned)?;
        }
        let mut successors = BTreeMap::<&str, usize>::new();
        if !scope.corrections.is_empty() {
            for (_, cause) in &incoming {
                *successors.entry(cause).or_default() += 1;
            }
            for e in context.values().filter(|e| e.owned) {
                for edge in e.edges.iter().filter(|p| {
                    p.relation == "causes" && state.fingerprints.contains_key(&p.target)
                }) {
                    *successors.entry(&edge.target).or_default() += 1;
                }
            }
        }
        let resolve = |k: &str| aliases.get(k).cloned().unwrap_or_else(|| k.into());
        // Model citations and local disputes share one identity. Only the
        // directed pair, event and relevant visible facts enter it. An edit
        // elsewhere cannot make a previously adjudicated dispute new.
        let mut recorded = |cause: &OrganizerContextNode,
                            effect: &OrganizerContextNode,
                            first,
                            last,
                            denial: Option<(usize, &str)>| {
            let (first, last) = denial.map_or((first, last), |(line, _)| (line, line));
            use super::assertions::Captions;
            let receipt = |mode: Captions| {
                let mut hash = sections.identity(first, last, &cause.id, &effect.id);
                if let Some((_, sentence)) = denial {
                    hash.update(mode.body(sentence).as_bytes());
                } else {
                    assertions.write_facts(
                        &mut hash,
                        first,
                        last,
                        (&cause.content, &effect.content),
                        first,
                        mode,
                    )?;
                }
                Some(hash.finalize().to_hex().to_string())
            };
            let Some(key) = receipt(Captions::Current) else {
                return true;
            };
            let seen = state.denials.contains(&key);
            changes.denials.insert(key);
            if seen || state.denials.is_empty() {
                return seen;
            }
            if (denial.is_some() || assertions.has_previous(first, last))
                && Captions::LEGACY
                    .into_iter()
                    .filter_map(receipt)
                    .any(|key| state.denials.contains(&key))
            {
                return true;
            }
            // Older checkpoints stored either a normalized sentence or a
            // hash of the original citation. Match literal and visible rows
            // so adding Markdown formatting cannot revive a handled denial.
            let mut raw = blake3::Hasher::new();
            raw.update(effect.id.as_bytes()).update(cause.id.as_bytes());
            let mut prose = raw.clone();
            for (line, visible) in lines[first - 1..last]
                .iter()
                .zip(&sections.structure.prose[first - 1..last])
            {
                raw.update(line.trim().as_bytes());
                prose.update(visible.trim().as_bytes());
            }
            denial.is_some_and(|(_, s)| {
                state
                    .denials
                    .contains(&digest(Captions::Single.body(s).as_bytes()))
            }) || [raw, prose]
                .iter()
                .any(|h| state.denials.contains(h.finalize().to_hex().as_str()))
        };
        for c in scope.corrections {
            let pair = (resolve(&c.from), resolve(&c.target));
            let (effect, cause) = &pair;
            if c.line_start == 0
                || c.line_start > c.line_end
                || c.line_end > lines.len()
                || c.summary.trim().is_empty()
                || c.summary.chars().count() > 240
                || c.summary.chars().any(char::is_control)
                || effect == cause
            {
                return Err(invalid("invalid correction"));
            }
            if changes.current.get(&pair).is_some_and(|p| p.protected)
                || !(state.fingerprints.contains_key(effect)
                    && context.contains_key(cause.as_str())
                    || incoming.contains(&pair))
                || lines[c.line_start - 1..c.line_end]
                    .iter()
                    .all(|l| l.trim().is_empty())
            {
                continue;
            }
            // The provider's summary is not evidence. Reject unrelated
            // ranges even if a reply names a valid pair and line number.
            let incoming_effect = if context.contains_key(effect.as_str()) {
                None
            } else {
                vault.organizer_candidate(effect)?
            };
            let Some((e, a)) = context
                .get(effect.as_str())
                .copied()
                .or(incoming_effect.as_ref())
                .zip(context.get(cause.as_str()))
            else {
                continue;
            };
            let cited = &lines[c.line_start - 1..c.line_end];
            let sole = incoming.contains(&pair)
                && state.fingerprints.contains_key(cause)
                && successors.get(cause.as_str()) == Some(&1);
            let Some(decision) = assertions.correction(
                &a.content,
                &e.content,
                cited,
                c.line_start,
                c.decision,
                sole,
            ) else {
                continue;
            };
            if verified.same_note && decision == CorrectionDecision::Confirm {
                continue;
            }
            // Citation boundaries can move without introducing a new dispute.
            let denial = assertions
                .conflict(&a.content, &e.content, c.line_start)
                .filter(|(at, _)| (c.line_start..=c.line_end).contains(at));
            if recorded(a, e, c.line_start, c.line_end, denial) {
                continue;
            }
            let claim = OrganizerCauseReview {
                decision,
                line_end: c.line_end,
                summary: c.summary.trim().into(),
                ..OrganizerCauseReview::pending(effect, cause, c.line_start)
            };
            if changes.items.insert(pair, claim).is_some() {
                return Err(invalid("duplicate correction"));
            }
        }
        // Direct denials are a safety signal. They can suspend a specified
        // hop, never authorize a permanent withdrawal by themselves.
        if assertions.has_denials() {
            let mut check = |e: &OrganizerContextNode, c: &OrganizerContextNode| {
                let anchor = [&e.id, &c.id]
                    .into_iter()
                    .find_map(|id| verified.citations.get(id).and_then(|s| start_of(s)))
                    .or_else(|| {
                        [e, c]
                            .into_iter()
                            .filter(|n| n.owned)
                            .find_map(|n| start_of(n.sources.first()?))
                    })
                    .unwrap_or(0);
                let Some((line, sentence)) = assertions.conflict(&c.content, &e.content, anchor)
                else {
                    return;
                };
                let pair = (e.id.clone(), c.id.clone());
                if changes.current.get(&pair).is_some_and(|p| p.protected) {
                    return;
                }
                // Only a denial still unresolved in this very note may
                // accompany a later omission. Another report cannot revive it.
                let unresolved = c.owned
                    && e.owned
                    && changes
                        .current
                        .get(&pair)
                        .is_some_and(|p| p.blocked && !p.reported);
                if recorded(c, e, line, line, Some((line, sentence))) && !unresolved {
                    return;
                }
                changes
                    .items
                    .entry(pair)
                    .or_insert_with(|| OrganizerCauseReview {
                        // A second decision is still required. For local
                        // claims that can be the revised authored edge list.
                        decision: CorrectionDecision::Withdraw,
                        ..OrganizerCauseReview::pending(&e.id, &c.id, line)
                    });
            };
            for effect in context.values().filter(|p| p.owned) {
                for edge in effect.edges.iter().filter(|e| e.relation == "causes") {
                    if let Some(cause) = context.get(edge.target.as_str()) {
                        check(effect, cause);
                    }
                }
            }
            for (effect, cause) in incoming {
                if !state.fingerprints.contains_key(&effect) {
                    if let (Some(e), Some(c)) = (
                        vault.organizer_candidate(&effect)?,
                        context.get(cause.as_str()),
                    ) {
                        check(&e, c);
                    }
                }
            }
        }
        changes.assertions = assertions;
        Ok(changes)
    }
    fn nominate(
        &mut self,
        sources: &BTreeMap<String, String>,
        context: &BTreeMap<&str, &OrganizerContextNode>,
        verified: &Verified,
        cases: &Cases,
    ) {
        // A new assertion can be appended without invalidating the original
        // observation. A positive correction and a directed candidate use the
        // same gate. Neither a repeated vote nor an occupied pair can reopen it.
        let mut candidates = std::mem::take(&mut self.nominated);
        candidates.extend(
            self.items
                .iter()
                .filter(|(_, r)| r.decision == CorrectionDecision::Confirm)
                .map(|(pair, _)| pair.clone()),
        );
        if verified.same_note || cases.nodes.is_empty() || candidates.is_empty() {
            return;
        }
        let occupied: BTreeSet<_> = context
            .values()
            .flat_map(|n| {
                n.edges
                    .iter()
                    .filter(|edge| edge.relation != "links")
                    .map(move |edge| (&n.id, &edge.target))
            })
            .collect();
        for (effect, cause) in candidates {
            let Some((e, c)) = context
                .get(effect.as_str())
                .zip(context.get(cause.as_str()))
            else {
                continue;
            };
            if c.owned
                || !cases.nodes.contains_key(&effect)
                || verified.uncertain.contains(&effect)
                || occupied.contains(&(&effect, &cause))
                || occupied.contains(&(&cause, &effect))
            {
                continue;
            }
            let pair = (effect, cause);
            let old = verified.citations.get(&pair.0).and_then(|s| bounds(s));
            if old.is_some_and(|(a, b)| self.assertions.supports(&c.content, &e.content, a, b)) {
                continue;
            }
            let range = match self.items.get(&pair) {
                Some(r) if r.decision == CorrectionDecision::Confirm => (r.line_start, r.line_end),
                Some(_) => continue,
                None => {
                    let Some(span) = sources.get(&pair.0).and_then(|s| bounds(s)) else {
                        continue;
                    };
                    span
                }
            };
            let Some((start, end)) =
                self.assertions
                    .statement(&c.content, &e.content, old.unwrap_or(range).0, range)
            else {
                continue;
            };
            let r = self
                .items
                .entry(pair.clone())
                .or_insert_with(|| OrganizerCauseReview::pending(&pair.0, &pair.1, start));
            r.decision = CorrectionDecision::Confirm;
            r.line_start = start;
            r.line_end = end;
            self.nominated.insert(pair);
        }
    }

    pub fn include_changed(
        &mut self,
        cross: &BTreeSet<Pair>,
        changed: &BTreeSet<String>,
        (sources, context): (
            &BTreeMap<String, String>,
            &BTreeMap<&str, &OrganizerContextNode>,
        ),
        verified: &Verified,
        cases: &Cases,
        deferred: &[OrganizerCauseReview],
    ) {
        for claim in deferred
            .iter()
            .filter(|r| r.deferred && cases.nodes.contains_key(&r.effect))
        {
            let pair = (claim.effect.clone(), claim.cause.clone());
            let mut prior = claim.clone();
            let conflict = changed.contains(&prior.effect)
                || self
                    .items
                    .get(&pair)
                    .is_some_and(|r| r.decision != prior.decision);
            if conflict {
                prior = OrganizerCauseReview::pending(&claim.effect, &claim.cause, 0);
                prior.deferred = true;
            }
            self.items.insert(pair, prior);
        }
        self.nominate(sources, context, verified, cases);
        // Recognition is scoped to the cited range. A repeated nomination
        // without a positive source statement cannot reverse a withdrawal.
        let supported = |effect: &str, cause: &str, point: &str| {
            let Some((e, c)) = context.get(effect).zip(context.get(cause)) else {
                return false;
            };
            let Some((start, end)) = sources.get(point).and_then(|src| bounds(src)) else {
                return false;
            };
            !verified.uncertain.contains(point)
                && self.assertions.supports(&c.content, &e.content, start, end)
        };
        // Reuse the result of source synchronization. A label edit on the
        // upstream side need not restate the downstream conclusion.
        for pair in cross {
            if self.current.get(pair).is_some_and(|p| !p.blocked) {
                continue;
            }
            let point = if changed.contains(&pair.0) {
                &pair.0
            } else {
                &pair.1
            };
            self.items.entry(pair.clone()).or_insert_with(|| {
                let line = sources.get(point).and_then(|s| start_of(s)).unwrap_or(0);
                let mut r = OrganizerCauseReview::pending(&pair.0, &pair.1, line);
                if supported(&pair.0, &pair.1, point) {
                    r.decision = CorrectionDecision::Confirm;
                }
                r
            });
        }
        if !changed.is_empty() || !verified.uncertain.is_empty() {
            for (id, (_, node)) in &cases.nodes {
                // Only a changed, directed observation may reopen an automatic
                // retirement. Neither a model vote nor an unrelated edit may.
                for record in &node.inactive_causes {
                    let cause = &record.cause;
                    if record.status != CauseStatus::Retired || !cases.nodes.contains_key(cause) {
                        continue;
                    }
                    if let Some(line) = [id, cause]
                        .into_iter()
                        .find(|p| changed.contains(*p) && supported(id, cause, p))
                        .and_then(|p| start_of(&sources[p]))
                    {
                        let pair = (id.clone(), cause.clone());
                        self.nominated.insert(pair.clone());
                        self.items
                            .insert(pair, OrganizerCauseReview::pending(id, cause, line));
                    }
                }
                for g in node
                    .edge_groups
                    .iter()
                    .filter(|g| g.relation == EdgeRelation::Causes)
                {
                    for parent in g
                        .target_ids
                        .iter()
                        .filter(|id| cases.nodes.contains_key(*id))
                    {
                        let affected = [id, parent];
                        let missing = affected.iter().any(|i| {
                            verified.uncertain.contains(*i)
                                || changed.contains(*i) && !sources.contains_key(*i)
                        });
                        let preserved = !missing
                            && affected.iter().any(|i| changed.contains(*i))
                            && affected.iter().any(|i| supported(id, parent, i));
                        if missing || preserved {
                            self.items
                                .entry((id.clone(), parent.clone()))
                                .or_insert_with(|| {
                                    let mut r = OrganizerCauseReview::pending(id, parent, 0);
                                    if preserved {
                                        r.decision = CorrectionDecision::Confirm;
                                    }
                                    r
                                });
                        }
                    }
                }
            }
        }
    }
}

fn bounds(s: &str) -> Option<(usize, usize)> {
    crate::vault::source_line_bounds(s.rsplit_once('#')?.1, usize::MAX).ok()
}

fn start_of(s: &str) -> Option<usize> {
    s.rsplit_once("#L")?.1.split('-').next()?.parse().ok()
}

// Include only the opposite authors of affected, already managed assertions.
// Case ownership and source bytes are checked independently of candidate recall.
fn load_peers(
    vault: &Vault,
    scope: &OrganizerEvidence<'_>,
    cases: &mut Cases,
    items: &mut BTreeMap<Pair, OrganizerCauseReview>,
) -> Result<States> {
    let mut states = States::new();
    let mut other = Cases::load(
        vault,
        items
            .values()
            .map(|r| {
                if r.deferred {
                    r.cause.as_str()
                } else {
                    r.effect.as_str()
                }
            })
            .filter(|id| !cases.nodes.contains_key(*id)),
    )?;
    let mut allowed = BTreeSet::new();
    for (id, (case, node)) in &other.nodes {
        let Some((path, _)) = node.sources.first().and_then(|s| s.rsplit_once("#L")) else {
            continue;
        };
        let Some(state) = (scope.peer)(path).filter(|s| s.path() == path) else {
            continue;
        };
        if !super::links::verified(node, state, case)? {
            continue;
        }
        allowed.insert(id.clone());
        states
            .entry(path.to_owned())
            .or_insert_with(|| state.clone());
    }
    // Only existing managed authors can be deferred. An out-of-date
    // owner is not a grant, so validate both current files on delivery.
    let waiting: BTreeSet<_> = other
        .nodes
        .iter()
        .filter(|(id, _)| !allowed.contains(*id))
        .flat_map(|(id, (_, n))| {
            n.edge_groups
                .iter()
                .filter(|g| g.relation == EdgeRelation::Causes)
                .flat_map(move |g| g.target_ids.iter().map(move |parent| (id, parent)))
        })
        .collect();
    items.retain(|(effect, cause), r| {
        if r.deferred {
            r.deferred = false;
            return allowed.contains(cause);
        }
        cases.nodes.contains_key(effect)
            || allowed.contains(effect)
            || waiting.contains(&(effect, cause))
    });
    other.nodes.retain(|id, _| allowed.contains(id));
    vault.check_link_sources(&states)?;
    cases.include(other)?;
    Ok(states)
}

pub(super) fn finish_peers(
    vault: &Vault,
    cases: &mut Cases,
    states: &mut States,
    local: &OrganizerState,
) -> Result<()> {
    if states.is_empty() {
        return Ok(());
    }
    vault.check_link_sources(states)?;
    for (path, state) in states {
        for (id, hash) in &mut state.fingerprints {
            if local.fingerprints.contains_key(id) {
                return Err(invalid("ambiguous managed node"));
            }
            if let Some((case, node)) = cases.nodes.remove(id) {
                *hash = fingerprint(&node, path, &case)?
                    .ok_or_else(|| invalid("missing peer fingerprint"))?;
            }
        }
    }
    Ok(())
}

impl Changes {
    pub fn stage(
        &mut self,
        vault: &Vault,
        scope: &OrganizerEvidence<'_>,
        cases: &mut Cases,
        updates: &mut Inputs,
        review: &mut BTreeSet<String>,
        source_digest: &str,
    ) -> Result<States> {
        // Manual claims stay authored. Source projection independently
        // suspends a broken proof even if no extraction ever runs.
        self.items
            .retain(|pair, _| !self.current.get(pair).is_some_and(|p| p.protected));
        // An omission in this account does not retire a separately
        // attested hop. A real correction still opens a dispute.
        for ((id, parent), proof) in &self.current {
            if !(proof.reported || proof.protected) || !cases.nodes.contains_key(id) {
                continue;
            }
            let r = self
                .items
                .entry((id.clone(), parent.clone()))
                .or_insert_with(|| OrganizerCauseReview::pending(id, parent, 0));
            if proof.protected
                || !proof.blocked
                    && r.line_start == 0
                    && r.decision == CorrectionDecision::Uncertain
            {
                r.decision = CorrectionDecision::Confirm;
            } else if proof.blocked
                && r.decision == CorrectionDecision::Withdraw
                && r.summary.is_empty()
            {
                r.decision = CorrectionDecision::Uncertain;
            }
        }
        if self.items.is_empty() {
            return Ok(States::new());
        }
        let positions: BTreeMap<_, _> = updates
            .values()
            .flat_map(|nodes| nodes.iter().enumerate().map(|(i, n)| (n.id.clone(), i)))
            .collect();
        // A source-only hold is already enforced by the effective graph.
        // Turning it into a pending marker would discard the original proof
        // and make recovery depend on whether extraction happened to run.
        // Explicit corrections have an independently validated citation and summary.
        let states = load_peers(vault, scope, cases, &mut self.items)?;
        // Handle every author once. A conclusion can have thousands of
        // parents. Repeatedly scanning and shrinking its edge list is quadratic.
        let mut by_effect = BTreeMap::<String, Vec<_>>::new();
        for (pair, claim) in std::mem::take(&mut self.items) {
            let held =
                claim.summary.is_empty() && self.current.get(&pair).is_some_and(|p| p.blocked);
            by_effect.entry(pair.0).or_default().push((claim, held));
        }
        for (effect, claims) in by_effect {
            let Some((case, old)) = cases.nodes.get(&effect) else {
                for (mut claim, held) in claims {
                    if !held && claim.decision != CorrectionDecision::Confirm {
                        claim.deferred = true;
                        claim.revision = digest(&serde_json::to_vec(&(source_digest, &claim))?);
                        self.reviews.push(claim);
                    }
                }
                continue;
            };
            let active: BTreeSet<_> = old
                .edge_groups
                .iter()
                .filter(|g| g.relation == EdgeRelation::Causes)
                .flat_map(|g| &g.target_ids)
                .collect();
            let mut records: BTreeMap<_, _> = old
                .inactive_causes
                .iter()
                .map(|r| (r.cause.clone(), r.clone()))
                .collect();
            let index = positions.get(&effect).copied();
            let proposed: BTreeSet<&str> = index
                .map(|i| {
                    updates[case][i]
                        .causes
                        .iter()
                        .map(|s| s.trim_start_matches('#'))
                        .collect()
                })
                .unwrap_or_else(|| active.iter().map(|s| s.as_str()).collect());
            let mut remove = BTreeSet::new();
            let mut restore = Vec::new();
            for (mut claim, held) in claims {
                let cause = &claim.cause;
                let local = cases.nodes.get(cause).is_some_and(|(_, parent)| {
                    old.sources[0].rsplit_once("#L").map(|s| s.0)
                        == parent.sources[0].rsplit_once("#L").map(|s| s.0)
                });
                let asserted = active.contains(cause);
                if let Some(record) = records.get(cause) {
                    if record.status != CauseStatus::Retired
                        || !local
                        || !self.nominated.contains(&(effect.clone(), cause.clone()))
                    {
                        continue;
                    }
                } else if !asserted {
                    if self.nominated.contains(&(effect.clone(), cause.clone())) {
                        // No case record for a previous none/links decision.
                        claim.suspended = false;
                        self.reviews.push(claim);
                    }
                    continue;
                }
                let omitted = local && asserted && !proposed.contains(cause.as_str());
                let resolved = omitted && claim.decision == CorrectionDecision::Withdraw;
                if asserted && (claim.decision == CorrectionDecision::Confirm || held && !resolved)
                {
                    if omitted {
                        restore.push(cause.clone());
                        records.remove(cause);
                    }
                    continue;
                }
                claim.revision = digest(&serde_json::to_vec(&(source_digest, &claim))?);
                records.insert(
                    cause.clone(),
                    InactiveCause {
                        cause: cause.clone(),
                        revision: claim.revision.clone(),
                        status: if resolved {
                            CauseStatus::Retired
                        } else {
                            CauseStatus::Pending
                        },
                    },
                );
                remove.insert(cause.clone());
                if !resolved {
                    review.extend([effect.clone(), cause.clone()]);
                    self.reviews.push(claim);
                }
            }
            if remove.is_empty() && restore.is_empty() {
                continue;
            }
            let nodes = updates.entry(case.clone()).or_default();
            let input = if let Some(i) = index {
                &mut nodes[i]
            } else {
                // Omitted points keep their historical anchor even if a
                // deleted passage no longer exists in the current source.
                let mut unchanged = old.to_upsert_node_input();
                unchanged.sources.clear();
                nodes.push(unchanged);
                nodes.last_mut().unwrap()
            };
            input
                .causes
                .retain(|id| !remove.contains(id.trim_start_matches('#')));
            input.causes.extend(restore);
            cases
                .records
                .inactive
                .insert(effect, records.into_values().collect());
        }
        Ok(states)
    }
}
