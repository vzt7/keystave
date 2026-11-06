//! The calendar date Keystave stamps on a write that names none.

/// Today's date on the user's local calendar as `YYYY-MM-DD`, the granularity of the `@YYYY-MM-DD`
/// tokens and `(falsified @…)` modifiers in case Markdown. Local rather than UTC so an evening
/// write carries the day the user is living in.
pub fn local_today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}
