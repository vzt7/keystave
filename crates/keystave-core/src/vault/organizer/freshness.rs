//! A source edit changes the usable graph without rewriting any case. Keep
//! the authored pair available to the organizer for a later correction.
use super::{
    digest, invalid, Assertions, Cases, OrganizerState, Result, SourceLines, UpsertNodeInput, Vault,
};
use crate::{ast::CauseProofs, vault::source_line_bounds};
use std::collections::{BTreeMap, BTreeSet, HashMap};

pub(super) struct PassageIndex<'a> {
    lines: SourceLines<'a>,
    assertions: Assertions,
    unique: HashMap<u64, Option<usize>>,
}

pub(super) enum EvidenceState {
    Verified(usize, usize),
    Conflict(usize),
    Missing,
}

impl<'a> PassageIndex<'a> {
    pub(super) fn new(source: &'a str, path: &str) -> Self {
        let raw: Vec<_> = source.trim_start_matches('\u{feff}').lines().collect();
        let lines = SourceLines::for_path(&raw, path);
        let mut unique = HashMap::new();
        let assertions = Assertions::new(&lines);
        for (key, i) in lines.locators(&assertions) {
            unique
                .entry(key)
                .and_modify(|v| *v = None)
                .or_insert(Some(i));
        }
        Self {
            assertions,
            lines,
            unique,
        }
    }

    pub(super) fn sign(
        lines: &SourceLines,
        assertions: &Assertions,
        span: std::ops::Range<usize>,
        cause: &str,
        effect: &str,
        adjudicated: bool,
    ) -> Option<String> {
        lines.proof_digest(span, assertions, (cause, effect), adjudicated, None)
    }

    // Both endpoints in a note can rely on the same direct statement.
    // Without a direct statement each must verify its own anchor.
    pub(super) fn issue(
        &mut self,
        anchor: Option<&str>,
        other: Option<&str>,
        cause: &str,
        effect: &str,
        adjudicated: bool,
    ) -> Option<String> {
        let bounds = |a: &str| source_line_bounds(a, usize::MAX).ok();
        let direct = other.and_then(|peer| {
            anchor
                .into_iter()
                .chain([peer])
                .filter_map(bounds)
                .filter(|&(first, last)| self.assertions.supports(cause, effect, first, last))
                .min_by_key(|&(first, last)| (last - first, first))
        });
        let (a, b) = direct.or_else(|| bounds(anchor?))?;
        let mut span = self.lines.proof_span(a, b);
        if adjudicated && span.is_empty() {
            let (at, _) = self.assertions.conflict(cause, effect, 0)?;
            span = self.lines.proof_span(at, at);
        }
        Self::sign(
            &self.lines,
            &self.assertions,
            span,
            cause,
            effect,
            adjudicated,
        )
    }

    // A reporting note may move from one incident to another. Never
    // infer its current identity from the original line number alone.
    pub(super) fn assess(
        &self,
        anchor: &str,
        cause: &str,
        effect: &str,
        stamp: &str,
    ) -> EvidenceState {
        let Some(expected) = bound_stamp(stamp, cause, effect) else {
            return EvidenceState::Missing;
        };
        if let Some((first, last)) = self.verify(anchor, cause, effect, expected) {
            return EvidenceState::Verified(first, last);
        }
        let Some((_, offset, _)) = decode(expected) else {
            return EvidenceState::Missing;
        };
        let same = |i| {
            self.lines.identity(i, i, cause, effect).finalize().to_hex()[..8] == expected[32..40]
        };
        if let Ok((line, _)) = source_line_bounds(anchor, self.lines.structure.prose.len()) {
            if offset < 0x8000_0000 || same(line) {
                if let Some((at, _)) = self.assertions.conflict(cause, effect, line) {
                    return EvidenceState::Conflict(at);
                }
            }
        }
        if offset >= 0x8000_0000 {
            if let Some(at) = self
                .assertions
                .conflicting_lines(cause, effect)
                .find(|&i| same(i))
            {
                return EvidenceState::Conflict(at);
            }
        }
        EvidenceState::Missing
    }

    // A reviewed dispute is not another positive account.
    pub(super) fn review(
        &self,
        anchor: &str,
        cause: &str,
        effect: &str,
        stamp: &str,
    ) -> (i32, String) {
        let (status, first, last) = match self.assess(anchor, cause, effect, stamp) {
            EvidenceState::Verified(first, last) => (
                i32::from(self.assertions.supports(cause, effect, first, last)),
                first,
                last,
            ),
            EvidenceState::Conflict(at) => (-1, at, at),
            EvidenceState::Missing => return (0, anchor.to_owned()),
        };
        (
            status,
            if first == last {
                format!("L{first}")
            } else {
                format!("L{first}-L{last}")
            },
        )
    }

    fn verify(
        &self,
        anchor: &str,
        cause: &str,
        effect: &str,
        expected: &str,
    ) -> Option<(usize, usize)> {
        let (a, b) = source_line_bounds(anchor, usize::MAX).ok()?;
        let (key, offset, count) = decode(expected)?;
        let legacy = offset & 0x8000_0000 == 0;
        let offset = offset & 0x7fff_ffff;
        let span = self.lines.proof_span(a, b);
        let located = self
            .unique
            .get(&key)
            .copied()
            .flatten()
            .and_then(|i| i.checked_sub(offset))
            .map(|i| i..i + count);
        let adjacent = (count > span.len() && !span.is_empty())
            .then(|| span.end.checked_sub(count).map(|n| n..span.end))
            .flatten();
        for range in [Some(span), located, adjacent].into_iter().flatten() {
            let Some(first) = self
                .lines
                .physical_line(range.start)
                .filter(|_| !range.is_empty())
            else {
                continue;
            };
            let Some(last) = self.lines.physical_line(range.end - 1) else {
                continue;
            };
            let last = self.assertions.end(last);
            let Some(current) = self.lines.proof_digest(
                range.clone(),
                &self.assertions,
                (cause, effect),
                true,
                legacy.then_some(expected),
            ) else {
                continue;
            };
            if current[32..] == expected[32..]
                || count <= range.len()
                    && current[32..40] == expected[32..40]
                    && self.assertions.supports(cause, effect, first, last)
            {
                return Some((first, last));
            }
        }
        None
    }
}

fn decode(s: &str) -> Option<(u64, usize, usize)> {
    if s.len() != 64 || !s.is_ascii() {
        return None;
    }
    Some((
        u64::from_str_radix(&s[..16], 16).ok()?,
        usize::from_str_radix(&s[16..24], 16).ok()?,
        usize::from_str_radix(&s[24..32], 16).ok()?,
    ))
}

impl Cases {
    /// Bind newly approved hops to both original passages. Editing another
    /// edge on the same node never renews the evidence of an older one.
    pub(super) fn proofs(
        &self,
        vault: &Vault,
        updates: &BTreeMap<String, Vec<UpsertNodeInput>>,
        paths: &mut BTreeSet<String>,
    ) -> Result<BTreeMap<String, CauseProofs>> {
        let mut proofs = BTreeMap::<String, CauseProofs>::new();
        let current: BTreeMap<_, _> = updates
            .values()
            .flatten()
            .map(|p| (p.id.as_str(), p))
            .collect();
        let mut sources = BTreeMap::<&str, Vec<_>>::new();
        for n in current.values() {
            if n.causes.is_empty() {
                continue;
            }
            let prior: std::collections::HashSet<_> = self
                .nodes
                .get(&n.id)
                .into_iter()
                .flat_map(|(_, p)| &p.edge_groups)
                .filter(|g| g.relation == crate::ast::EdgeRelation::Causes)
                .flat_map(|g| &g.target_ids)
                .map(String::as_str)
                .collect();
            for id in &n.causes {
                let id = id.trim_start_matches('#');
                let decided = self.confirmed.contains(&(n.id.clone(), id.to_owned()));
                let existing = prior.contains(id) && !decided;
                let Some((content, citations)) = current
                    .get(id)
                    .map(|p| (&p.content, &p.sources))
                    .or_else(|| self.nodes.get(id).map(|(_, p)| (&p.content, &p.sources)))
                else {
                    continue;
                };
                let (Some(left), Some(right)) = (citations.first(), n.sources.first()) else {
                    continue;
                };
                // A newly authored local statement may update its labels.
                // Require direct evidence before replacing a previous stamp.
                if existing
                    && self.nodes[&n.id].1.content == n.content
                    && self
                        .nodes
                        .get(id)
                        .is_none_or(|(_, p)| p.content == *content)
                {
                    continue;
                }
                for (i, src) in [left, right].into_iter().enumerate() {
                    let (path, _) = src
                        .rsplit_once('#')
                        .ok_or_else(|| invalid("missing causal citation"))?;
                    let anchor = self.evidence_range(&n.id, id, src)?;
                    let other = [right, left][i]
                        .rsplit_once('#')
                        .filter(|(peer, _)| *peer == path)
                        .map(|(_, a)| a);
                    if existing && other.is_none() {
                        continue;
                    }
                    sources
                        .entry(path)
                        .or_default()
                        .push((id, n, content, anchor, other, i, decided, existing));
                }
            }
        }
        for (path, refs) in sources {
            paths.insert(path.to_owned());
            let raw = std::fs::read_to_string(vault.mutation_path(path)?)?;
            let mut index = PassageIndex::new(&raw, path);
            for (id, n, content, anchor, other, i, decided, existing) in refs {
                if existing
                    && ![Some(anchor.as_str()), other]
                        .into_iter()
                        .flatten()
                        .filter_map(|r| source_line_bounds(r, usize::MAX).ok())
                        .any(|(a, b)| index.assertions.supports(content, &n.content, a, b))
                {
                    continue;
                }
                let Some(stamp) = index.issue(Some(&anchor), other, content, &n.content, decided)
                else {
                    // One non-prose citation must not abort the other topics.
                    // Keep the authored pair unverified. An explicit decision
                    // still requires usable evidence on both sides.
                    if decided {
                        return Err(invalid("missing causal passage"));
                    }
                    continue;
                };
                proofs
                    .entry(n.id.clone())
                    .or_default()
                    .entry(id.to_owned())
                    .or_default()[i] = stamp;
            }
        }
        for claims in proofs.values_mut() {
            claims.retain(|_, pair| pair.iter().all(|stamp| !stamp.is_empty()));
        }
        Ok(proofs)
    }
}

// A V1 stamp already covers the original passage and any adjudication, but
// not its endpoints. Preserve it even when today's text is disputed. Only
// the authenticated historical checkpoint may bind it to a directed claim.
fn claim_key(cause: &str, effect: &str) -> blake3::Hash {
    blake3::Hasher::new()
        .update(&(cause.len() as u64).to_le_bytes())
        .update(cause.as_bytes())
        .update(effect.as_bytes())
        .finalize()
}

pub(super) fn bound_stamp<'a>(stamp: &'a str, cause: &str, effect: &str) -> Option<&'a str> {
    if let Some((original, key)) = stamp.split_once(':') {
        return (claim_key(cause, effect).to_hex().as_str() == key).then_some(original);
    }
    (*stamp.as_bytes().get(16)? >= b'8').then_some(stamp)
}

impl Vault {
    pub fn needs_organizer_history(&self) -> Result<bool> {
        Ok(self.db.connection().query_row(
            "SELECT EXISTS(SELECT 1 FROM unbound_causes)",
            [],
            |r| r.get(0),
        )?)
    }

    /// The caller must authenticate the original extraction checkpoints.
    /// Do not open an untrusted queue or infer old evidence from today's file.
    /// Derived stamps are disposable. A rebuild requires the same proof again.
    pub fn verify_organizer_history<'a>(
        &mut self,
        states: impl Iterator<Item = &'a OrganizerState>,
    ) -> Result<bool> {
        let states: HashMap<_, _> = states
            .filter(|s| !s.path.is_empty() && !s.fingerprints.is_empty())
            .map(|s| (s.path(), s))
            .collect();
        if states.is_empty() {
            return Ok(false);
        }
        self.with_index_transaction(|v| v.restore_history(&states))
    }

    fn restore_history(&mut self, states: &HashMap<&str, &OrganizerState>) -> Result<bool> {
        use rusqlite::params;
        let db = self.db.connection();
        // A partial grant can cover only a handful of old claims. Avoid
        // parsing other case files or reading their notes.
        let mut query = db.prepare_cached(
            "SELECT u.cause,u.effect,a.path,b.path FROM unbound_causes u
             CROSS JOIN cause_points a ON a.id=u.cause CROSS JOIN cause_points b ON b.id=u.effect",
        )?;
        let mut pairs = BTreeSet::<(String, String)>::new();
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let (a, b): (String, String) = (row.get(2)?, row.get(3)?);
            if states.contains_key(a.as_str()) && states.contains_key(b.as_str()) {
                pairs.insert((row.get(0)?, row.get(1)?));
            }
        }
        drop(rows);
        drop(query);
        let cases = Cases::load(
            self,
            pairs.iter().flat_map(|(c, e)| [c.as_str(), e.as_str()]),
        )?;
        let mut verified = BTreeMap::new();
        for (id, (case, node)) in &cases.nodes {
            let Some((path, _)) = node.sources.first().and_then(|s| s.rsplit_once('#')) else {
                continue;
            };
            let Some(&state) = states.get(path) else {
                continue;
            };
            if !state.omitted.contains(id) && super::links::verified(node, state, case)? {
                verified.insert(id, (path, node));
            }
        }
        let mut groups = BTreeMap::<&str, Vec<_>>::new();
        let mut refresh = BTreeSet::new();
        for (cause, effect) in &pairs {
            let Some((&(left, a), &(right, b))) = verified.get(cause).zip(verified.get(effect))
            else {
                continue;
            };
            if !b.has_edge(crate::ast::EdgeRelation::Causes, cause) {
                continue;
            }
            refresh.extend([left.to_owned(), right.to_owned()]);
            let Some([lhs, rhs]) = b.cause_proofs.get(cause) else {
                for (side, path) in [left, right].into_iter().enumerate() {
                    groups.entry(path).or_default().push((cause, effect, side));
                }
                continue;
            };
            let key = claim_key(&a.content, &b.content).to_hex();
            let bind = |s: &String| {
                if s.as_bytes()[16] < b'8' {
                    format!("{s}:{key}")
                } else {
                    s.clone()
                }
            };
            db.prepare_cached("UPDATE cause_proofs SET lhs=?3,rhs=?4 WHERE cause=?1 AND effect=?2 AND lhs=?5 AND rhs=?6")?
                .execute(params![cause,effect,bind(lhs),bind(rhs),lhs,rhs])?;
            if let Some(accounts) = b.cause_sources.get(cause) {
                for (citation, stamp) in accounts {
                    let Some((path, anchor)) = citation.rsplit_once('#') else {
                        continue;
                    };
                    if db.prepare_cached("UPDATE cause_sources SET stamp=?6 WHERE cause=?1 AND effect=?2 AND path=?3 AND anchor=?4 AND stamp=?5")?
                        .execute(params![cause,effect,path,anchor,stamp,bind(stamp)])? > 0 {
                        refresh.insert(path.to_owned());
                    }
                }
            }
        }
        let mut stamps = BTreeMap::<_, [String; 2]>::new();
        for (path, refs) in &groups {
            let state = states[path];
            let Ok(raw) = std::fs::read_to_string(self.mutation_path(path)?) else {
                continue;
            };
            let hash = digest(raw.as_bytes());
            let lines: Vec<_> = raw.trim_start_matches('\u{feff}').lines().collect();
            let mut index = PassageIndex::new(&raw, path);
            let mut evidence = index.lines.verify(state, &cases, path, &hash, &lines)?;
            // A formatted row can still prove the exact original wording.
            // Build this map only for a changed pre-stamp note. Repeated
            // rows and ambiguous historical ranges remain unverified.
            if !evidence.same_note {
                let mut visible = HashMap::new();
                for line in 1..=lines.len() {
                    if let Some(key) = index.assertions.visible(line) {
                        visible
                            .entry(key)
                            .and_modify(|v| *v = None)
                            .or_insert(Some(line));
                    }
                }
                for id in state.fingerprints.keys() {
                    if evidence.citations.contains_key(id) || evidence.uncertain.contains(id) {
                        continue;
                    }
                    if let Some(line) = state
                        .unique_observation(id)
                        .and_then(|key| visible.get(&key).copied().flatten())
                    {
                        if !index.lines.structure.restricted[line - 1] {
                            evidence
                                .citations
                                .insert(id.clone(), format!("{path}#L{line}"));
                        }
                    }
                }
            }
            for &(cause, effect, i) in refs {
                let (a, b) = (verified[cause].1, verified[effect].1);
                let range = |id: &String| {
                    let anchor = evidence.citations.get(id)?.rsplit_once('#')?.1;
                    let (start, end) = source_line_bounds(anchor, lines.len()).ok()?;
                    let before = state.events.get(id).copied().unwrap_or_default();
                    (hash == state.source_digest || before == index.lines.events.scope(start, end))
                        .then_some(anchor)
                };
                // A changed multi-line citation may have included another
                // hop. Only a surviving direct account of this same event
                // can still establish both sides (see PassageIndex::issue).
                let (owner, peer) = if i == 0 {
                    (cause, effect)
                } else {
                    (effect, cause)
                };
                let anchor = range(owner);
                if anchor.is_none()
                    && (state.passage_revision(owner).is_none()
                        || evidence.uncertain.contains(owner))
                {
                    continue;
                }
                let other = range(peer).filter(|_| {
                    verified[peer].0 == *path
                        && state.events.get(owner) == state.events.get(peer)
                        && !state.conflicts(owner, state, peer)
                });
                if let Some(stamp) = index.issue(anchor, other, &a.content, &b.content, false) {
                    stamps.entry((cause, effect)).or_default()[i] = stamp;
                }
            }
        }
        for ((cause, effect), [lhs, rhs]) in stamps {
            if !lhs.is_empty() && !rhs.is_empty() {
                db.prepare_cached("UPDATE cause_proofs SET lhs=?3,rhs=?4 WHERE cause=?1 AND effect=?2 AND (lhs='' OR rhs='')")?
                        .execute(rusqlite::params![cause,effect,lhs,rhs])?;
            }
        }
        self.sync_causal_sources(&refresh.into_iter().collect::<Vec<_>>())
    }

    /// Watcher entry point. A note can be outside the current extraction
    /// grant. Reading its local citation never authorizes an organizer write.
    pub fn sync_causal_sources(&mut self, paths: &[String]) -> Result<bool> {
        if paths.is_empty() {
            return Ok(false);
        }
        self.with_index_transaction(|v| {
            let changed = v.refresh_paths(paths.iter().cloned().collect(), false)?;
            if changed {
                v.sync_what_if_branches()?;
            }
            Ok(changed)
        })
    }

    pub(in crate::vault) fn refresh_all_causes(&self, cases_changed: bool) -> Result<bool> {
        let mut stmt = self.db.connection().prepare_cached(
            "SELECT path FROM cause_points WHERE
             EXISTS (SELECT 1 FROM cause_proofs WHERE cause=id OR effect=id)
             UNION SELECT path FROM cause_sources",
        )?;
        let paths = stmt
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        self.refresh_paths(paths, cases_changed)
    }

    pub(in crate::vault) fn refresh_causes(&self, path: &str) -> Result<bool> {
        self.refresh_paths([path.to_owned()].into(), false)
    }

    fn refresh_paths(&self, mut paths: BTreeSet<String>, mut changed: bool) -> Result<bool> {
        // Update independent observations before deciding a primary account.
        let mut owners = BTreeSet::new();
        for path in &paths {
            self.refresh_support(path, &mut owners)?;
        }
        paths.append(&mut owners);
        for path in paths {
            changed |= self.project_causes(&path)?;
        }
        if changed {
            self.db.recompute_falsification_cascades("main")?;
        }
        Ok(changed)
    }

    /// Each bit corresponds to one endpoint. Updating one source can
    /// never silently clear a dispute on the other. Read one document and
    /// visit just its indexed neighbors, regardless of the library size.
    fn project_causes(&self, path: &str) -> Result<bool> {
        use rusqlite::params;
        let db = self.db.connection();
        let mut stmt = db.prepare_cached(
            "WITH endpoints AS (
                SELECT p.cause,p.effect,p.case_id,p.blocked,p.lhs stamp,1 bit
                FROM cause_points i CROSS JOIN cause_proofs p ON p.cause=i.id WHERE i.path=?1
                UNION ALL
                SELECT p.cause,p.effect,p.case_id,p.blocked,p.rhs,2
                FROM cause_points i CROSS JOIN cause_proofs p ON p.effect=i.id WHERE i.path=?1
             )
             SELECT p.cause,p.effect,p.case_id,p.blocked,p.stamp,p.bit,a.content,b.content,
                    json_extract(a.sources_json,'$[0]'),json_extract(b.sources_json,'$[0]'),
                    (SELECT CASE WHEN min(status)<0 THEN -1 ELSE max(status) END
                     FROM cause_sources s WHERE s.cause=p.cause AND s.effect=p.effect)
             FROM endpoints p CROSS JOIN nodes a ON a.id=p.cause AND a.branch_id='main'
                              CROSS JOIN nodes b ON b.id=p.effect AND b.branch_id='main'",
        )?;
        let mut rows = stmt.query([path])?;
        let Some(first) = rows.next()? else {
            return Ok(false);
        };
        // Missing or unreadable evidence cannot keep a hop live. The
        // authored Markdown and the independent endpoint remain intact.
        let source = self
            .mutation_path(path)
            .ok()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .unwrap_or_default();
        let index = PassageIndex::new(&source, path);
        let mut changed = HashMap::new();
        let mut row = first;
        loop {
            let old = row.get::<_, i32>(3)?;
            let bit = row.get::<_, i32>(5)?;
            let stamp: String = row.get(4)?;
            let anchors: [Option<String>; 2] = [row.get(8)?, row.get(9)?];
            let cause: String = row.get(6)?;
            let effect: String = row.get(7)?;
            // Within one note the most specific statement can be cited by
            // either endpoint. Never borrow a citation from another note.
            let support = row.get::<_, Option<i32>>(10)?.unwrap_or(0);
            let mut local = anchors
                .iter()
                .flatten()
                .filter_map(|s| s.rsplit_once('#'))
                .filter(|(owner, _)| *owner == path)
                .map(|(_, range)| range);
            let own = anchors[if bit == 1 { 0 } else { 1 }]
                .as_deref()
                .and_then(|s| s.rsplit_once('#'));
            let valid = own
                .is_some_and(|(p, r)| p == path && source_line_bounds(r, usize::MAX).is_ok())
                && support >= 0
                && {
                    let mut independent = support > 0;
                    local.any(|range| match index.assess(range, &cause, &effect, &stamp) {
                        EvidenceState::Verified(..) => true,
                        EvidenceState::Conflict(_) => {
                            independent = false;
                            false
                        }
                        EvidenceState::Missing => false,
                    }) || independent
                };
            if valid != (old & bit == 0) {
                let key = (
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                );
                let (_, next) = changed.entry(key).or_insert((old, old));
                *next ^= bit;
            }
            let Some(next) = rows.next()? else { break };
            row = next;
        }
        drop(rows);
        let mut graph_changed = false;
        for ((cause, effect, case), (old, blocked)) in changed {
            db.prepare_cached("UPDATE cause_proofs SET blocked=?3 WHERE cause=?1 AND effect=?2")?
                .execute(params![cause, effect, blocked])?;
            if blocked == 0 {
                db.prepare_cached("INSERT OR IGNORE INTO edges (source_id,target_id,branch_id,case_id,polarity,relation)
                    VALUES(?1,?2,'main',?3,'positive','CAUSES')")?.execute(params![cause,effect,case])?;
                graph_changed = true;
            } else if old == 0 {
                db.prepare_cached("DELETE FROM edges WHERE source_id=?1 AND target_id=?2 AND branch_id='main' AND relation='CAUSES'")?
                  .execute(params![cause,effect])?;
                graph_changed = true;
            }
        }
        Ok(graph_changed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_soft_break_preserves_the_proof_and_physical_range() {
        let path = "sources/a.md";
        let original = "1 号水泵阀门堵塞导致水压下降。";
        let pair = ("1 号水泵水压下降", "1 号水泵停机保护");
        let stamp = PassageIndex::new(original, path)
            .issue(Some("L1"), None, pair.0, pair.1, false)
            .unwrap();
        for (at, _) in original.char_indices().skip(3) {
            let wrapped = format!("## 周报\n**{}**\n{}", &original[..at], &original[at..]);
            let index = PassageIndex::new(&wrapped, path);
            assert_eq!(
                index.verify("L1", pair.0, pair.1, &stamp),
                Some((2, 3)),
                "{wrapped}"
            );
        }
        let deleted = format!("~~{original}~~");
        assert!(PassageIndex::new(&deleted, path)
            .verify("L1", pair.0, pair.1, &stamp)
            .is_none());
    }

    #[test]
    fn legacy_locator_allows_a_neutral_heading_only() {
        // Original pre-v2 stamp for the first (unheaded) line of b.md.
        let original = "c80dfca2dfb2a6260000000000000001af1349b9c80dfca2dfb2a62629c65ec8";
        for (heading, valid) in [("周报", true), ("已作废", false), ("乙厂事故310", false)]
        {
            let edited = format!("## {heading}\n水压下降触发停机保护。");
            let index = PassageIndex::new(&edited, "sources/b.md");
            assert_eq!(
                index
                    .verify("L1", "水压下降", "停机保护", original)
                    .is_some(),
                valid,
                "{heading}"
            );
        }
    }

    #[test]
    fn identical_continuations_follow_their_numbered_report() {
        let a = "甲厂事故125补录：保险丝熔断导致PLC断电。\nPLC断电导致声光报警。";
        let b = a.replace("甲厂事故125", "乙厂事故310");
        let path = "sources/note.md";
        let stamp = PassageIndex::new(a, path)
            .issue(Some("L2"), None, "PLC断电", "声光报警", false)
            .unwrap();
        for sep in ["\n", "\n\n"] {
            let joined = format!("{b}{sep}{a}");
            let index = PassageIndex::new(&joined, path);
            let line = joined.lines().count();
            assert_eq!(
                index.verify("L2", "PLC断电", "声光报警", &stamp),
                Some((line, line))
            );
        }
        assert!(PassageIndex::new(&b, path)
            .verify("L2", "PLC断电", "声光报警", &stamp)
            .is_none());
    }
}
