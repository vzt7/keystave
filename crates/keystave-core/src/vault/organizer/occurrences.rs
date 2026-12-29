//! A repeated sentence can belong to several events. Match directed hops
//! together, without treating a shared sentence as proof of a connection.
use std::collections::{BTreeMap, BTreeSet};

use super::{
    normalize_kind, OrganizerContextNode, OrganizerProposal, OrganizerState, Result, Vault,
};

type Hop<'a> = (&'a str, &'a str);

#[derive(Default)]
pub(super) struct Occurrences<'a> {
    local: BTreeSet<&'a str>,
    joins: Vec<Junction<'a>>,
}

// A crossing is only a potential continuation. Keep the local keys and
// prior IDs separate so ambiguous events cannot create an all-pairs batch.
struct Junction<'a> {
    keys: Vec<&'a str>,
    prior: BTreeSet<&'a str>,
}

impl Occurrences<'_> {
    pub(super) fn contains(&self, id: &str) -> bool {
        self.local.contains(id)
    }

    pub(super) fn review(&self, aliases: &BTreeMap<&str, String>, review: &mut BTreeSet<String>) {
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
    incoming: Option<&'a str>,
    outgoing: Vec<&'a str>,
    adjacent: Vec<Hop<'a>>,
    prior: BTreeSet<&'a str>,
}

impl Vault {
    pub(super) fn new_causal_occurrences<'a>(
        &self,
        proposal: &'a OrganizerProposal,
        by_text: &mut BTreeMap<(String, &str), &'a OrganizerContextNode>,
        context: &'a [OrganizerContextNode],
        state: &OrganizerState,
    ) -> Result<Occurrences<'a>> {
        let mut result = Occurrences::default();
        if !proposal
            .nodes
            .iter()
            .any(|n| n.edges.iter().any(|e| e.relation == "causes"))
        {
            return Ok(result);
        }
        let matches: BTreeMap<_, _> = proposal
            .nodes
            .iter()
            .filter_map(|n| {
                let item = by_text.get(&(normalize_kind(&n.kind), n.content.trim()))?;
                (!item.owned && !state.fingerprints.contains_key(&n.key))
                    .then_some((n.key.as_str(), item.id.as_str()))
            })
            .collect();
        if matches.is_empty() {
            return Ok(result);
        }

        // Only load edges touching exact matches in this lease. Query each
        // direction by its index, never pair up all equal-text candidates.
        let labels: BTreeSet<_> = matches.values().copied().collect();
        let by_id: BTreeMap<_, _> = context.iter().map(|n| (n.id.as_str(), n)).collect();
        let mut label = BTreeMap::new();
        for n in context.iter().filter(|n| !n.owned) {
            if let Some(first) = by_text.get(&(n.kind.clone(), &n.content)) {
                if labels.contains(first.id.as_str()) {
                    label.insert(n.id.as_str(), first.id.as_str());
                }
            }
        }
        let mut sql = self.db.connection().prepare_cached(
            "SELECT source_id,target_id FROM edges
             WHERE branch_id='main' AND polarity='positive' AND relation='CAUSES'
               AND source_id IN (SELECT value FROM json_each(?1))
             UNION ALL
             SELECT source_id,target_id FROM edges
             WHERE branch_id='main' AND polarity='positive' AND relation='CAUSES'
               AND target_id IN (SELECT value FROM json_each(?1))",
        )?;
        let mut rows = sql.query([serde_json::to_string(&label.keys().collect::<Vec<_>>())?])?;
        let mut known = BTreeSet::new();
        let mut choices = BTreeMap::<Hop, Vec<Hop>>::new();
        while let Some(row) = rows.next()? {
            let source: String = row.get(0)?;
            let target: String = row.get(1)?;
            let (Some(a), Some(b)) = (by_id.get(source.as_str()), by_id.get(target.as_str()))
            else {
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
        for n in &proposal.nodes {
            for e in n.edges.iter().filter(|e| e.relation == "causes") {
                let cause = matches.get(e.target.as_str()).copied();
                let effect = matches.get(n.key.as_str()).copied();
                if let (Some(x), Some(y)) = (cause, effect) {
                    if choices.contains_key(&(x, y)) {
                        turns.entry(x).or_default().adjacent.push((x, y));
                        turns.entry(y).or_default().adjacent.push((x, y));
                        continue;
                    }
                }
                if let Some(y) = effect {
                    if cause.is_none() && known.contains(&(e.target.as_str(), y)) {
                        continue;
                    }
                    turns.entry(y).or_default().incoming = Some(n.key.as_str());
                }
                if let Some(x) = cause {
                    turns.entry(x).or_default().outgoing.push(n.key.as_str());
                }
            }
        }

        // A shared endpoint alone only warrants a review if one chain
        // finishes there and another begins. Do not suggest a link between
        // unrelated chains merely because they have the same middle step.
        for &(a, b) in &known {
            if by_id[a].owned || by_id[b].owned {
                continue;
            }
            if let Some(t) = label.get(a).and_then(|x| turns.get_mut(x)) {
                if t.incoming.is_some() && t.outgoing.is_empty() {
                    t.prior.insert(b);
                }
            }
            if let Some(t) = label.get(b).and_then(|x| turns.get_mut(x)) {
                if t.incoming.is_none() && !t.outgoing.is_empty() {
                    t.prior.insert(b);
                }
            }
        }

        let mut replacements = BTreeMap::new();
        while let Some((&root, _)) = turns.first_key_value() {
            let mut pending = vec![root];
            let mut component = Vec::new();
            let mut hops = BTreeSet::new();
            let mut extended = false;
            while let Some(id) = pending.pop() {
                let Some(t) = turns.remove(id) else { continue };
                component.push(id);
                extended |= t.incoming.is_some() || !t.outgoing.is_empty();
                if !t.prior.is_empty() && t.adjacent.is_empty() {
                    let mut keys = t.outgoing;
                    keys.extend(t.incoming);
                    result.joins.push(Junction {
                        keys,
                        prior: t.prior,
                    });
                }
                for (a, b) in t.adjacent {
                    if hops.insert((a, b)) {
                        pending.push(if a == id { b } else { a });
                    }
                }
            }
            if !extended {
                if hops.iter().all(|p| known.contains(p)) {
                    continue;
                }
                if let Some(ids) = existing_path(&hops, &choices, &known, &by_id) {
                    replacements.extend(ids);
                    continue;
                }
            }
            result.local.extend(component);
        }
        if !replacements.is_empty() {
            for item in by_text.values_mut() {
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
) -> Option<BTreeMap<&'a str, &'a str>> {
    let mut groups = BTreeMap::<&str, Vec<(Hop, Hop)>>::new();
    for &pair in hops {
        for &ids in &choices[&pair] {
            let source = by_id[ids.1]
                .sources
                .first()
                .and_then(|s| s.split_once("#L"))
                .map_or(ids.1, |(path, _)| path);
            groups.entry(source).or_default().push((pair, ids));
        }
    }
    for group in groups.into_values().filter(|g| g.len() >= hops.len()) {
        let mut ids = BTreeMap::new();
        for ((x, y), (a, b)) in group {
            ids.entry(x).or_insert(a);
            ids.entry(y).or_insert(b);
        }
        if hops.iter().all(|(x, y)| {
            ids.get(x)
                .zip(ids.get(y))
                .is_some_and(|(&a, &b)| known.contains(&(a, b)))
        }) {
            return Some(ids);
        }
    }
    None
}
