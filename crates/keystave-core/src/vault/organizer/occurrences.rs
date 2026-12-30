//! A repeated sentence can belong to several events. Match directed hops
//! together, without treating a shared sentence as proof of a connection.
use std::collections::{BTreeMap, BTreeSet};

use super::{
    evidence::Verified, normalize_kind, Cases, OrganizerContextNode, OrganizerNode,
    OrganizerProposal, OrganizerState, Result, Vault,
};
use crate::ast::summary_text;

// Visible Markdown labels shortlist related claims. A batch alias must
// also preserve link destinations, images and inline HTML.
pub(super) fn batch_label(text: &str) -> String {
    if text.contains(['[', '<']) {
        text.trim().to_owned()
    } else {
        summary_text(text)
    }
}

mod junctions;
mod scope;
pub use junctions::{OrganizerContinuation, OrganizerJunctions};
pub(super) use scope::{Events, Scope};

impl Cases {
    // Restore an unambiguous label at its verified observation *before*
    // resolving temporary keys, roles and cross-note handoffs. Keep the
    // original label so formatting cannot change an evidence revision.
    pub(super) fn restore_spelling(
        &self,
        proposal: &mut OrganizerProposal,
        verified: &Verified,
        path: &str,
    ) {
        if self.nodes.is_empty() {
            return;
        }
        let previous = std::cell::OnceCell::new();
        for node in &mut proposal.nodes {
            let old = if let Some((_, old)) = self.nodes.get(&node.key) {
                if node.content == old.content {
                    continue;
                }
                (old.kind == normalize_kind(&node.kind)
                    && batch_label(&old.content) == batch_label(&node.content))
                .then_some(old)
            } else {
                let labels = previous.get_or_init(|| {
                    let mut labels = BTreeMap::new();
                    for (id, at) in &verified.citations {
                        let old = &self.nodes[id].1;
                        let key = (at.as_str(), old.kind.as_str(), batch_label(&old.content));
                        labels
                            .entry(key)
                            .and_modify(|p| *p = None)
                            .or_insert(Some(old));
                    }
                    labels
                });
                let citation = node.citation(path);
                let kind = normalize_kind(&node.kind);
                let key = (citation.as_str(), kind.as_str(), batch_label(&node.content));
                labels.get(&key).copied().flatten()
            };
            if let Some(old) = old.filter(|old| old.content != node.content) {
                node.content.clone_from(&old.content);
            }
        }
    }
}

type Label = (String, String);
type Role = Vec<(bool, String)>;
// Local neighbors distinguish repeated occurrences even when the same
// generic label occurs twice as an effect (or twice as a cause) on one
// line. Proposal keys and input order may both change on a replay.
fn roles<'a>(
    nodes: impl Iterator<Item = (&'a str, &'a str, &'a [super::OrganizerEdge])> + Clone,
) -> BTreeMap<&'a str, Role> {
    let labels: BTreeMap<_, _> = nodes
        .clone()
        .map(|(id, text, _)| (id, batch_label(text)))
        .collect();
    let mut roles = BTreeMap::<&str, Role>::new();
    for (id, text, edges) in nodes {
        for e in edges.iter().filter(|e| e.relation == "causes") {
            if let Some(cause) = labels.get(e.target.as_str()) {
                roles.entry(id).or_default().push((true, cause.clone()));
                roles
                    .entry(&e.target)
                    .or_default()
                    .push((false, batch_label(text)));
            }
        }
    }
    for role in roles.values_mut() {
        role.sort_unstable();
        role.dedup();
    }
    roles
}

#[derive(Default)]
pub(super) struct Reports<'a> {
    occurrences: BTreeMap<&'a str, (usize, Option<&'a OrganizerContextNode>)>,
}

impl<'a> Reports<'a> {
    pub(super) fn new(
        proposal: &'a OrganizerProposal,
        context: &'a [OrganizerContextNode],
        cases: &Cases,
        verified: &Verified,
        source: &super::SourceLines<'_>,
    ) -> Self {
        let mut reports = Self::default();
        let mut labels = BTreeMap::<Label, Vec<_>>::new();
        for n in &proposal.nodes {
            labels
                .entry((normalize_kind(&n.kind), batch_label(&n.content)))
                .or_default()
                .push(n);
        }
        labels.retain(|_, v| v.len() > 1);
        if labels.is_empty() {
            return reports;
        }
        let mut current = roles(
            proposal
                .nodes
                .iter()
                .map(|n| (n.key.as_str(), n.content.as_str(), n.edges.as_slice())),
        );
        let mut previous = roles(
            context
                .iter()
                .filter(|p| p.owned)
                .map(|n| (n.id.as_str(), n.content.as_str(), n.edges.as_slice())),
        );
        let mut prior = BTreeMap::new();
        let mut unique = BTreeMap::new();
        for p in context.iter().filter(|p| p.owned) {
            let label = (p.kind.clone(), batch_label(&p.content));
            if labels.contains_key(&label) {
                if let Some(range) = verified.citations.get(&p.id).and_then(|s| {
                    crate::vault::source_line_bounds(s.rsplit_once('#')?.1, usize::MAX).ok()
                }) {
                    let role = previous.remove(p.id.as_str()).unwrap_or_default();
                    let key = (label, cases.topic_of(&p.id), range);
                    unique
                        .entry(key.clone())
                        .and_modify(|slot| *slot = None)
                        .or_insert(Some(p));
                    prior.insert((key, role), p);
                }
            }
        }
        for (label, mut points) in labels {
            // Preserve the existing combined citation for identical plain
            // mentions. Even unlinked points need occurrence resolution when
            // their event, topic or wording can distinguish them.
            if points.iter().all(|n| {
                !current.contains_key(n.key.as_str())
                    && n.content.trim() == points[0].content.trim()
                    && n.topic.trim() == points[0].topic.trim()
                    && !source.events.scope(n.line_start, n.line_end).is_qualified()
            }) {
                continue;
            }
            let groups = source.events.groups(&source.structure, &mut points);
            if groups.len() == 1 {
                continue;
            }
            for group in groups {
                let mut role = Vec::new();
                let first = group[0];
                let mut last = first.line_end;
                for n in &group {
                    last = last.max(n.line_end);
                    if let Some(peers) = current.remove(n.key.as_str()) {
                        role.extend(peers);
                    }
                }
                role.sort_unstable();
                role.dedup();
                // Match the same combined citation and neighbors the writer
                // committed, even if the proposal keys have changed.
                let range = (first.line_start, last);
                // Suppressed copies have no stored adjacency. A unique,
                // verified occurrence still owns this passage on replay.
                let key = (label.clone(), first.topic.trim(), range);
                let existing = unique
                    .get(&key)
                    .copied()
                    .flatten()
                    .or_else(|| prior.get(&(key, role)).copied());
                let index = reports.occurrences.len();
                for n in group {
                    reports.occurrences.insert(&n.key, (index, existing));
                }
            }
        }
        reports
    }

    // Decide ownership and allocate IDs with the same precedence. A
    // distinct occurrence with no prior ID cannot fall back to another
    // incident just because its summary matches.
    pub(super) fn resolve(
        &self,
        node: &OrganizerNode,
        explicit: Option<&'a OrganizerContextNode>,
        by_text: Option<&'a OrganizerContextNode>,
    ) -> (Option<usize>, Option<&'a OrganizerContextNode>) {
        match self.occurrences.get(node.key.as_str()) {
            Some(&(group, prior)) => (Some(group), explicit.or(prior)),
            None => (None, explicit.or(by_text)),
        }
    }
}

type Hop<'a> = (&'a str, &'a str);
type Report<'a> = (&'a OrganizerNode, Hop<'a>);

#[derive(Default)]
pub(super) struct Occurrences<'a> {
    local: BTreeSet<&'a str>,
    // Every repeat stays out of the local edge set. Only a unique
    // authenticated author can also receive the supplemental citation.
    reported: super::claims::Repeats<'a>,
    pub(super) citations: Vec<Report<'a>>,
    pub(super) peers: Cases,
    joins: Vec<Junction<'a>>,
}

// A crossing is only a potential continuation. Keep the local keys and
// prior IDs separate so ambiguous events cannot create an all-pairs batch.
struct Junction<'a> {
    keys: Vec<&'a str>,
    prior: BTreeSet<&'a str>,
}

impl Occurrences<'_> {
    // An extension keeps its local endpoints and edges, but a report
    // already assigned to another author must not create a second hop.
    pub(super) fn local_node<'a>(
        &self,
        node: &'a OrganizerNode,
    ) -> std::borrow::Cow<'a, OrganizerNode> {
        let local = |e: &super::OrganizerEdge| {
            !self
                .reported
                .contains_key(&(e.target.as_str(), node.key.as_str()))
        };
        let mut input = std::borrow::Cow::Borrowed(node);
        if !self.reported.is_empty() && !node.edges.iter().all(local) {
            input.to_mut().edges.retain(local);
        }
        input
    }

    pub(super) fn contains(&self, id: &str) -> bool {
        self.local.contains(id)
    }

    pub(super) fn review(
        &self,
        aliases: &BTreeMap<&str, String>,
        mut reused: BTreeSet<String>,
        review: &mut BTreeSet<String>,
    ) {
        // A unique prior claim already identifies its own endpoints. Drop
        // only generic reuse notices, never a separate identity dispute.
        for (effect, cause) in self.reported.values().flatten() {
            reused.remove(effect);
            reused.remove(cause);
        }
        review.extend(reused);
        for j in &self.joins {
            review.extend(j.keys.iter().filter_map(|key| aliases.get(key).cloned()));
            review.extend(j.prior.iter().map(|&old| old.to_owned()));
        }
    }

    pub(super) fn bridges(&self, aliases: &BTreeMap<&str, String>) -> BTreeSet<(String, String)> {
        let mut pairs = BTreeSet::new();
        for j in &self.joins {
            // Several distinct events with the same text require human review.
            if j.prior.len() == 1 {
                let old = *j.prior.first().unwrap();
                for key in &j.keys {
                    if let Some(id) = aliases.get(key) {
                        pairs.insert((id.clone(), old.to_owned()));
                    }
                }
            }
        }
        pairs
    }
}

// A label is the ID of the first read-only text match. Multiple temporary
// keys for the same point share a label before the actual IDs are allocated.
#[derive(Default)]
struct Turn<'a> {
    incoming: Vec<Hop<'a>>,
    outgoing: Vec<&'a str>,
    adjacent: Vec<Hop<'a>>,
    prior: BTreeSet<&'a str>,
}

// Walk actual old IDs, not labels. An A→B in one report and a B→C in
// another must not manufacture an old path through two distinct Bs.
#[derive(Default)]
struct Boundary<'a> {
    ends: BTreeSet<&'a str>,
    shared: BTreeMap<&'a str, Vec<&'a str>>,
}

impl<'a> Boundary<'a> {
    fn extend(&mut self) {
        let mut stack: Vec<_> = self.ends.iter().copied().collect();
        while let Some(id) = stack.pop() {
            if let Some(next) = self.shared.get(id) {
                for &other in next {
                    if self.ends.insert(other) {
                        stack.push(other);
                    }
                }
            }
        }
    }
}

impl Vault {
    pub(super) fn new_causal_occurrences<'a>(
        &self,
        proposal: &'a OrganizerProposal,
        by_text: &mut BTreeMap<(String, &str), &'a OrganizerContextNode>,
        by_id: &BTreeMap<&'a str, &'a OrganizerContextNode>,
        reports: &Reports<'a>,
        events: &Events,
        history: &super::OrganizerHistory<'_>,
    ) -> Result<Occurrences<'a>> {
        let mut result = Occurrences::default();
        if proposal.nodes.iter().all(|n| n.edges.is_empty()) {
            return Ok(result);
        }
        let mut matches: BTreeMap<_, _> = proposal
            .nodes
            .iter()
            .filter_map(|n| {
                let known = by_id.get(n.key.as_str()).copied();
                let same = by_text
                    .get(&(normalize_kind(&n.kind), n.content.trim()))
                    .copied();
                let (_, matched) = reports.resolve(n, known, same);
                Some((n.key.as_str(), matched?.id.as_str()))
            })
            .collect();
        let owns = |key: &str, id: &str| matches.get(key) == Some(&id) && by_id[id].owned;
        result.reported = self.repeated_claims(proposal, events, owns, by_id, history)?;
        if matches.is_empty() {
            return Ok(result);
        }

        // Only load edges touching exact matches in this lease. Query each
        // direction by its index, never pair up all equal-text candidates.
        let labels: BTreeSet<_> = matches.values().copied().collect();
        let mut label = BTreeMap::new();
        for n in by_id.values().copied().filter(|n| !n.owned) {
            if let Some(first) = by_text.get(&(n.kind.clone(), &n.content)) {
                if labels.contains(first.id.as_str()) {
                    label.insert(n.id.as_str(), first.id.as_str());
                }
            }
        }
        // Resolve competing occurrences before recognizing shared hops. A
        // different incident can overlap more steps than the correct one.
        // A lone conflict remains eligible for manual review, never reuse.
        let scope::Comparison {
            mut excluded,
            confirmed,
        } = events.compare_reports(&label, by_id, &matches, proposal, history);
        // Authorship survives suspension and withdrawal. Match a new account
        // just like a repeat, before selecting local endpoints for extensions.
        let mut replacements = BTreeMap::new();
        if !result.reported.is_empty() {
            let recipients = result.reported.values().flatten().flat_map(|(e, c)| {
                [e.as_str(), c.as_str()]
                    .into_iter()
                    .filter(|id| confirmed.contains(id))
            });
            result.peers = Cases::load(self, recipients)?;
            let owners = result.peers.verified_owners(history)?;
            for n in &proposal.nodes {
                for edge in n.edges.iter().filter(|e| e.relation == "causes") {
                    let hop = (edge.target.as_str(), n.key.as_str());
                    let Some(Some((effect, cause))) = result.reported.get(&hop) else {
                        continue;
                    };
                    let Some((&x, &y)) = matches.get(hop.0).zip(matches.get(hop.1)) else {
                        continue;
                    };
                    // Reuse only eligible exact matches, never an unseen ID
                    // or a different kind carrying the same visible label.
                    if label.get(cause.as_str()) != Some(&x)
                        || label.get(effect.as_str()) != Some(&y)
                    {
                        continue;
                    }
                    let ids = (
                        by_id[cause.as_str()].id.as_str(),
                        by_id[effect.as_str()].id.as_str(),
                    );
                    replacements.extend([(x, ids.0), (y, ids.1)]);
                    if owners
                        .get(ids.0)
                        .is_some_and(|p| owners.get(ids.1) == Some(p))
                    {
                        result.citations.push((n, ids));
                    }
                }
            }
        }
        // A local boundary can also refer to a registered point. Keep it
        // available for nomination even while its proof is on hold. The
        // active graph is checked separately when the handoff is approved.
        let boundary = |id: &str| replacements.contains_key(id);
        matches.retain(|_, id| boundary(id) || !by_id[id].owned);
        if matches.is_empty() {
            return Ok(result);
        }
        label.retain(|_, id| boundary(id) || !by_id[id].owned);
        let compatible: BTreeSet<_> = label
            .iter()
            .filter_map(|(id, &key)| (!excluded.contains(id)).then_some(key))
            .collect();
        label.retain(|id, key| !compatible.contains(key) || !excluded.contains(id));
        // Numbered accounts were resolved against their directed claims
        // above. Matching point checkpoints alone (e.g. a shortened legacy
        // identifier) must not resurrect them through whole-path reuse.
        excluded.extend(confirmed);
        let mut sql = self.db.connection().prepare_cached(
            "SELECT e.source_id,e.target_id FROM organizer_edges e
             WHERE e.branch_id='main' AND e.polarity='positive' AND e.relation='CAUSES'
               AND e.source_id IN (SELECT value FROM json_each(?1))
               AND EXISTS (SELECT 1 FROM nodes n WHERE n.id=e.target_id AND n.branch_id=e.branch_id
                           AND n.tier='case' AND n.status='active' AND n.is_folded=0)
             UNION ALL
             SELECT e.source_id,e.target_id FROM organizer_edges e
             WHERE e.branch_id='main' AND e.polarity='positive' AND e.relation='CAUSES'
               AND e.target_id IN (SELECT value FROM json_each(?1))
               AND EXISTS (SELECT 1 FROM nodes n WHERE n.id=e.source_id AND n.branch_id=e.branch_id
                           AND n.tier='case' AND n.status='active' AND n.is_folded=0)",
        )?;
        let mut rows = sql.query([serde_json::to_string(&label.keys().collect::<Vec<_>>())?])?;
        let mut known = BTreeSet::new();
        let mut choices = BTreeMap::<Hop, Vec<Hop>>::new();
        let mut upstream = Boundary::default();
        let mut downstream = Boundary::default();
        while let Some(row) = rows.next()? {
            let source: String = row.get(0)?;
            let target: String = row.get(1)?;
            // An adjacent active point may have fallen out of recall. Its
            // direction still matters, but never export its ID or content.
            let Some(a) = by_id.get(source.as_str()) else {
                if let Some(b) = by_id.get(target.as_str()) {
                    upstream.ends.insert(b.id.as_str());
                }
                continue;
            };
            let Some(b) = by_id.get(target.as_str()) else {
                downstream.ends.insert(a.id.as_str());
                continue;
            };
            let hop = (a.id.as_str(), b.id.as_str());
            if known.insert(hop) {
                if let (Some(&x), Some(&y)) = (label.get(hop.0), label.get(hop.1)) {
                    choices.entry((x, y)).or_default().push(hop);
                }
            }
        }

        let mut turns = BTreeMap::<&str, Turn>::new();
        let mut shared = BTreeSet::new();
        for n in &proposal.nodes {
            for e in n.edges.iter().filter(|e| e.relation == "causes") {
                if result
                    .reported
                    .contains_key(&(e.target.as_str(), n.key.as_str()))
                {
                    continue;
                }
                let cause = matches.get(e.target.as_str()).copied();
                let effect = matches.get(n.key.as_str()).copied();
                if let (Some(x), Some(y)) = (cause, effect) {
                    if choices.contains_key(&(x, y)) {
                        shared.insert((x, y));
                        turns.entry(x).or_default().adjacent.push((x, y));
                        turns.entry(y).or_default().adjacent.push((x, y));
                        continue;
                    }
                }
                if let Some(y) = effect {
                    if cause.is_none() && known.contains(&(e.target.as_str(), y)) {
                        continue;
                    }
                    turns
                        .entry(y)
                        .or_default()
                        .incoming
                        .push((e.target.as_str(), n.key.as_str()));
                }
                if let Some(x) = cause {
                    turns.entry(x).or_default().outgoing.push(n.key.as_str());
                }
            }
        }

        // For X→A→B and A→B→C, follow the old-only prefix through
        // the shared A→B to nominate B_old→C_new. In reverse import
        // order, follow the old-only suffix back to nominate X_new→A_old.
        let mut next = BTreeMap::<_, BTreeSet<_>>::new();
        for &(a, b) in &known {
            if by_id[a].owned || by_id[b].owned {
                continue;
            }
            if label
                .get(a)
                .zip(label.get(b))
                .is_some_and(|(&x, &y)| shared.contains(&(x, y)))
            {
                upstream.shared.entry(a).or_default().push(b);
                downstream.shared.entry(b).or_default().push(a);
            } else {
                upstream.ends.insert(b);
                downstream.ends.insert(a);
                next.entry(a).or_default().insert(b);
            }
        }
        // Different prefixes (or suffixes) on both reports can indicate
        // unrelated incidents. A common middle step is not enough.
        let turn = |id: &&str| label.get(id).and_then(|x| turns.get(x));
        upstream
            .ends
            .retain(|id| turn(id).is_some_and(|t| t.incoming.is_empty()));
        downstream
            .ends
            .retain(|id| turn(id).is_some_and(|t| t.outgoing.is_empty()));
        upstream.extend();
        downstream.extend();
        for (&id, x) in &label {
            let Some(t) = turns.get_mut(x) else { continue };
            if (t.incoming.is_empty() && !t.outgoing.is_empty() && upstream.ends.contains(id))
                || (t.outgoing.is_empty() && !t.incoming.is_empty() && downstream.ends.contains(id))
            {
                t.prior.insert(id);
            }
        }

        while let Some((&root, _)) = turns.first_key_value() {
            let mut pending = vec![root];
            let mut component = Vec::new();
            let mut hops = BTreeSet::new();
            let mut extended = false;
            while let Some(id) = pending.pop() {
                let Some(t) = turns.remove(id) else { continue };
                component.push(id);
                extended |= !t.incoming.is_empty() || !t.outgoing.is_empty();
                if !t.prior.is_empty() {
                    let mut prior = t.prior;
                    // Keep the single-point handoff when its unique old
                    // boundary has a successor in the authorized context.
                    let successors = prior
                        .first()
                        .filter(|_| {
                            prior.len() == 1 && t.adjacent.is_empty() && t.outgoing.is_empty()
                        })
                        .and_then(|id| next.remove(id));
                    let keys = if !t.outgoing.is_empty() {
                        t.outgoing
                    } else if let Some(successors) = successors {
                        prior = successors;
                        t.incoming.iter().map(|p| p.1).collect()
                    } else {
                        t.incoming.iter().map(|p| p.0).collect()
                    };
                    result.joins.push(Junction { keys, prior });
                }
                for (a, b) in t.adjacent {
                    if hops.insert((a, b)) {
                        pending.push(if a == id { b } else { a });
                    }
                }
            }
            if !extended {
                // Deduplicate an entire path only against a compatible
                // account. A known hop may describe an unrelated incident.
                if hops.iter().all(|p| {
                    choices[p].len() == 1
                        && known.contains(p)
                        && !excluded.contains(p.0)
                        && !excluded.contains(p.1)
                }) {
                    continue;
                }
                if let Some(ids) = existing_path(&hops, &choices, &known, by_id, &excluded) {
                    replacements.extend(ids);
                    continue;
                }
            }
            result.local.extend(component);
        }
        if !replacements.is_empty() {
            for item in by_text.values_mut() {
                if item.owned || result.contains(item.id.as_str()) {
                    continue;
                }
                if let Some(&replacement) = replacements.get(item.id.as_str()) {
                    *item = by_id[replacement];
                }
            }
        }
        Ok(result)
    }
}

// Prefer a single historical account with all the proposed hops. Never join
// unrelated A1 -> B1 and B2 -> C2 into an apparent repeat of A -> B -> C.
fn existing_path<'a>(
    hops: &BTreeSet<Hop<'a>>,
    choices: &BTreeMap<Hop<'a>, Vec<Hop<'a>>>,
    known: &BTreeSet<Hop<'a>>,
    by_id: &BTreeMap<&'a str, &'a OrganizerContextNode>,
    conflicts: &BTreeSet<&str>,
) -> Option<BTreeMap<&'a str, &'a str>> {
    let mut groups = BTreeMap::<&str, Vec<(Hop, Hop)>>::new();
    for &pair in hops {
        for &ids in &choices[&pair] {
            if conflicts.contains(ids.0) || conflicts.contains(ids.1) {
                continue;
            }
            let source = by_id[ids.1]
                .sources
                .first()
                .and_then(|s| s.split_once("#L"))
                .map_or(ids.1, |(path, _)| path);
            groups.entry(source).or_default().push((pair, ids));
        }
    }
    let mut matched = None;
    for group in groups.into_values().filter(|g| g.len() == hops.len()) {
        let mut ids = BTreeMap::new();
        for ((x, y), (a, b)) in group {
            ids.entry(x).or_insert(a);
            ids.entry(y).or_insert(b);
        }
        if !hops.iter().all(|(x, y)| {
            ids.get(x)
                .zip(ids.get(y))
                .is_some_and(|(&a, &b)| known.contains(&(a, b)))
        }) {
            continue;
        }
        // Two complete accounts are indistinguishable. Keep this report local.
        if matched.replace(ids).is_some() {
            return None;
        }
    }
    matched
}
