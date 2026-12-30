//! A source edit changes the usable graph without rewriting any case. Keep
//! the authored pair available to the organizer for a later correction.
use super::evidence::ProofText;
use super::{
    digest, invalid, occurrences::Scope, Assertions, Cases, OrganizerState, Result, SourceLines,
    UpsertNodeInput, Vault,
};
use crate::{
    ast::{CauseProofs, EndpointProof},
    vault::source_line_bounds,
};
use std::collections::{BTreeMap, BTreeSet, HashMap};

/// Local evidence for one decision, in cause → effect order. A relationship
/// can rely on a different passage from the observation at either endpoint.
#[derive(Default)]
pub struct OrganizerReviewEvidence {
    pub changes: BTreeSet<String>,
    pub statements: BTreeSet<String>,
    pub complete: bool,
    pub(super) anchors: [String; 2],
}

// Signed observations in an older crossing can each still be intact
// but name different subjects. Retain this hold across single-note edits
// until both authenticated endpoints can be compared again.
const INCOMPATIBLE: i32 = 16;
// A missing passage can be covered by another copy. An explicit denial
// must remain visible even if a different author still supports the hop.
pub(super) const DISPUTES: i32 = (1 | 2) << 5;

#[derive(Default)]
struct Crossings {
    first: HashMap<(String, String), (Account, bool, bool)>,
    continuation: Vec<(String, String)>,
}

#[derive(Clone, Copy, Default)]
pub(super) struct Account {
    pub(super) scope: Scope,
    subject: Option<blake3::Hash>,
}

impl Account {
    pub(super) fn compatible(self, other: Self) -> bool {
        self.scope.compatible_report(other.scope)
            && self.subject.zip(other.subject).is_none_or(|(a, b)| a == b)
    }
}

pub(super) struct PassageIndex<'a> {
    pub(super) lines: SourceLines<'a>,
    pub(super) assertions: Assertions,
    unique: std::cell::OnceCell<HashMap<u64, Option<usize>>>,
}

pub(super) enum EvidenceState {
    Verified(usize, usize),
    Conflict(usize),
    Missing,
}

#[derive(Clone, Copy)]
enum Verification {
    Claim,
    Observation,
    /// Locate the original support for comparison with a new denial.
    DisputedClaim,
    Replay(Option<Scope>),
}

struct CheckedEndpoint<'a> {
    claim: &'a str,
    verdict: EvidenceState,
    observation: Option<(usize, usize)>,
}

// Provenance belongs to the immutable authored proof. Verification and
// historical replay must never turn an automatic claim into a human decision.
const V5: usize = 0xf000_0000;
const MANUAL: usize = 1 << 27;
const BORROWED: usize = 1 << 26;

// All previous V5 locators have a zero-based offset strictly inside their
// span. The next interval signals a textual qualifier that cannot be
// authenticated by the event index alone. No old offset changes meaning.
pub(super) fn proof_offset(at: usize, count: usize, qualified: bool) -> Option<usize> {
    let position = if qualified {
        at.checked_add(count)?
    } else {
        at
    };
    (position < BORROWED).then_some(V5 | position)
}

fn read_offset(raw: usize, count: usize) -> Option<(usize, bool)> {
    if raw < V5 {
        return Some((raw & 0x1fff_ffff, false));
    }
    let position = raw & (BORROWED - 1);
    let qualified = position >= count;
    let at = if qualified {
        position - count
    } else {
        position
    };
    (at < count).then_some((at, qualified))
}

pub(super) fn signed_qualifier(stamp: &str) -> bool {
    decode(stamp)
        .and_then(|(_, raw, count)| read_offset(raw, count))
        .is_some_and(|(_, qualified)| qualified)
}

// Older proofs do not distinguish a human decision from a model vote.
// They can be suspended by new evidence, never rewritten on that assumption.
pub(super) fn automatic(stamp: &str) -> bool {
    matches!(stamp.as_bytes().get(16..18), Some([b'f', b'0'..=b'7']))
}

// A proof borrowed from a peer or a separate statement identifies the
// relationship. It must never relocate the point that refers to it.
fn detached(stamp: &str) -> bool {
    stamp
        .get(..64)
        .and_then(decode)
        .is_some_and(|(_, offset, _)| offset >= V5 && offset & BORROWED != 0)
}

fn owns_passage(stamp: &str, original: (usize, usize), peer: Option<&str>) -> bool {
    if stamp.as_bytes().get(16) == Some(&b'f') {
        return !detached(stamp);
    }
    // Older signatures lacked ownership flags. The length must distinguish
    // the point from its peer when either could have supplied the proof.
    peer.is_none_or(|other| {
        stamp.get(..64).and_then(decode).is_some_and(|(_, _, n)| {
            original.1 - original.0 + 1 == n
                && source_line_bounds(other, usize::MAX).is_ok_and(|(a, b)| b - a + 1 != n)
        })
    })
}

pub(super) fn citation(first: usize, last: usize) -> String {
    if first == last {
        format!("L{first}")
    } else {
        format!("L{first}-L{last}")
    }
}

impl<'a> PassageIndex<'a> {
    pub(super) fn new(source: &'a str, path: &str) -> Self {
        let raw: Vec<_> = source.trim_start_matches('\u{feff}').lines().collect();
        let lines = SourceLines::for_path(&raw, path);
        let assertions = Assertions::new(&lines);
        Self {
            assertions,
            lines,
            unique: Default::default(),
        }
    }

    pub(super) fn sign(
        lines: &SourceLines,
        assertions: &Assertions,
        span: std::ops::Range<usize>,
        cause: &str,
        effect: &str,
        adjudicated: bool,
    ) -> Option<String> {
        lines.proof_digest(
            span,
            assertions,
            (cause, effect),
            adjudicated,
            ProofText::Visible(None),
            None,
        )
    }

    // Both endpoints in a note can rely on the same direct statement.
    // Without a direct statement each must verify its own anchor.
    pub(super) fn issue(
        &mut self,
        anchor: Option<&str>,
        other: Option<&str>,
        witness: Option<&str>,
        cause: &str,
        effect: &str,
        adjudicated: bool,
    ) -> Option<String> {
        let bounds = |a: &str| source_line_bounds(a, usize::MAX).ok();
        let direct = other.and_then(|peer| {
            anchor
                .into_iter()
                .chain([peer])
                .filter_map(bounds)
                .filter(|&(first, last)| self.assertions.supports(cause, effect, first, last))
                .min_by_key(|&(first, last)| (last - first, first))
        });
        // A reviewed range can be separate from both original citations.
        // Retain the point's anchor when determining ownership below.
        let (a, b) = match witness {
            Some(range) => bounds(range)?,
            None => direct.or_else(|| bounds(anchor?))?,
        };
        let mut span = self.lines.proof_span(a, b);
        if adjudicated && span.is_empty() {
            let (at, _) = self.assertions.conflict(cause, effect, 0)?;
            span = self.lines.proof_span(at, at);
        }
        let mut stamp = Self::sign(
            &self.lines,
            &self.assertions,
            span,
            cause,
            effect,
            adjudicated,
        )?;
        let mut offset = usize::from_str_radix(&stamp[16..24], 16).ok()?;
        if adjudicated {
            offset |= MANUAL;
        }
        if anchor.and_then(bounds) != Some((a, b)) {
            offset |= BORROWED;
        }
        if offset & (MANUAL | BORROWED) != 0 {
            stamp.replace_range(16..24, &format!("{offset:08x}"));
        }
        if other.is_none() && witness.is_some() && offset & BORROWED != 0 {
            return self.with_observation(&stamp, bounds(anchor?)?, (cause, effect));
        }
        Some(stamp)
    }

    fn with_observation(
        &self,
        claim: &str,
        (start, end): (usize, usize),
        pair: (&str, &str),
    ) -> Option<String> {
        let observation = self.lines.proof_digest(
            self.lines.proof_span(start, end),
            &self.assertions,
            pair,
            false,
            ProofText::Observation,
            None,
        )?;
        Some(EndpointProof::with_observation(claim, &observation))
    }

    // A separate statement can supply the relation only while it and the
    // observation still describe one event. Used for proposals, projection
    // and human decisions, including statements relocated by their proof.
    pub(super) fn statement_scope(
        &self,
        (start, end): (usize, usize),
        (first, last): (usize, usize),
        pair: (&str, &str),
    ) -> Option<Account> {
        if end.max(last) > self.lines.structure.prose.len() {
            return None;
        }
        let statement = self.lines.events.scope(first, last);
        let subject = self.assertions.qualifier(first, last, pair)?;
        let mut observation = self.lines.events.scope(start, end);
        // Even a single physical line can contain several distinct subjects.
        // A shared range relaxes location only, never subject agreement.
        if self.assertions.qualifier(start, end, pair)? != subject
            || (!(first <= start && end <= last) && !observation.same_handoff(statement))
        {
            return None;
        }
        observation.include(statement);
        (!observation.ambiguous()).then(|| Account {
            scope: observation,
            subject: (!subject.is_empty()).then(|| blake3::hash(subject.as_bytes())),
        })
    }

    // A reporting note may move from one incident to another. Never
    // infer its current identity from the original line number alone.
    pub(super) fn assess(
        &self,
        anchor: &str,
        cause: &str,
        effect: &str,
        stamp: &str,
    ) -> EvidenceState {
        let Some(expected) = bound_stamp(stamp, cause, effect) else {
            return EvidenceState::Missing;
        };
        self.assess_claim(anchor, cause, effect, expected)
    }

    fn assess_claim(
        &self,
        anchor: &str,
        cause: &str,
        effect: &str,
        expected: &str,
    ) -> EvidenceState {
        if let Some((first, last)) = self.verify(anchor, cause, effect, expected) {
            return EvidenceState::Verified(first, last);
        }
        self.conflict(anchor, cause, effect, expected)
    }

    // Reading a review and projecting the live graph use exactly the same
    // evidence. A claim on a separate line cannot certify the observation.
    fn check_endpoint<'s>(
        &self,
        anchor: &str,
        peer: Option<&str>,
        cause: &str,
        effect: &str,
        stamp: &'s str,
    ) -> CheckedEndpoint<'s> {
        let original = source_line_bounds(anchor, usize::MAX).ok();
        let Some(proof) = bound_stamp(stamp, cause, effect).and_then(EndpointProof::parse) else {
            return CheckedEndpoint {
                claim: "",
                verdict: EvidenceState::Missing,
                observation: original,
            };
        };
        let mut observation = match proof.observation {
            Some(stamp) => {
                self.verify_scope(anchor, cause, effect, stamp, Verification::Observation)
            }
            // An early V5 cross-note statement does not authenticate the
            // point itself. Only history replay can supply that observation.
            None if peer.is_none() && detached(proof.claim) => None,
            None => original,
        };
        let moved = observation
            .filter(|at| Some(*at) != original)
            .map(|(a, b)| citation(a, b));
        let check = |r| self.assess_claim(r, cause, effect, proof.claim);
        let mut verdict = check(moved.as_deref().unwrap_or(anchor));
        let other = peer.filter(|&r| r != anchor);
        if let Some(r) = other.filter(|_| !matches!(verdict, EvidenceState::Verified(..))) {
            let secondary = check(r);
            if !matches!(secondary, EvidenceState::Missing) {
                verdict = secondary;
            }
        }
        if let (None, Some(at), EvidenceState::Verified(a, b)) =
            (proof.observation, original, &verdict)
        {
            if owns_passage(proof.claim, at, other) {
                observation = Some((*a, *b));
            }
        }
        CheckedEndpoint {
            claim: proof.claim,
            verdict,
            observation,
        }
    }

    fn conflict(&self, anchor: &str, cause: &str, effect: &str, expected: &str) -> EvidenceState {
        self.conflict_at(anchor, cause, effect, expected)
            .map_or(EvidenceState::Missing, |(_, line)| {
                EvidenceState::Conflict(line)
            })
    }

    // Keep the scope of the signed observation, even when a different
    // section contains the most recent correction.
    fn conflict_at(
        &self,
        anchor: &str,
        cause: &str,
        effect: &str,
        expected: &str,
    ) -> Option<(usize, usize)> {
        let (_, offset, _) = decode(expected)?;
        let same = |i| {
            self.lines.identity(i, i, cause, effect).finalize().to_hex()[..8] == expected[32..40]
        };
        if let Ok((line, _)) = source_line_bounds(anchor, self.lines.structure.prose.len()) {
            if offset < 0x8000_0000 || same(line) {
                if let Some((at, _)) = self.assertions.conflict(cause, effect, line) {
                    return Some((line, at));
                }
            }
        }
        if offset < 0x8000_0000 {
            return None;
        }
        self.assertions
            .conflicting_lines(cause, effect)
            .find(|&i| same(i))
            .map(|i| (i, i))
    }

    // A reviewed dispute is not another positive account.
    pub(super) fn review(
        &self,
        anchor: &str,
        cause: &str,
        effect: &str,
        stamp: &str,
        migrated: Option<&str>,
    ) -> (i32, String) {
        // A changed account cannot certify its own migration. Its current
        // conflicts still count in the authenticated owner's incident.
        let verdict = match migrated.and_then(|s| bound_stamp(s, cause, effect)) {
            Some(owner) if stamp.get(32..40) != Some(&owner[32..40]) => {
                self.conflict(anchor, cause, effect, owner)
            }
            _ => self.assess(anchor, cause, effect, stamp),
        };
        let (status, first, last) = match verdict {
            EvidenceState::Verified(first, last) => (
                i32::from(self.assertions.supports(cause, effect, first, last)),
                first,
                last,
            ),
            EvidenceState::Conflict(at) => (-1, at, at),
            EvidenceState::Missing => return (0, anchor.to_owned()),
        };
        (status, citation(first, last))
    }

    // Reproduce an assertion in its signed scope before indexing the same
    // passage under the current parser. Includes any past manual verdict.
    fn replay<'s>(
        &self,
        mut anchors: impl Iterator<Item = &'s str>,
        cause: &str,
        effect: &str,
        old: &str,
        scope: Scope,
        crossing: bool,
    ) -> Option<(String, Scope)> {
        let proof = EndpointProof::parse(old)?;
        let current = proof.claim.as_bytes()[16] == b'f';
        let replay = Verification::Replay((!current).then_some(scope));
        let (anchor, (start, end)) = anchors.find_map(|anchor| {
            self.verify_scope(anchor, cause, effect, proof.claim, replay)
                .or_else(|| {
                    // A later denial changes the live claim digest. Recover
                    // only the exact original text and scope for review. We
                    // keep the old stamp, so the denial still blocks inference.
                    if !current || !crossing || !self.assertions.has_denials() {
                        return None;
                    }
                    self.verify_scope(
                        anchor,
                        cause,
                        effect,
                        proof.claim,
                        Verification::Observation,
                    )
                    .filter(|&(first, _)| self.assertions.conflict(cause, effect, first).is_some())
                })
                .map(|range| (anchor, range))
        })?;
        if current {
            // Preserve the original V5 claim, including its adjudication.
            // For a borrowed cross-note claim the caller supplies only a
            // checkpoint-authenticated point, never a guessed line number.
            if crossing && detached(proof.claim) {
                let observed = match proof.observation {
                    Some(s) => {
                        self.verify_scope(anchor, cause, effect, s, Verification::Observation)?
                    }
                    None => source_line_bounds(anchor, self.lines.structure.prose.len()).ok()?,
                };
                let scope = self
                    .statement_scope(observed, (start, end), (cause, effect))?
                    .scope;
                let stamp = match proof.observation {
                    Some(_) => old.to_owned(),
                    None => self.with_observation(proof.claim, observed, (cause, effect))?,
                };
                return Some((stamp, scope));
            }
            return Some((old.to_owned(), self.lines.events.scope(start, end)));
        }
        let span = self.lines.proof_span(start, end);
        let stamp = Self::sign(&self.lines, &self.assertions, span, cause, effect, true)?;
        Some((stamp, self.lines.events.scope(start, end)))
    }

    fn verify(
        &self,
        anchor: &str,
        cause: &str,
        effect: &str,
        expected: &str,
    ) -> Option<(usize, usize)> {
        self.verify_scope(anchor, cause, effect, expected, Verification::Claim)
    }

    fn verify_scope(
        &self,
        anchor: &str,
        cause: &str,
        effect: &str,
        expected: &str,
        verification: Verification,
    ) -> Option<(usize, usize)> {
        let (a, b) = source_line_bounds(anchor, usize::MAX).ok()?;
        let (key, offset, count) = decode(expected)?;
        let legacy = offset & 0x8000_0000 == 0;
        let (offset, qualified) = read_offset(offset, count)?;
        let span = self.lines.proof_span(a, b);
        let permit_statement = !qualified
            && matches!(
                verification,
                Verification::Claim | Verification::DisputedClaim
            );
        let format = match verification {
            Verification::Observation | Verification::DisputedClaim => ProofText::Observation,
            _ if legacy => ProofText::Literal(expected),
            _ => ProofText::Visible(Some(expected)),
        };
        let checkpoint = match verification {
            Verification::Replay(scope) => scope,
            _ => None,
        };
        // Most saves leave every cited passage in place. Only build the
        // relocation index after an anchor fails its full proof.
        let located = std::iter::once_with(|| {
            let i = self
                .unique
                .get_or_init(|| self.lines.locators(&self.assertions))
                .get(&key)
                .copied()
                .flatten()?
                .checked_sub(offset)?;
            Some(i..i + count)
        });
        let adjacent = (count > span.len() && !span.is_empty())
            .then(|| span.end.checked_sub(count).map(|n| n..span.end))
            .flatten();
        // A reworded statement loses its text locator. Only an unambiguous
        // assertion in the same event can be a candidate beyond the point.
        let statement = std::iter::once_with(|| {
            if !permit_statement || !detached(expected) {
                return None;
            }
            let (first, last) = self.assertions.locate_statement(cause, effect, a, (a, b))?;
            Some(self.lines.proof_span(first, last))
        });
        for range in std::iter::once(Some(span))
            .chain(located)
            .chain([adjacent])
            .chain(statement)
            .flatten()
        {
            let Some(first) = self
                .lines
                .physical_line(range.start)
                .filter(|_| !range.is_empty())
            else {
                continue;
            };
            let Some(last) = self.lines.physical_line(range.end - 1) else {
                continue;
            };
            let last = self.assertions.end(last);
            let Some(current) = self.lines.proof_digest(
                range.clone(),
                &self.assertions,
                (cause, effect),
                true,
                format,
                checkpoint,
            ) else {
                continue;
            };
            // Identical bytes prove continuity, not that a question or an
            // observation of the reverse direction asserted this cause.
            let unchanged = current[32..] == expected[32..]
                && (!matches!(verification, Verification::Claim)
                    || !automatic(expected)
                    || !self.assertions.vetoes(cause, effect, first, last));
            if unchanged {
                return Some((first, last));
            }
            // An automatic proposal may have been disputed from the outset.
            // Replay that decision state only when presenting the dispute.
            if matches!(verification, Verification::DisputedClaim)
                && automatic(expected)
                && Self::sign(
                    &self.lines,
                    &self.assertions,
                    range.clone(),
                    cause,
                    effect,
                    false,
                )
                .is_some_and(|proposal| proposal[32..] == expected[32..])
            {
                return Some((first, last));
            }
            if permit_statement
                && count <= range.len()
                && current[32..40] == expected[32..40]
                && !signed_qualifier(&current)
                && match verification {
                    Verification::DisputedClaim => self
                        .assertions
                        .positive_statement(cause, effect, first, last),
                    _ => self.assertions.supports(cause, effect, first, last),
                }
            {
                return Some((first, last));
            }
        }
        None
    }
}

fn decode(s: &str) -> Option<(u64, usize, usize)> {
    if s.len() != 64 || !s.is_ascii() {
        return None;
    }
    Some((
        u64::from_str_radix(&s[..16], 16).ok()?,
        usize::from_str_radix(&s[16..24], 16).ok()?,
        usize::from_str_radix(&s[24..32], 16).ok()?,
    ))
}

impl Cases {
    /// Bind new claims and decisions to both original passages. Editing another
    /// edge on the same node never renews the evidence of an older one.
    pub(super) fn proofs(
        &mut self,
        vault: &Vault,
        updates: &BTreeMap<String, Vec<UpsertNodeInput>>,
        paths: &mut BTreeSet<String>,
    ) -> Result<BTreeMap<String, CauseProofs>> {
        let mut proofs = BTreeMap::<String, CauseProofs>::new();
        let current: BTreeMap<_, _> = updates
            .values()
            .flatten()
            .map(|p| (p.id.as_str(), p))
            .collect();
        let mut sources = BTreeMap::<&str, Vec<_>>::new();
        for n in current.values() {
            // A first withdrawal is only a reservation. Its stamps identify
            // the incident after source edits without asserting the edge.
            let inactive = self
                .records
                .inactive
                .get(&n.id)
                .into_iter()
                .flatten()
                .filter(|r| self.adjudicated.contains(&(n.id.clone(), r.cause.clone())))
                .map(|r| &r.cause);
            let mut claims = n.causes.iter().chain(inactive).peekable();
            if claims.peek().is_none() {
                continue;
            }
            let prior: std::collections::HashSet<_> = self
                .nodes
                .get(&n.id)
                .into_iter()
                .flat_map(|(_, p)| &p.edge_groups)
                .filter(|g| g.relation == crate::ast::EdgeRelation::Causes)
                .flat_map(|g| &g.target_ids)
                .map(String::as_str)
                .collect();
            for id in claims {
                let id = id.trim_start_matches('#');
                let claim = (n.id.clone(), id.to_owned());
                let decided = self.adjudicated.contains(&claim);
                let existing = prior.contains(id) && !decided;
                let Some((content, citations)) = current
                    .get(id)
                    .map(|p| (&p.content, &p.sources))
                    .or_else(|| self.nodes.get(id).map(|(_, p)| (&p.content, &p.sources)))
                else {
                    continue;
                };
                let (Some(left), Some(right)) = (citations.first(), n.sources.first()) else {
                    continue;
                };
                // A newly authored local statement may update its labels.
                // Require direct evidence before replacing a previous stamp.
                if existing {
                    let old = &self.nodes[&n.id].1;
                    if old.cause_proofs.get(id).is_none_or(|s| !automatic(&s[1]))
                        || old.content == n.content
                            && self
                                .nodes
                                .get(id)
                                .is_none_or(|(_, p)| p.content == *content)
                    {
                        continue;
                    }
                }
                let anchors = self.witnesses.get(&claim);
                for (i, src) in [left, right].into_iter().enumerate() {
                    let (path, authored) = src
                        .rsplit_once('#')
                        .ok_or_else(|| invalid("missing causal citation"))?;
                    let range = match self.observations.get([id, &n.id][i]) {
                        Some(live) => {
                            live.rsplit_once('#')
                                .filter(|(p, _)| *p == path)
                                .ok_or_else(|| invalid("changed observation path"))?
                                .1
                        }
                        None => authored,
                    };
                    let witness = anchors.map(|pair| pair[i].as_str());
                    let other = [right, left][i]
                        .rsplit_once('#')
                        .filter(|(peer, _)| *peer == path)
                        .map(|(_, a)| a);
                    if existing && other.is_none() {
                        continue;
                    }
                    sources
                        .entry(path)
                        .or_default()
                        .push((id, n, content, range, other, witness, i, decided, existing));
                }
            }
        }
        for (path, refs) in sources {
            paths.insert(path.to_owned());
            let raw = std::fs::read_to_string(vault.mutation_path(path)?)?;
            let mut index = PassageIndex::new(&raw, path);
            for (id, n, content, anchor, other, witness, i, decided, existing) in refs {
                if existing
                    && ![Some(anchor), other]
                        .into_iter()
                        .flatten()
                        .filter_map(|r| source_line_bounds(r, usize::MAX).ok())
                        .any(|(a, b)| index.assertions.supports(content, &n.content, a, b))
                {
                    continue;
                }
                let Some(stamp) =
                    index.issue(Some(anchor), other, witness, content, &n.content, decided)
                else {
                    // One non-prose citation must not abort the other topics.
                    // Keep the authored pair unverified. An explicit decision
                    // still requires usable evidence on both sides.
                    if decided || witness.is_some() {
                        return Err(invalid("missing causal passage"));
                    }
                    continue;
                };
                // First decisions can precede any local edge checkpoint.
                // Preserve the dated scope actually covered by this stamp.
                if decided && other.is_none() {
                    let (first, last) = source_line_bounds(witness.unwrap_or(anchor), usize::MAX)?;
                    let event = index.lines.events.scope(first, last);
                    if event.numbered() && event != event.without_date() && !event.ambiguous() {
                        self.dated_events
                            .insert(if i == 0 { id.to_owned() } else { n.id.clone() }, event);
                    }
                }
                proofs
                    .entry(n.id.clone())
                    .or_default()
                    .entry(id.to_owned())
                    .or_default()[i] = stamp;
            }
        }
        for claims in proofs.values_mut() {
            claims.retain(|_, pair| pair.iter().all(|stamp| !stamp.is_empty()));
        }
        Ok(proofs)
    }
}

// V1 did not cover endpoints. V2 and V3 could cover a truncated incident number
// or site. Neither can authenticate a changed account by itself.
fn claim_key(cause: &str, effect: &str) -> blake3::Hash {
    blake3::Hasher::new()
        .update(&(cause.len() as u64).to_le_bytes())
        .update(cause.as_bytes())
        .update(effect.as_bytes())
        .finalize()
}

pub(super) fn bound_stamp<'a>(stamp: &'a str, cause: &str, effect: &str) -> Option<&'a str> {
    if let Some((original, key)) = stamp.split_once(':') {
        return (claim_key(cause, effect).to_hex().as_str() == key).then_some(original);
    }
    (*stamp.as_bytes().get(16)? >= b'8').then_some(stamp)
}

impl Vault {
    // An early V5 nomination kept the statement on the effect only.
    pub(super) fn legacy_observations(&self, path: &str) -> Result<Vec<(String, String, String)>> {
        let mut query = self.db.connection().prepare_cached(
            "SELECT p.effect,p.cause,p.rhs
             FROM cause_points i CROSS JOIN cause_proofs p ON p.effect=i.id
             CROSS JOIN cause_points peer ON peer.id=p.cause
             WHERE i.path=?1 AND peer.path!=i.path AND length(p.rhs)=64",
        )?;
        let mut rows = query.query([path])?;
        let mut ids = Vec::new();
        while let Some(row) = rows.next()? {
            if detached(row.get_ref(2)?.as_str().unwrap_or_default()) {
                ids.push((row.get(0)?, row.get(1)?, row.get(2)?));
            }
        }
        Ok(ids)
    }

    /// Locate the actual points of a continuation while a newer version
    /// of its note is still waiting for extraction. A shared proof can
    /// validate a hop without being the location of both endpoints.
    pub fn organizer_current_citations(
        &self,
        state: &OrganizerState,
        raw: &str,
    ) -> Result<BTreeMap<String, String>> {
        let path = state.path();
        let index = PassageIndex::new(raw, path);
        let mut found = index.lines.current_citations(state)?;
        if found.len() == state.fingerprints.len() {
            return Ok(found);
        }
        // Visible Markdown may still be identical after the literal
        // checkpoint changed. Only accept the point's own live local proof.
        let mut sql = self.db.connection().prepare_cached(
            "SELECT i.id,i.anchor,a.content,b.content,
                    CASE WHEN p.cause=i.id THEN coalesce(p.bound_lhs,p.lhs)
                         ELSE coalesce(p.bound_rhs,p.rhs) END
             FROM cause_points i CROSS JOIN cause_proofs p ON p.cause=i.id OR p.effect=i.id
             CROSS JOIN cause_points peer ON peer.path=i.path
                AND peer.id=CASE WHEN p.cause=i.id THEN p.effect ELSE p.cause END
             CROSS JOIN nodes a ON a.id=p.cause AND a.branch_id='main'
             CROSS JOIN nodes b ON b.id=p.effect AND b.branch_id='main'
             WHERE i.path=?1 AND p.blocked=0",
        )?;
        let mut rows = sql.query([path])?;
        let mut verified = BTreeMap::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            if found.contains_key(&id) || !state.tracks_point(&id) || state.omitted.contains(&id) {
                continue;
            }
            let stamp: String = row.get(4)?;
            if detached(&stamp) {
                continue;
            }
            let anchor: String = row.get(1)?;
            let (a, b): (String, String) = (row.get(2)?, row.get(3)?);
            if let EvidenceState::Verified(first, last) = index.assess(&anchor, &a, &b, &stamp) {
                let here = Some(format!("{path}#{}", citation(first, last)));
                let entry = verified.entry(id).or_insert_with(|| here.clone());
                if *entry != here {
                    *entry = None;
                }
            }
        }
        found.extend(
            verified
                .into_iter()
                .filter_map(|(id, loc)| Some((id, loc?))),
        );
        Ok(found)
    }

    /// Read each note once for the selected pair. The dialog and the writer
    /// must agree on both the observations and any separate signed passages.
    /// A continuation may supply verified live citations ahead of extraction.
    pub fn organizer_review_evidence<T: AsRef<str>>(
        &self,
        effect: &str,
        cause: &str,
        current: Option<[&str; 2]>,
        read: impl FnMut(&str) -> Option<T>,
    ) -> Result<OrganizerReviewEvidence> {
        self.organizer_review_evidence_at(effect, cause, current, None, read)
    }

    /// An unsigned first nomination can cite a specific statement outside
    /// the observation. Use the same range as the locked crossing check.
    pub fn organizer_review_evidence_at<T: AsRef<str>>(
        &self,
        effect: &str,
        cause: &str,
        current: Option<[&str; 2]>,
        statement: Option<&str>,
        mut read: impl FnMut(&str) -> Option<T>,
    ) -> Result<OrganizerReviewEvidence> {
        let mut evidence = OrganizerReviewEvidence::default();
        let mut sources = BTreeMap::<String, Vec<_>>::new();
        let mut stmt = self.db.connection().prepare_cached(
            "SELECT i.path,i.anchor,a.content,b.content,
             CASE WHEN i.id=?1 THEN coalesce(p.bound_lhs,p.lhs,r.lhs) ELSE coalesce(p.bound_rhs,p.rhs,r.rhs) END,
             i.id=?2, json_extract(CASE WHEN i.id=?1 THEN a.sources_json ELSE b.sources_json END,'$[0]'),
             coalesce(p.blocked,0) & 28 != 0
             FROM cause_points i CROSS JOIN nodes a ON a.id=?1 AND a.branch_id='main'
             CROSS JOIN nodes b ON b.id=?2 AND b.branch_id='main'
             LEFT JOIN cause_proofs p ON p.cause=?1 AND p.effect=?2
             LEFT JOIN cause_reservations r ON r.cause=?1 AND r.effect=?2 WHERE i.id IN (?1,?2)",
        )?;
        let mut rows = stmt.query([cause, effect])?;
        let mut names = None;
        let mut duplicate = false;
        while let Some(row) = rows.next()? {
            duplicate |= row.get::<_, bool>(7)?;
            names = Some((row.get::<_, String>(2)?, row.get::<_, String>(3)?));
            let path: String = row.get(0)?;
            let side = row.get::<_, usize>(5)?;
            let live: Option<String> = row.get(6)?;
            let anchor = match current.map(|refs| refs[side]).or(live.as_deref()) {
                Some(s) => s
                    .rsplit_once('#')
                    .filter(|(p, _)| *p == path)
                    .ok_or_else(|| invalid("changed review source"))?
                    .1
                    .to_owned(),
                None => row.get(1)?,
            };
            evidence.anchors[side] = anchor.clone();
            let stamp: Option<String> = row.get(4)?;
            sources
                .entry(path)
                .or_default()
                .push((anchor, stamp, Some(side)));
        }
        let crossing = sources.len() == 2;
        evidence.complete = !duplicate && evidence.anchors.iter().all(|s| !s.is_empty());
        for (path, anchor, conflict) in self.supporting_sources(effect, cause)? {
            if conflict {
                evidence.changes.insert(format!("{path}#{anchor}"));
                if evidence.changes.len() > 8 {
                    evidence.complete = false;
                    return Ok(evidence);
                }
                sources.entry(path).or_default().push((anchor, None, None));
            }
        }
        let (a, b) = names.ok_or_else(|| invalid("missing review endpoints"))?;
        let mut accounts = [Account::default(); 2];
        let mut directed = false;
        for (path, anchors) in sources {
            let raw = read(&path).ok_or_else(|| invalid("unavailable review source"))?;
            let index = PassageIndex::new(raw.as_ref(), &path);
            for (anchor, stamp, side) in anchors {
                let mut signed = stamp.as_deref().and_then(|s| bound_stamp(s, &a, &b));
                let (start, end) = source_line_bounds(&anchor, usize::MAX)?;
                if let Some(i) = side.filter(|_| crossing) {
                    evidence.complete &= end <= index.lines.structure.prose.len();
                    let observed = (start, end);
                    let span = if let Some(stamp) = stamp.as_deref() {
                        let checked = index.check_endpoint(&anchor, None, &a, &b, stamp);
                        signed = Some(checked.claim);
                        evidence.complete &= checked.observation == Some((start, end));
                        // A new denial is reviewable. Losing the signed
                        // passage is not, including when it shared a line
                        // with the point and only the point survived.
                        match checked.verdict {
                            EvidenceState::Verified(first, last) => Some((first, last)),
                            EvidenceState::Conflict(_) => index.verify_scope(
                                &anchor,
                                &a,
                                &b,
                                checked.claim,
                                Verification::DisputedClaim,
                            ),
                            EvidenceState::Missing => None,
                        }
                    } else if current.is_none() && i == 1 {
                        let cited =
                            match statement {
                                Some(s) => s.rsplit_once('#').filter(|(p, _)| *p == path).and_then(
                                    |(_, r)| {
                                        source_line_bounds(r, index.lines.structure.prose.len())
                                            .ok()
                                    },
                                ),
                                None => Some(observed),
                            };
                        cited.and_then(|r| index.assertions.locate_statement(&a, &b, start, r))
                    } else {
                        Some(observed)
                    };
                    match span.and_then(|r| index.statement_scope(observed, r, (&a, &b))) {
                        Some(account) => accounts[i] = account,
                        None => evidence.complete = false,
                    }
                    if let Some((first, last)) = span {
                        directed |= index.assertions.review_statement(&a, &b, first, last);
                        if (first, last) != observed {
                            evidence.anchors[i] = citation(first, last);
                            evidence
                                .statements
                                .insert(format!("{path}#{}", evidence.anchors[i]));
                        }
                    }
                }
                let pivot = if let Some(s) = signed {
                    let Some((pivot, _)) = index.conflict_at(&anchor, &a, &b, s) else {
                        continue;
                    };
                    pivot
                } else {
                    start
                };
                for (first, last) in index.assertions.dispute_lines(&a, &b, pivot) {
                    if last > first {
                        evidence.changes.remove(&format!("{path}#L{first}"));
                    }
                    evidence
                        .changes
                        .insert(format!("{path}#{}", citation(first, last)));
                    if evidence.changes.len() > 8 {
                        evidence.complete = false;
                        return Ok(evidence);
                    }
                }
            }
        }
        // Continuations have separate verified local witnesses. Neither a
        // denial nor a pair of observations supplies a direct crossing.
        evidence.complete &=
            accounts[0].compatible(accounts[1]) && (!crossing || current.is_some() || directed);
        Ok(evidence)
    }

    pub fn needs_organizer_history(&self) -> Result<bool> {
        Ok(self.db.connection().query_row(
            "SELECT EXISTS(SELECT 1 FROM unbound_causes)",
            [],
            |r| r.get(0),
        )?)
    }

    /// The caller must authenticate the original extraction checkpoints.
    /// Do not open an untrusted queue or infer old evidence from today's file.
    /// Derived stamps are disposable. A rebuild requires the same proof again.
    pub fn verify_organizer_history<'a>(
        &mut self,
        states: impl Iterator<Item = &'a OrganizerState>,
    ) -> Result<bool> {
        let states: HashMap<_, _> = states
            .filter(|s| !s.path.is_empty())
            .map(|s| (s.path(), s))
            .collect();
        if states.is_empty() {
            return Ok(false);
        }
        self.index_change(|v| v.restore_history(&states), |changed| *changed)
    }

    fn restore_history(&mut self, states: &HashMap<&str, &OrganizerState>) -> Result<bool> {
        use rusqlite::params;
        let db = self.db.connection();
        // A partial grant can cover only a handful of old claims. Avoid
        // parsing other case files or reading their notes.
        let mut query = db.prepare_cached(
            "SELECT u.cause,u.effect,a.path,b.path FROM unbound_causes u
             CROSS JOIN cause_points a ON a.id=u.cause CROSS JOIN cause_points b ON b.id=u.effect",
        )?;
        let mut pairs = BTreeSet::<(String, String)>::new();
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let (a, b): (String, String) = (row.get(2)?, row.get(3)?);
            if states.contains_key(a.as_str()) && states.contains_key(b.as_str()) {
                pairs.insert((row.get(0)?, row.get(1)?));
            }
        }
        drop(rows);
        drop(query);
        // A deferred account has only a checkpoint binding. A stamp in
        // the case may include a newer adjudication and always takes precedence.
        let mut deferred = Vec::new();
        for state in states.values().filter(|s| s.has_deferred_reports()) {
            let mut missing = db.prepare_cached(
                "SELECT EXISTS(SELECT 1 FROM cause_proofs WHERE cause=?1 AND effect=?2)
                 AND NOT EXISTS(SELECT 1 FROM cause_sources WHERE cause=?1 AND effect=?2 AND path=?3
                                AND (stamp!='' OR binding=?4))",
            )?;
            for r in &state.deferred_reports {
                if missing.query_row([&r.cause, &r.effect, &state.path, &r.stamp], |row| {
                    row.get::<_, bool>(0)
                })? {
                    deferred.push((state.path(), r));
                }
            }
        }
        let cases = Cases::load(
            self,
            pairs
                .iter()
                .flat_map(|(c, e)| [c.as_str(), e.as_str()])
                .chain(
                    deferred
                        .iter()
                        .flat_map(|(_, r)| [r.cause.as_str(), r.effect.as_str()]),
                ),
        )?;
        let mut verified = BTreeMap::new();
        for (id, (case, node)) in &cases.nodes {
            let Some((path, _)) = node.sources.first().and_then(|s| s.rsplit_once('#')) else {
                continue;
            };
            let Some(&state) = states.get(path) else {
                continue;
            };
            if !state.omitted.contains(id) && super::links::verified(node, state, case)? {
                db.prepare_cached(
                    "UPDATE cause_points SET identity=?2 WHERE id=?1 AND identity IS NULL",
                )?
                .execute(params![
                    id,
                    crate::graph::GraphDb::historical_identity(node)?
                ])?;
                verified.insert(id, (path, node));
            }
        }
        enum Origin<'a> {
            Point(usize),
            Account(&'a str, &'a str),
        }
        let mut groups = BTreeMap::<&str, Vec<_>>::new();
        let mut refresh = BTreeSet::new();
        for (cause, effect) in &pairs {
            let Some((&(left, a), &(right, b))) = verified.get(cause).zip(verified.get(effect))
            else {
                continue;
            };
            if !b.has_edge(crate::ast::EdgeRelation::Causes, cause) {
                continue;
            }
            refresh.extend([left.to_owned(), right.to_owned()]);
            let proofs = b.cause_proofs.get(cause);
            // Pre-stamp cases and old scopes both need the authenticated
            // checkpoint. Keep historical and current events separate.
            if proofs.is_none_or(|pair| pair.iter().all(|s| s.as_bytes()[16] >= b'8')) {
                for (side, path) in [left, right].into_iter().enumerate() {
                    groups
                        .entry(path)
                        .or_default()
                        .push((cause, effect, Origin::Point(side)));
                }
            }
            let Some([lhs, rhs]) = proofs else { continue };
            let key = claim_key(&a.content, &b.content).to_hex();
            let bind = |s: &String| {
                if s.as_bytes()[16] < b'8' {
                    format!("{s}:{key}")
                } else {
                    s.clone()
                }
            };
            if lhs.as_bytes()[16] < b'8' || rhs.as_bytes()[16] < b'8' {
                db.prepare_cached("UPDATE cause_proofs SET bound_lhs=?3,bound_rhs=?4 WHERE cause=?1 AND effect=?2 AND lhs=?5 AND rhs=?6 AND bound_lhs IS NULL")?
                    .execute(params![cause,effect,bind(lhs),bind(rhs),lhs,rhs])?;
            }
            if let Some(accounts) = b.cause_sources.get(cause) {
                for (citation, stamp) in accounts {
                    let Some((path, anchor)) = citation.rsplit_once('#') else {
                        continue;
                    };
                    if stamp.as_bytes()[16] >= b'8' {
                        refresh.insert(path.to_owned());
                        if states.contains_key(path) {
                            groups.entry(path).or_default().push((cause, effect, Origin::Account(anchor, stamp)));
                        }
                    } else if db.prepare_cached("UPDATE cause_sources SET binding=?5 WHERE cause=?1 AND effect=?2 AND path=?3 AND stamp=?4 AND binding IS NULL")?
                        .execute(params![cause,effect,path,stamp,bind(stamp)])? > 0 {
                        refresh.insert(path.to_owned());
                    }
                }
            }
        }
        let mut stamps = BTreeMap::<_, [(String, Scope); 2]>::new();
        let mut reports = Vec::new();
        for (path, refs) in &groups {
            let state = states[path];
            let Ok(raw) = std::fs::read_to_string(self.mutation_path(path)?) else {
                continue;
            };
            let hash = digest(raw.as_bytes());
            let lines: Vec<_> = raw.trim_start_matches('\u{feff}').lines().collect();
            let mut index = PassageIndex::new(&raw, path);
            let evidence = index.lines.verify(state, &cases, path, &hash, &lines)?;
            let original_end = if evidence.same_note {
                lines.len()
            } else {
                index.lines.original_prefix(state, &lines)
            };
            let covered = |anchor: &str| source_line_bounds(anchor, original_end).is_ok();
            for &(cause, effect, ref origin) in refs {
                let (a, b) = (verified[cause].1, verified[effect].1);
                let i = match *origin {
                    Origin::Point(i) => i,
                    Origin::Account(anchor, old) => {
                        // An account may own no nodes. Its old scope comes from the
                        // authenticated effect to which it was explicitly attached.
                        let before = states[verified[effect].0].events.get(effect);
                        if let Some(&scope) = before.filter(|_| covered(anchor)) {
                            if let Some((stamp, current)) = index.replay(
                                [anchor].into_iter(),
                                &a.content,
                                &b.content,
                                old,
                                scope,
                                false,
                            ) {
                                reports.push((cause, effect, *path, old, stamp, current));
                            }
                        }
                        continue;
                    }
                };
                let range = |id: &String| {
                    let authored = verified[id].1.sources.first()?.rsplit_once('#')?.1;
                    if !evidence.same_note && covered(authored) {
                        return Some(authored);
                    }
                    let anchor = evidence.citations.get(id)?.rsplit_once('#')?.1;
                    let (start, end) = source_line_bounds(anchor, lines.len()).ok()?;
                    let before = state.events.get(id).copied().unwrap_or_default();
                    (evidence.same_note || before == index.lines.events.scope(start, end))
                        .then_some(anchor)
                };
                // A changed multi-line citation may have included another
                // hop. Only a surviving direct account of this same event
                // can still establish both sides (see PassageIndex::issue).
                let (owner, peer) = if i == 0 {
                    (cause, effect)
                } else {
                    (effect, cause)
                };
                let anchor = range(owner);
                let other = range(peer).filter(|_| {
                    verified[peer].0 == *path
                        && state.events.get(owner) == state.events.get(peer)
                        && !state.conflicts(owner, state, peer)
                });

                if let Some(old) = b.cause_proofs.get(cause) {
                    let crossing = verified[peer].0 != *path;
                    let anchor = if crossing && old[i].len() == 64 && detached(&old[i]) {
                        evidence.original_anchor(state, owner, cause, &old[i])
                    } else {
                        anchor
                    };
                    let before = state.events.get(owner).copied().unwrap_or_default();
                    let anchors = [anchor, other.filter(|_| old[0] == old[1])];
                    if let Some(proof) = index.replay(
                        anchors.into_iter().flatten(),
                        &a.content,
                        &b.content,
                        &old[i],
                        before,
                        crossing,
                    ) {
                        stamps.entry((cause, effect)).or_default()[i] = proof;
                    }
                    continue;
                }
                if anchor.is_none()
                    && (state.passage_revision(owner).is_none()
                        || evidence.uncertain.contains(owner))
                {
                    continue;
                }
                // A pre-proof checkpoint can lose its literal match after a
                // paraphrase. Require the same directed fact at that anchor.
                let anchor = anchor.or_else(|| {
                    let original = verified[owner].1.sources.first()?.rsplit_once('#')?.1;
                    let (first, last) = source_line_bounds(original, lines.len()).ok()?;
                    (index.lines.original_position(state, owner, first, last)
                        && state.events.get(owner).copied().unwrap_or_default()
                            == index.lines.events.scope(first, last)
                        && index
                            .assertions
                            .supports(&a.content, &b.content, first, last))
                    .then_some(original)
                });
                if let Some(stamp) = index.issue(anchor, other, None, &a.content, &b.content, false)
                {
                    stamps.entry((cause, effect)).or_default()[i].0 = stamp;
                }
            }
        }
        for (&(cause, effect), [(lhs, left), (rhs, right)]) in &stamps {
            let previous = verified[effect].1.cause_proofs.get(cause);
            if previous.is_some()
                && verified[cause].0 != verified[effect].0
                && !left.same_handoff(*right)
            {
                continue;
            }
            if !lhs.is_empty() && !rhs.is_empty() {
                let key =
                    claim_key(&verified[cause].1.content, &verified[effect].1.content).to_hex();
                db.prepare_cached("UPDATE cause_proofs SET bound_lhs=?3||':'||?5,bound_rhs=?4||':'||?5 WHERE cause=?1 AND effect=?2 AND lhs=?6 AND rhs=?7 AND bound_lhs IS NULL")?
                        .execute(params![cause,effect,lhs,rhs,key.as_str(),previous.map_or("",|p|p[0].as_str()),previous.map_or("",|p|p[1].as_str())])?;
            }
        }
        // Only a replay of both originals can settle identity. A proven
        // foreign account is ineligible (empty binding), not a failed replay
        // (NULL) to keep retrying on every unrelated save.
        for (cause, effect, path, old, stamp, scope) in reports {
            let Some([_, (rhs, owner)]) = stamps.get(&(cause, effect)) else {
                continue;
            };
            let binding = if scope.same_incident(*owner) {
                &stamp
            } else {
                ""
            };
            db.prepare_cached(
                "UPDATE cause_sources SET binding=?5 WHERE cause=?1 AND effect=?2 AND path=?3
                 AND stamp=?4 AND binding IS NULL AND EXISTS (
                    SELECT 1 FROM cause_proofs WHERE cause=?1 AND effect=?2
                      AND substr(bound_rhs,1,64)=?6)",
            )?
            .execute(params![cause, effect, path, old, binding, rhs])?;
        }
        let mut supplemented = BTreeSet::new();
        for (path, r) in deferred {
            let Some((&(left, _), &(right, node))) =
                verified.get(&r.cause).zip(verified.get(&r.effect))
            else {
                continue;
            };
            if left != right || left == path || !node.can_attest(&r.cause) {
                continue;
            }
            if db.prepare_cached(
                "INSERT INTO cause_sources(cause,effect,path,anchor,stamp,binding)
                 SELECT cause,effect,?3,?4,'',?5 FROM cause_proofs
                 WHERE cause=?1 AND effect=?2
                   AND substr(coalesce(bound_rhs,CASE WHEN substr(rhs,17,1)>='f' THEN rhs END),33,8)=substr(?5,33,8)
                 ON CONFLICT(cause,effect,path) DO UPDATE SET anchor=excluded.anchor,binding=excluded.binding
                 WHERE cause_sources.stamp=''",
            )?.execute(params![r.cause,r.effect,path,r.anchor,r.stamp])? > 0 {
                refresh.insert(path.to_owned());
                supplemented.insert(&r.effect);
            }
        }
        for id in supplemented {
            crate::graph::GraphDb::publish_reports(db, id)?;
        }
        self.sync_causal_sources(&refresh.into_iter().collect::<Vec<_>>())
    }

    /// Watcher entry point. A note can be outside the current extraction
    /// grant. Reading its local citation never authorizes an organizer write.
    pub fn sync_causal_sources(&mut self, paths: &[String]) -> Result<bool> {
        if paths.is_empty() {
            return Ok(false);
        }
        self.index_change(
            |v| {
                let changed = v.refresh_paths(paths.iter().cloned().collect(), false, false)?;
                if changed {
                    v.sync_what_if_branches()?;
                }
                Ok(changed)
            },
            |changed| *changed,
        )
    }

    pub(in crate::vault) fn refresh_all_causes(&self, cases_changed: bool) -> Result<bool> {
        let mut stmt = self.db.connection().prepare_cached(
            "SELECT path FROM cause_points WHERE
             EXISTS (SELECT 1 FROM cause_proofs WHERE cause=id OR effect=id)
             UNION SELECT path FROM cause_sources",
        )?;
        let paths = stmt
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        self.refresh_paths(paths, cases_changed, true)
    }

    pub(in crate::vault) fn refresh_causes(&self, path: &str) -> Result<bool> {
        self.refresh_paths([path.to_owned()].into(), false, false)
    }

    fn refresh_paths(
        &self,
        mut paths: BTreeSet<String>,
        mut changed: bool,
        full: bool,
    ) -> Result<bool> {
        // Update independent observations before deciding a primary account.
        if !full {
            // Changing the primary subject can invalidate a previously
            // eligible supplement even when that report did not change.
            let mut q = self.db.connection().prepare_cached(
                "SELECT DISTINCT s.path FROM json_each(?1) j
                 CROSS JOIN cause_points p ON p.path=j.value
                 CROSS JOIN cause_sources s ON s.effect=p.id",
            )?;
            let reports = q.query_map([serde_json::to_string(&paths)?], |row| {
                row.get::<_, String>(0)
            })?;
            for report in reports {
                paths.insert(report?);
            }
        }
        let mut owners = BTreeSet::new();
        let mut moved = BTreeSet::new();
        for path in &paths {
            self.refresh_support(path, &mut owners, &mut moved)?;
        }
        for id in moved {
            crate::graph::GraphDb::publish_reports(self.db.connection(), &id)?;
        }
        paths.append(&mut owners);
        let mut crossings = Crossings::default();
        for path in &paths {
            changed |= self.project_causes(path, &mut crossings, false)?;
        }
        // A single-note restore must check the opposite signed observation
        // too. Stop at the other end of each affected pair.
        if !full && !crossings.first.is_empty() {
            let mut peers = BTreeSet::new();
            let mut stmt = self
                .db
                .connection()
                .prepare_cached("SELECT path FROM cause_points WHERE id IN (?1,?2)")?;
            for (cause, effect) in crossings.first.keys() {
                for path in stmt.query_map([cause, effect], |row| row.get::<_, String>(0))? {
                    let path = path?;
                    if !paths.contains(&path) {
                        peers.insert(path);
                    }
                }
            }
            for path in peers {
                changed |= self.project_causes(&path, &mut crossings, true)?;
            }
        }
        // Only a genuine join of two local chains can substitute for an
        // explicit direction in a reviewed crossing. Check after both sets
        // of local proofs have been refreshed, independent of path order.
        for (cause, effect) in crossings.continuation {
            let db = self.db.connection();
            let old: i32 = db
                .prepare_cached("SELECT blocked FROM cause_proofs WHERE cause=?1 AND effect=?2")?
                .query_row([&cause, &effect], |r| r.get(0))?;
            let joined = db
                .prepare_cached(
                    "WITH local AS (
                    SELECT p.cause,p.effect,a.path FROM cause_proofs p
                    JOIN cause_points a ON a.id=p.cause
                    JOIN cause_points b ON b.id=p.effect AND a.path=b.path
                    WHERE p.blocked=0 AND (p.cause IN (?1,?2) OR p.effect IN (?1,?2)))
                 SELECT 1 FROM local l JOIN local r ON l.path!=r.path
                 JOIN nodes a ON a.id=l.effect AND a.branch_id='main'
                 JOIN nodes b ON b.id=r.cause AND b.branch_id='main'
                 WHERE ((l.effect=?1 AND r.effect=?2) OR (l.cause=?1 AND r.cause=?2))
                   AND a.kind=b.kind AND a.content=b.content LIMIT 1",
                )?
                .exists([&cause, &effect])?;
            let next = if joined {
                old & !INCOMPATIBLE
            } else {
                old | INCOMPATIBLE
            };
            if next != old {
                changed |= self.set_cause_status(&cause, &effect, old, next)?;
            }
        }
        if full
            || self
                .db
                .connection()
                .prepare_cached(
                    "SELECT 1 FROM cause_proofs WHERE blocked!=0 AND blocked & 12 != 0 LIMIT 1",
                )?
                .exists([])?
        {
            changed |= self.project_duplicate_causes()?;
        }
        if changed {
            self.db.recompute_falsification_cascades("main")?;
        }
        Ok(changed)
    }

    /// Each bit corresponds to one endpoint. Updating one source can
    /// never silently clear a dispute on the other. Read one document and
    /// visit just its indexed neighbors, regardless of the library size.
    fn project_causes(
        &self,
        path: &str,
        crossings: &mut Crossings,
        peer_only: bool,
    ) -> Result<bool> {
        use rusqlite::params;
        let db = self.db.connection();
        let mut stmt = db.prepare_cached(
            "WITH endpoints AS (
                SELECT p.cause,p.effect,p.blocked,
                       coalesce(p.bound_lhs,CASE WHEN i.identity IS NULL OR substr(p.lhs,17,1)>='f' THEN p.lhs ELSE '' END) stamp,1 bit,i.anchor
                FROM cause_points i CROSS JOIN cause_proofs p ON p.cause=i.id WHERE i.path=?1
                UNION ALL
                SELECT p.cause,p.effect,p.blocked,
                       coalesce(p.bound_rhs,CASE WHEN i.identity IS NULL OR substr(p.rhs,17,1)>='f' THEN p.rhs ELSE '' END),2,i.anchor
                FROM cause_points i CROSS JOIN cause_proofs p ON p.effect=i.id WHERE i.path=?1
             )
             SELECT p.cause,p.effect,p.blocked,p.stamp,p.bit,a.content,b.content,
                    p.anchor,(SELECT anchor FROM cause_points WHERE path=?1
                              AND id=CASE p.bit WHEN 1 THEN p.effect ELSE p.cause END),
                    json_extract(CASE p.bit WHEN 1 THEN a.sources_json ELSE b.sources_json END,'$[0]'),
                    (SELECT CASE WHEN min(status)<0 THEN -1 ELSE max(status) END
                     FROM cause_sources s WHERE s.cause=p.cause AND s.effect=p.effect)
             FROM endpoints p CROSS JOIN nodes a ON a.id=p.cause AND a.branch_id='main'
                              CROSS JOIN nodes b ON b.id=p.effect AND b.branch_id='main'",
        )?;
        let mut rows = stmt.query([path])?;
        let Some(first) = rows.next()? else {
            return Ok(false);
        };
        // Missing or unreadable evidence cannot keep a hop live. The
        // authored Markdown and the independent endpoint remain intact.
        let source = self
            .mutation_path(path)
            .ok()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .unwrap_or_default();
        let index = PassageIndex::new(&source, path);
        let mut changed = HashMap::new();
        let mut moves = HashMap::new();
        let mut row = first;
        loop {
            let key = (row.get::<_, String>(0)?, row.get::<_, String>(1)?);
            if peer_only && !crossings.first.contains_key(&key) {
                let Some(next) = rows.next()? else { break };
                row = next;
                continue;
            }
            let old = row.get::<_, i32>(2)?;
            let bit = row.get::<_, i32>(4)?;
            let stamp: String = row.get(3)?;
            let cause: String = row.get(5)?;
            let effect: String = row.get(6)?;
            let own: String = row.get(7)?;
            let peer: Option<String> = row.get(8)?;
            let current: Option<String> = row.get(9)?;
            let support = row.get::<_, Option<i32>>(10)?.unwrap_or_default();
            let bounds = source_line_bounds(&own, usize::MAX).ok();
            let checked = index.check_endpoint(&own, peer.as_deref(), &cause, &effect, &stamp);
            // Recompute navigation from authored observations on every pass,
            // including a failed verification after an earlier successful move.
            // An edge's own statement cannot relocate either endpoint.
            if let Some(original) = bounds {
                let moved = checked.observation.filter(|&at| at != original);
                let was_moved = current
                    .as_deref()
                    .and_then(|c| c.rsplit_once('#'))
                    .is_some_and(|(_, r)| r != own);
                if moved.is_some() || was_moved {
                    let id: String = row.get(if bit == 1 { 0 } else { 1 })?;
                    let (_, target) = moves.entry(id).or_insert((original, None));
                    if let Some(found) = moved {
                        *target = Some(if target.is_none_or(|old| old == found) {
                            found
                        } else {
                            original
                        });
                    }
                }
            }
            let mut next = old;
            let disputed = matches!(checked.verdict, EvidenceState::Conflict(_)) || support < 0;
            if disputed != (old & (bit << 5) != 0) {
                next ^= bit << 5;
            }
            let valid = match (checked.observation, checked.verdict) {
                (Some(observed), EvidenceState::Verified(a, b)) if peer.is_none() => {
                    if let Some(account) =
                        index.statement_scope(observed, (a, b), (&cause, &effect))
                    {
                        let manual = matches!(
                            checked.claim.as_bytes().get(16..18),
                            Some([b'f', b'8'..=b'f'])
                        );
                        let directed =
                            manual && index.assertions.review_statement(&cause, &effect, a, b);
                        if let Some((other, reviewed, forward)) = crossings.first.remove(&key) {
                            if !account.compatible(other) {
                                next |= INCOMPATIBLE;
                            } else if (manual || reviewed) && !(directed || forward) {
                                crossings.continuation.push(key.clone());
                            } else {
                                next &= !INCOMPATIBLE;
                            }
                        } else {
                            crossings
                                .first
                                .insert(key.clone(), (account, manual, directed));
                        }
                        true
                    } else {
                        false
                    }
                }
                (Some(_), EvidenceState::Verified(..)) => true,
                (Some(_), EvidenceState::Missing) => support > 0,
                _ => false,
            };
            if (valid && support >= 0) != (old & bit == 0) {
                next ^= bit;
            }
            if next != old {
                let (_, bits) = changed.entry(key).or_insert((old, old));
                *bits ^= old ^ next;
            }
            let Some(next) = rows.next()? else { break };
            row = next;
        }
        drop(rows);
        for (id, (original, target)) in moves {
            let (first, last) = target.unwrap_or(original);
            let source = format!("{path}#{}", citation(first, last));
            if db
                .prepare_cached(
                    "UPDATE nodes SET sources_json=json_set(sources_json,'$[0]',?2)
                WHERE branch_id='main' AND id=?1 AND json_extract(sources_json,'$[0]')!=?2",
                )?
                .execute(params![id, source])?
                > 0
            {
                crate::graph::GraphDb::mark_citation_move(db, &id)?;
            }
        }
        let mut graph_changed = false;
        for ((cause, effect), (old, blocked)) in changed {
            graph_changed |= self.set_cause_status(&cause, &effect, old, blocked)?;
        }
        Ok(graph_changed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_borrowed_claim_authenticates_an_observation_only_after_history_replay() {
        let path = "sources/stop.md";
        let (cause, effect) = ("水压下降", "保护停机");
        let source = "甲厂事故 125：北区供水站：保护停机。\n甲厂事故 125：北区供水站：水压下降导致保护停机。";
        let mut index = PassageIndex::new(source, path);
        let full = index
            .issue(Some("L1"), None, Some("L2"), cause, effect, true)
            .unwrap();
        let proof = EndpointProof::parse(&full).unwrap();
        assert!(proof.observation.is_some());
        let checked = index.check_endpoint("L1", None, cause, effect, proof.claim);
        assert!(matches!(checked.verdict, EvidenceState::Verified(2, 2)));
        assert!(checked.observation.is_none());
        for stamp in [full.as_str(), proof.claim] {
            let replayed = index
                .replay(
                    ["L1"].into_iter(),
                    cause,
                    effect,
                    stamp,
                    Scope::default(),
                    true,
                )
                .unwrap()
                .0;
            assert_eq!(replayed, full);
        }
        let local = index.check_endpoint("L1", Some("L2"), cause, effect, proof.claim);
        assert_eq!(local.observation, Some((1, 1)));
    }

    #[test]
    fn scoped_facts_relocate_but_do_not_downgrade_to_historical_captions() {
        let path = "sources/stop.md";
        let body = "北区供水站：水压下降导致保护停机。";
        let (cause, effect) = ("水压下降", "保护停机");
        let stamp = PassageIndex::new(body, path)
            .issue(Some("L1"), None, None, cause, effect, false)
            .unwrap();
        assert!(signed_qualifier(&stamp));
        for (prefix, valid) in [("补充说明：", true), ("南区供水站：", false)] {
            let raw = format!("## 归档\n{prefix}{body}");
            let index = PassageIndex::new(&raw, path);
            assert_eq!(
                index.verify("L1", cause, effect, &stamp),
                valid.then_some((2, 2))
            );
        }
        let numbered = format!("甲厂事故 125：{body}");
        let proof = PassageIndex::new(&numbered, path)
            .issue(Some("L1"), None, None, cause, effect, false)
            .unwrap();
        let changed = numbered.replace("北区", "南区");
        assert!(PassageIndex::new(&changed, path)
            .verify("L1", cause, effect, &proof)
            .is_none());
        // Real V5 receipts issued before and after recursive caption removal.
        let raw = format!("## 归档\n巡检记录：{body}");
        for old in [
            "a47b18ac90fdde09f0000000000000017f2292afd81de554fd3cf921e93f5e86",
            "06d97e29bc5d6089f0000000000000017f2292af7c2e06b381e49649f8e48c35",
        ] {
            let index = PassageIndex::new(&raw, path);
            assert_eq!(index.verify("L1", cause, effect, old), Some((2, 2)));
        }
        // Old locators can use the full 26-bit position without being
        // interpreted as scoped, even with both provenance flags set.
        assert_eq!(
            read_offset(u32::MAX as usize, BORROWED),
            Some((BORROWED - 1, false))
        );
    }

    #[test]
    fn captions_preserve_the_statement_but_cannot_remove_a_verdict_or_change_a_site() {
        let path = "sources/captions.md";
        let raw = "甲厂：批次追溯记录不完整。";
        let pair = ("批次追溯缺失", "无法准确召回");
        let stamp = PassageIndex::new(raw, path)
            .issue(Some("L1"), None, None, pair.0, pair.1, false)
            .unwrap();
        let nested = format!("补充说明：**{raw}**");
        let prior = PassageIndex::new(&nested, path);
        let old = prior
            .lines
            .proof_digest(
                0..1,
                &prior.assertions,
                pair,
                false,
                ProofText::Historical(crate::vault::organizer::assertions::Captions::Single),
                None,
            )
            .unwrap();
        assert_ne!(&stamp[32..], &old[32..]);
        // Replaying the same report must not rewrite a verified receipt.
        assert_eq!(
            prior
                .lines
                .proof_digest(
                    0..1,
                    &prior.assertions,
                    pair,
                    false,
                    ProofText::Visible(Some(&old)),
                    None
                )
                .as_ref(),
            Some(&old)
        );
        for (change, valid) in [
            (nested.as_str(), true),
            ("说明：记录：甲厂：批次追溯记录不完整。", true),
            ("说明：乙厂：批次追溯记录不完整。", false),
            ("说明：甲厂：批次追溯记录完整。", false),
            ("说明：甲厂：更正：批次追溯记录不完整。", false),
            ("说明：甲厂：仅为猜想：批次追溯记录不完整。", false),
            ("说明：甲厂：并非事实：批次追溯记录不完整。", false),
        ] {
            let text = format!("## 复核记录\n{change}");
            let index = PassageIndex::new(&text, path);
            assert_eq!(
                index.verify("L1", pair.0, pair.1, &stamp).is_some(),
                valid,
                "{text}"
            );
            if !valid || change == nested {
                assert_eq!(
                    index.verify("L1", pair.0, pair.1, &old).is_some(),
                    valid,
                    "previous {text}"
                );
            }
        }
    }

    #[test]
    fn a_soft_break_preserves_the_proof_and_physical_range() {
        let path = "sources/a.md";
        let original = "1 号水泵阀门堵塞导致水压下降。";
        let pair = ("1 号水泵水压下降", "1 号水泵停机保护");
        let stamp = PassageIndex::new(original, path)
            .issue(Some("L1"), None, None, pair.0, pair.1, false)
            .unwrap();
        for (at, _) in original.char_indices().skip(3) {
            let wrapped = format!("## 周报\n**{}**\n{}", &original[..at], &original[at..]);
            let index = PassageIndex::new(&wrapped, path);
            assert_eq!(
                index.verify("L1", pair.0, pair.1, &stamp),
                Some((2, 3)),
                "{wrapped}"
            );
        }
        let deleted = format!("~~{original}~~");
        assert!(PassageIndex::new(&deleted, path)
            .verify("L1", pair.0, pair.1, &stamp)
            .is_none());
    }

    #[test]
    fn legacy_locator_allows_a_neutral_heading_only() {
        // Original pre-v2 stamp for the first (unheaded) line of b.md.
        let original = "c80dfca2dfb2a6260000000000000001af1349b9c80dfca2dfb2a62629c65ec8";
        for (heading, valid) in [("周报", true), ("已作废", false), ("乙厂事故310", false)]
        {
            let edited = format!("## {heading}\n水压下降触发停机保护。");
            let index = PassageIndex::new(&edited, "sources/b.md");
            assert_eq!(
                index
                    .verify("L1", "水压下降", "停机保护", original)
                    .is_some(),
                valid,
                "{heading}"
            );
        }
    }

    #[test]
    fn historical_sections_do_not_sign_an_incident_inserted_below_the_title() {
        // Real V1 stamps for the two observations under the nested title.
        let stamps = [
            (
                "L3",
                "水压下降",
                "停机保护",
                "205f3303010f19ec000000000000000139e3eedc205f3303010f19ecc998df61",
            ),
            (
                "L4",
                "停机保护",
                "声光报警",
                "96524c0d2d217ab7000000000000000139e3eedc96524c0d2d217ab7f3bfe61c",
            ),
        ];
        for (outer, lead, valid) in [
            ("", "", true),
            ("# 周报\n", "", true),
            ("", "该结论已撤回：", false),
            ("", "更正：原结论已撤回。", false),
            ("", "乙厂事故319。\n", false),
            ("", "乙厂事故319：\n", false),
            ("", "另一起事故。\n", false),
            ("# 乙厂事故319\n", "", false),
            ("# 已撤回\n", "", false),
        ] {
            let source = format!("{outer}## 甲厂事故125\n### 经过\n{lead}水压下降触发停机保护。\n停机保护触发声光报警。");
            let index = PassageIndex::new(&source, "sources/b.md");
            for (anchor, cause, effect, stamp) in stamps {
                assert_eq!(
                    index.verify(anchor, cause, effect, stamp).is_some(),
                    valid,
                    "{source} / {anchor}"
                );
            }
        }
    }

    #[test]
    fn identical_continuations_follow_their_numbered_report() {
        let a = "甲厂事故125补录：保险丝熔断导致PLC断电。\nPLC断电导致声光报警。";
        let b = a.replace("甲厂事故125", "乙厂事故310");
        let path = "sources/note.md";
        let stamp = PassageIndex::new(a, path)
            .issue(Some("L2"), None, None, "PLC断电", "声光报警", false)
            .unwrap();
        for sep in ["\n", "\n\n"] {
            let joined = format!("{b}{sep}{a}");
            let index = PassageIndex::new(&joined, path);
            let line = joined.lines().count();
            assert_eq!(
                index.verify("L2", "PLC断电", "声光报警", &stamp),
                Some((line, line))
            );
        }
        assert!(PassageIndex::new(&b, path)
            .verify("L2", "PLC断电", "声光报警", &stamp)
            .is_none());
    }
}
