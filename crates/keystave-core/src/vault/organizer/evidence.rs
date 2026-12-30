//! Evidence equivalence is only for causal replay. Leases, external moves
//! and link review continue to require the exact source bytes.
use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde::{Deserialize, Serialize};

use super::{fingerprint, invalid, Cases, OrganizerResult, OrganizerState, Result, Vault};
use crate::ast::{compact_spacing, is_han, summary_text};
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
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    ranges: BTreeMap<String, String>,
    // Only an authenticated decision can seed a missing observation.
    // Keep it across re-extractions, keyed by the original pair and stamp.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    reviewed_observations: BTreeMap<String, Option<String>>,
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
    // A repeated account is bound to its section, even at the old line number.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    section: Option<String>,
    // The rarest line is only a lookup key. Always verify the full passage.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    landmark: Option<(usize, String)>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    revision: Option<String>,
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
pub(super) fn passage_line(line: &str, current: bool) -> Cow<'_, str> {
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

impl OrganizerState {
    /// Digest of the cited evidence, independent of its physical line numbers.
    /// Missing for an omitted point or a pre-index checkpoint.
    pub fn passage_revision(&self, id: &str) -> Option<&str> {
        self.evidence.as_ref()?.revision(id)
    }

    fn original_observation(&self, effect: &str, cause: &str, stamp: &str) -> Option<&str> {
        let evidence = self.evidence.as_ref()?;
        if let Some(revision) = evidence
            .reviewed_observations
            .get(&observation_key(effect, cause, stamp))
        {
            return revision.as_deref();
        }
        // Old writers discarded the undo nomination on a changed extraction.
        // Without it the latest passage could already be a replacement.
        let original = self
            .undo_nominations
            .get(effect)?
            .iter()
            .any(|r| r.effect == effect && r.cause == cause && !r.suspended);
        (original && self.pending_undo.contains_key(effect)).then(|| evidence.revision(effect))?
    }
}

fn observation_key(effect: &str, cause: &str, stamp: &str) -> String {
    format!("{effect}:{cause}:{stamp}")
}

type Hash = blake3::Hash;

#[derive(Clone, Copy)]
pub(super) enum ProofText<'a> {
    Literal(&'a str),
    Historical(super::assertions::Captions),
    Visible(Option<&'a str>),
    /// A point is still the same observation when another line disputes
    /// the relationship. Only the claim stamp records the dispute.
    Observation,
}

fn visible_observation(text: &str) -> Hash {
    let body = super::assertions::fact_text(text);
    let spaced;
    let value = if body.contains(char::is_whitespace) {
        spaced = compact_spacing(body);
        &spaced
    } else {
        body
    };
    blake3::hash(passage_line(value, true).as_bytes())
}

type Span = std::ops::Range<usize>;

// Single inverted index for all cited lengths. In a log with repeated
// headings, look up the specific record rather than hashing all windows of
// every possible size. An identical sentence under another title is not a
// relocation. A bare caption binds its next line, a Markdown section its body.
struct Positions {
    hashes: Vec<Hash>,
    sections: Vec<Option<Hash>>,
    starts: HashMap<Hash, Vec<usize>>,
    scoped: HashMap<(Hash, Hash), Vec<usize>>,
}

enum Match {
    Found(usize),
    Missing,
    Ambiguous,
}

impl Positions {
    fn new(text: &[&str], sections: Vec<Option<Hash>>) -> Self {
        let mut hashes = Vec::with_capacity(text.len());
        let mut starts = HashMap::<_, Vec<_>>::new();
        for (i, &line) in text.iter().enumerate() {
            let hash = blake3::hash(passage_line(line, true).as_bytes());
            hashes.push(hash);
            starts.entry(hash).or_default().push(i);
        }
        let mut scoped = HashMap::<_, Vec<_>>::new();
        for (i, scope) in sections.iter().enumerate() {
            if let Some(section) = scope {
                if starts[&hashes[i]].len() > 1 {
                    scoped.entry((*section, hashes[i])).or_default().push(i);
                }
            }
        }
        Self {
            hashes,
            sections,
            starts,
            scoped,
        }
    }

    fn stamp(&self, text: &[&str], span: Span) -> Passage {
        let start = span.start;
        let lines = &text[span.clone()];
        let section = self.sections[start].map(|h| h.to_hex().to_string());
        let first = self.hashes[start].to_hex().to_string();
        let rest = (lines.len() > 1).then(|| normalized_digest(&lines[1..], true));
        let revision = (section.is_some() || rest.is_some()).then(|| {
            let mut h = blake3::Hasher::new();
            h.update(section.as_deref().unwrap_or("-").as_bytes());
            h.update(first.as_bytes());
            if let Some(v) = &rest {
                h.update(v.as_bytes());
            }
            h.finalize().to_hex().to_string()
        });
        let pivot = span
            .min_by_key(|&i| self.starts[&self.hashes[i]].len())
            .unwrap();
        let landmark =
            (pivot != start).then(|| (pivot - start, self.hashes[pivot].to_hex().to_string()));
        let mut stamp = Passage {
            first,
            rest,
            section,
            landmark,
            revision,
            unique: Some(true),
        };
        stamp.unique = Some(matches!(
            self.locate(text, &stamp, lines.len(), Some(start)),
            Match::Found(_)
        ));
        stamp
    }

    fn compatible(&self, stamp: &Passage, start: usize) -> bool {
        match (stamp.section.as_deref(), self.sections[start]) {
            (Some(scope), Some(section)) => section.to_hex().as_str() == scope,
            // Unheaded checkpoints have no title to compare. The event
            // and assertion checks below still apply to any new heading.
            (None, _) => true,
            _ => false,
        }
    }

    fn locate(&self, text: &[&str], stamp: &Passage, len: usize, known: Option<usize>) -> Match {
        let (offset, key) = stamp
            .landmark
            .as_ref()
            .map_or((0, &stamp.first), |(i, key)| (*i, key));
        let Ok(key) = Hash::from_hex(key) else {
            return Match::Missing;
        };
        let Some(mut starts) = self.starts.get(&key) else {
            return Match::Missing;
        };
        if offset == 0 && starts.len() > 1 {
            if let Some(scope) = stamp.section.as_ref().and_then(|s| Hash::from_hex(s).ok()) {
                let Some(hits) = self.scoped.get(&(scope, key)) else {
                    return Match::Missing;
                };
                starts = hits;
            }
        }
        let mut result = known;
        for i in starts {
            let Some(at) = i.checked_sub(offset) else {
                continue;
            };
            if known == Some(at) || !self.compatible(stamp, at) {
                continue;
            }
            if text
                .get(at..at.saturating_add(len))
                .is_some_and(|lines| stamp.matches(lines))
            {
                if result.is_some() {
                    return Match::Ambiguous;
                }
                result = Some(at);
            }
        }
        result.map_or(Match::Missing, Match::Found)
    }
}

pub(super) struct Verified {
    pub same_note: bool,
    pub citations: BTreeMap<String, String>,
    pub uncertain: BTreeSet<String>,
}

pub(super) struct SourceLines<'a> {
    positions: Positions,
    pub(super) structure: super::structure::Structure,
    pub(super) events: super::occurrences::Events,
    text: Vec<&'a str>,
    digest: String,
    nonblank: Vec<usize>,
}

impl<'a> SourceLines<'a> {
    pub(super) fn for_path(lines: &[&'a str], path: &str) -> Self {
        let mut text = Vec::new();
        let mut nonblank = Vec::new();
        for (i, line) in lines.iter().enumerate() {
            let trimmed = line.trim();
            if !trimmed.is_empty() {
                nonblank.push(i + 1);
                text.push(trimmed);
            }
        }
        let structure = super::structure::Structure::for_path(lines, path);
        let sections = nonblank
            .iter()
            .map(|n| structure.sections[*n - 1])
            .collect();
        Self {
            digest: normalized_digest(&text, false),
            positions: Positions::new(&text, sections),
            events: super::occurrences::Events::index(&structure),
            structure,
            text,
            nonblank,
        }
    }

    pub(super) fn physical_line(&self, index: usize) -> Option<usize> {
        self.nonblank.get(index).copied()
    }

    // An older report may have been plain text before inline markup or
    // trailing commentary was added. Authenticate the whole original body,
    // including its incident caption, once per changed historical file.
    pub(super) fn original_prefix(&self, old: &OrganizerState, lines: &[&str]) -> usize {
        let mut hash = blake3::Hasher::new();
        for (i, &raw) in lines.iter().enumerate() {
            let prose = &self.structure.prose[i];
            let row = if prose.is_empty() { raw } else { prose };
            if let Some(ev) = &old.evidence {
                if row.trim().is_empty() {
                    continue;
                }
                hash.update(row.trim().as_bytes()).update(b"\n");
                if hash.finalize().to_hex().as_str() == ev.digest {
                    return i + 1;
                }
            } else {
                // Reports owning no points have only the raw file digest.
                hash.update(row.as_bytes());
                if hash.finalize().to_hex().as_str() == old.source_digest {
                    return i + 1;
                }
                hash.update(b"\n");
            }
        }
        0
    }

    fn locations<'s>(
        &self,
        ev: Option<&'s Evidence>,
    ) -> Result<(BTreeMap<&'s str, String>, BTreeSet<&'s str>)> {
        let mut ambiguous = BTreeSet::new();
        let visible = std::cell::OnceCell::new();
        let mut matched = BTreeMap::new();
        if let Some(ev) = ev {
            for (range, stamp) in &ev.passages {
                let span = ev.ordinals(range)?;
                let Some(len) = span.end.checked_sub(span.start).filter(|n| *n > 0) else {
                    continue;
                };
                let location = if self
                    .text
                    .get(span.clone())
                    .is_some_and(|lines| stamp.matches(lines))
                    && self.positions.compatible(stamp, span.start)
                {
                    span
                } else {
                    match self.positions.locate(&self.text, stamp, len, None) {
                        Match::Found(at) if stamp.unique == Some(true) => at..at + len,
                        Match::Missing => {
                            // A new caption or Markdown formatting can move an
                            // exact, unique observation. Callers still check its
                            // inherited incident, restrictions and signed scope.
                            if stamp.unique == Some(true) && len == 1 && stamp.section.is_none() {
                                let key = stamp.revision.as_ref().unwrap_or(&stamp.first);
                                if let Ok(hash) = Hash::from_hex(key) {
                                    if let Some(Some(line)) =
                                        visible.get_or_init(|| self.visible_rows()).get(&hash)
                                    {
                                        matched.insert(range.as_str(), format!("L{line}"));
                                    }
                                }
                            }
                            continue;
                        }
                        _ => {
                            ambiguous.insert(range.as_str());
                            continue;
                        }
                    }
                };
                matched.insert(range.as_str(), self.physical(location)?);
            }
        }
        Ok((matched, ambiguous))
    }

    // One lookup for all unresolved points, including a repeated event
    // whose direct proof lives on the other endpoint. A caption is allowed
    // to change only if scope and visible observation still agree.
    fn visible_rows(&self) -> HashMap<Hash, Option<usize>> {
        let mut rows = HashMap::new();
        for (i, prose) in self.structure.prose.iter().enumerate() {
            let full = prose.trim();
            if full.is_empty() {
                continue;
            }
            // A literal fingerprint from an older checkpoint may include
            // its report caption. Index old and current forms together.
            let literal = blake3::hash(passage_line(full, true).as_bytes());
            for key in [literal, visible_observation(full)] {
                let at = rows.entry(key).or_insert(Some(i + 1));
                if *at != Some(i + 1) {
                    *at = None;
                }
            }
        }
        rows
    }

    pub(super) fn current_citations(
        &self,
        old: &OrganizerState,
    ) -> Result<BTreeMap<String, String>> {
        let mut found = BTreeMap::new();
        let Some(ev) = &old.evidence else {
            return Ok(found);
        };
        let (matched, _) = self.locations(Some(ev))?;
        for (id, range) in &ev.ranges {
            if let Some(location) = matched.get(range.as_str()) {
                let (first, last) = source_line_bounds(location, self.structure.prose.len())?;
                if !self.structure.restricted[first - 1]
                    && old.events.get(id).copied().unwrap_or_default()
                        == self.events.scope(first, last)
                {
                    found.insert(id.clone(), format!("{}#{location}", old.path()));
                }
            }
        }
        Ok(found)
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
            // A supplemental account may have signed source bytes without
            // owning a node. The digest, not ownership, authenticates EOF.
            || (!old.source_digest.is_empty()
                && match &old.evidence {
                    Some(ev) => ev.digest == self.digest,
                    None => legacy_line_endings(lines, &old.source_digest),
                });
        let mut citations = BTreeMap::new();
        let mut uncertain = BTreeSet::new();
        let (matched, ambiguous) = self.locations(old.evidence.as_ref().filter(|_| !same_note))?;
        for id in old.fingerprints.keys() {
            let Some((_, node)) = cases.nodes.get(id) else {
                continue;
            };
            if old.omitted.contains(id) {
                continue;
            }
            let Some(primary) = node.sources.first() else {
                continue;
            };
            let Ok(range) = anchor(primary) else {
                uncertain.insert(id.clone());
                continue;
            };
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
                if ambiguous.contains(range) {
                    uncertain.insert(id.clone());
                }
                continue;
            };
            if !same_note {
                let (first, last) = source_line_bounds(&location, lines.len())?;
                let scope = self.events.scope(first, last);
                if self.structure.restricted[first - 1]
                    || old.events.get(id).is_some_and(|before| *before != scope)
                {
                    continue;
                }
            }
            citations.insert(id.clone(), format!("{path}#{location}"));
        }
        Ok(Verified {
            same_note,
            citations,
            uncertain,
        })
    }

    pub(super) fn checkpoint(
        self,
        cases: &Cases,
        state: &OrganizerState,
        vault: &Vault,
    ) -> Result<Evidence> {
        let mut counts = BTreeMap::new();
        let mut passages = BTreeMap::new();
        let mut ranges = BTreeMap::new();
        let rows = std::cell::OnceCell::new();
        for (id, (_, node)) in &cases.nodes {
            if state.omitted.contains(id) {
                continue;
            }
            let range = anchor(&node.sources[0])?;
            ranges.insert(id.clone(), range.to_owned());
            if passages.contains_key(range) {
                continue;
            }
            let (start, end) = source_line_bounds(range, usize::MAX)?;
            let before = self.nonblank.partition_point(|&n| n < start);
            let through = self.nonblank.partition_point(|&n| n <= end);
            if before >= through {
                return Err(invalid("unverified passage"));
            }
            let mut stamp = self.positions.stamp(&self.text, before..through);
            // The raw fingerprint remains authoritative for the exact
            // position. Store a separate revision only when the visible
            // observation actually differs from the raw row.
            if stamp.revision.is_none() && stamp.unique == Some(true) {
                let line = self.nonblank[before];
                let prose = self.structure.prose[line - 1].trim();
                let key = visible_observation(prose);
                if !prose.is_empty()
                    && key != self.positions.hashes[before]
                    && rows.get_or_init(|| self.visible_rows()).get(&key) == Some(&Some(line))
                {
                    stamp.revision = Some(key.to_hex().to_string());
                }
            }
            passages.insert(range.to_owned(), stamp);
            for (line, count) in [(start - 1, before), (end, through)] {
                if line != count {
                    counts.insert(line, count);
                }
            }
        }
        let mut next = Evidence {
            digest: self.digest,
            counts,
            passages,
            ranges,
            reviewed_observations: BTreeMap::new(),
        };
        for (effect, cause, stamp) in vault.legacy_observations(state.path())? {
            let original = state.original_observation(&effect, &cause, &stamp);
            next.reviewed_observations.insert(
                observation_key(&effect, &cause, &stamp),
                original.map(str::to_owned),
            );
        }
        Ok(next)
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
    fn revision(&self, id: &str) -> Option<&str> {
        let passage = self.passages.get(self.ranges.get(id)?)?;
        Some(passage.revision.as_deref().unwrap_or(&passage.first))
    }

    // Sparse counts are authoritative only at the checkpoint's own boundaries.
    pub(super) fn adjacent(&self, a: &str, b: &str) -> bool {
        let span = |id: &str| self.ordinals(self.ranges.get(id)?).ok();
        matches!((span(a), span(b)), (Some(x), Some(y)) if x.end == y.start || y.end == x.start)
    }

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
        self.state.evidence = Some(lines.checkpoint(cases, &self.state, vault)?);
        Ok(())
    }
}

// A reviewed cross-note cause has no new support when a re-extraction
// merely rephrases its endpoint. Allow formatting and narrowly reversible
// grammatical changes. Character overlap cannot validate a new event.
pub(super) fn disputed_summary(before: &str, after: &str) -> bool {
    fn rephrased(short: &str, long: &str) -> bool {
        // Preserve the entire subject and object, including numbers. Chinese
        // aspect marking can move the predicate from after to before its object.
        if let Some((prefix, object)) = long.rsplit_once('了') {
            if let Some((at, _)) = prefix.char_indices().rev().nth(1) {
                let (subject, verb) = prefix.split_at(at);
                if !subject.is_empty()
                    && !object.is_empty()
                    && verb.chars().all(is_han)
                    && short
                        .strip_prefix(subject)
                        .and_then(|s| s.strip_suffix(verb))
                        == Some(object)
                {
                    return true;
                }
            }
        }
        ["了", "出现", "而"].into_iter().any(|particle| {
            let Some((left, right)) = long.split_once(particle) else {
                return false;
            };
            left.ends_with(is_han)
                && right.starts_with(is_han)
                && short.strip_prefix(left) == Some(right)
        })
    }
    let (before, after) = (summary_text(before), summary_text(after));
    before != after && !rephrased(&before, &after) && !rephrased(&after, &before)
}

// A local pair is explicitly restated in this proposal. It can have a
// broader paraphrase than a cached decision. Still flag changed identifiers,
// polarity and actions before writing a label over unchanged evidence.
fn changed_event(before: &str, after: &str) -> bool {
    if !disputed_summary(before, after) {
        return false;
    }
    let identifiers =
        |c: char| !c.is_ascii_alphanumeric() && !"零一二三四五六七八九十百千万亿".contains(c);
    let negation = |text: &str| text.contains(['未', '无', '不', '没', '否']);
    before
        .split(identifiers)
        .filter(|s| !s.is_empty())
        .ne(after.split(identifiers).filter(|s| !s.is_empty()))
        || negation(before) != negation(after)
        || before.chars().next() != after.chars().next()
        || before.chars().rev().take(2).ne(after.chars().rev().take(2))
}

impl Verified {
    // A historical observation needs both a verified current location and
    // the same passage that was present before any re-extraction.
    pub(super) fn original_anchor(
        &self,
        state: &OrganizerState,
        id: &str,
        cause: &str,
        stamp: &str,
    ) -> Option<&str> {
        if state.passage_revision(id)? != state.original_observation(id, cause, stamp)? {
            return None;
        }
        anchor(self.citations.get(id)?).ok()
    }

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
            if update.sources.first() != Some(citation) {
                continue;
            }
            let old = &cases.nodes[&update.id].1;
            if old.content == update.content {
                continue;
            }
            let (start, end) = source_line_bounds(anchor(citation)?, lines.len())?;
            let cited = &lines[start - 1..end];
            let literal = |text: &str| cited.iter().any(|line| line.contains(text));
            let substituted = changed_event(&old.content, &update.content)
                || !old.content.contains(&update.content)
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

// A compact, relocatable stamp. The locator uses an uncommon line and
// its section. The complete passage and the applicable denial are always
// verified, even if the locator is unique.
impl SourceLines<'_> {
    pub(super) fn proof_span(&self, first: usize, last: usize) -> Span {
        self.nonblank.partition_point(|&n| n < first)..self.nonblank.partition_point(|&n| n <= last)
    }

    /// A changed passage can only be reconsidered at its original position.
    /// A matching event and a fresh directed statement are checked by the caller.
    pub(super) fn original_position(
        &self,
        state: &OrganizerState,
        id: &str,
        first: usize,
        last: usize,
    ) -> bool {
        let Some(ev) = &state.evidence else {
            return false;
        };
        let span = self.proof_span(first, last);
        !span.is_empty()
            && ev
                .ranges
                .get(id)
                .and_then(|r| ev.passages.get(r))
                .is_some_and(|p| p.unique == Some(true) && self.positions.compatible(p, span.start))
    }

    fn locator(&self, row: usize, text: Hash) -> u64 {
        let mut h = blake3::Hasher::new();
        let scope = self.structure.scopes[self.nonblank[row] - 1];
        if scope.is_qualified() {
            for (_, key) in scope.identifiers() {
                h.update(&key.to_le_bytes());
            }
        }
        h.update(text.as_bytes());
        u64::from_be_bytes(h.finalize().as_bytes()[..8].try_into().unwrap())
    }

    // Old stamps used raw Markdown or the entire visible row. Resolve
    // those alongside the individual observations, then verify the proof.
    pub(super) fn locators(&self, assertions: &super::Assertions) -> HashMap<u64, Option<usize>> {
        let mut unique = HashMap::with_capacity(self.nonblank.len());
        for (i, &line) in self.nonblank.iter().enumerate() {
            let mut add = |key| {
                let at = unique.entry(key).or_insert(Some(i));
                if *at != Some(i) {
                    *at = None;
                }
            };
            let raw = self.positions.hashes[i];
            add(self.locator(i, raw));
            if let Some(section) = self.positions.sections[i] {
                for title in
                    std::iter::once(&section).chain(self.structure.named_sections.get(&section))
                {
                    let hash = blake3::Hasher::new()
                        .update(title.as_bytes())
                        .update(raw.as_bytes())
                        .finalize();
                    add(u64::from_be_bytes(hash.as_bytes()[..8].try_into().unwrap()));
                }
            } else if self.structure.scopes[line - 1].is_qualified() {
                add(u64::from_be_bytes(
                    blake3::hash(raw.as_bytes()).as_bytes()[..8]
                        .try_into()
                        .unwrap(),
                ));
            }
            for key in assertions
                .visible(line)
                .into_iter()
                .filter(|v| *v != raw)
                .chain(assertions.observations(line))
            {
                add(self.locator(i, key));
            }
        }
        unique
    }

    pub(super) fn identity(
        &self,
        first: usize,
        last: usize,
        cause: &str,
        effect: &str,
    ) -> blake3::Hasher {
        Self::claim_identity(self.events.scope(first, last), cause, effect)
    }

    pub(super) fn claim_identity(
        scope: super::occurrences::Scope,
        cause: &str,
        effect: &str,
    ) -> blake3::Hasher {
        let mut hash = blake3::Hasher::new();
        hash.update(b"claim-v2\0");
        hash.update(&serde_json::to_vec(&(scope, cause, effect)).expect("serializable claim"));
        hash
    }

    pub(super) fn proof_digest(
        &self,
        span: Span,
        assertions: &super::Assertions,
        pair: (&str, &str),
        adjudicated: bool,
        format: ProofText,
        checkpoint: Option<super::occurrences::Scope>,
    ) -> Option<String> {
        let lines = self.positions.hashes.get(span.clone())?;
        let pivot = span
            .clone()
            .min_by_key(|&i| self.positions.starts[&self.positions.hashes[i]].len())?;
        let first = self.nonblank[span.start];
        let last = self.nonblank[span.end - 1];
        let (cause, effect) = pair;
        if !span
            .clone()
            .any(|i| assertions.visible(self.nonblank[i]).is_some())
        {
            return None;
        }
        let mut hash = blake3::Hasher::new();
        // V1 signed the literal section and inline identifiers. Verify this
        // representation only, without inventing a missing inherited event.
        if let ProofText::Literal(old) = format {
            let section = self.positions.sections[span.start]
                .filter(|_| old[32..40] != hash.finalize().to_hex()[..8]);
            let mut inner = None;
            if let Some(section) = section {
                hash.update(section.as_bytes());
                inner = self.structure.named_sections.get(&section).map(|key| {
                    let mut h = blake3::Hasher::new();
                    h.update(key.as_bytes());
                    h
                });
            }
            for i in span.clone() {
                let row = self.nonblank[i] - 1;
                let event = super::occurrences::Scope::parse(self.text[i]);
                let signed_title = section.is_some() && self.positions.sections[i] == section;
                if self.structure.inherited[row]
                    || !signed_title && event != self.structure.scopes[row]
                {
                    return None;
                }
                if event != Default::default() {
                    let bytes = serde_json::to_vec(&event).ok()?;
                    hash.update(&bytes);
                    if let Some(h) = &mut inner {
                        h.update(&bytes);
                    }
                }
            }
            // A neutral outer heading may wrap an existing signed report.
            // The inner title and its inline qualifiers must still match.
            if let Some(inner) = inner {
                if hash.finalize().to_hex()[..8] != old[32..40] {
                    hash = inner;
                }
            }
        } else if let Some(scope) = checkpoint {
            hash = Self::claim_identity(scope, cause, effect);
        } else {
            hash = self.identity(first, last, cause, effect);
        }
        let identity = hash.finalize();
        let legacy = matches!(format, ProofText::Literal(_));
        let mode = match format {
            ProofText::Historical(mode) => mode,
            ProofText::Literal(_) => super::assertions::Captions::Single,
            ProofText::Visible(_) | ProofText::Observation => super::assertions::Captions::Current,
        };
        let (pivot, landmark, qualified) = if legacy {
            if self.structure.restricted[first - 1] {
                return None;
            }
            for line in lines {
                hash.update(line.as_bytes());
            }
            (pivot, self.positions.hashes[pivot], false)
        } else {
            let (line, fact, qualified) =
                assertions.write_facts(&mut hash, first, last, pair, self.nonblank[pivot], mode)?;
            let pivot = if line == self.nonblank[pivot] {
                pivot
            } else {
                self.nonblank.binary_search(&line).ok()?
            };
            (pivot, blake3::hash(fact.as_bytes()), qualified)
        };
        // Bind disputed proposals to their actual contrary evidence. A
        // provider cannot sign a human acceptance, and deleting the denial
        // cannot make an unrelated endpoint match the original proposal.
        if !matches!(format, ProofText::Observation) {
            for text in assertions.disputes(cause, effect, first, mode) {
                let stance = if adjudicated { "confirmed" } else { "disputed" };
                hash.update(stance.as_bytes())
                    .update(&[0])
                    .update(text.as_bytes());
            }
        }
        let offset = pivot - span.start;
        let proof = format!(
            "{:016x}{:08x}{:08x}{}{}",
            self.locator(pivot, landmark),
            if legacy {
                offset
            } else {
                super::freshness::proof_offset(offset, span.len(), qualified)?
            },
            span.len(),
            &identity.to_hex()[..8],
            &hash.finalize().to_hex()[..24]
        );
        // Reuse an old receipt only when its entire signed payload verifies.
        // The locator may have moved. Issuance always uses the current text.
        if let ProofText::Visible(Some(expected)) = format {
            if expected.get(32..) != proof.get(32..)
                && (assertions.has_denials() || assertions.has_previous(first, last))
                && !super::freshness::signed_qualifier(expected)
            {
                for mode in super::assertions::Captions::LEGACY {
                    if let Some(old) = self
                        .proof_digest(
                            span.clone(),
                            assertions,
                            pair,
                            adjudicated,
                            ProofText::Historical(mode),
                            checkpoint,
                        )
                        .filter(|old| old.get(32..) == expected.get(32..))
                    {
                        return Some(old);
                    }
                }
            }
        }
        Some(proof)
    }
}
