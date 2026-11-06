//! The calendar dates Keystave stamps on a write that names none.

/// Today's date on the user's local calendar as `YYYY-MM-DD`, the granularity of the `@YYYY-MM-DD`
/// tokens and `(falsified @…)` modifiers in case Markdown. Local rather than UTC so an evening
/// write carries the day the user is living in.
pub fn local_today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

/// The transaction time (`recorded_at`) a write gives a node.
///
/// - `given`: what the caller sent; a non-blank value always wins (backfilling history).
/// - `existing`: `None` when the node is new, `Some(previous)` when the write rewrites it, where
///   `previous` is its recorded date (`None` for a node that predates recorded dates and falls
///   back to its event time).
///
/// A new node is recorded today. A rewrite keeps the date the node was first recorded, so a
/// reworded node does not vanish from snapshots taken before the rewrite.
pub fn resolve_recorded_at(
    given: Option<String>,
    existing: Option<Option<String>>,
) -> Option<String> {
    match given.filter(|s| !s.trim().is_empty()) {
        Some(date) => Some(date),
        None => match existing {
            Some(previous) => previous,
            None => Some(local_today()),
        },
    }
}
