//! Evidence equivalence is only for causal replay. Leases, external moves
//! and link review continue to require the exact source bytes.
use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde::{Deserialize, Serialize};

use super::{fingerprint, invalid, Cases, OrganizerResult, OrganizerState, Result, Vault};
use crate::vault::source_line_bounds;

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub(super) struct Evidence {
    digest: String,
    // Nonblank line counts at citation boundaries, only where they differ
    // from physical line numbers. Never serialize a map of the whole file.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    counts: BTreeMap<usize, usize>,
    // Share a single stamp across all points that cite the same passage.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    passages: BTreeMap<String, Passage>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
struct Passage {
    first: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rest: Option<String>,
    // Older stamps stored literal punctuation and cannot prove uniqueness
    // in the original note. They can still verify the original position.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    unique: Option<bool>,
}

impl Passage {
    fn matches(&self, lines: &[&str]) -> bool {
        let current = self.unique.is_some();
        self.first
            == blake3::hash(passage_line(lines[0], current).as_bytes())
                .to_hex()
                .as_str()
            && match &self.rest {
                Some(rest) => lines.len() > 1 && *rest == normalized_digest(&lines[1..], current),
                None => lines.len() == 1,
            }
    }
}

// A Chinese sentence split can change the separator without changing the
// cited event. Preserve questions, negations, numbers and all other marks.
fn passage_line(line: &str, current: bool) -> Cow<'_, str> {
    if !current || !line.contains('，') {
        return Cow::Borrowed(line);
    }
    let mut normalized = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        let separator = ch == '，'
            && !normalized.is_empty()
            && chars.peek().is_some()
            && !(normalized.ends_with(|c: char| c.is_ascii_digit())
                && chars.peek().is_some_and(char::is_ascii_digit));
        normalized.push(if separator { '。' } else { ch });
    }
    Cow::Owned(normalized)
}

fn normalized_digest(lines: &[&str], punctuation: bool) -> String {
    let mut hash = blake3::Hasher::new();
    for line in lines {
        hash.update(passage_line(line, punctuation).as_bytes());
        hash.update(b"\n");
    }
    hash.finalize().to_hex().to_string()
}

// Index a repeated heading's complete passages once per cited length. A
// template with thousands of identical headings needs no scan per citation.
#[derive(Default)]
struct Positions {
    starts: HashMap<blake3::Hash, Vec<usize>>,
    tails: HashMap<(blake3::Hash, usize), HashMap<String, Option<usize>>>,
}

impl Positions {
    fn unique(&mut self, text: &[&str], stamp: &Passage, len: usize) -> Option<usize> {
        if self.starts.is_empty() {
            for (i, line) in text.iter().enumerate() {
                let head = blake3::hash(passage_line(line, true).as_bytes());
                self.starts.entry(head).or_default().push(i);
            }
        }
        let head = blake3::Hash::from_hex(&stamp.first).ok()?;
        let starts = self.starts.get(&head)?;
        if let [at] = starts.as_slice() {
            // The caller always checks the complete passage at this position.
            return Some(*at);
        }
        let rest = stamp.rest.as_ref()?;
        let matches = self.tails.entry((head, len)).or_insert_with(|| {
            let mut matches = HashMap::new();
            for &start in starts {
                if let Some(tail) = text.get(start + 1..start.saturating_add(len)) {
                    matches
                        .entry(normalized_digest(tail, true))
                        .and_modify(|at| *at = None)
                        .or_insert(Some(start));
                }
            }
            matches
        });
        *matches.get(rest)?
    }
}

pub(super) struct Verified {
    pub same_note: bool,
    pub citations: BTreeMap<String, String>,
}

pub(super) struct SourceLines<'a> {
    text: Vec<&'a str>,
    digest: String,
    nonblank: Vec<usize>,
}

impl<'a> SourceLines<'a> {
    pub(super) fn new(lines: &[&'a str]) -> Self {
        let mut text = Vec::new();
        let mut nonblank = Vec::new();
        for (i, line) in lines.iter().enumerate() {
            let trimmed = line.trim();
            if !trimmed.is_empty() {
                nonblank.push(i + 1);
                text.push(trimmed);
            }
        }
        Self {
            digest: normalized_digest(&text, false),
            text,
            nonblank,
        }
    }

    pub(super) fn verify(
        &self,
        old: &OrganizerState,
        cases: &Cases,
        path: &str,
        raw_digest: &str,
        lines: &[&str],
    ) -> Result<Verified> {
        let exact = raw_digest == old.source_digest;
        let same_note = exact
            || (!old.fingerprints.is_empty()
                && match &old.evidence {
                    Some(ev) => ev.digest == self.digest,
                    None => legacy_line_endings(lines, &old.source_digest),
                });
        let mut citations = BTreeMap::new();
        let mut matched = BTreeMap::new();
        if let Some(ev) = old
            .evidence
            .as_ref()
            .filter(|ev| !same_note && !ev.passages.is_empty())
        {
            let mut positions = Positions::default();
            for (range, stamp) in &ev.passages {
                let span = ev.ordinals(range)?;
                let Some(len) = span.end.checked_sub(span.start).filter(|n| *n > 0) else {
                    continue;
                };
                // A correction to one of two identical accounts leaves just
                // one copy. Only move a passage unique in *both* versions.
                let matches = |span| self.text.get(span).is_some_and(|s| stamp.matches(s));
                let location = if matches(span.clone()) {
                    span
                } else if stamp.unique == Some(true) {
                    let Some(at) = positions.unique(&self.text, stamp, len) else {
                        continue;
                    };
                    let found = at..at.saturating_add(len);
                    if !matches(found.clone()) {
                        continue;
                    }
                    found
                } else {
                    continue;
                };
                matched.insert(range.as_str(), self.physical(location)?);
            }
        }
        for (id, (_, node)) in &cases.nodes {
            if old.omitted.contains(id) {
                continue;
            }
            let range = anchor(&node.sources[0])?;
            let location = if same_note {
                match &old.evidence {
                    Some(ev) if !exact => self.physical(ev.ordinals(range)?)?,
                    None if !exact => {
                        // Legacy matching only moves trailing whitespace.
                        // A range that included the deleted blank suffix must shrink.
                        let (start, end) = source_line_bounds(range, usize::MAX)?;
                        if end > lines.len() {
                            let first = self.nonblank.partition_point(|&n| n < start);
                            self.physical(first..self.nonblank.len())?
                        } else {
                            range.to_owned()
                        }
                    }
                    _ => range.to_owned(),
                }
            } else if let Some(found) = matched.get(range) {
                found.clone()
            } else {
                continue;
            };
            citations.insert(id.clone(), format!("{path}#{location}"));
        }
        Ok(Verified {
            same_note,
            citations,
        })
    }

    pub(super) fn checkpoint(self, cases: &Cases, omitted: &BTreeSet<String>) -> Result<Evidence> {
        let mut counts = BTreeMap::new();
        let mut passages = BTreeMap::new();
        let mut positions = Positions::default();
        for (id, (_, node)) in &cases.nodes {
            if omitted.contains(id) {
                continue;
            }
            let range = anchor(&node.sources[0])?;
            if passages.contains_key(range) {
                continue;
            }
            let (start, end) = source_line_bounds(range, usize::MAX)?;
            let before = self.nonblank.partition_point(|&n| n < start);
            let through = self.nonblank.partition_point(|&n| n <= end);
            let lines = self
                .text
                .get(before..through)
                .filter(|v| !v.is_empty())
                .ok_or_else(|| invalid("unverified passage"))?;
            let mut stamp = Passage {
                first: blake3::hash(passage_line(lines[0], true).as_bytes())
                    .to_hex()
                    .to_string(),
                rest: (lines.len() > 1).then(|| normalized_digest(&lines[1..], true)),
                unique: None,
            };
            stamp.unique = Some(positions.unique(&self.text, &stamp, lines.len()).is_some());
            passages.insert(range.to_owned(), stamp);
            for (line, count) in [(start - 1, before), (end, through)] {
                if line != count {
                    counts.insert(line, count);
                }
            }
        }
        Ok(Evidence {
            digest: self.digest,
            counts,
            passages,
        })
    }

    fn physical(&self, span: std::ops::Range<usize>) -> Result<String> {
        let rows = self
            .nonblank
            .get(span)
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

impl Evidence {
    fn ordinals(&self, range: &str) -> Result<std::ops::Range<usize>> {
        let (start, end) = source_line_bounds(range, usize::MAX)?;
        let count = |n| self.counts.get(&n).copied().unwrap_or(n);
        Ok(count(start - 1)..count(end))
    }
}

fn anchor(source: &str) -> Result<&str> {
    source
        .rsplit_once('#')
        .map(|(_, range)| range)
        .ok_or_else(|| invalid("missing source anchor"))
}

// Older checkpoints have only a raw digest. Try common line endings,
// up to eight trailing breaks, and common editor whitespace suffixes.
// Hash the body once per convention, reusing the prefix for each suffix.
pub(super) fn legacy_line_endings(lines: &[&str], prior: &str) -> bool {
    let Some(last) = lines.iter().rposition(|line| !line.trim().is_empty()) else {
        return false;
    };
    for prefix in ["", "\u{feff}"] {
        for ending in ["\n", "\r\n"] {
            let mut hash = blake3::Hasher::new();
            hash.update(prefix.as_bytes());
            for line in &lines[..last] {
                hash.update(line.as_bytes());
                hash.update(ending.as_bytes());
            }
            let body = lines[last].trim_end();
            hash.update(body.as_bytes());
            let suffix = &lines[last][body.len()..];
            for pad in [suffix, "", " ", "  ", "\t"] {
                // Editors can use a different convention at EOF than
                // earlier in the file. Bound work even on all-blank tails.
                for last_break in [b"\n".as_slice(), b"\r\n".as_slice()] {
                    let mut trial = hash.clone();
                    trial.update(pad.as_bytes());
                    for _ in 0..=8 {
                        if trial.finalize().to_hex().as_str() == prior {
                            return true;
                        }
                        trial.update(last_break);
                    }
                }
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
        lines: SourceLines<'_>,
        verified: &Verified,
    ) -> Result<()> {
        if self.state.path != path || self.state.source_digest != source_digest {
            let mut updates = BTreeMap::<String, Vec<_>>::new();
            for (case, original) in cases.nodes.values() {
                let range = anchor(&original.sources[0])?;
                let citation = verified
                    .citations
                    .get(&original.id)
                    .cloned()
                    .unwrap_or_else(|| format!("{path}#{range}"));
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

impl Verified {
    // IDs and an unchanged edge are insufficient if its labels trade
    // places, collapse or change to other events in the same passage.
    // Restrict literal substitution checks to extractive labels. A normal
    // paraphrase need not contain the previous label verbatim.
    pub(super) fn protect_identities(
        &self,
        cases: &Cases,
        updates: &BTreeMap<String, Vec<super::UpsertNodeInput>>,
        lines: &[&str],
        retained: &mut BTreeSet<String>,
    ) -> Result<()> {
        let mut edits = HashMap::new();
        for update in updates.values().flatten() {
            let Some(citation) = self.citations.get(&update.id) else {
                continue;
            };
            let old = &cases.nodes[&update.id].1;
            if old.content == update.content {
                continue;
            }
            let (start, end) = source_line_bounds(anchor(citation)?, lines.len())?;
            let cited = &lines[start - 1..end];
            let literal = |text: &str| cited.iter().any(|line| line.contains(text));
            let substituted = !old.content.contains(&update.content)
                && !update.content.contains(&old.content)
                && literal(&old.content)
                && literal(&update.content);
            edits.insert(update.id.as_str(), (update.content.as_str(), substituted));
        }
        if edits.is_empty() {
            return Ok(());
        }
        let label = |node: &'_ super::AstNode| edits.get(node.id.as_str()).copied();
        for (effect, (_, to)) in &cases.nodes {
            if !self.citations.contains_key(effect) {
                continue;
            }
            let new_to = label(to);
            for target in to
                .edge_groups
                .iter()
                .filter(|g| g.relation == crate::EdgeRelation::Causes)
                .flat_map(|g| &g.target_ids)
            {
                if !self.citations.contains_key(target) {
                    continue;
                }
                let from = &cases.nodes[target].1;
                let new_from = label(from);
                if new_from.is_none() && new_to.is_none() {
                    continue;
                }
                let (a, changed_a) = new_from.unwrap_or((&from.content, false));
                let (b, changed_b) = new_to.unwrap_or((&to.content, false));
                if changed_a
                    || changed_b
                    || (from.content != to.content
                        && (a == b || a == to.content || b == from.content))
                {
                    retained.insert(target.clone());
                    retained.insert(effect.clone());
                }
            }
        }
        Ok(())
    }
}
