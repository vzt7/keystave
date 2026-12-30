//! Explicit event qualifiers are negative evidence for a proposed handoff.
//! Store only hashes of identifiers in cited text, never the underlying prose.
//! Neither equal qualifiers nor a shared subject prove a relationship.
use super::super::{assertions, structure::Structure, OrganizerHistory};
use super::{Cases, OrganizerContextNode, OrganizerNode, OrganizerProposal, OrganizerState};
use chrono::NaiveDate;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::LazyLock,
};
use unicode_segmentation::UnicodeSegmentation;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub(crate) struct Scope([u64; 4]);

#[derive(Default)]
pub(super) struct Comparison<'a> {
    pub(super) confirmed: BTreeSet<&'a str>,
    pub(super) excluded: BTreeSet<&'a str>,
}

// A report title can follow a local ID, or occupy its own parentheses.
// Strip only the document noun and its modifier. Keep any unfamiliar
// qualifier, including the site in e.g. “上海记录”.
fn compact(s: &str) -> String {
    let mut key = String::with_capacity(s.len());
    for part in s.split_whitespace() {
        // Adjacent numbers are separate fields even in a compact label.
        if key.ends_with(|c: char| c.is_ascii_digit())
            && part.starts_with(|c: char| c.is_ascii_digit())
        {
            key.push(' ');
        }
        key.push_str(part);
    }
    key.make_ascii_lowercase();
    key
}

fn incident_id(value: &str) -> String {
    if value.is_ascii() && !value.contains(['(', '[', ' ', '\t']) {
        return value.to_ascii_lowercase();
    }
    let mut parts = value.split(['（', '(', '[', '【']);
    let id = parts.next().unwrap().trim();
    // A document noun may follow an ID, but must never erase an entire
    // explicitly separated component.
    let mut key = assertions::REPORT_ROLE
        .find(id)
        .map_or(id, |m| {
            let head = &id[..m.start()];
            if head.ends_with(char::is_alphanumeric) {
                head
            } else {
                id
            }
        })
        .to_owned();
    for part in parts {
        let label = part.trim_end_matches(['）', ')', ']', '】']).trim();
        if assertions::qualified(label) {
            continue;
        }
        let qualifier = assertions::REPORT_ROLE.replace(label, "");
        if !qualifier.is_empty() {
            let (open, close) = if part.ends_with([']', '】']) {
                ('[', ']')
            } else {
                ('（', '）')
            };
            key.push(open);
            key.push_str(&qualifier);
            key.push(close);
        }
    }
    compact(&key)
}

impl Scope {
    fn record(&mut self, slot: usize, value: &str) {
        let key = u64::from_le_bytes(
            blake3::hash(value.as_bytes()).as_bytes()[..8]
                .try_into()
                .unwrap(),
        );
        self.0[slot] = match self.0[slot] {
            0 => key,
            prior if prior == key => prior,
            _ => u64::MAX,
        };
    }

    pub(in crate::vault::organizer) fn parse(line: &str) -> Self {
        // Site, event, numbered equipment, calendar date. Unlike free-form
        // topic names, these can rule out a same-event match unambiguously.
        static MARKERS: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(concat!(
            r"(?i)(?:地点\s*[:：]\s*([\p{L}\d-]+)|(厂|仓库|公司|分店|\b(?:plant|factory|site)\s+[a-z0-9-]+\b))",
            // A separator introduces a local component in any script.
            // Parentheses can contain spaces and successive qualifiers.
            r"|(?:事故|事件|\bincident\b|\bticket\b)\s*(?:编号|id)?\s*[#：:]?\s*",
            r"([\p{Latin}_-]*\d[\p{L}\d]*(?:[./．／_#＃\p{Pd}]+[\p{L}\d]+)*",
            r"(?:\s+(?:[\p{L}\d]+(?:区|车间)|\p{Latin}+(?:[-_]?\d+)?)\b)?",
            r"(?:\s*[（(\[【][\p{L}\d_./．／#＃:：\p{Pd}\s]+[）)\]】])*)",
            r"|(\d+\s*号\s*(?:柜|机组?|泵|水泵|设备|产线|车间)",
            r"|(?:柜|机组?|泵|水泵|设备|产线|车间)\s*(?:\d+\s*号|[a-z]+-?\d+))",
            r"|([0-9]{4}[-/.年][0-9]{1,2}[-/.月][0-9]{1,2}日?|[0-9]{1,2}月[0-9]{1,2}日)",
        )).unwrap()
        });
        // Introductory particles do not name a place. Keep an unfamiliar
        // local identifier only when anchored to a numbered incident.
        static INTRO: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"^(?:(?:确认)?属于|关于|复核|据|[本此这该同](?:次|起|件))+").unwrap()
        });
        let mut result = Self::default();
        let mut end = 0;
        let mut prefix = "";
        for m in MARKERS.captures_iter(line) {
            let marker = m.get(0).unwrap();
            let before = line[end..marker.start()].trim_end();
            end = marker.end();
            if let Some(site) = m.get(1) {
                result.record(0, &site.as_str().to_ascii_lowercase());
                prefix = "";
                continue;
            }
            if let Some((i, Some(value))) = m.iter().skip(2).enumerate().find(|(_, v)| v.is_some())
            {
                // Only contiguous labels qualify a marker. Punctuation
                // separates an introduction from the next identifier.
                if !before.is_empty() || i == 0 {
                    let name = before
                        .rsplit(|c: char| !(c.is_alphanumeric() || c == '-' || c.is_whitespace()))
                        .next()
                        .unwrap_or_default()
                        .trim();
                    // Repeated subjects can sit on either side of a
                    // predicate. Only its final argument names the site.
                    let name = if result.0[0] == 0 || i != 0 {
                        name
                    } else {
                        assertions::PREDICATES.iter().fold(
                            name.rsplit(['与', '和', '跟']).next().unwrap_or_default(),
                            |s, p| s.rsplit_once(p).map_or(s, |(_, term)| term),
                        )
                    };
                    prefix = INTRO.find(name).map_or(name, |m| &name[m.end()..]);
                }
                let mut value = if i == 1 {
                    incident_id(value.as_str())
                } else {
                    compact(value.as_str())
                };
                if i == 1 {
                    // A proposition can immediately follow the number.
                    // Keep only its explicit code so the next line can
                    // still challenge the same incident.
                    if !value.is_ascii() && assertions::is_statement(&value) {
                        static CODE: LazyLock<Regex> = LazyLock::new(|| {
                            Regex::new(r"^[\p{Latin}_-]*\d+(?:[./．／#＃_\p{Pd}]+\d+)*").unwrap()
                        });
                        if let Some(code) = CODE.find(&value) {
                            value.truncate(code.end());
                        }
                    }
                }
                if i == 0 && !value.is_ascii() {
                    if prefix.is_empty() {
                        continue;
                    }
                    value.insert_str(0, &compact(prefix));
                } else if i == 1 && prefix.chars().nth(1).is_some() {
                    if result.0[0] == 0 {
                        result.record(0, &compact(prefix));
                    } else if prefix.contains(|c: char| c.is_numeric() || c == '号') {
                        result.record(2, &compact(prefix));
                    } else {
                        // A subsite can qualify the same numbered event.
                        value.insert_str(0, &compact(prefix));
                    }
                } else if i == 2 {
                    // The same numbered device can be written as 03号泵 or 泵3号.
                    if let Some((left, right)) = value.split_once('号') {
                        let (name, number) = if right.is_empty() {
                            left.split_at(
                                left.find(|c: char| c.is_ascii_digit())
                                    .unwrap_or(left.len()),
                            )
                        } else {
                            (right, left)
                        };
                        if let Ok(n) = number.parse::<u64>() {
                            value = format!("{n}号{name}");
                        }
                    }
                } else if i == 3 {
                    // Validate dates, including leap days. A month/day alone
                    // can distinguish reports without assuming today's year.
                    let canonical = value
                        .trim_end_matches('日')
                        .replace(['/', '.', '年', '月'], "-");
                    if canonical.matches('-').count() == 1 {
                        let Ok(date) =
                            NaiveDate::parse_from_str(&format!("2000-{canonical}"), "%Y-%m-%d")
                        else {
                            continue;
                        };
                        value = date.format("--%m-%d").to_string();
                    } else {
                        let Ok(date) = NaiveDate::parse_from_str(&canonical, "%Y-%m-%d") else {
                            continue;
                        };
                        value = date.to_string();
                    }
                }
                result.record(i, &value);
                if i <= 1 {
                    prefix = "";
                }
            }
        }
        result
    }

    pub(in super::super) fn event(text: &str) -> Self {
        static SEPARATE: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"(?i)另一(?:起|件事)|(?:另[一次]|独立|不同|(?:非|不是)同一)(?:的)?(?:事故|事件|故障)|\b(?:separate|different|unrelated|another|not\s+(?:the\s+)?same)\s+(?:incident|event|fault)\b").unwrap()
        });
        // A report caption qualifies the following observation. Once an
        // assertion is complete, unrelated commentary on the same physical
        // line cannot change the identity of that observation.
        let mut scope = Self::parse(text);
        if scope.is_qualified() {
            let mut parts = text.split_sentence_bounds();
            if let Some(head) = parts.next().filter(|s| s.len() < text.len()) {
                let mut observed = assertions::is_statement(head);
                scope = Self::parse(head);
                for part in parts {
                    let qualifier = Self::parse(part);
                    let claim = assertions::is_statement(part);
                    if !observed || claim || qualifier.numbered() {
                        scope.include(qualifier);
                    }
                    observed |= claim;
                }
            }
        }
        // Only an asserted distinction overrides a matching ID. A negated
        // distinction supplies no positive identity and cannot cancel a
        // different clause that actually separates the events.
        static NEGATED: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"(?i)(?:并非|不是|(?:^|[\p{P}\s])非|\bnot\s+(?:an?\s+)?)\s*$").unwrap()
        });
        if SEPARATE
            .find_iter(text)
            .any(|m| !NEGATED.is_match(&text[..m.start()]))
        {
            scope.0[1] = u64::MAX;
        }
        scope
    }

    pub(in super::super) fn identifiers(self) -> impl Iterator<Item = (usize, u64)> {
        self.0.into_iter().enumerate()
    }

    // A compatible pair may be reviewed. Reusing a numbered report as
    // evidence needs a positive identity on both sides, including its date.
    pub(in super::super) fn compatible_report(self, other: Self) -> bool {
        !self.conflicts(other)
            && (!self.numbered()
                || !other.numbered()
                || self.0[0] == other.0[0] && self.0[2] == other.0[2])
    }

    // One numbered endpoint can reserve a claim. Attesting it still
    // requires two matching observations (same_incident).
    pub(in super::super) fn reservations(self, other: Self) -> impl Iterator<Item = Self> {
        let compatible = self.compatible_report(other);
        std::iter::once(self)
            .chain((self != other).then_some(other))
            .filter(move |s| {
                compatible
                    && s.numbered()
                    && (s.0[3] != 0
                        || !(self.numbered() && other.numbered())
                        || self.0[3] == other.0[3])
            })
    }

    // Dropping a missing calendar field is useful for reservations only.
    // A partial report never attests a point or a local continuation.
    pub(in super::super) fn without_date(mut self) -> Self {
        self.0[3] = 0;
        self
    }

    pub(in super::super) fn same_incident(self, other: Self) -> bool {
        self == other && self.numbered() && !self.ambiguous()
    }

    pub(in super::super) fn same_handoff(self, other: Self) -> bool {
        if self.numbered() || other.numbered() {
            self.same_incident(other)
        } else {
            !self.conflicts(other)
        }
    }

    pub(in super::super) fn standalone_site(self) -> bool {
        self.0[0] != 0 && self.0[1..] == [0; 3]
    }

    pub(in super::super) fn numbered(self) -> bool {
        self.0[1] != 0 && self.0[1] != u64::MAX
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
        self.ambiguous()
    }

    pub(in super::super) fn ambiguous(self) -> bool {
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
        !self
            .events
            .get(id)
            .copied()
            .unwrap_or_default()
            .compatible_report(other.events.get(peer).copied().unwrap_or_default())
    }
}

// An identifier records the last row with a different value. This makes
// an ambiguity check one binary search even across intervening blank rows.
struct Marker {
    row: usize,
    key: u64,
    conflict: usize,
}

pub(in super::super) struct Events {
    lines: usize,
    markers: [Vec<Marker>; 4],
}

impl Events {
    pub(in super::super) fn index(structure: &Structure) -> Self {
        let mut events = Self {
            lines: structure.prose.len(),
            markers: Default::default(),
        };
        for (i, scope) in structure.scopes.iter().enumerate() {
            let row = i + 1;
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
            // Keep identity through a hold or withdrawal. These are point
            // checkpoints, never asserted graph edges.
            for claim in &node.inactive_causes {
                endpoints.insert(id);
                endpoints.insert(&claim.cause);
            }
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
                let (first, last) = crate::vault::source_line_bounds(range, self.lines).ok()?;
                let scope = self.scope(first, last);
                (src == path && scope.is_qualified()).then(|| (id.clone(), scope))
            })
            .collect()
    }

    pub(super) fn compare_reports<'b>(
        &self,
        labels: &BTreeMap<&'b str, &str>,
        by_id: &BTreeMap<&str, &OrganizerContextNode>,
        matches: &BTreeMap<&str, &str>,
        proposal: &OrganizerProposal,
        history: &OrganizerHistory<'_>,
    ) -> Comparison<'b> {
        let mut current = BTreeMap::new();
        for n in &proposal.nodes {
            if let Some(&label) = matches.get(n.key.as_str()) {
                current
                    .entry(label)
                    .or_insert_with(Scope::default)
                    .include(self.scope(n.line_start, n.line_end));
            }
        }
        let mut result = Comparison::default();
        for (&id, &label) in labels {
            let Some(&scope) = current.get(label) else {
                continue;
            };
            let old = by_id[id]
                .sources
                .first()
                .and_then(|s| s.rsplit_once('#'))
                .and_then(|(path, _)| (history.recorded)(path))
                .and_then(|state| state.events.get(id))
                .copied()
                .unwrap_or_default();
            // A missing number can nominate a review, but cannot establish
            // identity for reuse. Unnumbered paths retain their normal match.
            if scope.same_incident(old) {
                result.confirmed.insert(id);
            } else if scope.numbered() || old.numbered() || scope.conflicts(old) {
                result.excluded.insert(id);
            }
        }
        result
    }

    // Group repeated mentions by occurrence, not by label. An incompatible
    // third incident cannot split two mentions of the same incident.
    pub(super) fn groups<'b>(
        &self,
        structure: &Structure,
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
                        || Self::same_reference(structure, group.last().unwrap(), n)
                })
            });
            let index = known
                .filter(|&i| groups[i].0.compatible_report(scope))
                .unwrap_or_else(|| {
                    groups.push((Scope::default(), Vec::new()));
                    groups.len() - 1
                });
            let (evidence, group) = &mut groups[index];
            evidence.include(scope);
            group.push(n);
            if scope.0[1] != 0 && !scope.ambiguous() {
                incidents.insert(scope, index);
            }
            previous = Some(index);
        }
        groups.into_iter().map(|(_, group)| group).collect()
    }

    fn same_reference(
        structure: &Structure,
        earlier: &OrganizerNode,
        later: &OrganizerNode,
    ) -> bool {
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
        let from = earlier.line_end.saturating_sub(1);
        let to = later.line_start.saturating_sub(1);
        from + 1 == to
            && structure.quoted.get(from) == structure.quoted.get(to)
            && structure.prose.get(from).is_some_and(|l| l.contains(text))
            && structure
                .prose
                .get(to)
                .and_then(|s| s.split_once(text))
                .is_some_and(|(prefix, _)| REFERENCE.is_match(prefix))
    }
}

#[test]
fn a_replayed_handoff_preserves_unnumbered_evidence_and_document_roles() {
    let scope = Scope::parse;
    assert!(scope("甲厂").same_handoff(scope("甲厂")));
    assert!(scope("").same_handoff(scope("")));
    assert!(!scope("甲厂").same_handoff(scope("乙厂")));
    for (left, right) in [
        ("事故 12 3号车间", "事故 1 23号车间"),
        ("事故 12 3区", "事故 123区"),
    ] {
        assert!(scope(left).conflicts(scope(right)));
        assert_eq!(scope(left), scope(&left.replace(' ', "  ")));
    }
    let event = scope("甲厂事故125");
    assert!(!event.same_handoff(scope("甲厂")));
    for heading in [
        "甲厂事故125（更正）",
        "甲厂事故125 （补录）",
        "甲厂事故125 记录",
        "甲厂事故125 已排除",
        "甲厂事故125（说明）",
        "甲厂事故125保险丝熔断导致PLC断电。",
        "甲厂事故125保险丝熔断与PLC断电无关。",
    ] {
        assert!(event.same_handoff(scope(heading)));
    }
    let site = scope("甲厂事故125（地点：上海）");
    assert!(site.same_handoff(site));
    assert!(!site.same_handoff(scope("甲厂事故125（地点：深圳）")));
    assert!(!scope("事故125（上海）").same_handoff(scope("事故125 （深圳）")));
}
