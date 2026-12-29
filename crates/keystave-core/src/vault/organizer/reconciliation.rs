//! Preserve independently supported local hops on partial updates.
use super::UpsertNodeInput;
use std::collections::{BTreeMap, BTreeSet};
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
