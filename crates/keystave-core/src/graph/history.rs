//! Day-level historical projection shared by recall and the canvas. Uses the dates and edges
//! present in the graph, without attempting to restore previous versions of node text or edges.

use std::collections::{HashMap, VecDeque};
use std::ops::Range;

use serde::{Deserialize, Serialize};

use super::{GraphDb, DETERMINISTIC_EPOCH};
use crate::ast::NodeStatus;
use crate::error::Result;

/// The calendar day as written, including for timestamps with an explicit offset. Converting to
/// the reader's timezone would change the history when opening a project on another machine.
fn day(value: &str) -> &str {
    let value = value.trim();
    value.get(..10).unwrap_or(value)
}

fn known_since<'a>(event_time: Option<&'a str>, recorded_at: &'a str) -> &'a str {
    let recorded = if recorded_at.trim() == DETERMINISTIC_EPOCH {
        ""
    } else {
        day(recorded_at)
    };
    recorded.max(day(event_time.unwrap_or_default()))
}

pub(crate) fn is_visible_at_time(
    as_of_time: Option<&str>,
    event_time: Option<&str>,
    recorded_at: &str,
) -> bool {
    let at = day(as_of_time.unwrap_or_default());
    at.is_empty() || known_since(event_time, recorded_at) <= at
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatusChange {
    pub day: String,
    pub status: NodeStatus,
}

pub(crate) fn status_at<'a>(
    as_of_time: Option<&str>,
    live: &'a str,
    changes: &[StatusChange],
    invalidated_at: Option<&str>,
) -> &'a str {
    let at = day(as_of_time.unwrap_or_default());
    if at.is_empty() {
        return live;
    }
    // A scene serialized before status_changes can still describe a directly dated root.
    if changes.is_empty() {
        return match invalidated_at.map(day) {
            Some(inv) if !inv.is_empty() && inv <= at => "falsified",
            _ => "active",
        };
    }
    let n = changes.partition_point(|c| c.day.as_str() <= at);
    changes[..n].last().map_or("active", |c| c.status.as_str())
}

#[derive(Default)]
pub(crate) struct StatusHistory(HashMap<String, Vec<StatusChange>>);

impl StatusHistory {
    pub(super) fn status<'a>(&self, id: &str, as_of_time: Option<&str>, live: &'a str) -> &'a str {
        let changes = self.0.get(id).map(Vec::as_slice).unwrap_or_default();
        status_at(as_of_time, live, changes, None)
    }

    pub(crate) fn take(&mut self, id: &str) -> Vec<StatusChange> {
        self.0.remove(id).unwrap_or_default()
    }
}

struct NodeDates {
    id: String,
    known: String,
    invalidated: Option<String>,
    revalidated: Option<String>,
}

// Greater than any ISO calendar day. Each stale interval is half-open [start, end).
const OPEN_END: &str = "~";

/// Union overlapping or adjacent intervals. A covered interval must not propagate again, even
/// when there is a cycle in the dependency graph.
fn add_interval<'a>(intervals: &mut Vec<Range<&'a str>>, mut new: Range<&'a str>) -> bool {
    if intervals
        .iter()
        .any(|old| old.start <= new.start && old.end >= new.end)
    {
        return false;
    }
    intervals.retain(|old| {
        if old.end < new.start || new.end < old.start {
            return true;
        }
        new.start = new.start.min(old.start);
        new.end = new.end.max(old.end);
        false
    });
    intervals.push(new);
    true
}

impl GraphDb {
    /// Include the whole branch, even folded or out-of-scope nodes that can carry a cascade.
    pub(crate) fn status_history(&self, branch: &str) -> Result<StatusHistory> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT id, event_time, recorded_at, invalidated_at, revalidated_at
             FROM nodes WHERE branch_id = ?1
             AND EXISTS (SELECT 1 FROM nodes WHERE branch_id = ?1 AND invalidated_at IS NOT NULL)",
        )?;
        let nodes = stmt
            .query_map([branch], |row| {
                let event = row.get::<_, Option<String>>(1)?;
                let recorded = row.get::<_, String>(2)?;
                Ok(NodeDates {
                    id: row.get(0)?,
                    known: known_since(event.as_deref(), &recorded).to_owned(),
                    invalidated: row
                        .get::<_, Option<String>>(3)?
                        .filter(|s| !s.trim().is_empty()),
                    revalidated: row.get(4)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut queue = VecDeque::new();
        for (idx, node) in nodes.iter().enumerate() {
            if let Some(inv) = node.invalidated.as_deref() {
                queue.push_back((idx, day(inv).max(&node.known)..OPEN_END));
            }
        }
        if queue.is_empty() {
            return Ok(StatusHistory::default());
        }

        let indices: HashMap<_, _> = nodes
            .iter()
            .enumerate()
            .map(|(i, n)| (n.id.as_str(), i))
            .collect();
        let mut downstream = vec![Vec::new(); nodes.len()];
        let mut stmt = self.conn.prepare_cached(
            "SELECT source_id, target_id, relation FROM edges WHERE branch_id = ?1
             AND polarity = 'positive' AND relation IN ('CAUSES', 'SUPPORTS', 'DEPENDS_ON')",
        )?;
        let mut rows = stmt.query([branch])?;
        while let Some(row) = rows.next()? {
            let (Some(&source), Some(&target)) = (
                indices.get(row.get_ref(0)?.as_str().unwrap_or_default()),
                indices.get(row.get_ref(1)?.as_str().unwrap_or_default()),
            ) else {
                continue;
            };
            if row.get_ref(2)?.as_str() == Ok("DEPENDS_ON") {
                downstream[target].push(source);
            } else {
                downstream[source].push(target);
            }
        }

        // Propagate only the dates when a dependency was known and still carried the cascade.
        // An undated revalidation blocks all incoming intervals. A later direct falsification
        // supersedes stale and propagates independently from its own root.
        let mut intervals = vec![Vec::new(); nodes.len()];
        while let Some((source, window)) = queue.pop_front() {
            for &target in &downstream[source] {
                let node = &nodes[target];
                let start = window.start.max(&node.known);
                let end = window
                    .end
                    .min(node.revalidated.as_deref().map_or(OPEN_END, day))
                    .min(node.invalidated.as_deref().map_or(OPEN_END, day));
                if start < end && add_interval(&mut intervals[target], start..end) {
                    queue.push_back((target, start..end));
                }
            }
        }

        let mut history = StatusHistory::default();
        for (node, mut windows) in nodes.iter().zip(intervals) {
            let invalidated = node.invalidated.as_deref().map(day);
            if windows.is_empty() && invalidated.is_none() {
                continue;
            }
            windows.sort_unstable_by_key(|w| w.start);
            let changes = history.0.entry(node.id.clone()).or_default();
            for window in windows {
                changes.push(StatusChange {
                    day: window.start.to_owned(),
                    status: NodeStatus::Stale,
                });
                if window.end != OPEN_END && Some(window.end) != invalidated {
                    changes.push(StatusChange {
                        day: window.end.to_owned(),
                        status: NodeStatus::Active,
                    });
                }
            }
            if let Some(inv) = invalidated {
                changes.push(StatusChange {
                    day: inv.max(&node.known).to_owned(),
                    status: NodeStatus::Falsified,
                });
            }
        }
        Ok(history)
    }
}
