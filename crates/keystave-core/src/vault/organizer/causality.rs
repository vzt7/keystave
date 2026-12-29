//! Check only the current, validated proposal. A path through the existing
//! graph could make an unrelated omission look like a refinement.
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use super::{OrganizerState, UpsertNodeInput};

pub(super) fn accept_refinements(
    missing: &mut BTreeMap<&str, BTreeSet<&str>>,
    updates: &BTreeMap<String, Vec<UpsertNodeInput>>,
    sources: &BTreeMap<String, String>,
    state: &OrganizerState,
) {
    // Unmodified points cannot introduce new intermediates. Index only
    // changed results and new steps, and only when a direct hop is missing.
    let causes: HashMap<_, _> = updates
        .values()
        .flatten()
        .filter(|n| !n.causes.is_empty())
        .map(|n| (n.id.as_str(), n.causes.as_slice()))
        .collect();

    // Walk backwards from a result once for all its missing causes. Stop
    // at each old ID. Every internal step must be new and cited here.
    let mut seen = HashSet::new();
    let mut pending = Vec::new();
    missing.retain(|&effect, required| {
        let Some(direct) = causes.get(effect) else {
            return true;
        };
        seen.clear();
        pending.extend(
            direct
                .iter()
                .map(String::as_str)
                .filter(|id| !state.fingerprints.contains_key(*id)),
        );
        while let Some(id) = pending.pop() {
            if seen.insert(id) && !state.fingerprints.contains_key(id) {
                if let Some(parents) = causes.get(id) {
                    pending.extend(parents.iter().map(String::as_str));
                }
            }
        }
        if seen.contains(effect) {
            return true;
        }
        required.retain(|&cause| {
            !seen.contains(cause)
                || !sources.contains_key(cause)
                || causes
                    .get(cause)
                    .is_some_and(|parents| parents.iter().any(|id| id == effect))
        });
        !required.is_empty()
    });
}
