//! A source edit changes the usable graph without rewriting any case. Keep
//! the authored pair available to the organizer for a later correction.
use super::{
    digest, invalid, Assertions, Cases, OrganizerState, Result, SourceLines, UpsertNodeInput, Vault,
};
use crate::{ast::CauseProofs, vault::source_line_bounds};
use std::collections::{BTreeMap, HashMap};

type StampKey = (usize, usize, Option<blake3::Hash>);

struct PassageIndex<'a> {
    lines: SourceLines<'a>,
    assertions: Assertions,
    unique: HashMap<u64, Option<usize>>,
    stamps: HashMap<StampKey, Option<String>>,
}

impl<'a> PassageIndex<'a> {
    fn new(source: &'a str) -> Self {
        let raw: Vec<_> = source.trim_start_matches('\u{feff}').lines().collect();
        let lines = SourceLines::new(&raw);
        let mut unique = HashMap::new();
        for (key, i) in lines.locators() {
            unique
                .entry(key)
                .and_modify(|v| *v = None)
                .or_insert(Some(i));
        }
        Self {
            assertions: Assertions::new(&raw, &lines),
            lines,
            unique,
            stamps: HashMap::new(),
        }
    }

    fn stamp(
        &mut self,
        span: std::ops::Range<usize>,
        cause: &str,
        effect: &str,
        adjudicated: bool,
    ) -> Option<String> {
        let anchor = self.lines.physical_line(span.start)?;
        let dispute = if adjudicated {
            self.assertions.conflict(cause, effect, anchor).map(|x| x.1)
        } else {
            None
        };
        self.stamps
            .entry((
                span.start,
                span.end,
                dispute.map(|s| blake3::hash(s.as_bytes())),
            ))
            .or_insert_with(|| self.lines.proof_digest(span, dispute, false))
            .clone()
    }

    // Both endpoints in a note can rely on the same direct statement.
    // Without a direct statement each must verify its own anchor.
    fn issue(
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
        self.stamp(self.lines.proof_span(a, b), cause, effect, adjudicated)
    }

    fn valid(&mut self, anchor: &str, cause: &str, effect: &str, expected: &str) -> bool {
        let Ok((a, b)) = source_line_bounds(anchor, usize::MAX) else {
            return false;
        };
        let Some((key, offset, count)) = decode(expected) else {
            return false;
        };
        let span = self.lines.proof_span(a, b);
        let located = self
            .unique
            .get(&key)
            .copied()
            .flatten()
            .and_then(|i| i.checked_sub(offset))
            .map(|i| i..i + count);
        // A continuation can include an adjacent witness outside the
        // endpoint's own citation. Validate the entire original window.
        let adjacent = (count > span.len() && !span.is_empty())
            .then(|| span.end.checked_sub(count).map(|n| n..span.end))
            .flatten();
        for range in [Some(span), located, adjacent].into_iter().flatten() {
            let Some(current) = self.stamp(range.clone(), cause, effect, true) else {
                continue;
            };
            if current[32..] == expected[32..] {
                return true;
            }
            let first = self.lines.physical_line(range.start).unwrap();
            let last = self.lines.physical_line(range.end - 1).unwrap();
            // Adding a heading without changing the incident is harmless
            // only if the complete previously unheaded passage still matches.
            if self.lines.section(first).is_some()
                && self.lines.unchanged_context(range.clone())
                && self.assertions.conflict(cause, effect, first).is_none()
                && self
                    .lines
                    .proof_digest(range.clone(), None, true)
                    .is_some_and(|h| h[32..] == expected[32..])
            {
                return true;
            }
            if count <= range.len()
                && current[32..40] == expected[32..40]
                && self.assertions.supports(cause, effect, first, last)
            {
                return true;
            }
        }
        false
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
        paths: &mut std::collections::BTreeSet<String>,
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
                if prior.contains(id) && !decided {
                    continue;
                }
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
                for (i, src) in [left, right].into_iter().enumerate() {
                    let (path, _) = src
                        .rsplit_once('#')
                        .ok_or_else(|| invalid("missing causal citation"))?;
                    let anchor = self.evidence_range(&n.id, id, src)?;
                    let other = [right, left][i]
                        .rsplit_once('#')
                        .filter(|(peer, _)| *peer == path)
                        .map(|(_, a)| a);
                    sources
                        .entry(path)
                        .or_default()
                        .push((id, n, content, anchor, other, i, decided));
                }
            }
        }
        for (path, refs) in sources {
            paths.insert(path.to_owned());
            let raw = std::fs::read_to_string(vault.mutation_path(path)?)?;
            let mut index = PassageIndex::new(&raw);
            for (id, n, content, anchor, other, i, decided) in refs {
                let stamp = index
                    .issue(Some(&anchor), other, content, &n.content, decided)
                    .ok_or_else(|| invalid("missing causal passage"))?;
                proofs
                    .entry(n.id.clone())
                    .or_default()
                    .entry(id.to_owned())
                    .or_default()[i] = stamp;
            }
        }
        Ok(proofs)
    }
}

impl Vault {
    pub fn needs_organizer_history(&self) -> Result<bool> {
        Ok(self.db.connection().query_row(
            "SELECT EXISTS(SELECT 1 FROM cause_proofs WHERE lhs='' OR rhs='')",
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
            .filter(|s| !s.path.is_empty())
            .map(|s| (s.path(), s))
            .collect();
        self.with_index_transaction(|v| v.restore_history(&states))
    }

    fn restore_history(&mut self, states: &HashMap<&str, &OrganizerState>) -> Result<bool> {
        let mut groups = BTreeMap::<String, Vec<_>>::new();
        let mut ids = std::collections::BTreeSet::new();
        let db = self.db.connection();
        let mut query = db.prepare_cached(
            "SELECT p.cause,p.effect,a.path,b.path FROM cause_proofs p
                JOIN cause_points a ON a.id=p.cause JOIN cause_points b ON b.id=p.effect
                WHERE p.lhs='' OR p.rhs=''",
        )?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let cause: String = row.get(0)?;
            let effect: String = row.get(1)?;
            let paths: [String; 2] = [row.get(2)?, row.get(3)?];
            if !paths.iter().all(|p| states.contains_key(p.as_str())) {
                continue;
            }
            ids.extend([cause.clone(), effect.clone()]);
            for (side, path) in paths.into_iter().enumerate() {
                groups
                    .entry(path)
                    .or_default()
                    .push((cause.clone(), effect.clone(), side));
            }
        }
        drop(rows);
        let cases = Cases::load(self, ids.iter().map(String::as_str))?;
        let mut verified = BTreeMap::new();
        for (id, (case, node)) in &cases.nodes {
            let Some((path, _)) = node.sources.first().and_then(|s| s.rsplit_once('#')) else {
                continue;
            };
            let Some(&state) = states.get(path) else {
                continue;
            };
            if !state.omitted.contains(id) && super::links::verified(node, state, case)? {
                verified.insert(id, node);
            }
        }
        let mut stamps = BTreeMap::<_, [String; 2]>::new();
        for (path, refs) in &groups {
            let state = states[path.as_str()];
            let Ok(raw) = std::fs::read_to_string(self.mutation_path(path)?) else {
                continue;
            };
            let hash = digest(raw.as_bytes());
            let lines: Vec<_> = raw.trim_start_matches('\u{feff}').lines().collect();
            let mut index = PassageIndex::new(&raw);
            let evidence = index.lines.verify(state, &cases, path, &hash, &lines)?;
            for (cause, effect, i) in refs {
                let Some((a, b)) = verified.get(cause).zip(verified.get(effect)) else {
                    continue;
                };
                if b.cause_proofs.contains_key(cause)
                    || !b.has_edge(crate::ast::EdgeRelation::Causes, cause)
                {
                    continue;
                }
                let range = |id: &String| Some(evidence.citations.get(id)?.rsplit_once('#')?.1);
                let anchors = [range(cause), range(effect)];
                if let Some(stamp) =
                    index.issue(anchors[*i], anchors[1 - *i], &a.content, &b.content, false)
                {
                    stamps.entry((cause, effect)).or_default()[*i] = stamp;
                }
            }
        }
        for ((cause, effect), [lhs, rhs]) in stamps {
            if !lhs.is_empty() && !rhs.is_empty() {
                db.prepare_cached("UPDATE cause_proofs SET lhs=?3,rhs=?4 WHERE cause=?1 AND effect=?2 AND (lhs='' OR rhs='')")?
                        .execute(rusqlite::params![cause,effect,lhs,rhs])?;
            }
        }
        drop(query);
        self.sync_causal_sources(&groups.into_keys().collect::<Vec<_>>())
    }

    /// Watcher entry point. A note can be outside the current extraction
    /// grant. Reading its local citation never authorizes an organizer write.
    pub fn sync_causal_sources(&mut self, paths: &[String]) -> Result<bool> {
        self.with_index_transaction(|v| {
            let mut changed = false;
            for path in paths {
                changed |= v.project_causes(path)?;
            }
            if changed {
                v.db.recompute_falsification_cascades("main")?;
                v.sync_what_if_branches()?;
            }
            Ok(changed)
        })
    }

    pub(in crate::vault) fn refresh_all_causes(&self, cases_changed: bool) -> Result<bool> {
        let conn = self.db.connection();
        let mut query = conn.prepare_cached(
            "SELECT DISTINCT path FROM cause_points WHERE
            EXISTS (SELECT 1 FROM cause_proofs WHERE cause=id OR effect=id)",
        )?;
        let mut changed = cases_changed;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            changed |= self.project_causes(&row.get::<_, String>(0)?)?;
        }
        if changed {
            self.db.recompute_falsification_cascades("main")?;
        }
        Ok(changed)
    }

    pub(in crate::vault) fn refresh_causes(&self, path: &str) -> Result<bool> {
        let changed = self.project_causes(path)?;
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
                    json_extract(a.sources_json,'$[0]'),json_extract(b.sources_json,'$[0]')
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
        let mut index = PassageIndex::new(&source);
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
            let valid = anchors
                .iter()
                .flatten()
                .filter_map(|s| s.rsplit_once('#'))
                .any(|(owner, range)| owner == path && index.valid(range, &cause, &effect, &stamp));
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
