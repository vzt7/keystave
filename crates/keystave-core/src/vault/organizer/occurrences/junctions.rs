use super::super::invalid;
use super::{Cases, OrganizerContextNode, OrganizerState, Result, Scope};
use std::collections::BTreeMap;

type Label<'a> = (&'a str, &'a str);

fn label(node: &OrganizerContextNode) -> Label<'_> {
    (&node.kind, &node.content)
}

// A role is unique when only this occurrence is compatible, ignoring the
// opposite note. Narrow repeated labels by the rarest supplied qualifier,
// including rows missing that qualifier, then check the remaining fields.
#[derive(Default)]
struct Roles<'a> {
    rows: Vec<(&'a str, Scope)>,
    by_key: BTreeMap<(usize, u64), Vec<usize>>,
}

impl<'a> Roles<'a> {
    fn add(&mut self, path: &'a str, scope: Scope) {
        let i = self.rows.len();
        self.rows.push((path, scope));
        if i != 0 {
            // Unique labels need no secondary index.
            for j in (if i == 1 { 0 } else { i })..=i {
                for key in self.rows[j].1.identifiers() {
                    self.by_key.entry(key).or_default().push(j);
                }
            }
        }
    }

    fn unique(&self, other: &str, scope: Scope, confirmed: bool) -> bool {
        // As in extraction, an incomplete account cannot displace a
        // confirmed incident. Without confirmation all candidates compete.
        let eligible = |(path, candidate): &(&str, Scope)| {
            *path != other
                && if confirmed {
                    scope == *candidate
                } else {
                    scope.compatible_report(*candidate)
                }
        };
        if self.rows.len() == 1 || !scope.is_qualified() {
            return self.rows.iter().filter(|r| eligible(r)).take(2).count() == 1;
        }
        let rows = |key| self.by_key.get(&key).map_or(&[][..], Vec::as_slice);
        let (same, unknown) = scope
            .identifiers()
            .filter(|(_, value)| *value != 0)
            .map(|key| {
                (
                    rows(key),
                    if confirmed { &[][..] } else { rows((key.0, 0)) },
                )
            })
            .min_by_key(|(a, b)| a.len() + b.len())
            .unwrap();
        same.iter()
            .chain(unknown)
            .filter(|&&i| eligible(&self.rows[i]))
            .take(2)
            .count()
            == 1
    }
}

// Match B₁ with the complete local evidence for B₂ → C. The C endpoint
// itself may have no identifier. Planning and committing use this same test.
fn continuation(point: Scope, mut end: Scope, via: Scope) -> Option<Scope> {
    end.include(via);
    if !end.compatible_report(point) {
        return None;
    }
    end.include(point);
    Some(end)
}

// For X -> B₁ and B₂ -> C the candidate can be B₁ -> C or X -> B₂.
// Check both accounts when leasing it. A later note can make a formerly
// unique boundary ambiguous, or an edit can eliminate it altogether.
struct Point<'a> {
    path: &'a str,
    scope: Scope,
    peers: BTreeMap<Label<'a>, Option<&'a OrganizerContextNode>>,
}

#[derive(Default)]
struct Neighbors<'a> {
    points: BTreeMap<&'a str, Point<'a>>,
    // Count occurrences with this role, not edges. One event may branch.
    occurrences: BTreeMap<Label<'a>, Roles<'a>>,
}

impl<'a> Neighbors<'a> {
    fn add(
        &mut self,
        node: &'a OrganizerContextNode,
        peer: &'a OrganizerContextNode,
        path: &'a str,
        state: Option<&OrganizerState>,
        adjacent: bool,
    ) {
        let point = self.points.entry(&node.id).or_insert_with(|| {
            let scope = state
                .and_then(|s| s.events.get(&node.id))
                .copied()
                .unwrap_or_default();
            self.occurrences
                .entry(label(node))
                .or_default()
                .add(path, scope);
            Point {
                path,
                scope,
                peers: BTreeMap::new(),
            }
        });
        // Two local witnesses with the same label cannot be disambiguated
        // by taking the last edge in storage order.
        point
            .peers
            .entry(label(peer))
            .and_modify(|p| *p = None)
            .or_insert(adjacent.then_some(peer));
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
    pub fn index<'s>(
        nodes: &'a [OrganizerContextNode],
        by_id: &BTreeMap<&String, &'a OrganizerContextNode>,
        owners: &'a BTreeMap<String, String>,
        state: impl Fn(&str) -> Option<&'s OrganizerState>,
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
                    let owner = state(path);
                    let adjacent = local_span(
                        (&effect.id, &effect.sources),
                        (&cause.id, &cause.sources),
                        owner,
                    )
                    .is_some();
                    index.causes.add(effect, cause, path, owner, adjacent);
                    index.effects.add(cause, effect, path, owner, adjacent);
                }
            }
        }
        index
    }

    // Never materialize all combinations of a common event across notes.
    pub fn classify(
        &self,
        a: &'a OrganizerContextNode,
        b: &'a OrganizerContextNode,
    ) -> OrganizerContinuation<'a> {
        let mut found = OrganizerContinuation::Obsolete;
        for (point, end) in [(a, b), (b, a)] {
            let shared = label(point);
            for (same, opposite, effect, cause) in [
                (&self.causes, &self.effects, end, point),
                (&self.effects, &self.causes, point, end),
            ] {
                let Some(here) = same.points.get(point.id.as_str()) else {
                    continue;
                };
                let Some(there) = same.points.get(end.id.as_str()) else {
                    continue;
                };
                let Some(witness) = there.peers.get(&shared) else {
                    continue;
                };
                let Some(via) = witness else {
                    return OrganizerContinuation::Ambiguous;
                };
                let witness = opposite.points[via.id.as_str()].scope;
                let Some(scope) = continuation(here.scope, there.scope, witness) else {
                    return OrganizerContinuation::Ambiguous;
                };
                let confirmed = scope.same_incident(here.scope) && scope == witness;
                if found != OrganizerContinuation::Obsolete
                    || !same.occurrences[&shared].unique(there.path, scope, confirmed)
                    || !opposite.occurrences[&shared].unique(here.path, scope, confirmed)
                {
                    return OrganizerContinuation::Ambiguous;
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

// A gap is safe only when both anchors explicitly identify the same
// incident and their checkpoint proves that it contains no other text.
fn local_span(
    (a, sources): (&str, &[String]),
    (b, others): (&str, &[String]),
    state: Option<&OrganizerState>,
) -> Option<(usize, usize)> {
    let (path, range) = sources.first()?.rsplit_once('#')?;
    let (peer, other) = others.first()?.rsplit_once('#')?;
    let (x, y) = crate::vault::source_line_bounds(range, usize::MAX).ok()?;
    let (u, v) = crate::vault::source_line_bounds(other, usize::MAX).ok()?;
    if path != peer {
        return None;
    }
    if x.max(u) > y.min(v).saturating_add(1) {
        let state = state?;
        if state.path() != path
            || !state.events.get(a)?.same_incident(*state.events.get(b)?)
            || !state.evidence.as_ref()?.adjacent((a, range), (b, other))
        {
            return None;
        }
    }
    Some((x.min(u), y.max(v)))
}

impl Cases {
    // Validate the host's witness against the leased source, then store
    // only its combined citation. Endpoint citations remain unchanged.
    pub(in crate::vault::organizer) fn bind_witnesses(
        &mut self,
        mut witnesses: BTreeMap<(String, String), String>,
        states: &BTreeMap<String, OrganizerState>,
    ) -> Result<()> {
        use crate::ast::EdgeRelation::Causes;
        let node = |id: &str| {
            self.nodes
                .get(id)
                .map(|(_, n)| n)
                .ok_or_else(|| invalid("missing continuation evidence"))
        };
        for ((effect, cause), via) in &mut witnesses {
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
            let (path, _) = end
                .sources
                .first()
                .and_then(|s| s.rsplit_once('#'))
                .ok_or_else(|| invalid("missing causal citation"))?;
            let scope = |n: &crate::ast::AstNode| {
                let (owner, _) = n.sources.first()?.rsplit_once('#')?;
                states.get(owner)?.events.get(&n.id).copied()
            };
            continuation(
                scope(point).unwrap_or_default(),
                scope(end).unwrap_or_default(),
                scope(other).unwrap_or_default(),
            )
            .ok_or_else(|| invalid("incompatible continuation evidence"))?;
            let (first, last) = local_span(
                (&end.id, &end.sources),
                (via, &other.sources),
                states.get(path),
            )
            .ok_or_else(|| invalid("nonlocal continuation"))?;
            *via = format!("{path}#L{first}-L{last}");
        }
        self.witnesses = witnesses;
        Ok(())
    }

    pub(in crate::vault::organizer) fn evidence_range(
        &self,
        effect: &str,
        cause: &str,
        src: &str,
    ) -> Result<String> {
        let (path, range) = src
            .rsplit_once('#')
            .ok_or_else(|| invalid("missing causal citation"))?;
        if !self.witnesses.is_empty() {
            if let Some((_, span)) = self
                .witnesses
                .get(&(effect.into(), cause.into()))
                .and_then(|s| s.rsplit_once('#'))
                .filter(|(p, _)| *p == path)
            {
                return Ok(span.into());
            }
        }
        Ok(range.into())
    }
}
