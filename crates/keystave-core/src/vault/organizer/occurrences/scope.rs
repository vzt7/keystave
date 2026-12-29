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

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub(crate) struct Scope([u64; 4]);

impl Scope {
    pub(in crate::vault::organizer) fn parse(line: &str) -> Self {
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
                let mut value = value
                    .as_str()
                    .split_whitespace()
                    .collect::<String>()
                    .to_ascii_lowercase();
                // Normalize a calendar date once, before comparing or persisting it.
                if i == 3 {
                    let mut fields = value.split(['-', '/', '.', '年', '月']);
                    if let (Some(y), Some(m), Some(d)) =
                        (fields.next(), fields.next(), fields.next())
                    {
                        value = format!("{y}-{m:0>2}-{d:0>2}");
                    }
                }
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

    pub(in super::super) fn is_qualified(self) -> bool {
        self != Self::default()
    }

    pub(in super::super) fn include(&mut self, other: Self) {
        for (old, new) in self.0.iter_mut().zip(other.0) {
            if *old == 0 {
                *old = new;
            } else if new != 0 && *old != new {
                *old = u64::MAX;
            }
        }
    }

    pub(in crate::vault::organizer) fn conflicts(mut self, other: Self) -> bool {
        self.include(other);
        self.0.contains(&u64::MAX)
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

// Both the evidence locator and occurrence matching must assign a passage to
// the same Markdown section. A bare caption qualifies one nonblank row.
pub(in super::super) struct Sections<T> {
    headings: Vec<(usize, T)>,
    caption: Option<T>,
}

impl<T> Default for Sections<T> {
    fn default() -> Self {
        Self {
            headings: Vec::new(),
            caption: None,
        }
    }
}

impl<T: Copy> Sections<T> {
    pub(in super::super) fn push(
        &mut self,
        line: &str,
        value: T,
        combine: impl Fn(T, T) -> T,
    ) -> Option<T> {
        let title = line.trim_start_matches('#');
        let level = line.len() - title.len();
        let heading = (1..=6).contains(&level) && title.starts_with(char::is_whitespace);
        if heading {
            self.headings
                .truncate(self.headings.partition_point(|(l, _)| *l < level));
            self.caption = None;
        }
        let parent = self.headings.last().map(|(_, key)| *key);
        let context = self.caption.take().or(parent);
        let nested = || parent.map_or(value, |p| combine(p, value));
        if heading {
            self.headings.push((level, nested()));
        } else if line
            .trim_end_matches([':', '：'])
            .chars()
            .all(|c| c.is_alphanumeric() || c.is_whitespace())
        {
            self.caption = Some(nested());
        }
        context
    }
}

pub(in super::super) struct Events<'a> {
    lines: Vec<&'a str>,
    markers: [Vec<Marker>; 4],
}

impl<'a> Events<'a> {
    pub(in super::super) fn index(lines: &[&'a str]) -> Self {
        static SEPARATE: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"(?i)另一起|(?:另[一次]|独立|不同|(?:非|不是)同一)(?:的)?(?:事故|事件|故障)|\b(?:separate|different|unrelated|another|not\s+(?:the\s+)?same)\s+(?:incident|event|fault)\b").unwrap()
        });
        let mut events = Self {
            lines: lines.to_vec(),
            markers: Default::default(),
        };
        let mut context = Sections::<Scope>::default();
        let mut paragraph = Scope::default();
        for (i, line) in lines.iter().enumerate() {
            let text = line.trim();
            if text.is_empty() {
                paragraph = Scope::default();
                continue;
            }
            let row = i + 1;
            let mut scope = Scope::parse(text);
            let distinct = SEPARATE.is_match(text);
            if distinct && scope.0[1] == 0 {
                // Explicitly distinct, but no incident number to disambiguate it.
                scope.0[1] = u64::MAX;
            }
            let inherited = context.push(text, scope, |mut parent, child| {
                parent.include(child);
                parent
            });
            if let Some(parent) = inherited {
                scope.include(parent);
            }
            // A continuation without its own qualifier belongs to the
            // current paragraph. Never carry identity past a blank or heading.
            if text.starts_with('#') {
                paragraph = Scope::default();
            } else if scope.is_qualified() {
                paragraph = scope;
            } else {
                scope = paragraph;
            }
            // A standalone separation notice may include punctuation.
            if distinct && !text.starts_with('#') && !text.contains([':', '：']) {
                context.caption = Some(scope);
            }
            for (markers, key) in events.markers.iter_mut().zip(scope.0) {
                if key != 0 {
                    let conflict =
                        markers
                            .last()
                            .map_or(0, |m| if m.key == key { m.conflict } else { m.row });
                    markers.push(Marker { row, key, conflict });
                }
            }
        }
        events
    }

    pub(in super::super) fn scope(&self, first: usize, last: usize) -> Scope {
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
                (src == path && scope.is_qualified()).then(|| (id.clone(), scope))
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
                current
                    .entry(label)
                    .or_insert_with(Scope::default)
                    .include(self.scope(n.line_start, n.line_end));
            }
        }
        labels
            .iter()
            .filter_map(|(&id, &label)| {
                let scope = current.get(label)?;
                let (path, _) = by_id[id].sources.first()?.rsplit_once('#')?;
                let old = (evidence.peer)(path).and_then(|state| state.events.get(id));
                scope
                    .conflicts(old.copied().unwrap_or_default())
                    .then_some(id)
            })
            .collect()
    }

    // Group repeated mentions by occurrence, not by label. An incompatible
    // third incident cannot split two mentions of the same incident.
    pub(super) fn groups<'b>(
        &self,
        nodes: &mut [&'b OrganizerNode],
    ) -> Vec<Vec<&'b OrganizerNode>> {
        nodes.sort_unstable_by_key(|n| (n.line_start, n.line_end, n.key.as_str()));
        let mut groups: Vec<(Scope, Vec<&OrganizerNode>)> = Vec::new();
        let mut incidents = BTreeMap::<Scope, usize>::new();
        let mut previous = None;
        for &n in nodes.iter() {
            let scope = self.scope(n.line_start, n.line_end);
            // Compare against the accumulated evidence. A less specific
            // middle mention cannot bridge two incompatible sites.
            let known = incidents.get(&scope).copied().or_else(|| {
                previous.filter(|&i: &usize| {
                    let (prior, group) = &groups[i];
                    (scope.0[1] != 0 && scope.0[1] == prior.0[1])
                        || self.same_reference(group.last().unwrap(), n)
                })
            });
            let index = known
                .filter(|&i| !groups[i].0.conflicts(scope))
                .unwrap_or_else(|| {
                    groups.push((Scope::default(), Vec::new()));
                    groups.len() - 1
                });
            let (evidence, group) = &mut groups[index];
            evidence.include(scope);
            group.push(n);
            if scope.0[1] != 0 && !scope.0.contains(&u64::MAX) {
                incidents.insert(scope, index);
            }
            previous = Some(index);
        }
        groups.into_iter().map(|(_, group)| group).collect()
    }

    fn same_reference(&self, earlier: &OrganizerNode, later: &OrganizerNode) -> bool {
        if earlier.line_start == later.line_start && earlier.line_end == later.line_end {
            return earlier.topic.trim() == later.topic.trim();
        }
        // Only an affirmative reference at the start of a clause can
        // identify the previous mention. A substring can be under negation.
        static REFERENCE: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(
                r"(?i)(?:^|[，,。;；:：])\s*(?:(?:同次|同一|本次|上述)(?:事故|事件|故障)|(?:the )?same (?:incident|event|fault)\b)"
            ).unwrap()
        });
        let text = earlier.content.trim();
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
