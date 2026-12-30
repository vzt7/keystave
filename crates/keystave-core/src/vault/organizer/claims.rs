//! Index original directed assertions independently of the live edge set.
//! Only a new ID may stand for a cited observation. Matching both ends of
//! one claim here limits writes, never merges points or authorizes a link.
use super::super::sources::tool_citation;
use super::{
    invalid,
    links::pair,
    occurrences::{Events, Scope},
    Cases, Result, SourceLines, Vault, MARKER,
};
use crate::ast::{source_line_bounds, summary_text, CauseStatus, EdgePolarity, ParsedCaseDoc};
use std::collections::{BTreeMap, BTreeSet, HashMap};

type Pair = (String, String);
type Holds = BTreeMap<Pair, CauseStatus>;
type Points = BTreeMap<String, Point>;

#[derive(Default)]
struct Point {
    label: String,
    sources: Vec<String>,
}

impl Point {
    fn new(text: &str, sources: &[String]) -> Self {
        Self {
            label: summary_text(text),
            sources: sources.iter().map(|s| tool_citation(s)).collect(),
        }
    }
}

#[derive(PartialEq, Eq, PartialOrd, Ord, Clone, Copy)]
enum Key<'a> {
    Id(&'a str),
    Label(&'a str),
}

// Index by each endpoint's stable ID or summary. Verify the actual
// citation on a hit only. A common label alone never reserves a pair.
struct Claims<'a> {
    index: BTreeMap<(Key<'a>, Key<'a>), Vec<(&'a Pair, CauseStatus)>>,
    original: &'a Points,
}

impl<'a> Claims<'a> {
    fn new(holds: &'a Holds, original: &'a Points) -> Self {
        let mut claims = Self {
            index: BTreeMap::new(),
            original,
        };
        let keys = |id: &'a str| {
            std::iter::once(Key::Id(id)).chain(original.get(id).map(|p| Key::Label(&p.label)))
        };
        for (pair, &status) in holds {
            for effect in keys(&pair.0) {
                for cause in keys(&pair.1) {
                    claims
                        .index
                        .entry((effect, cause))
                        .or_default()
                        .push((pair, status));
                }
            }
        }
        claims
    }

    fn status(
        &self,
        effect: &str,
        cause: &str,
        inputs: &Points,
        mut notes: Option<&mut Reports>,
    ) -> Option<CauseStatus> {
        let alias = |id: &str| inputs.get(id).map(|p| Key::Label(&p.label));
        let e = if self.original.contains_key(effect) {
            Key::Id(effect)
        } else {
            alias(effect).unwrap_or(Key::Id(effect))
        };
        let keys = std::iter::once(Key::Id(cause)).chain(alias(cause));
        for c in keys {
            for &((a, b), status) in self.index.get(&(e, c)).into_iter().flatten() {
                if a == effect && b == cause {
                    return Some(status);
                }
                let Some((left, right)) = self.original.get(a).zip(self.original.get(b)) else {
                    continue;
                };
                let Some(at) = left.sources.first() else {
                    continue;
                };
                let cited = |id: &str, source: &str| {
                    inputs
                        .get(id)
                        .is_some_and(|p| p.sources.iter().any(|s| overlap(s, source)))
                };
                let missing = |id: &str| inputs.get(id).is_some_and(|p| p.sources.is_empty());
                let same_effect = a == effect || cited(effect, at);
                // A predecessor can be restated on the effect's line.
                // A known, independent occurrence keeps its own identity.
                let same_cause = b == cause
                    || cited(cause, at)
                    || (!self.original.contains_key(cause)
                        && right.sources.first().is_some_and(|s| cited(cause, s)));
                if same_effect && (same_cause || missing(cause)) || same_cause && missing(effect) {
                    return Some(status);
                }
                // A withdrawn observation no longer has a live proof to
                // relocate it. Require a shared explicit incident when the
                // other end matches but this citation has moved.
                if let Some(notes) = notes.as_deref_mut() {
                    if notes.same_incident(
                        [inputs.get(effect), inputs.get(cause)],
                        [left, right],
                        [same_effect, same_cause],
                    ) {
                        return Some(status);
                    }
                }
            }
        }
        None
    }
}

impl Cases {
    pub(super) fn reserved_pairs<'a>(
        &self,
        vault: &Vault,
        inputs: impl Iterator<Item = (&'a str, &'a str, &'a str)>,
        pairs: impl Iterator<Item = (&'a str, &'a str)>,
    ) -> Result<Holds> {
        let mut pairs = pairs.peekable();
        if self.nodes.is_empty() || pairs.peek().is_none() {
            return Ok(Holds::new());
        }
        let mut query = vault.db.connection().prepare_cached(
            "SELECT effect,cause FROM cause_proofs WHERE blocked!=0
             AND effect IN (SELECT value FROM json_each(?1))",
        )?;
        let ids = serde_json::to_string(&self.nodes.keys().collect::<Vec<_>>())?;
        let suspended = query
            .query_map([ids], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<BTreeSet<Pair>>>()?;
        let holds: Holds = self
            .nodes
            .values()
            .flat_map(|(_, n)| {
                n.inactive_causes
                    .iter()
                    .map(|r| ((n.id.clone(), r.cause.clone()), r.status))
            })
            .chain(suspended.iter().cloned().map(|k| (k, CauseStatus::Pending)))
            .collect();
        if holds.is_empty() {
            return Ok(Holds::new());
        }
        let points: BTreeMap<_, _> = inputs
            .map(|(id, text, at)| {
                (
                    id.to_owned(),
                    Point {
                        label: summary_text(text),
                        sources: vec![at.into()],
                    },
                )
            })
            .collect();
        let mut original = vault.claim_points(holds.keys())?;
        for (id, p) in &points {
            if self.nodes.contains_key(id) {
                original
                    .entry(id.clone())
                    .or_default()
                    .sources
                    .clone_from(&p.sources);
            }
        }
        let held = Claims::new(&holds, &original);
        let mut blocked = Holds::new();
        for (a, b) in pairs {
            // Only extraction may reconcile the original directed proof.
            if suspended.contains(&(a.to_owned(), b.to_owned())) {
                continue;
            }
            if let Some(status) = held
                .status(a, b, &points, None)
                .or_else(|| held.status(b, a, &points, None))
            {
                blocked.insert(pair(a, b), status);
            }
        }
        Ok(blocked)
    }
}

fn protected() -> crate::KeystaveError {
    invalid("This pair is protected by a causal review. Resolve it in Review.")
}

impl Vault {
    // Fetch both endpoints by primary key, even when the tool wrote
    // the other end on an earlier turn. Supplemental reports never
    // transfer ownership of a managed observation.
    fn claim_points<'a>(&self, pairs: impl Iterator<Item = &'a Pair>) -> Result<Points> {
        let ids: BTreeSet<_> = pairs.flat_map(|(a, b)| [a, b]).collect();
        let mut q = self.db.connection().prepare_cached(
            "SELECT n.id,n.content,n.sources_json,p.label FROM json_each(?1) j
             CROSS JOIN nodes n ON n.branch_id='main' AND n.id=j.value
             LEFT JOIN cause_points p ON p.id=n.id",
        )?;
        let mut rows = q.query([serde_json::to_string(&ids)?])?;
        let mut points = Points::new();
        while let Some(row) = rows.next()? {
            let mut sources: Vec<String> = serde_json::from_str(&row.get::<_, String>(2)?)?;
            let point = if let Some(label) = row.get(3)? {
                sources.truncate(1);
                Point { label, sources }
            } else {
                Point::new(&row.get::<_, String>(1)?, &sources)
            };
            points.insert(row.get(0)?, point);
        }
        Ok(points)
    }

    pub(in crate::vault) fn check_tool_status(
        &self,
        target: &str,
        author: Option<&str>,
    ) -> Result<()> {
        use crate::ast::normalize_node_id;
        let managed: bool = self
            .db
            .connection()
            .prepare_cached("SELECT EXISTS(SELECT 1 FROM cause_points WHERE id IN (?1,?2))")?
            .query_row(
                rusqlite::params![normalize_node_id(target), author.map(normalize_node_id)],
                |r| r.get(0),
            )?;
        if managed {
            return Err(invalid(
                "Use the editor to change the status of an extracted point",
            ));
        }
        Ok(())
    }

    // History is a second route onto the mainline. The signed observations
    // in a snapshot may be restored, but a tool cannot change a human decision
    // or use a manual case's older bytes to publish a reserved pair.
    pub(in crate::vault) fn check_tool_undo(
        &self,
        current: Option<&str>,
        previous: Option<&str>,
    ) -> Result<()> {
        fn decisions(case: Option<&ParsedCaseDoc>) -> BTreeSet<(&str, &str, &str, &str)> {
            let mut seen = BTreeSet::new();
            for n in case.into_iter().flat_map(|doc| &doc.nodes) {
                for record in &n.inactive_causes {
                    if record.status == CauseStatus::Withdrawn {
                        seen.insert((
                            n.id.as_str(),
                            record.cause.as_str(),
                            "withdrawn",
                            record.revision.as_str(),
                        ));
                    }
                }
                for (cause, [left, right]) in &n.cause_proofs {
                    if !super::freshness::automatic(right) {
                        seen.insert((&n.id, cause, left, right));
                    }
                }
                for (cause, sources) in &n.cause_sources {
                    for stamp in sources.values().filter(|s| !super::freshness::automatic(s)) {
                        seen.insert((&n.id, cause, "report", stamp));
                    }
                }
            }
            seen
        }
        if current == previous {
            return Ok(());
        }
        let live = current.map(crate::ast::parse_case_markdown).transpose()?;
        let restore = previous.map(crate::ast::parse_case_markdown).transpose()?;
        if decisions(live.as_ref()) != decisions(restore.as_ref()) {
            return Err(invalid(
                "Only a person can undo a causal decision from Mutation History",
            ));
        }
        if let Some(restored) = restore {
            self.check_tool_claims(live.as_ref(), &restored, true)?;
        }
        Ok(())
    }

    pub(in crate::vault) fn check_tool_claims(
        &self,
        before: Option<&ParsedCaseDoc>,
        after: &ParsedCaseDoc,
        restoring: bool,
    ) -> Result<()> {
        let managed = |doc: &ParsedCaseDoc| doc.frontmatter.tags.iter().any(|t| t == MARKER);
        let organized = managed(after);
        if !restoring
            && (before.is_some_and(managed) != organized
                || organized
                    && before.is_some_and(|doc| doc.frontmatter.title != after.frontmatter.title))
        {
            return Err(protected());
        }
        let mut old: HashMap<_, _> = before
            .into_iter()
            .flat_map(|d| &d.nodes)
            .map(|n| (n.id.as_str(), n))
            .collect();
        let mut changed = Vec::new();
        let mut pairs = BTreeSet::new();
        for node in &after.nodes {
            let prior = old.remove(node.id.as_str());
            if prior.is_some_and(|p| {
                p.section_heading == node.section_heading && p.check_written_node(node).is_ok()
            }) {
                continue;
            }
            // An edit to any managed field invalidates the author's lease.
            if !restoring && organized && node.id.contains("-org-") {
                return Err(protected());
            }
            let same = prior.filter(|p| p.content == node.content && p.sources == node.sources);
            if same.is_none() {
                changed.push(&node.id);
            }
            for group in node
                .edge_groups
                .iter()
                .filter(|g| g.relation.polarity() == EdgePolarity::Positive)
            {
                for target in &group.target_ids {
                    if !same.is_some_and(|n| n.has_edge(group.relation, target)) {
                        pairs.insert(pair(&node.id, target));
                    }
                }
            }
        }
        if !restoring && organized && old.keys().any(|id| id.contains("-org-")) {
            return Err(protected());
        }
        // A citation or label can be supplied after the other endpoint
        // authored the edge, even when this request carries no edges.
        if !changed.is_empty() {
            let mut q = self.db.connection().prepare_cached(
                "WITH ids(id) AS MATERIALIZED (SELECT value FROM json_each(?1))
                 SELECT source_id,target_id FROM edges
                 WHERE branch_id='main' AND polarity='positive'
                 AND (source_id IN ids OR target_id IN ids)",
            )?;
            let mut rows = q.query([serde_json::to_string(&changed)?])?;
            while let Some(row) = rows.next()? {
                pairs.insert(pair(&row.get::<_, String>(0)?, &row.get::<_, String>(1)?));
            }
        }
        if pairs.is_empty() {
            return Ok(());
        }
        let mut points = self.claim_points(pairs.iter())?;
        let ids: BTreeSet<_> = pairs.iter().flat_map(|(a, b)| [a, b]).collect();
        for n in after.nodes.iter().filter(|n| ids.contains(&n.id)) {
            points.insert(n.id.clone(), Point::new(&n.content, &n.sources));
        }
        let holds = self.tool_holds(&points, &pairs)?;
        if holds.is_empty() {
            return Ok(());
        }
        let original = self.claim_points(holds.keys())?;
        let claims = Claims::new(&holds, &original);
        let mut notes = Reports {
            vault: self,
            events: BTreeMap::new(),
        };
        for (a, b) in &pairs {
            if claims
                .status(a, b, &points, Some(&mut notes))
                .or_else(|| claims.status(b, a, &points, Some(&mut notes)))
                .is_some()
            {
                return Err(protected());
            }
        }
        Ok(())
    }

    fn tool_holds(&self, points: &Points, pairs: &BTreeSet<Pair>) -> Result<Holds> {
        let mut locations = BTreeMap::<_, Vec<_>>::new();
        for (id, point) in points {
            for source in point.sources.iter().filter(|s| s.starts_with("sources/")) {
                let (path, start, end) = bounds(source);
                locations
                    .entry((path, point.label.as_str()))
                    .or_default()
                    .push(((start, end), id));
            }
        }
        // A handoff decision covers both crossings of the same boundary.
        // An alias must use the same review path as its managed original.
        let mut owners = BTreeMap::<_, BTreeSet<_>>::new();
        let mut probes = self.db.connection().prepare_cached(
            "SELECT p.id,j.key,p.anchor,
                CASE WHEN p.moved_at IS NOT NULL THEN
                    (SELECT json_extract(n.sources_json,'$[0]') FROM nodes n WHERE n.id=p.id AND n.branch_id='main') END
             FROM json_each(?1) j CROSS JOIN cause_points p
                ON p.path=json_extract(j.value,'$[0]') AND p.label=json_extract(j.value,'$[1]')")?;
        let locations: Vec<_> = locations.into_iter().collect();
        let keys = locations.iter().map(|(k, _)| k).collect::<Vec<_>>();
        let mut rows = probes.query([serde_json::to_string(&keys)?])?;
        let mut matched: Vec<Vec<_>> = (0..keys.len()).map(|_| Vec::new()).collect();
        while let Some(row) = rows.next()? {
            let span = if let Ok(src) = row.get_ref(3)?.as_str() {
                let (_, a, b) = bounds(src);
                (a, b)
            } else if let Ok(r) =
                source_line_bounds(row.get_ref(2)?.as_str().unwrap_or_default(), usize::MAX)
            {
                r
            } else {
                continue;
            };
            matched[row.get::<_, usize>(1)?].push((span, row.get::<_, String>(0)?));
        }
        let mut candidates: Vec<_> = points.keys().cloned().collect();
        for (((path, _), uses), originals) in locations.into_iter().zip(matched) {
            if originals.is_empty() {
                continue;
            }
            let prior = overlaps(&originals);
            let proposed = overlaps(&uses);
            for (span, id) in uses {
                if prior(span) {
                    owners.entry(id).or_default().insert(path);
                }
            }
            // Keep a unique former occurrence for the incident check even
            // when both passages moved. Its label alone grants no identity.
            let unique = originals.len() == 1;
            candidates.extend(
                originals
                    .into_iter()
                    .filter(|(span, _)| unique || proposed(*span))
                    .map(|(_, id)| id),
            );
        }
        if pairs.iter().any(|(a, b)| {
            owners
                .get(a)
                .zip(owners.get(b))
                .is_some_and(|(x, y)| x.is_disjoint(y))
        }) {
            return Err(protected());
        }
        let mut q = self.db.connection().prepare_cached(
            "WITH candidates(id) AS MATERIALIZED (
               SELECT value FROM json_each(?1))
             SELECT effect,cause FROM candidates c CROSS JOIN cause_reservations r ON r.effect=c.id OR r.cause=c.id
             UNION ALL
             SELECT effect,cause FROM candidates c CROSS JOIN cause_proofs h ON h.effect=c.id WHERE h.blocked!=0
             UNION ALL
             SELECT effect,cause FROM candidates c CROSS JOIN cause_proofs h ON h.cause=c.id WHERE h.blocked!=0")?;
        let holds = q
            .query_map([serde_json::to_string(&candidates)?], |r| {
                Ok(((r.get(0)?, r.get(1)?), CauseStatus::Pending))
            })?
            .collect::<rusqlite::Result<Holds>>()?;
        Ok(holds)
    }
}

// Test interval intersection by the greatest end among ranges starting
// before the query ends. Never form the product of two repeated labels.
fn overlaps<T>(rows: &[((usize, usize), T)]) -> impl Fn((usize, usize)) -> bool + use<T> {
    let mut spans: Vec<_> = rows.iter().map(|r| r.0).collect();
    spans.sort_unstable();
    for i in 1..spans.len() {
        spans[i].1 = spans[i].1.max(spans[i - 1].1);
    }
    move |(a, b)| {
        let i = spans.partition_point(|r| r.0 <= b);
        i != 0 && spans[i - 1].1 >= a
    }
}

fn bounds(src: &str) -> (&str, usize, usize) {
    src.rsplit_once('#')
        .and_then(|(p, s)| {
            source_line_bounds(s, usize::MAX)
                .ok()
                .map(|(a, b)| (p, a, b))
        })
        .unwrap_or((src, 1, usize::MAX))
}

fn overlap(a: &str, b: &str) -> bool {
    let (p, x, y) = bounds(a);
    let (q, i, j) = bounds(b);
    p == q && i <= y && x <= j
}

// Load each referenced note at most once, and only after a two-label
// match to a specific decision has failed the cheap citation check.
struct Reports<'a> {
    vault: &'a Vault,
    events: BTreeMap<String, Option<Events>>,
}

impl Reports<'_> {
    fn scope(&mut self, src: &str) -> Scope {
        let (path, first, last) = bounds(src);
        if !path.starts_with("sources/") || last == usize::MAX {
            return Scope::default();
        }
        let events = self.events.entry(path.into()).or_insert_with(|| {
            let data = std::fs::read_to_string(self.vault.mutation_path(path).ok()?).ok()?;
            Some(SourceLines::for_path(&data.lines().collect::<Vec<_>>(), path).events)
        });
        events
            .as_ref()
            .map(|e| e.scope(first, last))
            .unwrap_or_default()
    }

    fn same_incident(
        &mut self,
        inputs: [Option<&Point>; 2],
        prior: [&Point; 2],
        matched: [bool; 2],
    ) -> bool {
        let mut scope = |i: usize| {
            let old = prior[i].sources.first()?;
            let original = self.scope(old);
            if matched[i] {
                return Some(original);
            }
            let mut current = Scope::default();
            for src in &inputs[i]?.sources {
                if matched[1 - i] || bounds(src).0 == bounds(old).0 {
                    current.include(self.scope(src));
                }
            }
            (!original.conflicts(current)).then_some(current)
        };
        scope(0)
            .zip(scope(1))
            .is_some_and(|(a, b)| a.same_incident(b))
    }
}
