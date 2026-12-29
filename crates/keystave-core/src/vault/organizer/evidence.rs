//! Evidence equivalence is only for causal replay. Leases, external moves
//! and link review continue to require the exact source bytes.
use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::{fingerprint, invalid, Cases, OrganizerResult, Result, Vault};
use crate::vault::source_line_bounds;

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub(super) struct Evidence {
    digest: String,
    // Nonblank line counts at citation boundaries, only where they differ
    // from physical line numbers. Never serialize a map of the whole file.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    counts: BTreeMap<usize, usize>,
}

pub(super) struct SourceLines {
    digest: String,
    nonblank: Vec<usize>,
}

impl SourceLines {
    pub(super) fn new(lines: &[&str]) -> Self {
        let mut hasher = blake3::Hasher::new();
        let mut nonblank = Vec::new();
        for (i, line) in lines.iter().enumerate() {
            let text = line.trim();
            if !text.is_empty() {
                nonblank.push(i + 1);
                hasher.update(text.as_bytes());
                hasher.update(b"\n");
            }
        }
        Self {
            digest: hasher.finalize().to_hex().to_string(),
            nonblank,
        }
    }

    pub(super) fn matches(&self, old: &Evidence) -> bool {
        self.digest == old.digest
    }

    pub(super) fn checkpoint(self, cases: &Cases, omitted: &BTreeSet<String>) -> Result<Evidence> {
        let mut counts = BTreeMap::new();
        for (id, (_, node)) in &cases.nodes {
            if omitted.contains(id) {
                continue;
            }
            let range = anchor(&node.sources[0])?;
            let (start, end) = source_line_bounds(range, usize::MAX)?;
            for line in [start - 1, end] {
                let count = self.nonblank.partition_point(|&n| n <= line);
                if line != count {
                    counts.insert(line, count);
                }
            }
        }
        Ok(Evidence {
            digest: self.digest,
            counts,
        })
    }

    // Match the same ordered nonblank lines without trusting the rejected
    // proposal. A range can include leading or trailing blank lines.
    fn translate(&self, old: &Evidence, range: &str) -> Result<String> {
        let (start, end) = source_line_bounds(range, usize::MAX)?;
        let count = |n| old.counts.get(&n).copied().unwrap_or(n);
        let rows = self
            .nonblank
            .get(count(start - 1)..count(end))
            .filter(|rows| !rows.is_empty())
            .ok_or_else(|| invalid("unverified citation range"))?;
        let (start, end) = (rows[0], rows[rows.len() - 1]);
        Ok(if start == end {
            format!("L{start}")
        } else {
            format!("L{start}-L{end}")
        })
    }
}

fn anchor(source: &str) -> Result<&str> {
    source
        .rsplit_once('#')
        .map(|(_, range)| range)
        .ok_or_else(|| invalid("missing source anchor"))
}

// Older checkpoints have only a raw digest. Compare a bounded set of
// newline conventions, with or without BOM and a final newline.
pub(super) fn legacy_line_endings(lines: &[&str], prior: &str) -> bool {
    let Some(last) = lines.iter().rposition(|line| !line.trim().is_empty()) else {
        return false;
    };
    for prefix in ["", "\u{feff}"] {
        for ending in ["\n", "\r\n"] {
            let mut hash = blake3::Hasher::new();
            hash.update(prefix.as_bytes());
            for (i, line) in lines[..=last].iter().enumerate() {
                if i > 0 {
                    hash.update(ending.as_bytes());
                }
                hash.update(line.as_bytes());
            }
            if hash.finalize().to_hex().as_str() == prior
                || hash.update(ending.as_bytes()).finalize().to_hex().as_str() == prior
            {
                return true;
            }
        }
    }
    false
}

impl OrganizerResult {
    // On a held replay the only allowed changes are verified path and
    // line moves. Never copy a field from the rejected proposal.
    pub(super) fn refresh_citations(
        &mut self,
        vault: &mut Vault,
        cases: &mut Cases,
        path: &str,
        source_digest: String,
        lines: SourceLines,
    ) -> Result<()> {
        if self.state.path != path || self.state.source_digest != source_digest {
            let mut updates = BTreeMap::<String, Vec<_>>::new();
            for (case, original) in cases.nodes.values() {
                let range = anchor(&original.sources[0])?;
                let citation = match &self.state.evidence {
                    Some(old)
                        if self.state.source_digest != source_digest
                            && !self.state.omitted.contains(&original.id) =>
                    {
                        format!("{path}#{}", lines.translate(old, range)?)
                    }
                    _ => format!("{path}#{range}"),
                };
                if citation != original.sources[0] {
                    let mut prior = original.to_upsert_node_input();
                    prior.sources = vec![citation];
                    updates.entry(case.clone()).or_default().push(prior);
                }
            }
            if !updates.is_empty() {
                self.mutation_id = cases.write(vault, updates, false)?;
                for (id, (case, node)) in &cases.nodes {
                    let hash = fingerprint(node, path, case)?
                        .ok_or_else(|| invalid("unverified citation update"))?;
                    self.state.fingerprints.insert(id.clone(), hash);
                }
            }
        }
        self.state.path = path.to_owned();
        self.state.source_digest = source_digest;
        self.state.evidence = Some(lines.checkpoint(cases, &self.state.omitted)?);
        Ok(())
    }
}
