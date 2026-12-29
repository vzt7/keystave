//! Explicit event qualifiers are negative evidence for a proposed handoff.
//! Store only hashes of identifiers in cited text, never the underlying prose.
//! Neither equal qualifiers nor a shared subject prove a relationship.
use super::super::OrganizerEvidence;
use super::{Cases, OrganizerContextNode, OrganizerNode, OrganizerProposal, OrganizerState};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::LazyLock,
};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Scope([u64; 4]);

impl Scope {
    fn parse(line: &str) -> Self {
        // Site, event, numbered equipment, calendar date. Unlike free-form
        // topic names, these can rule out a same-event match unambiguously.
        static MARKERS: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(concat!(
            r"(?i)([甲乙丙丁戊己庚辛壬癸A-Z0-9]厂|\b(?:plant|factory|site)\s+[a-z0-9-]{1,20}\b)",
            r"|(?:事故|事件|\bincident\b|\bticket\b)\s*(?:编号|id)?\s*[#：:]?\s*([a-z_-]{0,10}[0-9][a-z0-9_-]{0,15})",
            r"|(\d+\s*号\s*(?:柜|机组?|泵|水泵|设备|产线|车间))",
            r"|(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2})",
        )).unwrap()
        });
        let mut result = Self::default();
        for m in MARKERS.captures_iter(line) {
            if let Some((i, Some(value))) = m.iter().skip(1).enumerate().find(|(_, v)| v.is_some())
            {
                let value = value
                    .as_str()
                    .split_whitespace()
                    .collect::<String>()
                    .to_ascii_lowercase();
                let key = u64::from_le_bytes(
                    blake3::hash(value.as_bytes()).as_bytes()[..8]
                        .try_into()
                        .unwrap(),
                );
                result.0[i] = match result.0[i] {
                    0 => key,
                    prior if prior == key => prior,
                    _ => u64::MAX,
                };
            }
        }
        result
    }

    pub(super) fn conflicts(self, other: Self) -> bool {
        self.0
            .into_iter()
            .zip(other.0)
            .any(|(a, b)| a == u64::MAX || b == u64::MAX || (a != 0 && b != 0 && a != b))
    }
}

impl OrganizerState {
    /// Retired points keep their Markdown and ownership for later correction,
    /// but can no longer act as evidence for an automatic continuation.
    pub fn retired_endpoints(&self) -> impl Iterator<Item = &String> {
        self.omitted.iter()
    }

    /// Does the cited context rule out an automatic same-event handoff?
    pub fn conflicts(&self, id: &str, other: &Self, peer: &str) -> bool {
        self.events
            .get(id)
            .copied()
            .unwrap_or_default()
            .conflicts(other.events.get(peer).copied().unwrap_or_default())
    }
}

// An identifier records the last row with a different value. This makes
// an ambiguity check one binary search even across intervening blank rows.
struct Marker {
    row: usize,
    key: u64,
    conflict: usize,
}

// Parse each cited row once for local aliases, old account lookup, and
// the next checkpoint. Uncited rows and notes without causes cost no scan.
pub(in super::super) struct Events<'a> {
    lines: &'a [&'a str],
    markers: [Vec<Marker>; 4],
    separate: Vec<usize>,
}

impl<'a> Events<'a> {
    pub(in super::super) fn new(
        proposal: &OrganizerProposal,
        verified: &super::Verified,
        lines: &'a [&'a str],
        prior: bool,
    ) -> Self {
        static SEPARATE: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"(?i)另一起|(?:另[一次]|独立|不同)(?:的)?(?:事故|事件|故障)|\b(?:separate|different|unrelated|another) (?:incident|event|fault)\b").unwrap()
        });
        let mut events = Self {
            lines,
            markers: Default::default(),
            separate: Vec::new(),
        };
        let mut ranges = Vec::new();
        if proposal
            .nodes
            .iter()
            .any(|n| n.edges.iter().any(|e| e.relation == "causes"))
        {
            ranges.extend(proposal.nodes.iter().map(|n| (n.line_start, n.line_end)));
        }
        if prior {
            ranges.extend(verified.citations.values().filter_map(|s| {
                crate::vault::source_line_bounds(s.rsplit_once('#')?.1, lines.len()).ok()
            }));
        }
        ranges.sort_unstable();
        let mut read = 0;
        for (first, last) in ranges {
            if first == 0 || first > last || last > lines.len() {
                continue;
            }
            for row in first.max(read + 1)..=last {
                if SEPARATE.is_match(lines[row - 1]) {
                    events.separate.push(row);
                }
                for (markers, key) in events
                    .markers
                    .iter_mut()
                    .zip(Scope::parse(lines[row - 1]).0)
                {
                    if key != 0 {
                        let conflict =
                            markers
                                .last()
                                .map_or(0, |m| if m.key == key { m.conflict } else { m.row });
                        markers.push(Marker { row, key, conflict });
                    }
                }
            }
            read = read.max(last);
        }
        events
    }

    fn scope(&self, first: usize, last: usize) -> Scope {
        Scope(std::array::from_fn(|i| {
            let rows = &self.markers[i];
            let end = rows.partition_point(|m| m.row <= last);
            match rows[..end].last() {
                Some(m) if m.conflict >= first => u64::MAX,
                Some(m) if m.row >= first => m.key,
                _ => 0,
            }
        }))
    }

    pub(in super::super) fn checkpoint(
        &self,
        cases: &Cases,
        omitted: &BTreeSet<String>,
        path: &str,
    ) -> BTreeMap<String, Scope> {
        if self.markers.iter().all(Vec::is_empty) {
            return BTreeMap::new();
        }
        let mut endpoints = BTreeSet::new();
        for (id, (_, node)) in &cases.nodes {
            for edge in &node.edge_groups {
                if edge.relation == crate::ast::EdgeRelation::Causes {
                    endpoints.insert(id);
                    endpoints.extend(&edge.target_ids);
                }
            }
        }
        endpoints
            .into_iter()
            .filter_map(|id| {
                if omitted.contains(id) {
                    return None;
                }
                let (src, range) = cases.nodes.get(id)?.1.sources.first()?.rsplit_once('#')?;
                let (first, last) =
                    crate::vault::source_line_bounds(range, self.lines.len()).ok()?;
                let scope = self.scope(first, last);
                (src == path && scope != Scope::default()).then(|| (id.clone(), scope))
            })
            .collect()
    }

    pub(super) fn conflicting_reports<'b>(
        &self,
        labels: &BTreeMap<&'b str, &str>,
        by_id: &BTreeMap<&str, &OrganizerContextNode>,
        matches: &BTreeMap<&str, &str>,
        proposal: &OrganizerProposal,
        evidence: &OrganizerEvidence<'_>,
    ) -> BTreeSet<&'b str> {
        let mut current = BTreeMap::new();
        for n in &proposal.nodes {
            if let Some(&label) = matches.get(n.key.as_str()) {
                let scope = self.scope(n.line_start, n.line_end);
                if scope != Scope::default() {
                    current
                        .entry(label)
                        .and_modify(|old: &mut Scope| {
                            if old.conflicts(scope) {
                                *old = Scope([u64::MAX; 4]);
                            }
                        })
                        .or_insert(scope);
                }
            }
        }
        labels
            .iter()
            .filter_map(|(&id, &label)| {
                let scope = current.get(label)?;
                let (path, _) = by_id[id].sources.first()?.rsplit_once('#')?;
                let old = (evidence.peer)(path)?.events.get(id)?;
                scope.conflicts(*old).then_some(id)
            })
            .collect()
    }

    // Distinct keys that would otherwise create a new path need an explicit
    // co-reference. A repeated generic label alone cannot connect two incidents.
    pub(super) fn same_event(&self, first: &OrganizerNode, second: &OrganizerNode) -> bool {
        let (earlier, later) = if first.line_start < second.line_start {
            (first, second)
        } else {
            (second, first)
        };
        let text = first.content.trim();
        let sa = self.scope(earlier.line_start, earlier.line_end);
        let sb = self.scope(later.line_start, later.line_end);
        if sa.conflicts(sb) {
            return false;
        }
        if first.line_start == second.line_start && first.line_end == second.line_end {
            // Preserve ordinary same-passage deduplication. Query the
            // explicit separators once per range, never scan the entire
            // citation again for every repeated label.
            let i = self.separate.partition_point(|&row| row < first.line_start);
            return first.topic.trim() == second.topic.trim()
                && self.separate.get(i).is_none_or(|&row| row > first.line_end);
        }
        if earlier.line_end >= later.line_start {
            return false;
        }
        // The same incident number is sufficient across headings. A textual
        // reference must be local, otherwise the antecedent may be unrelated.
        if sa.0[1] != 0 && sa.0[1] == sb.0[1] {
            return true;
        }
        static REFERENCE: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(
        r"(?i)(?:同次|同一|本次|上述)(?:事故|事件|故障)|\b(?:the )?same (?:incident|event|fault)\b"
    ).unwrap()
        });
        earlier.line_end.checked_add(1) == Some(later.line_start)
            && self
                .lines
                .get(earlier.line_end.saturating_sub(1))
                .is_some_and(|l| l.contains(text))
            && self
                .lines
                .get(later.line_start.saturating_sub(1))
                .and_then(|s| s.split_once(text))
                .is_some_and(|(prefix, _)| REFERENCE.is_match(prefix))
    }
}
