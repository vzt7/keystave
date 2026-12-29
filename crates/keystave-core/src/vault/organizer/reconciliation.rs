//! Local conflicts are about a particular event or directed relation.
//! A shared endpoint is not a lock on all of its other relationships.
use super::{
    evidence::Verified, normalize_kind, Cases, OrganizerContextNode, OrganizerNode,
    OrganizerProposal, UpsertNodeInput,
};
use std::collections::{BTreeMap, BTreeSet};

type Label<'a> = (String, &'a str);
type Location<'a> = (&'a str, usize, usize);

pub(super) struct Reports<'a, 'b> {
    separate: BTreeSet<Label<'a>>,
    prior: BTreeMap<(Label<'a>, &'b str, &'b str), &'a OrganizerContextNode>,
}

impl<'a, 'b> Reports<'a, 'b> {
    pub(super) fn new(
        proposal: &'a OrganizerProposal,
        context: &'a [OrganizerContextNode],
        cases: &'b Cases,
        verified: &'b Verified,
    ) -> Self {
        let mut separate = BTreeSet::new();
        let mut first = BTreeMap::new();
        let mut incident = BTreeSet::new();
        for n in &proposal.nodes {
            for e in &n.edges {
                if e.relation == "causes" {
                    incident.insert(n.key.as_str());
                    incident.insert(e.target.as_str());
                }
            }
        }
        for n in &proposal.nodes {
            let label = (normalize_kind(&n.kind), n.content.trim());
            let previous = first.entry(label.clone()).or_insert(n);
            if (incident.contains(previous.key.as_str()) || incident.contains(n.key.as_str()))
                && location(previous) != location(n)
            {
                separate.insert(label);
            }
        }
        let mut prior = BTreeMap::new();
        if !separate.is_empty() {
            for p in context.iter().filter(|p| p.owned) {
                let label = (p.kind.clone(), p.content.as_str());
                if separate.contains(&label) {
                    if let Some(range) = verified.citations.get(&p.id) {
                        prior.insert((label, cases.topic_of(&p.id), range.as_str()), p);
                    }
                }
            }
        }
        Self { separate, prior }
    }

    pub(super) fn location(&self, label: &Label<'_>, n: &'a OrganizerNode) -> Option<Location<'a>> {
        self.separate.contains(label).then(|| location(n))
    }

    pub(super) fn at(
        &self,
        label: Label<'_>,
        n: &OrganizerNode,
        path: &str,
    ) -> Option<&'a OrganizerContextNode> {
        self.prior
            .get(&(label, n.topic.trim(), &n.citation(path)))
            .copied()
    }
}

fn location(n: &OrganizerNode) -> Location<'_> {
    (n.topic.trim(), n.line_start, n.line_end)
}

// A suggested replacement must have its own support. Repeating the same
// event in another paragraph alone cannot invalidate its earlier explanation.
pub(super) fn replacement(
    prior: &BTreeSet<&str>,
    node: &OrganizerNode,
    cited: &[&str],
    current: &BTreeMap<&str, &OrganizerNode>,
    aliases: &BTreeMap<&str, String>,
    cases: &Cases,
) -> bool {
    let literal = |text: &str| cited.iter().any(|s| s.contains(text));
    if !literal(node.content.trim()) {
        return false;
    }
    let new_cause = node
        .edges
        .iter()
        .filter(|e| e.relation == "causes")
        .any(|e| {
            current.get(e.target.as_str()).is_some_and(|n| {
                n.line_start <= node.line_end
                    && n.line_end >= node.line_start
                    && literal(n.content.trim())
                    && !prior.contains(aliases.get(e.target.as_str()).unwrap_or(&e.target).as_str())
            })
        });
    new_cause && prior.iter().all(|id| literal(&cases.nodes[*id].1.content)) && correction(cited)
}

// A denial is a review signal, never an instruction to remove an edge.
// Check only a carried-over local hop and only the edited endpoint's own
// citation. A negation about an adjacent event must not retire this one.
pub(super) fn disputes(
    cases: &Cases,
    previous: &[OrganizerContextNode],
    changed: &BTreeSet<String>,
    pending: &BTreeSet<(String, String)>,
    lines: &[&str],
) -> BTreeSet<(String, String)> {
    if changed.is_empty() && pending.is_empty() {
        return BTreeSet::new();
    }
    let mut denials = BTreeMap::new();
    let mut cited = BTreeMap::new();
    for id in changed {
        let Some((_, node)) = cases.nodes.get(id) else {
            continue;
        };
        let Some((a, b)) = node
            .sources
            .first()
            .and_then(|s| s.rsplit_once('#'))
            .and_then(|(_, r)| crate::vault::source_line_bounds(r, lines.len()).ok())
        else {
            continue;
        };
        let clauses = cited.entry((a, b)).or_insert_with(|| {
            lines[a - 1..b]
                .iter()
                .flat_map(|line| line.split(['。', '！', '？', '；', ';', '.']))
                .filter(|s| {
                    let lower = s.to_ascii_lowercase();
                    [
                        "无关",
                        "没有因果关系",
                        "并非由",
                        "unrelated to",
                        "not caused by",
                    ]
                    .iter()
                    .any(|w| lower.contains(w))
                })
                .collect::<Vec<_>>()
        });
        if !clauses.is_empty() {
            denials.insert(id.as_str(), (a, b));
        }
    }
    let mut check: BTreeSet<_> = pending
        .iter()
        .filter(|(a, b)| !changed.contains(a) && !changed.contains(b))
        .map(|(a, b)| (a.as_str(), b.as_str()))
        .collect();
    if !denials.is_empty() {
        for node in previous.iter().filter(|n| n.owned) {
            for edge in &node.edges {
                if edge.relation == "causes" {
                    let pair = (node.id.as_str(), edge.target.as_str());
                    if denials.contains_key(pair.0) || denials.contains_key(pair.1) {
                        check.insert(pair);
                    }
                }
            }
        }
    }
    let mut result = BTreeSet::new();
    if check.is_empty() {
        return result;
    }
    for (id, (_, end)) in &cases.nodes {
        for g in end
            .edge_groups
            .iter()
            .filter(|g| g.relation.as_sql_str() == "CAUSES")
        {
            for parent in &g.target_ids {
                let pair = (id.as_str(), parent.as_str());
                if !check.contains(&pair) {
                    continue;
                }
                let Some((_, start)) = cases.nodes.get(parent) else {
                    continue;
                };
                let denied = [pair.0, pair.1]
                    .into_iter()
                    .filter_map(|key| denials.get(key))
                    .any(|range| {
                        cited[range]
                            .iter()
                            .any(|clause| names_both(&start.content, &end.content, clause))
                    });
                if denied || (!changed.contains(id) && !changed.contains(parent)) {
                    result.insert((id.clone(), parent.clone()));
                }
            }
        }
    }
    result
}

// A plant name or equipment identifier often prefixes both descriptions.
// It cannot establish that the denial refers to their distinct events.
fn names_both(cause: &str, effect: &str, clause: &str) -> bool {
    let prefix: usize = cause
        .chars()
        .zip(effect.chars())
        .take_while(|(a, b)| a == b)
        .map(|(a, _)| a.len_utf8())
        .sum();
    let named = |label: &str| {
        let event = label[prefix..].trim();
        let name = if event.chars().count() < 2 {
            label
        } else {
            event
        };
        clause
            .to_ascii_lowercase()
            .contains(&name.to_ascii_lowercase())
    };
    named(cause) && named(effect)
}

// A correction can restate the same event in different words. Require
// grounding in the newly cited passage as well as an explicit correction.
pub(super) fn supports_change(cited: &[&str], content: &str) -> bool {
    cited.iter().any(|s| s.contains(content))
        || (correction(cited) && cited.iter().any(|s| majority_present(content, s)))
}
fn correction(cited: &[&str]) -> bool {
    cited.iter().any(|s| {
        let line = s.to_lowercase();
        [
            "更正",
            "纠正",
            "排除",
            "无关",
            "修正",
            "纠错",
            "correction",
            "corrected",
            "ruled out",
            "unrelated",
        ]
        .iter()
        .any(|w| line.contains(w))
    })
}

// Restore only disputed direct causes on a partial update. Keep the
// original wording and verified range, but carry independent changes,
// including the withdrawal of an incoming cause whose evidence changed.
pub(super) fn restore(
    input: &mut UpsertNodeInput,
    prior: &super::AstNode,
    citation: &str,
    missing: &BTreeMap<&str, BTreeSet<&str>>,
) -> bool {
    let opposite = |other: &String| {
        missing
            .get(other.as_str())
            .is_some_and(|parents| parents.contains(input.id.as_str()))
    };
    let required = missing.get(input.id.as_str());
    let independent = |other: &String| {
        !opposite(other) && !required.is_some_and(|ids| ids.contains(other.as_str()))
    };
    input.links.retain(independent);
    input.depends_on.retain(independent);
    input.supports.retain(independent);
    input.causes.retain(|id| !opposite(id));
    if let Some(parents) = required {
        input.causes.extend(parents.iter().map(|p| p.to_string()));
    }
    input.kind.clone_from(&prior.kind);
    input.content.clone_from(&prior.content);
    input.sources = vec![citation.to_owned()];
    if prior.sources != input.sources {
        return true;
    }
    let mut remaining = BTreeSet::new();
    for g in &prior.edge_groups {
        for id in &g.target_ids {
            remaining.insert((g.relation.as_sql_str(), id));
        }
    }
    for (name, ids) in [
        ("CAUSES", &input.causes),
        ("SUPPORTS", &input.supports),
        ("DEPENDS_ON", &input.depends_on),
        ("LINKS", &input.links),
    ] {
        for id in ids {
            if !remaining.remove(&(name, id)) {
                return true;
            }
        }
    }
    !remaining.is_empty()
}

// An unchanged passage does not authorize a polarity flip or swapping an
// event for another one mentioned nearby. These are review signals only:
// lexical similarity never approves a new relationship.
pub(super) fn disputed_summary(before: &str, after: &str) -> bool {
    fn negative(text: &str) -> bool {
        text.contains(['未', '否', '无', '不', '没'])
            || text.split(|c: char| !c.is_alphanumeric()).any(|s| {
                matches!(
                    s.to_ascii_lowercase().as_str(),
                    "not" | "no" | "never" | "without"
                )
            })
    }
    negative(before) != negative(after) || !majority_present(before, after)
}
fn majority_present(before: &str, after: &str) -> bool {
    let mut counts = BTreeMap::<char, usize>::new();
    let chars = |c: &char| c.is_alphanumeric();
    for c in before.chars().filter(chars) {
        *counts.entry(c.to_ascii_lowercase()).or_default() += 1;
    }
    let mut kept = 0;
    for c in after.chars().filter(chars) {
        if let Some(n) = counts.get_mut(&c.to_ascii_lowercase()) {
            if *n > 0 {
                *n -= 1;
                kept += 1;
            }
        }
    }
    kept > counts.values().sum::<usize>()
}
