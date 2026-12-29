use super::super::invalid;
use super::{Cases, OrganizerContextNode, OrganizerState, Result};
use std::collections::BTreeMap;

type Label<'a> = (&'a str, &'a str);

fn label(node: &OrganizerContextNode) -> Label<'_> {
    (&node.kind, &node.content)
}

// For X -> B₁ and B₂ -> C the candidate can be B₁ -> C or X -> B₂.
// Check both accounts when leasing it. A later note can make a formerly
// unique boundary ambiguous, or an edit can eliminate it altogether.
#[derive(Default)]
struct Neighbors<'a> {
    labels: BTreeMap<&'a str, BTreeMap<Label<'a>, &'a OrganizerContextNode>>,
    // Count occurrences with this role, not edges. One event may branch.
    occurrences: BTreeMap<Label<'a>, BTreeMap<&'a str, usize>>,
}

impl<'a> Neighbors<'a> {
    fn add(
        &mut self,
        node: &'a OrganizerContextNode,
        peer: &'a OrganizerContextNode,
        path: &'a str,
    ) {
        let peers = self.labels.entry(&node.id).or_default();
        if peers.is_empty() {
            *self
                .occurrences
                .entry(label(node))
                .or_default()
                .entry(path)
                .or_default() += 1;
        }
        peers.insert(label(peer), peer);
    }

    // A longer overlap may use B on both sides in the same note. Only
    // alternatives outside the other account compete for this role.
    fn unique(&self, point: Label<'_>, path: &str, other: &str) -> bool {
        let Some(counts) = self.occurrences.get(&point) else {
            return false;
        };
        counts.get(path) == Some(&1) && counts.len() == 1 + usize::from(counts.contains_key(other))
    }
}

#[derive(Default)]
pub struct OrganizerJunctions<'a> {
    causes: Neighbors<'a>,
    effects: Neighbors<'a>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OrganizerContinuation<'a> {
    Obsolete,
    Ambiguous,
    Unique {
        effect: &'a str,
        cause: &'a str,
        // The second occurrence of the shared event, not a write target.
        via: &'a str,
    },
}

impl<'a> OrganizerJunctions<'a> {
    pub fn index(
        nodes: &'a [OrganizerContextNode],
        by_id: &BTreeMap<&String, &'a OrganizerContextNode>,
        owners: &'a BTreeMap<String, String>,
    ) -> Self {
        let mut index = Self::default();
        for effect in nodes.iter().filter(|n| n.owned) {
            let Some(path) = owners.get(&effect.id) else {
                continue;
            };
            for edge in effect.edges.iter().filter(|e| e.relation == "causes") {
                let Some(&cause) = by_id.get(&edge.target) else {
                    continue;
                };
                if cause.owned && owners.get(&cause.id) == Some(path) {
                    index.causes.add(effect, cause, path);
                    index.effects.add(cause, effect, path);
                }
            }
        }
        index
    }

    // Never materialize all combinations of a common event across notes.
    pub fn classify<'s>(
        &self,
        a: &'a OrganizerContextNode,
        b: &'a OrganizerContextNode,
        owners: &BTreeMap<String, String>,
        state: impl Fn(&str) -> Option<&'s OrganizerState>,
    ) -> OrganizerContinuation<'a> {
        let mut found = OrganizerContinuation::Obsolete;
        for (point, end) in [(a, b), (b, a)] {
            let shared = label(point);
            for (same, opposite, effect, cause) in [
                (&self.causes, &self.effects, end, point),
                (&self.effects, &self.causes, point, end),
            ] {
                if !same.labels.contains_key(point.id.as_str()) {
                    continue;
                }
                let Some(&via) = same
                    .labels
                    .get(end.id.as_str())
                    .and_then(|l| l.get(&shared))
                else {
                    continue;
                };
                let (Some(here), Some(there)) = (owners.get(&point.id), owners.get(&end.id)) else {
                    return OrganizerContinuation::Obsolete;
                };
                if found != OrganizerContinuation::Obsolete
                    || !same.unique(shared, here, there)
                    || !opposite.unique(shared, there, here)
                    || local_span(&end.sources, &via.sources).is_none()
                {
                    return OrganizerContinuation::Ambiguous;
                }
                // For X→B₁ and B₂→C, C may have no incident qualifiers.
                // Check B₁ against B₂ before offering B₁→C or X→B₂.
                if let Some((left, right)) = state(here).zip(state(there)) {
                    if left.conflicts(&point.id, right, &via.id)
                        || left.conflicts(&point.id, right, &end.id)
                    {
                        return OrganizerContinuation::Ambiguous;
                    }
                }
                found = OrganizerContinuation::Unique {
                    effect: &effect.id,
                    cause: &cause.id,
                    via: &via.id,
                };
            }
        }
        found
    }
}

// One proof can cover a contiguous local step. Do not attach unrelated
// intervening paragraphs to a bridge whose evidence is not contiguous.
fn local_span(a: &[String], b: &[String]) -> Option<(usize, usize)> {
    let (path, range) = a.first()?.rsplit_once('#')?;
    let (peer, other) = b.first()?.rsplit_once('#')?;
    let (x, y) = crate::vault::source_line_bounds(range, usize::MAX).ok()?;
    let (u, v) = crate::vault::source_line_bounds(other, usize::MAX).ok()?;
    (path == peer && x.max(u) <= y.min(v).saturating_add(1)).then_some((x.min(u), y.max(v)))
}

impl Cases {
    /// Cover the repeated local occurrence in the existing proof without
    /// changing either endpoint's citation or the stored evidence format.
    pub(in crate::vault::organizer) fn evidence_range(
        &self,
        effect: &str,
        cause: &str,
        src: &str,
    ) -> Result<String> {
        use crate::ast::EdgeRelation::Causes;
        let (_, range) = src
            .rsplit_once('#')
            .ok_or_else(|| invalid("missing causal citation"))?;
        if self.witnesses.is_empty() {
            return Ok(range.into());
        }
        let Some(via) = self.witnesses.get(&(effect.into(), cause.into())) else {
            return Ok(range.into());
        };
        let node = |id: &str| {
            self.nodes
                .get(id)
                .map(|(_, n)| n)
                .ok_or_else(|| invalid("missing continuation evidence"))
        };
        let (a, b, other) = (node(effect)?, node(cause)?, node(via)?);
        let (end, point) = if a.has_edge(Causes, via) {
            (a, b)
        } else if other.has_edge(Causes, cause) {
            (b, a)
        } else {
            return Err(invalid("missing local continuation"));
        };
        if point.kind != other.kind || point.content != other.content {
            return Err(invalid("unmatched continuation"));
        }
        if end.sources.first().is_none_or(|s| s != src) {
            return Ok(range.into());
        }
        let (first, last) = local_span(&end.sources, &other.sources)
            .ok_or_else(|| invalid("nonlocal continuation"))?;
        Ok(format!("L{first}-L{last}"))
    }
}
