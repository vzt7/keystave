//! Check only the current, validated proposal. A path through the existing
//! graph could make an unrelated omission look like a refinement.
use std::collections::{BTreeMap, BTreeSet, HashMap};

use super::{Cases, OrganizerState, UpsertNodeInput};

struct Step {
    existing: bool,
    parents: Vec<usize>,
    cyclic: bool,
    effects: Vec<usize>,
}

// Iterative Kosaraju traversal avoids recursion on long chains. Exclude
// the members of a feedback loop, not every descendant of the loop.
// Reverse finishing order still orders all remaining acyclic paths.
fn causal_order(steps: &mut [Step]) -> Vec<usize> {
    let mut order = Vec::with_capacity(steps.len());
    let mut seen = vec![false; steps.len()];
    let mut stack = Vec::new();
    for root in 0..steps.len() {
        if seen[root] {
            continue;
        }
        seen[root] = true;
        stack.push((root, 0));
        while let Some((at, next)) = stack.last_mut() {
            if let Some(&child) = steps[*at].effects.get(*next) {
                *next += 1;
                if !seen[child] {
                    seen[child] = true;
                    stack.push((child, 0));
                }
            } else {
                order.push(*at);
                stack.pop();
            }
        }
    }
    order.reverse();
    seen.fill(false);
    let mut component = Vec::new();
    for &root in &order {
        if seen[root] {
            continue;
        }
        component.clear();
        component.push(root);
        seen[root] = true;
        let mut cursor = 0;
        while cursor < component.len() {
            for &parent in &steps[component[cursor]].parents {
                if !seen[parent] {
                    seen[parent] = true;
                    component.push(parent);
                }
            }
            cursor += 1;
        }
        if component.len() > 1 {
            for &i in &component {
                steps[i].cyclic = true;
            }
        }
    }
    order.retain(|&i| !steps[i].cyclic);
    order
}

pub(super) fn accept_refinements(
    missing: &mut BTreeMap<&str, BTreeSet<&str>>,
    updates: &BTreeMap<String, Vec<UpsertNodeInput>>,
    sources: &BTreeMap<String, String>,
    state: &OrganizerState,
    cases: &Cases,
) {
    // A mass omission or downgrade without any new steps needs no traversal.
    if !updates
        .values()
        .flatten()
        .any(|node| !node.causes.is_empty() && !state.fingerprints.contains_key(&node.id))
    {
        return;
    }
    // Only a cited, local point can serve as either endpoint or intermediate.
    let ids: HashMap<_, _> = sources
        .keys()
        .enumerate()
        .map(|(i, id)| (id.as_str(), i))
        .collect();
    let mut steps: Vec<_> = sources
        .keys()
        .map(|id| Step {
            existing: state.fingerprints.contains_key(id),
            parents: Vec::new(),
            cyclic: false,
            effects: Vec::new(),
        })
        .collect();
    let revised: HashMap<_, _> = updates
        .values()
        .flatten()
        .map(|n| (n.id.as_str(), n))
        .collect();
    // sources contains only local, cited IDs resolved by this proposal.
    // A cited but unchanged point isn't in the write set. Its confirmed
    // incoming edges still participate in cycle detection.
    for (&id, &effect) in &ids {
        let mut connect = |cause: &str| {
            if let Some(&parent) = ids.get(cause) {
                steps[parent].effects.push(effect);
                steps[effect].parents.push(parent);
            }
        };
        if let Some(update) = revised.get(id) {
            for cause in &update.causes {
                connect(cause);
            }
        } else if let Some((_, old)) = cases.nodes.get(id) {
            for group in &old.edge_groups {
                if group.relation == crate::EdgeRelation::Causes {
                    for cause in &group.target_ids {
                        connect(cause);
                    }
                }
            }
        }
    }

    // Carry up to 64 missing causes together along each shared path. Keep
    // one reachability mask per node, avoiding a walk per effect or a dense
    // transitive closure when a note has many independent causes.
    let order = causal_order(&mut steps);
    let roots: BTreeSet<_> = missing
        .values()
        .flatten()
        .filter_map(|&id| ids.get(id).copied())
        .collect();
    let roots: Vec<_> = roots.into_iter().collect();
    let mut seed = vec![0u64; steps.len()];
    let mut reached = vec![0u64; steps.len()];
    for batch in roots.chunks(u64::BITS as usize) {
        seed.fill(0);
        reached.fill(0);
        for (bit, &root) in batch.iter().enumerate() {
            seed[root] = 1 << bit;
        }
        for &i in &order {
            // An old ID can start or end a refinement, never bridge it.
            let bits = if steps[i].existing {
                seed[i]
            } else {
                reached[i]
            };
            if bits == 0 {
                continue;
            }
            for &effect in &steps[i].effects {
                if !steps[i].existing || !steps[effect].existing {
                    reached[effect] |= bits;
                }
            }
        }
        missing.retain(|&effect, required| {
            let Some(&i) = ids.get(effect) else {
                return true;
            };
            if !steps[i].cyclic && reached[i] != 0 {
                required.retain(|&cause| ids.get(cause).is_none_or(|&j| reached[i] & seed[j] == 0));
            }
            !required.is_empty()
        });
    }
}
