//! A note edit may invalidate a single hop, including a cause owned by
//! another note. Remove it from the asserted graph in the same write as the
//! edit. A review lease can never keep an unsupported assertion alive.
use super::{
    digest, evidence::Verified, fingerprint, invalid, Cases, OrganizerContextNode,
    OrganizerMatches, OrganizerNode, OrganizerState, Result, UpsertNodeInput, Vault,
};
use crate::ast::{CauseStatus, InactiveCause};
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
    from: String,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrganizerCauseReview {
    pub effect: String,
    pub cause: String,
    pub suspended: bool,
    pub revision: String,
    pub line_start: usize,
    pub line_end: usize,
    pub decision: CorrectionDecision,
    pub summary: String,
}

type Pair = (String, String);
type Inputs = BTreeMap<String, Vec<UpsertNodeInput>>;
type States = BTreeMap<String, OrganizerState>;

#[derive(Default)]
pub(super) struct Changes {
    items: BTreeMap<Pair, OrganizerCauseReview>,
    nominated: BTreeSet<Pair>,
    pub reviews: Vec<OrganizerCauseReview>,
    pub denials: BTreeSet<String>,
}

impl OrganizerCauseReview {
    fn pending(effect: &str, cause: &str, line: usize) -> Self {
        Self {
            suspended: true,
            effect: effect.into(),
            cause: cause.into(),
            revision: String::new(),
            line_start: line,
            line_end: line,
            decision: CorrectionDecision::Uncertain,
            summary: String::new(),
        }
    }
}

impl Changes {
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
    pub fn collect(
        vault: &Vault,
        scope: &OrganizerEvidence<'_>,
        context: &BTreeMap<&str, &OrganizerContextNode>,
        aliases: &BTreeMap<&str, String>,
        verified: &Verified,
        state: &OrganizerState,
        source: (&[&str], &super::SourceLines),
    ) -> Result<Self> {
        let (lines, sections) = source;
        let mut changes = Self::default();
        if verified.same_note {
            changes.denials = state.denials.clone();
            return Ok(changes);
        }
        let denials = Denials::index(lines);
        changes.denials = denials
            .clauses
            .iter()
            .map(|c| digest(c.3.as_bytes()))
            .collect();
        if state.fingerprints.is_empty() {
            return Ok(changes);
        }
        let resolve = |k: &str| aliases.get(k).cloned().unwrap_or_else(|| k.into());
        for c in scope.corrections {
            let (effect, cause) = (resolve(&c.from), resolve(&c.target));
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
            // Model output never introduces an endpoint or a new grant.
            if !context.contains_key(effect.as_str())
                || !context.contains_key(cause.as_str())
                || !(state.fingerprints.contains_key(&effect)
                    || state.fingerprints.contains_key(&cause))
            {
                continue;
            }
            let claim = OrganizerCauseReview {
                suspended: true,
                effect: effect.clone(),
                cause: cause.clone(),
                revision: String::new(),
                decision: c.decision,
                line_start: c.line_start,
                line_end: c.line_end,
                summary: c.summary.trim().into(),
            };
            if changes.items.insert((effect, cause), claim).is_some() {
                return Err(invalid("duplicate correction"));
            }
        }
        // Legacy extractions can still cite the original line after appending
        // an explicit denial. Only quarantine a specifically named pair.
        if !denials.clauses.is_empty() {
            for effect in context.values().filter(|p| p.owned) {
                for edge in effect.edges.iter().filter(|e| e.relation == "causes") {
                    if let Some(cause) = context.get(edge.target.as_str()) {
                        changes.check_denial(&denials, effect, cause, sections, verified, state);
                    } else if let Some(cause) = vault.organizer_candidate(&edge.target)? {
                        changes.check_denial(&denials, effect, &cause, sections, verified, state);
                    }
                }
            }
            // Inbound authors are not necessarily in the recall window.
            let owned = state.fingerprints.keys().cloned().collect();
            for (effect, cause) in vault.changed_cross_causes(state, &owned)? {
                if !state.fingerprints.contains_key(&effect) {
                    if let (Some(e), Some(c)) = (
                        vault.organizer_candidate(&effect)?,
                        context.get(cause.as_str()),
                    ) {
                        changes.check_denial(&denials, &e, c, sections, verified, state);
                    }
                }
            }
        }
        Ok(changes)
    }
    fn check_denial(
        &mut self,
        denials: &Denials,
        e: &OrganizerContextNode,
        c: &OrganizerContextNode,
        sections: &super::SourceLines,
        verified: &Verified,
        state: &OrganizerState,
    ) {
        if let Some((i, sentence)) = denials.find(&c.content, &e.content) {
            if state.denials.contains(&digest(sentence.as_bytes()))
                && [&c.id, &e.id].iter().all(|id| {
                    !state.fingerprints.contains_key(*id) || verified.citations.contains_key(*id)
                })
            {
                return;
            }
            for id in [&e.id, &c.id] {
                if let Some(line) = verified
                    .citations
                    .get(id)
                    .and_then(|s| s.rsplit_once("#L"))
                    .and_then(|(_, n)| n.split('-').next()?.parse().ok())
                {
                    if !sections.same_section(line, i) {
                        return;
                    }
                }
            }
            let r = self
                .items
                .entry((e.id.clone(), c.id.clone()))
                .or_insert_with(|| OrganizerCauseReview::pending(&e.id, &c.id, i));
            r.decision = CorrectionDecision::Withdraw;
        }
    }
    // Filter before comparing the input with its baseline. A stale replay
    // that tries to recreate an inactive hop must not write an empty undo.
    pub fn filter_inactive(
        &mut self,
        old: &super::AstNode,
        input: &mut UpsertNodeInput,
        targets: &mut BTreeSet<Pair>,
        review: &mut BTreeSet<String>,
        verified: &Verified,
    ) {
        if old.inactive_causes.is_empty() || input.causes.is_empty() {
            return;
        }
        for record in &old.inactive_causes {
            if !targets.remove(&("causes".into(), record.cause.clone())) {
                continue;
            }
            if record.status == CauseStatus::Pending {
                review.extend([old.id.clone(), record.cause.clone()]);
            }
            if !verified.same_note
                && (!verified.citations.contains_key(&old.id)
                    || !verified.citations.contains_key(&record.cause))
            {
                self.items
                    .entry((old.id.clone(), record.cause.clone()))
                    .or_insert_with(|| OrganizerCauseReview::pending(&old.id, &record.cause, 0));
            }
        }
        input
            .causes
            .retain(|id| targets.contains(&("causes".into(), id.clone())));
    }
    pub fn observe(
        &mut self,
        node: &OrganizerNode,
        id: &str,
        aliases: &BTreeMap<&str, String>,
        by_id: &BTreeMap<&str, &OrganizerContextNode>,
        verified: &Verified,
        state: &OrganizerState,
    ) {
        for edge in node.edges.iter().filter(|e| e.relation == "causes") {
            let cause = aliases.get(edge.target.as_str()).unwrap_or(&edge.target);
            if by_id.get(cause.as_str()).is_some_and(|p| !p.owned)
                && state.fingerprints.contains_key(id)
                && !verified.same_note
                && (!verified.citations.contains_key(id) || state.omitted.contains(id))
            {
                self.nominated.insert((id.into(), cause.clone()));
            }
        }
    }
    pub fn include_changed(
        &mut self,
        cross: &BTreeSet<Pair>,
        changed: &BTreeSet<String>,
        sources: &BTreeMap<String, String>,
        verified: &Verified,
        cases: &Cases,
    ) {
        for pair in cross.iter().chain(&self.nominated) {
            let point = if changed.contains(&pair.0) {
                &pair.0
            } else {
                &pair.1
            };
            let line = sources
                .get(point)
                .and_then(|s| s.rsplit_once("#L"))
                .and_then(|(_, n)| n.split('-').next()?.parse().ok())
                .unwrap_or(0);
            self.items.entry(pair.clone()).or_insert_with(|| {
                let mut r = OrganizerCauseReview::pending(&pair.0, &pair.1, line);
                if self.nominated.contains(pair) && !verified.uncertain.contains(point) {
                    r.decision = CorrectionDecision::Confirm;
                }
                r
            });
        }
        if !verified.uncertain.is_empty() {
            for (id, (_, node)) in &cases.nodes {
                for g in node
                    .edge_groups
                    .iter()
                    .filter(|g| g.relation == crate::ast::EdgeRelation::Causes)
                {
                    for parent in &g.target_ids {
                        if verified.uncertain.contains(id) || verified.uncertain.contains(parent) {
                            self.items
                                .entry((id.clone(), parent.clone()))
                                .or_insert_with(|| OrganizerCauseReview::pending(id, parent, 0));
                        }
                    }
                }
            }
        }
    }
}

fn plain(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_whitespace())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

// Match a grammatical denial against its two arguments, not all words
// anywhere in a sentence. A correction of a date has no such arguments.
#[derive(Default)]
struct Denials {
    clauses: Vec<(usize, String, String, String)>,
    by_term: BTreeMap<String, Vec<usize>>,
}

impl Denials {
    fn index(lines: &[&str]) -> Self {
        let mut out = Self::default();
        for (i, line) in lines.iter().enumerate() {
            for s in line.split(['。', '；', '！', '？', ';', '.']) {
                let (a, b) = if let Some((left, right)) =
                    s.rsplit_once('与').or_else(|| s.rsplit_once('和'))
                {
                    if let Some((peer, _)) = right
                        .split_once("无关")
                        .or_else(|| right.split_once("没有因果关系"))
                    {
                        (left, peer)
                    } else {
                        continue;
                    }
                } else if let Some(parts) = [
                    "并未导致",
                    "没有导致",
                    "未导致",
                    "不会导致",
                    "并非由",
                    "不是由",
                    "not caused by",
                    "unrelated to",
                ]
                .iter()
                .find_map(|p| s.split_once(p))
                {
                    parts
                } else {
                    continue;
                };
                let (a, b) = (plain(a), plain(b));
                // Restrict the subject to the closest clause. In "A causes
                // B, unrelated to C" the denial is not about A and B.
                let a = a
                    .trim_end_matches(['，', ','])
                    .rsplit(['，', ',', '：', ':'])
                    .next()
                    .unwrap_or("")
                    .to_string();
                if a.is_empty() || b.is_empty() {
                    continue;
                }
                let mut last = None;
                for c in a.chars().chain(b.chars()) {
                    if let Some(prev) = last {
                        let bucket = out.by_term.entry(format!("{prev}{c}")).or_default();
                        if bucket.last() != Some(&out.clauses.len()) {
                            bucket.push(out.clauses.len());
                        }
                    }
                    last = Some(c);
                }
                out.clauses.push((i + 1, a, b, plain(s)));
            }
        }
        out
    }
    fn find(&self, c: &str, e: &str) -> Option<(usize, &str)> {
        let (c, e) = (plain(c), plain(e));
        let common = c
            .chars()
            .zip(e.chars())
            .take_while(|(a, b)| a == b)
            .map(|(ch, _)| ch.len_utf8())
            .sum::<usize>();
        let event = |s: &str| {
            if s[common..].chars().count() >= 2 {
                s[common..].to_owned()
            } else {
                s.to_owned()
            }
        };
        let (c, e) = (event(&c), event(&e));
        let terms = |s: &str| s.chars().take(2).collect::<String>();
        let ids = self.by_term.get(&terms(&c))?;

        ids.iter().rev().find_map(|&idx| {
            let (i, left, right, sentence) = &self.clauses[idx];
            let names = |s: &str, n: &str| {
                s.contains(n)
                    || (s.chars().count() >= 2 && n.starts_with(s) && sentence.contains(n))
                    || n.strip_prefix("触发")
                        .or_else(|| n.strip_suffix("触发"))
                        .is_some_and(|object| object.chars().count() >= 2 && s.contains(object))
            };
            ((names(left, &c) && names(right, &e)) || (names(left, &e) && names(right, &c)))
                .then_some((*i, sentence.as_str()))
        })
    }
}

// Include only the opposite authors of affected, already managed assertions.
// Case ownership and source bytes are checked independently of candidate recall.
fn load_peers(
    vault: &Vault,
    scope: &OrganizerEvidence<'_>,
    cases: &mut Cases,
    items: &BTreeMap<Pair, OrganizerCauseReview>,
) -> Result<States> {
    let mut states = States::new();
    let mut other = Cases::load(
        vault,
        items
            .keys()
            .map(|p| p.0.as_str())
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
        if self.items.is_empty() {
            return Ok(States::new());
        }
        let positions: BTreeMap<_, _> = updates
            .values()
            .flat_map(|nodes| nodes.iter().enumerate().map(|(i, n)| (n.id.clone(), i)))
            .collect();
        let states = load_peers(vault, scope, cases, &self.items)?;
        // Handle every author once. A conclusion can have thousands of
        // parents. Repeatedly scanning and shrinking its edge list is quadratic.
        let mut by_effect = BTreeMap::<String, Vec<OrganizerCauseReview>>::new();
        for ((id, _), claim) in std::mem::take(&mut self.items) {
            by_effect.entry(id).or_default().push(claim);
        }
        for (effect, claims) in by_effect {
            let Some((case, old)) = cases.nodes.get(&effect) else {
                review.insert(effect);
                continue;
            };
            let active: BTreeSet<_> = old
                .edge_groups
                .iter()
                .filter(|g| g.relation == crate::ast::EdgeRelation::Causes)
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
            for mut claim in claims {
                let cause = &claim.cause;
                let local = cases.nodes.get(cause).is_some_and(|(_, parent)| {
                    old.sources[0].rsplit_once("#L").map(|s| s.0)
                        == parent.sources[0].rsplit_once("#L").map(|s| s.0)
                });
                let asserted = active.contains(cause);
                if !asserted && !records.contains_key(cause) {
                    if self.nominated.contains(&(effect.clone(), cause.clone())) {
                        // No case record for a previous none/links decision.
                        claim.suspended = false;
                        self.reviews.push(claim);
                    }
                    continue;
                }
                if claim.decision == CorrectionDecision::Confirm
                    && !claim.summary.is_empty()
                    && asserted
                {
                    if local && !proposed.contains(cause.as_str()) {
                        restore.push(cause.clone());
                        records.remove(cause);
                    }
                    continue;
                }
                if asserted
                    && claim.summary.is_empty()
                    && claim.decision == CorrectionDecision::Confirm
                {
                    // Repeating the old nomination cannot confirm an edited passage.
                    claim.decision = CorrectionDecision::Uncertain;
                }
                claim.revision = digest(&serde_json::to_vec(&(source_digest, &claim))?);
                let resolved = local
                    && asserted
                    && !proposed.contains(cause.as_str())
                    && claim.decision == CorrectionDecision::Withdraw;
                records.insert(
                    cause.clone(),
                    InactiveCause {
                        cause: cause.clone(),
                        revision: claim.revision.clone(),
                        status: if resolved {
                            CauseStatus::Withdrawn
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
                nodes.push(old.to_upsert_node_input());
                nodes.last_mut().unwrap()
            };
            input
                .causes
                .retain(|id| !remove.contains(id.trim_start_matches('#')));
            input.causes.extend(restore);
            cases
                .records
                .insert(effect, records.into_values().collect());
        }
        Ok(states)
    }
}
