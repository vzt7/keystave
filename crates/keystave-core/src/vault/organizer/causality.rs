//! Check only the current, validated proposal. A path through the existing
//! graph could make an unrelated omission look like a refinement.
use std::collections::{BTreeMap, BTreeSet, HashMap};

use super::{OrganizerState, UpsertNodeInput};

struct Step {
    existing: bool,
    incoming: usize,
    effects: Vec<usize>,
}

// Only acyclic explanations can replace an existing direct cause. Kahn's
// algorithm leaves a cycle and the results depending on it out of the order.
// This includes feedback through new points, e.g. X -> A -> B -> C -> X.
fn causal_order(steps: &mut [Step]) -> Vec<usize> {
    let mut order: Vec<usize> = (0..steps.len())
        .filter(|&i| steps[i].incoming == 0)
        .collect();
    let mut cursor = 0;
    while cursor < order.len() {
        let next = order[cursor];
        cursor += 1;
        for edge in 0..steps[next].effects.len() {
            let effect = steps[next].effects[edge];
            steps[effect].incoming -= 1;
            if steps[effect].incoming == 0 {
                order.push(effect);
            }
        }
    }
    order
}

pub(super) fn accept_refinements(
    missing: &mut BTreeMap<&str, BTreeSet<&str>>,
    updates: &BTreeMap<String, Vec<UpsertNodeInput>>,
    sources: &BTreeMap<String, String>,
    state: &OrganizerState,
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
            incoming: 0,
            effects: Vec::new(),
        })
        .collect();
    for node in updates.values().flatten() {
        let Some(&effect) = ids.get(node.id.as_str()) else {
            continue;
        };
        for cause in &node.causes {
            if let Some(&parent) = ids.get(cause.as_str()) {
                steps[parent].effects.push(effect);
                steps[effect].incoming += 1;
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
            if steps[i].incoming == 0 && reached[i] != 0 {
                required.retain(|&cause| ids.get(cause).is_none_or(|&j| reached[i] & seed[j] == 0));
            }
            !required.is_empty()
        });
    }
}
