use super::OrganizerContextNode;
use std::collections::{BTreeMap, BTreeSet};

type Label<'a> = (&'a str, &'a str);

fn label(node: &OrganizerContextNode) -> Label<'_> {
    (&node.kind, &node.content)
}

// For X -> B₁ and B₂ -> C the candidate can be B₁ -> C or X -> B₂.
// Check both accounts when leasing it. A later note can make a formerly
// unique boundary ambiguous, or an edit can eliminate it altogether.
#[derive(Default)]
struct Neighbors<'a> {
    labels: BTreeMap<&'a str, BTreeSet<Label<'a>>>,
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
        peers.insert(label(peer));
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
pub enum OrganizerContinuation {
    Obsolete,
    Ambiguous,
    Unique,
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
    pub fn classify(
        &self,
        a: &OrganizerContextNode,
        b: &OrganizerContextNode,
        owners: &BTreeMap<String, String>,
    ) -> OrganizerContinuation {
        let mut found = false;
        for (point, end) in [(a, b), (b, a)] {
            let shared = label(point);
            for (same, opposite) in [(&self.causes, &self.effects), (&self.effects, &self.causes)] {
                if same.labels.contains_key(point.id.as_str())
                    && same
                        .labels
                        .get(end.id.as_str())
                        .is_some_and(|s| s.contains(&shared))
                {
                    let (Some(here), Some(there)) = (owners.get(&point.id), owners.get(&end.id))
                    else {
                        return OrganizerContinuation::Obsolete;
                    };
                    if found
                        || !same.unique(shared, here, there)
                        || !opposite.unique(shared, there, here)
                    {
                        return OrganizerContinuation::Ambiguous;
                    }
                    found = true;
                }
            }
        }
        if found {
            OrganizerContinuation::Unique
        } else {
            OrganizerContinuation::Obsolete
        }
    }
}
