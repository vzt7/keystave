//! Index original directed assertions independently of the live edge set.
//! Match local occurrences by ID and citation, and numbered reports by
//! incident. Extraction and tools share this check without merging observations.
use super::super::sources::tool_citation;
use super::{
    invalid,
    links::pair,
    occurrences::{Events, Scope},
    Cases, OrganizerContextNode, OrganizerHistory, OrganizerProposal, PendingClaims, Result,
    SourceLines, Vault, MARKER,
};
use crate::ast::{source_line_bounds, summary_text, CauseStatus, EdgePolarity, ParsedCaseDoc};
use std::collections::{BTreeMap, BTreeSet, HashMap};

mod history;

type Pair = (String, String);
type Holds = BTreeMap<Pair, CauseStatus>;
// Keep each signed endpoint. The result can be unnumbered even when
// the cause identifies the original incident, and vice versa.
type Origins = BTreeSet<String>;

fn nomination(claim: &super::OrganizerCauseReview) -> Origins {
    claim
        .incident
        .iter()
        .flat_map(|s| s.split('+'))
        .map(str::to_owned)
        .collect()
}

// A dated question keeps a secondary, denial-only lookup key. The
// prefix prevents two distinct explicit dates matching via this key.
fn undated_key(scope: Scope, cause: &str, effect: &str) -> String {
    format!("~{}", incident_key(scope.without_date(), cause, effect))
}

// Old sidecars stored a dated endpoint alongside its bare peer. Only
// a wholly undated question can acquire an arbitrary first date. Preserve
// the original date through an intermediate edit that drops it.
pub(super) fn renew_nomination(old: &str, new: &str) -> Option<String> {
    let exact = |key: &str| !key.starts_with('~') && old.split('+').any(|k| k == key);
    if new.contains('+') {
        return new
            .split('+')
            .any(|key| exact(key) || key.strip_prefix('~') == Some(old))
            .then(|| new.to_owned());
    }
    if old.split('+').any(|k| k.strip_prefix('~') == Some(new)) {
        return Some(old.to_owned());
    }
    if exact(new) {
        let dated = old.split('+').find(|k| *k != new && !k.starts_with('~'));
        return Some(dated.map_or_else(|| new.to_owned(), |d| format!("{d}+~{new}")));
    }
    None
}

#[cfg(test)]
#[test]
fn dated_nominations_cannot_move_between_days_via_an_undated_endpoint() {
    for old in ["day1+bare", "bare+day1", "day1+~bare"] {
        let partial = renew_nomination(old, "bare").unwrap();
        assert_eq!(partial, "day1+~bare");
        for key in [old, partial.as_str()] {
            assert!(renew_nomination(key, "day2+~bare").is_none());
            assert!(renew_nomination(key, "day1+~bare").is_some());
            assert!(renew_nomination(key, "other").is_none());
        }
    }
    assert!(renew_nomination("bare", "day2+~bare").is_some());
}

// A nomination predates the two endpoint stamps. Keep each distinct
// numbered identity, including when just one note specifies a date.
// A single key retains the historical sidecar representation.
pub(super) fn nomination_key(scopes: [Scope; 2], labels: (&str, &str)) -> Option<String> {
    let mut keys = Origins::new();
    for s in scopes[0].reservations(scopes[1]) {
        keys.insert(incident_key(s, labels.0, labels.1));
        if s != s.without_date() {
            keys.insert(undated_key(s, labels.0, labels.1));
        }
    }
    (!keys.is_empty()).then(|| keys.into_iter().collect::<Vec<_>>().join("+"))
}

fn signed_origins(stamps: [Option<String>; 2]) -> Origins {
    stamps
        .iter()
        .filter_map(|s| recorded(s.as_deref()).map(str::to_owned))
        .collect()
}
type Authored = BTreeMap<Pair, Origins>;
type Points = BTreeMap<String, Point>;
// Indexed by proposed (cause, effect) keys. An ambiguous prior decision
// still prevents a copy, but cannot identify a unique recipient of evidence.
pub(super) type Repeats<'a> = BTreeMap<(&'a str, &'a str), Option<Pair>>;
type Incidents = BTreeMap<(Pair, Scope), Vec<Pair>>;

#[derive(Default)]
struct Point {
    content: String,
    label: String,
    sources: Vec<String>,
}

impl Point {
    fn new(text: &str, sources: &[String]) -> Self {
        Self {
            content: text.into(),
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
    index: BTreeMap<(Key<'a>, Key<'a>), Vec<&'a Pair>>,
    original: &'a Points,
}

impl<'a> Claims<'a> {
    fn new(pairs: impl Iterator<Item = &'a Pair>, original: &'a Points) -> Self {
        let mut claims = Self {
            index: BTreeMap::new(),
            original,
        };
        let keys = |id: &'a str| {
            std::iter::once(Key::Id(id)).chain(original.get(id).map(|p| Key::Label(&p.label)))
        };
        for pair in pairs {
            for effect in keys(&pair.0) {
                for cause in keys(&pair.1) {
                    claims.index.entry((effect, cause)).or_default().push(pair);
                }
            }
        }
        claims
    }

    // Resolve identity once, independently of the policy for that pair.
    fn find(
        &self,
        a: &str,
        b: &str,
        inputs: &Points,
        mut notes: Option<&mut Reports>,
    ) -> Option<&'a Pair> {
        self.directed(a, b, inputs, notes.as_deref_mut())
            .or_else(|| self.directed(b, a, inputs, notes))
    }

    fn directed(
        &self,
        effect: &str,
        cause: &str,
        inputs: &Points,
        mut notes: Option<&mut Reports>,
    ) -> Option<&'a Pair> {
        let alias = |id: &str| inputs.get(id).map(|p| Key::Label(&p.label));
        let e = if self.original.contains_key(effect) {
            Key::Id(effect)
        } else {
            alias(effect).unwrap_or(Key::Id(effect))
        };
        let keys = std::iter::once(Key::Id(cause)).chain(alias(cause));
        for c in keys {
            for &key in self.index.get(&(e, c)).into_iter().flatten() {
                let (a, b) = key;
                if a == effect && b == cause {
                    return Some(key);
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
                    return Some(key);
                }
                // A moved passage or a separate account needs an
                // unambiguous incident, even for a withdrawn claim.
                if let Some(notes) = notes.as_deref_mut() {
                    if notes.same_incident(
                        key,
                        [inputs.get(effect), inputs.get(cause)],
                        [left, right],
                        [same_effect, same_cause],
                    ) {
                        return Some(key);
                    }
                }
            }
        }
        None
    }
}

impl Cases {
    pub(super) fn inactive_claims(&self) -> impl Iterator<Item = (&str, &str, CauseStatus)> {
        self.nodes.values().flat_map(|(_, n)| {
            n.inactive_causes
                .iter()
                .map(|r| (n.id.as_str(), r.cause.as_str(), r.status))
        })
    }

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
            .inactive_claims()
            .map(|(e, c, status)| ((e.to_owned(), c.to_owned()), status))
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
                        content: text.into(),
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
        let held = Claims::new(holds.keys(), &original);
        let mut blocked = Holds::new();
        for (a, b) in pairs {
            // Only extraction may reconcile the original directed proof.
            if suspended.contains(&(a.to_owned(), b.to_owned())) {
                continue;
            }
            if let Some(key) = held.find(a, b, &points, None) {
                blocked.insert(pair(a, b), holds[key]);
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
        if ids.is_empty() {
            return Ok(Points::new());
        }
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
                Point {
                    content: row.get(1)?,
                    label,
                    sources,
                }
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
        let ids = self.claim_locations(&points, &pairs)?;
        let mut authored = self.authored_claims(&ids)?;
        // A first nomination can only name two managed endpoints. Avoid
        // opening queue state for unrelated manual documents.
        let mut managed = self
            .db
            .connection()
            .prepare_cached("SELECT 1 FROM cause_points WHERE id=?1 OR label=?2 LIMIT 1")?;
        for (id, point) in &points {
            if managed.exists(rusqlite::params![id, point.label])? {
                self.include_pending_reservations(&mut authored)?;
                break;
            }
        }
        let original = self.claim_points(authored.keys())?;
        let mut notes = Reports::new(self, &authored);
        let claims = Claims::new(authored.keys(), &original);
        if pairs
            .iter()
            .any(|(a, b)| claims.find(a, b, &points, Some(&mut notes)).is_some())
        {
            return Err(protected());
        }
        notes.check_reports(&points, &pairs)
    }

    // A pre-upgrade decision may have no dated checkpoint. Consult the
    // latest local before-image only as a candidate for a signed origin.
    // This never restores files or provides positive evidence.
    pub(super) fn previous_events(&self, path: &str, expected: Option<&str>) -> Option<Events> {
        let mut latest = self
            .db
            .connection()
            .prepare_cached(
                "SELECT mutation_id FROM mutation_log WHERE undone=0 AND file_path=?1
             ORDER BY rowid DESC LIMIT 1",
            )
            .ok()?;
        let id: String = latest.query_row([path], |r| r.get(0)).ok()?;
        let snapshot = self.db.undoable_mutation(Some(&id)).ok()??;
        let raw = snapshot
            .snapshots
            .iter()
            .find(|s| s.rel_path == path)?
            .previous_markdown
            .as_ref()?;
        if expected.is_some_and(|hash| super::digest(raw.as_bytes()) != hash) {
            return None;
        }
        let lines: Vec<_> = raw.trim_start_matches('\u{feff}').lines().collect();
        Some(Events::index(&super::structure::Structure::for_path(
            &lines, path,
        )))
    }

    /// Early nominations omitted the incident if only one endpoint
    /// specified a date. Trust that date only on the exact original bytes
    /// and at the checkpoint's own citation. Current evidence is rechecked
    /// separately before even offering the decision.
    pub fn organizer_prior_incident(
        &self,
        prior: &super::OrganizerState,
        citation: &str,
        labels: (&str, &str),
    ) -> Option<String> {
        let (path, first, last) = bounds(citation);
        if path != prior.path() || last == usize::MAX {
            return None;
        }
        let event = self
            .previous_events(path, Some(prior.source_digest()))?
            .scope(first, last);
        if event == event.without_date() {
            return None;
        }
        nomination_key([event, event], labels)
    }

    fn reservation_queue<T: serde::de::DeserializeOwned>(&self) -> Result<Option<T>> {
        let dir = self.root().join(".keystave");
        let path = dir.join("organizer-queue.json");
        let meta = match path.symlink_metadata() {
            Ok(meta) => meta,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(err) => return Err(err.into()),
        };
        if !meta.is_file()
            || meta.len() >= Self::ORGANIZER_METADATA_LIMIT as u64
            || dir.canonicalize()? != self.root().canonicalize()?.join(".keystave")
        {
            return Err(protected());
        }
        serde_json::from_slice(&std::fs::read(path)?)
            .map(Some)
            .map_err(|_| protected())
    }

    // First nominations have no Markdown row. All tool transports (including
    // headless MCP and undo) consult the same persisted, denial-only subset
    // under the project lock. Never accept a path, permission, source text or
    // positive decision from this file. Only indexed points can match.
    fn include_pending_reservations(&self, authored: &mut Authored) -> Result<()> {
        #[derive(serde::Deserialize)]
        struct Queue {
            // A missing index denotes the original per-file format.
            // Explicit null or a malformed index must still fail closed.
            #[serde(default, deserialize_with = "present")]
            reviews: Option<Reviews>,
            files: BTreeMap<String, Task>,
        }
        fn present<'de, D: serde::Deserializer<'de>>(
            d: D,
        ) -> std::result::Result<Option<Reviews>, D::Error> {
            serde::Deserialize::deserialize(d).map(Some)
        }
        #[derive(serde::Deserialize)]
        struct Task {
            #[serde(default)]
            findings: Vec<Entry>,
        }
        #[derive(serde::Deserialize)]
        struct Reviews {
            entries: BTreeMap<String, Entry>,
        }
        #[derive(serde::Deserialize)]
        struct Entry {
            claim: super::OrganizerCauseReview,
        }
        let Some(queue) = self.reservation_queue::<Queue>()? else {
            return Ok(());
        };
        let indexed = queue.reviews.is_some();
        let entries = queue
            .reviews
            .into_iter()
            .flat_map(|r| r.entries.into_values())
            .chain(
                queue
                    .files
                    .into_values()
                    .filter(|_| !indexed)
                    .flat_map(|t| t.findings),
            );
        for Entry { claim } in entries {
            if !claim.suspended && claim.cause.contains("-org-") && claim.effect.contains("-org-") {
                let origins = nomination(&claim);
                authored
                    .entry((claim.effect, claim.cause))
                    .or_insert(origins);
            }
        }
        Ok(())
    }

    fn claim_locations(&self, points: &Points, pairs: &BTreeSet<Pair>) -> Result<Vec<String>> {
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
        Ok(candidates)
    }

    fn authored_claims(&self, candidates: &[String]) -> Result<Authored> {
        // Include live claims too. A detached copy would remain effective
        // after a correction invalidates the original.
        let mut q = self.db.connection().prepare_cached(
            "WITH candidates(id) AS MATERIALIZED (SELECT DISTINCT value FROM json_each(?1))
             SELECT effect,cause,r.lhs,r.rhs FROM candidates c CROSS JOIN cause_reservations r ON r.effect=c.id OR r.cause=c.id
             UNION ALL
             SELECT effect,cause,coalesce(h.bound_lhs,h.lhs),coalesce(h.bound_rhs,h.rhs) FROM candidates c CROSS JOIN cause_proofs h ON h.effect=c.id
             UNION ALL
             SELECT effect,cause,coalesce(h.bound_lhs,h.lhs),coalesce(h.bound_rhs,h.rhs) FROM candidates c CROSS JOIN cause_proofs h ON h.cause=c.id")?;
        let claims = q
            .query_map([serde_json::to_string(candidates)?], |r| {
                let stamps = [r.get::<_, Option<String>>(2)?, r.get(3)?];
                Ok(((r.get(0)?, r.get(1)?), signed_origins(stamps)))
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(claims)
    }

    // Use the indexed observations, not model recall or writable ownership,
    // to find claims involving the proposed labels. Query one endpoint and
    // its actual neighbors rather than pairing every occurrence of two labels.
    fn report_candidates(
        &self,
        labels: &[&Pair],
        pending: Option<PendingClaims<'_>>,
    ) -> Result<Authored> {
        let mut q = self.db.connection().prepare_cached(
            "WITH labels(label) AS MATERIALIZED (
               SELECT DISTINCT json_extract(j.value,'$[0]') FROM json_each(?1) j
               WHERE EXISTS (SELECT 1 FROM cause_points WHERE label=json_extract(j.value,'$[1]')))
             SELECT p.id,p.path FROM labels j CROSS JOIN cause_points p ON p.label=j.label",
        )?;
        let mut rows = q.query([serde_json::to_string(labels)?])?;
        let mut ids = Vec::new();
        let mut paths = BTreeSet::<String>::new();
        while let Some(row) = rows.next()? {
            ids.push(row.get(0)?);
            if pending.is_some() {
                paths.insert(row.get(1)?);
            }
        }
        let mut claims = self.authored_claims(&ids)?;
        if let Some(pending) = pending {
            for path in paths {
                for claim in pending(&path) {
                    claims
                        .entry((claim.effect.clone(), claim.cause.clone()))
                        .or_insert_with(|| nomination(claim));
                }
            }
        }
        Ok(claims)
    }

    pub(super) fn repeated_claims<'a>(
        &self,
        proposal: &'a OrganizerProposal,
        events: &Events,
        owns: impl Fn(&str, &str) -> bool,
        context: &BTreeMap<&str, &OrganizerContextNode>,
        history: &OrganizerHistory,
    ) -> Result<Repeats<'a>> {
        let authored = Authored::new();
        let mut notes = Reports::new(self, &authored);
        let points: HashMap<_, _> = proposal
            .nodes
            .iter()
            .map(|n| {
                (
                    n.key.as_str(),
                    (events.scope(n.line_start, n.line_end), n.content.as_str()),
                )
            })
            .collect();
        let mut batch = ReportBatch::default();
        for n in &proposal.nodes {
            let (scope, effect) = points[n.key.as_str()];
            for edge in &n.edges {
                let target = edge.target.as_str();
                let (other, cause) = if let Some(&point) = points.get(target) {
                    point
                } else {
                    // Direct references carry the published observation, not
                    // the proposed effect's location. Use eligible peers only.
                    let Some(old) = context.get(target) else {
                        continue;
                    };
                    let Some(src) = old.sources.first() else {
                        continue;
                    };
                    if (history.recorded)(bounds(src).0).is_none() {
                        continue;
                    }
                    (notes.scope(src), old.content.as_str())
                };
                batch.insert((target, n.key.as_str()), (cause, effect), [other, scope]);
            }
        }
        batch.find(&mut notes, owns, Some(history.pending))
    }
}

type Hop<'a> = (&'a str, &'a str);

/// Capture matches before allocating local IDs or publishing a link batch.
/// A request uses proposal keys or stable IDs in source → result order.
#[derive(Default)]
pub(super) struct ReportBatch<'a> {
    scopes: HashMap<Pair, BTreeSet<Scope>>,
    hops: Vec<(Hop<'a>, Pair, Scope, bool)>,
}

impl<'a> ReportBatch<'a> {
    /// Keep all occurrences for extraction. A link batch can nominate
    /// only the first crossing of a given incident and endpoint pair.
    pub(super) fn insert(
        &mut self,
        ids: Hop<'a>,
        (cause, effect): Hop<'_>,
        [left, right]: [Scope; 2],
    ) -> bool {
        // Either endpoint can still identify a prior decision after the other
        // note loses its number. Only two matching reports can add evidence.
        let mut first = true;
        for scope in left.reservations(right) {
            let labels = (summary_text(effect), summary_text(cause));
            first &= self
                .scopes
                .entry(pair(&labels.0, &labels.1))
                .or_default()
                .insert(scope);
            self.hops
                .push((ids, labels, scope, left.same_incident(right)));
        }
        first
    }

    pub(super) fn reserved(
        self,
        vault: &Vault,
        pending: PendingClaims<'_>,
    ) -> Result<BTreeSet<Pair>> {
        let repeats = self.find(
            &mut Reports::new(vault, &Authored::new()),
            |a, b| a == b,
            Some(pending),
        )?;
        Ok(repeats
            .into_keys()
            .map(|(a, b)| (a.to_owned(), b.to_owned()))
            .collect())
    }

    pub(super) fn crossings(
        self,
        vault: &Vault,
        pending: Option<PendingClaims>,
    ) -> Result<Repeats<'a>> {
        self.find(
            &mut Reports::new(vault, &Authored::new()),
            |_, _| false,
            pending,
        )
    }

    fn find(
        self,
        notes: &mut Reports,
        owns: impl Fn(&str, &str) -> bool,
        pending: Option<PendingClaims>,
    ) -> Result<Repeats<'a>> {
        if self.hops.is_empty() {
            return Ok(Repeats::new());
        }
        let claims = notes.numbered(
            &self.scopes.keys().collect::<Vec<_>>(),
            pending,
            |_, key| self.scopes.get(key).cloned().unwrap_or_default(),
        )?;
        let mut repeated = Repeats::new();
        for (keys, labels, scope, confirmed) in self.hops {
            let requested = (labels, scope);
            if let Some(prior) = claims.get(&requested) {
                // A crossing and the author's local step can have the same
                // labels. Only the author may reconcile that original step.
                if !prior
                    .iter()
                    .any(|(e, c)| owns(keys.0, c) && owns(keys.1, e))
                {
                    repeated.insert(
                        keys,
                        (confirmed && prior.len() == 1).then(|| prior[0].clone()),
                    );
                }
            } else {
                let ((e, c), scope) = requested;
                if claims.contains_key(&((c, e), scope)) {
                    repeated.insert(keys, None);
                }
            }
        }
        Ok(repeated)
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
    authored: &'a Authored,
    vault: &'a Vault,
    events: BTreeMap<String, Option<Events>>,
    dated: Option<BTreeMap<String, Vec<Scope>>>,
    before: BTreeMap<String, Option<Events>>,
}

fn recorded(stamp: Option<&str>) -> Option<&str> {
    stamp
        .filter(|s| s.as_bytes().get(16) == Some(&b'f'))
        .and_then(|s| s.get(32..40))
}

pub(super) fn incident_key(scope: Scope, cause: &str, effect: &str) -> String {
    SourceLines::claim_identity(scope, cause, effect)
        .finalize()
        .to_hex()[..8]
        .to_owned()
}

impl<'a> Reports<'a> {
    fn new(vault: &'a Vault, authored: &'a Authored) -> Self {
        Self {
            vault,
            authored,
            events: BTreeMap::new(),
            dated: None,
            before: BTreeMap::new(),
        }
    }

    // Read only structured event hashes, lazily, once per batch. The
    // indexed pair and the original Markdown signature must still match.
    fn checkpoint_dates(&mut self) -> &BTreeMap<String, Vec<Scope>> {
        #[derive(serde::Deserialize)]
        struct Queue {
            files: BTreeMap<String, Task>,
        }
        #[derive(serde::Deserialize)]
        struct Task {
            #[serde(default)]
            state: Dates,
        }
        #[derive(Default, serde::Deserialize)]
        #[serde(default)]
        struct Dates {
            events: BTreeMap<String, Scope>,
            dated_events: BTreeMap<String, Scope>,
        }
        self.dated.get_or_insert_with(|| {
            let mut out = BTreeMap::<String, Vec<Scope>>::new();
            if let Ok(Some(queue)) = self.vault.reservation_queue::<Queue>() {
                for task in queue.files.into_values() {
                    for (id, s) in task.state.events.into_iter().chain(task.state.dated_events) {
                        if s.numbered() && s != s.without_date() {
                            out.entry(id).or_default().push(s);
                        }
                    }
                }
            }
            out
        })
    }

    // An observation in a second report may already own a continuation.
    // Its ID neither authorizes the preceding hop nor rules out a duplicate.
    // All cited endpoints must share an incident. As with local copies,
    // omitting a citation cannot remove the other endpoint's identity.
    fn check_reports(&mut self, inputs: &Points, pairs: &BTreeSet<Pair>) -> Result<()> {
        let mut reports = HashMap::<_, Vec<_>>::new();
        for (a, b) in pairs {
            let Some((x, y)) = inputs.get(a).zip(inputs.get(b)) else {
                continue;
            };
            let (first, other) = if x.sources.is_empty() { (y, x) } else { (x, y) };
            if !first.sources.is_empty() {
                reports
                    .entry(pair(&x.label, &y.label))
                    .or_default()
                    .push((first, other));
            }
        }
        if reports.is_empty() {
            return Ok(());
        }
        let prior = self.numbered(
            &reports.keys().collect::<Vec<_>>(),
            None,
            |notes, labels| {
                let mut seen = BTreeSet::new();
                for (x, y) in reports.get(labels).into_iter().flatten() {
                    let mut scopes = |p: &Point| {
                        p.sources
                            .iter()
                            .map(|s| notes.scope(s))
                            .collect::<BTreeSet<_>>()
                    };
                    let a = scopes(x);
                    let b = scopes(y);
                    for (these, peers) in [(&a, &b), (&b, &a)] {
                        seen.extend(these.iter().copied().filter(|s| {
                            s.numbered()
                                && !s.ambiguous()
                                && (peers.is_empty()
                                    || peers.contains(s)
                                    || peers.iter().any(|p| s.reservations(*p).any(|r| r == *s)))
                        }));
                    }
                }
                seen
            },
        )?;
        if prior.is_empty() {
            Ok(())
        } else {
            Err(protected())
        }
    }

    // A signature binds the original ordered labels and incident even when
    // one of the reports has since been replaced. Without a signature use
    // the same conservative reservation rule on the original citations.
    fn numbered(
        &mut self,
        labels: &[&Pair],
        pending: Option<PendingClaims<'_>>,
        requested: impl FnMut(&mut Self, &Pair) -> BTreeSet<Scope>,
    ) -> Result<Incidents> {
        let mut claims = self.vault.report_candidates(labels, pending)?;
        for (pair, origins) in self.authored {
            claims
                .entry(pair.clone())
                .or_insert_with(|| origins.clone());
        }
        let points = self.vault.claim_points(claims.keys())?;
        Ok(self.match_incidents(claims, &points, true, requested))
    }

    fn match_incidents(
        &mut self,
        claims: Authored,
        points: &Points,
        reserve: bool,
        mut requested: impl FnMut(&mut Self, &Pair) -> BTreeSet<Scope>,
    ) -> Incidents {
        let mut incidents = HashMap::new();
        let mut keys = HashMap::new();
        let mut matched = Incidents::new();
        for ((e, c), origins) in claims {
            let Some((effect, cause)) = points.get(&e).zip(points.get(&c)) else {
                continue;
            };
            let labels = pair(&cause.label, &effect.label);
            let scopes = incidents
                .entry(labels)
                .or_insert_with_key(|labels| requested(self, labels));
            if scopes.is_empty() {
                continue;
            }
            // A cross-note question survives a missing date. Local
            // observations still require an exact incident to coalesce.
            let reserve = reserve
                && cause
                    .sources
                    .first()
                    .zip(effect.sources.first())
                    .is_some_and(|(a, b)| bounds(a).0 != bounds(b).0);
            let events: BTreeSet<_> = if !origins.is_empty() {
                let signed = keys
                    .entry((&cause.content, &effect.content, reserve))
                    .or_insert_with(|| {
                        let mut indexed = HashMap::<String, Vec<Scope>>::new();
                        for &s in scopes.iter() {
                            let key = incident_key(s, &cause.content, &effect.content);
                            indexed.entry(key.clone()).or_default().push(s);
                            if reserve {
                                let partial = if s == s.without_date() {
                                    format!("~{key}")
                                } else {
                                    incident_key(s.without_date(), &cause.content, &effect.content)
                                };
                                indexed.entry(partial).or_default().push(s);
                            }
                        }
                        indexed
                    });
                let mut hits: BTreeSet<_> = origins
                    .iter()
                    .filter_map(|key| signed.get(key))
                    .flatten()
                    .copied()
                    .collect();
                // Old receipts encode the complete date. Recover a less
                // specific reservation only from a scope that still verifies
                // against one of the original endpoint stamps.
                if reserve
                    && !origins.iter().any(|k| k.starts_with('~'))
                    && (origins.len() > 1
                        || hits.is_empty() && scopes.iter().any(|s| *s == s.without_date()))
                {
                    let verified = |s: &Scope| {
                        *s != s.without_date()
                            && origins.contains(&incident_key(*s, &cause.content, &effect.content))
                    };
                    let dated = [cause, effect]
                        .into_iter()
                        .filter_map(|p| p.sources.first())
                        .map(|src| self.scope(src))
                        .find(verified)
                        .or_else(|| {
                            let dates = self.checkpoint_dates();
                            [&c, &e]
                                .into_iter()
                                .filter_map(|id| dates.get(id))
                                .flatten()
                                .copied()
                                .find(verified)
                        });
                    let dated = dated.or_else(|| {
                        [cause, effect]
                            .into_iter()
                            .filter_map(|p| p.sources.first())
                            .find_map(|src| {
                                let now = self.scope(src);
                                if now != now.without_date() || !scopes.contains(&now) {
                                    return None;
                                }
                                let (path, first, last) = bounds(src);
                                let s = self
                                    .before
                                    .entry(path.into())
                                    .or_insert_with(|| self.vault.previous_events(path, None))
                                    .as_ref()?
                                    .scope(first, last);
                                (verified(&s) && s.without_date() == now).then_some(s)
                            })
                    });
                    if let Some(s) = dated {
                        // A bare signature cannot override its dated peer.
                        hits.retain(|other| !other.conflicts(s));
                        if scopes.contains(&s.without_date()) {
                            hits.insert(s.without_date());
                        }
                    }
                }
                hits
            } else if let Some((x, y)) = effect.sources.first().zip(cause.sources.first()) {
                let old = self.scope(x);
                let other = self.scope(y);
                old.reservations(other)
                    .flat_map(|s| {
                        scopes.iter().copied().filter(move |r| {
                            s == *r
                                || reserve
                                    && s.without_date() == r.without_date()
                                    && !s.conflicts(*r)
                        })
                    })
                    .collect()
            } else {
                continue;
            };
            for event in events {
                matched
                    .entry(((effect.label.clone(), cause.label.clone()), event))
                    .or_default()
                    .push((e.clone(), c.clone()));
            }
        }
        matched
    }

    fn scope(&mut self, src: &str) -> Scope {
        let (path, first, last) = bounds(src);
        if !path.starts_with("sources/") || last == usize::MAX {
            return Scope::default();
        }
        let events = self.events.entry(path.into()).or_insert_with(|| {
            let data = std::fs::read_to_string(self.vault.mutation_path(path).ok()?).ok()?;
            let lines: Vec<_> = data.trim_start_matches('\u{feff}').lines().collect();
            Some(Events::index(&super::structure::Structure::for_path(
                &lines, path,
            )))
        });
        events
            .as_ref()
            .map(|e| e.scope(first, last))
            .unwrap_or_default()
    }

    fn same_incident(
        &mut self,
        pair: &Pair,
        inputs: [Option<&Point>; 2],
        prior: [&Point; 2],
        matched: [bool; 2],
    ) -> bool {
        // Prefer the recorded incident. The author can now describe a
        // different event or have removed that passage entirely.
        let origins = &self.authored[pair];
        if !origins.is_empty() {
            let mut signed = |src: &String| {
                let scope = self.scope(src);
                scope.numbered()
                    && origins.contains(&incident_key(scope, &prior[1].content, &prior[0].content))
            };
            return (0..2).all(|i| {
                matched[i] || inputs[i].is_some_and(|n| n.sources.iter().any(&mut signed))
            });
        }
        let mut scope = |i: usize| {
            let old = prior[i].sources.first()?;
            let original = self.scope(old);
            if matched[i] {
                return Some(original);
            }
            let mut current = Scope::default();
            for src in &inputs[i]?.sources {
                let cited = self.scope(src);
                if matched[1 - i] || bounds(src).0 == bounds(old).0 || original.same_incident(cited)
                {
                    current.include(cited);
                }
            }
            (!original.conflicts(current)).then_some(current)
        };
        scope(0)
            .zip(scope(1))
            .is_some_and(|(a, b)| a.same_incident(b))
    }
}
