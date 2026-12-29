//! Second pass over stable, extracted points. No model requests during candidate
//! discovery. Only the leased pairs can be accepted or rejected by the model.
use super::*;
use crate::{
    organizer_index::{IndexStatus, Rows, MODEL},
    TauriHostBridge, WriteOrigin,
};
use keystave_core::{
    semantic::{organizer_pairs, organizer_pairs_local_with_spans, organizer_vector_stamp},
    vault::{organizer_revision, OrganizerContextNode, OrganizerLink},
};
use std::ops::Range;

// Batching limits one reply, never the number of pairs the queue can check.
const BATCH: usize = 16;
// Changing how candidates are ranked must wake idle projects without
// re-embedding points or reopening decisions about unchanged evidence.
const RANKING_VERSION: u8 = 2;
// Negative and positive decisions share the same ledger across this
// temporary keyword pass and the final pass with local vectors.
const WAITING_MODEL: &str = "awaiting-local-model";
const FAILED_INDEX: &str = "local-unavailable";
type Concepts = BTreeMap<String, Vec<String>>;
type States = BTreeMap<String, OrganizerState>;

#[derive(Default, Serialize, Deserialize)]
pub(super) struct LinkProgress {
    plan: Option<Plan>,
    #[serde(default)]
    linked_at: BTreeMap<String, u64>,
    // Canonical pair -> revision of both endpoints. Keep rejections even
    // when the pair drops out of the rankings and comes back later.
    decided: BTreeMap<String, String>,
    failures: BTreeMap<String, Failure>,
}

#[derive(Serialize, Deserialize)]
struct Plan {
    #[serde(default)]
    ranking: u8,
    graph: u64,
    stamp: Option<String>,
    vectors: Option<(usize, usize)>,
    links: usize,
    checked: usize,
    pending: Vec<Pair>,
}

impl Plan {
    fn building(&self) -> bool {
        self.stamp
            .as_deref()
            .and_then(|s| s.strip_prefix(MODEL))
            .is_some_and(|s| s.starts_with(':'))
    }
}

#[derive(Clone, Serialize, Deserialize)]
struct Pair {
    a: String,
    b: String,
    revision: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    previous: Option<String>,
    // Positions only. Re-read the scoped, revision-checked bodies on lease.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    a_span: Option<Range<usize>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    b_span: Option<Range<usize>>,
}

fn key(a: &str, b: &str) -> String {
    if a < b {
        format!("{a}\0{b}")
    } else {
        format!("{b}\0{a}")
    }
}

fn revision(first: &str, second: &str) -> String {
    digest(format!("{first}{second}").as_bytes())
}

impl Pair {
    fn key(&self) -> String {
        key(&self.a, &self.b)
    }
    fn new(a: String, b: String, versions: &BTreeMap<String, String>) -> Self {
        let (x, y) = if a < b { (&a, &b) } else { (&b, &a) };
        let revision = revision(&versions[x], &versions[y]);
        Self {
            a,
            b,
            revision,
            previous: None,
            a_span: None,
            b_span: None,
        }
    }

    fn evidence(&self, id: &str) -> Option<Range<usize>> {
        if id == self.a {
            self.a_span.clone()
        } else if id == self.b {
            self.b_span.clone()
        } else {
            None
        }
    }
}

#[derive(Serialize, Deserialize)]
pub(super) struct LinkClaim {
    pairs: Vec<Pair>,
    expected: BTreeMap<String, String>,
    paths: BTreeSet<String>,
}

#[derive(Serialize, Deserialize)]
struct Failure {
    path: String,
    reason: String,
    revision: String,
    attempts: usize,
    due: Option<u64>,
}

impl LinkProgress {
    fn refresh_ranking(&mut self) {
        if self
            .plan
            .as_ref()
            .is_some_and(|p| p.ranking != RANKING_VERSION)
        {
            self.reset_plan();
        }
    }

    pub(super) fn reset_plan(&mut self) {
        self.plan = None;
    }

    // A local folder rename changes the citation part of an endpoint revision.
    // Carry a decision forward only if the original pair still matches exactly
    // after reversing that specific prefix change. This includes rejections.
    pub(super) fn follow_folder(&mut self, vault: &Vault, old: &str, new: &str) -> Result<()> {
        self.follow_prefix(
            vault,
            &format!("sources/{old}/"),
            &format!("sources/{new}/"),
        )
    }

    fn follow_prefix(&mut self, vault: &Vault, before: &str, after: &str) -> Result<()> {
        if self.decided.is_empty() {
            return Ok(());
        }
        let mut versions = BTreeMap::new();
        for mut n in vault.organizer_graph()? {
            let current = organizer_revision(&n);
            for source in &mut n.sources {
                if let Some(rest) = source.strip_prefix(after) {
                    *source = format!("{before}{rest}");
                }
            }
            versions.insert(n.id.clone(), (organizer_revision(&n), current));
        }
        for (ids, hash) in &mut self.decided {
            let Some((a, b)) = ids.split_once('\0') else {
                continue;
            };
            let (Some((x, from)), Some((y, to))) = (versions.get(a), versions.get(b)) else {
                continue;
            };
            if (x != from || y != to) && *hash == revision(x, y) {
                *hash = revision(from, to);
            }
        }
        Ok(())
    }

    pub(super) fn retry(&mut self) {
        self.failures.clear();
        if self.plan.as_ref().and_then(|p| p.stamp.as_deref()) == Some(FAILED_INDEX) {
            self.reset_plan();
        }
    }

    fn replan(
        &mut self,
        graph: u64,
        stamp: Option<String>,
        found: keystave_core::semantic::OrganizerPairs,
        existing: &[(&str, &str, &str)],
        owners: &BTreeMap<String, String>,
        versions: &BTreeMap<String, String>,
    ) {
        // Existing edges are excluded from the shortlist. Count the reviewed
        // pairs that still have the same evidence, including accepted ones.
        // Keep out-of-scope decisions for when their folder is re-enabled.
        let checked = self
            .decided
            .iter()
            .filter(|(name, hash)| {
                let Some((a, b)) = name.split_once('\0') else {
                    return false;
                };
                versions
                    .get(a)
                    .zip(versions.get(b))
                    .is_some_and(|(x, y)| revision(x, y) == hash.as_str())
            })
            .count();
        let mut pending: Vec<_> = found
            .pairs
            .into_iter()
            .map(|(a, b)| Pair::new(a, b, versions))
            .filter(|p| self.decided.get(&p.key()) != Some(&p.revision))
            .collect();
        // Only the verified writable author can revise an existing edge.
        // Revisit changed evidence even if it no longer matches any search.
        for &(from, target, relation) in existing {
            if !owners.contains_key(from)
                || !matches!(relation, "links" | "causes" | "supports" | "depends_on")
            {
                continue;
            }
            let mut p = Pair::new(from.to_owned(), target.to_owned(), versions);
            if self.decided.get(&p.key()) != Some(&p.revision) {
                p.previous = Some(relation.to_owned());
                pending.push(p);
            }
        }
        for p in &mut pending {
            p.a_span = found.evidence.get(&p.a).and_then(|e| e.get(&p.b)).cloned();
            p.b_span = found.evidence.get(&p.b).and_then(|e| e.get(&p.a)).cloned();
        }
        let current: BTreeMap<_, _> = pending.iter().map(|p| (p.key(), &p.revision)).collect();
        self.failures
            .retain(|name, f| current.get(name).is_some_and(|v| **v == f.revision));
        self.plan = Some(Plan {
            ranking: RANKING_VERSION,
            graph,
            stamp,
            vectors: found.vectors,
            links: existing.len(),
            checked,
            pending,
        });
    }

    fn pending(&self) -> impl Iterator<Item = &Pair> {
        self.plan.iter().flat_map(|p| &p.pending)
    }
}

fn extracted(task: &Task) -> bool {
    task.blocked.is_none()
        && task.due.is_none()
        && task.failures == 0
        && !task.completed.is_empty()
        && task.digest == task.completed
}

impl Task {
    // Older checkpoints identify unsupported points by their review reason.
    fn supports(&self, id: &str) -> bool {
        self.supported.as_ref().map_or_else(
            || !self.review.iter().any(|s| s.strip_prefix('#') == Some(id)),
            |ids| ids.contains(id),
        )
    }
}

impl Queue {
    // An older provider may not emit retrieval hints. Do not discard a
    // usable extraction just because the optional local index is empty.
    pub(crate) fn take_concepts(input: &mut Value) -> Result<Concepts> {
        let mut result = Concepts::new();
        for node in input
            .get_mut("nodes")
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
        {
            let Some(fields) = node.as_object_mut() else {
                continue;
            };
            let Some(raw) = fields.remove("concepts") else {
                continue;
            };
            let Some(key) = fields.get("key").and_then(Value::as_str) else {
                continue;
            };
            let words: Vec<String> = serde_json::from_value(raw)?;
            let words: BTreeSet<_> = words
                .into_iter()
                .map(|s| {
                    s.split_whitespace()
                        .collect::<Vec<_>>()
                        .join(" ")
                        .to_lowercase()
                })
                .filter(|s| !s.is_empty())
                .collect();
            if !words.is_empty() {
                result.insert(key.to_string(), words.into_iter().collect());
            }
        }
        Ok(result)
    }

    pub(crate) fn record_evidence(
        &mut self,
        vault: &Vault,
        token: &str,
        aliases: &BTreeMap<String, String>,
        hints: Concepts,
        candidates: BTreeSet<(String, String)>,
        preserve_evidence: bool,
    ) -> Result<()> {
        let path = self.claim_path(token)?.to_owned();
        let task = self.progress.files.get_mut(&path).context("Missing task")?;
        let old = task.state.path();
        if !old.is_empty() && old != path && task.completed == task.digest {
            // Unambiguous external rename with identical bytes. Only reuse
            // decisions whose complete point revisions still match.
            self.progress
                .linking
                .follow_prefix(vault, &format!("{old}#"), &format!("{path}#"))?;
        }
        if preserve_evidence {
            return Ok(());
        }
        task.supported = Some(aliases.values().cloned().collect());
        task.candidates = candidates;
        task.concepts = hints
            .into_iter()
            .filter_map(|(k, v)| Some((aliases.get(&k)?.clone(), v)))
            .collect();
        Ok(())
    }

    pub(super) fn link_inputs(&self) -> Vec<(String, String)> {
        self.progress
            .files
            .iter()
            .filter(|(path, t)| self.grant.eligible(path) && extracted(t))
            .map(|(path, t)| (path.clone(), t.completed.clone()))
            .collect()
    }

    // An extraction may notice something outside the search shortlist.
    // Its proposed relation is discarded. Only the two eligible IDs enter
    // the same independent review as text and vector candidates.
    fn include_suggestions(
        &self,
        nodes: &[OrganizerContextNode],
        owners: &BTreeMap<String, String>,
        pairs: &mut Vec<(String, String)>,
    ) {
        if !self
            .progress
            .files
            .values()
            .any(|t| !t.candidates.is_empty())
        {
            return;
        }
        let by_id: BTreeMap<_, _> = nodes.iter().map(|n| (&n.id, n)).collect();
        let mut seen: BTreeSet<_> = pairs.iter().map(|(a, b)| key(a, b)).collect();
        for (path, task) in &self.progress.files {
            for (a, b) in &task.candidates {
                let (Some(left), Some(right)) = (by_id.get(a), by_id.get(b)) else {
                    continue;
                };
                if !left.owned
                    || owners.get(a) != Some(path)
                    || right.cites_source(path)
                    || left.edges.iter().any(|e| e.target == *b)
                    || right.edges.iter().any(|e| e.target == *a)
                    || !seen.insert(key(a, b))
                {
                    continue;
                }
                pairs.push((a.clone(), b.clone()));
            }
        }
    }

    pub(super) fn link_status(
        &self,
        pending: &mut usize,
        retryable: &mut bool,
        review: &mut Vec<(u64, Value)>,
    ) -> Value {
        let mut total = 0;
        let mut done = 0;
        let mut has_link_inputs = false;
        let mut nodes = 0;
        let mut skipped = 0;
        let mut failures = 0;
        let now = now_ms();
        let mut retry_at = u64::MAX;
        let mut runnable = false;
        for (path, t) in &self.progress.files {
            if self.visible(path) && t.blocked.as_deref() != Some("missing") {
                total += 1;
                if let Some(due) = t.due {
                    runnable |= t.failures == 0 || due <= now;
                    retry_at = retry_at.min(due);
                }
                if extracted(t) {
                    has_link_inputs |= self.grant.eligible(path);
                    done += 1;
                    // Each managed ID has one source owner. New checkpoints
                    // explicitly exclude omitted and protected points.
                    nodes += t.supported.as_ref().map_or_else(
                        || {
                            t.state
                                .node_ids()
                                .iter()
                                .filter(|id| t.supports(id))
                                .count()
                        },
                        BTreeSet::len,
                    );
                } else if t.failures > 0 {
                    failures += 1;
                } else if t.due.is_none() {
                    skipped += 1;
                }
            }
        }
        let l = &self.progress.linking;
        let extracting = *pending > 0;
        let mut waiting = false;
        let mut failed = BTreeSet::new();
        let mut left = 0;
        for pair in l.pending().filter(|_| self.automatic()) {
            left += 1;
            if let Some(f) = l.failures.get(&pair.key()) {
                *retryable = true;
                if failed.insert((&f.path, &f.reason)) {
                    review.push((0, json!({"path":f.path,"reason":f.reason})));
                }
                let Some(due) = f.due else {
                    continue;
                };
                waiting |= due > now;
                runnable |= due <= now;
                retry_at = retry_at.min(due);
            } else {
                runnable = true;
            }
            *pending += 1;
        }
        let plan = l.plan.as_ref().filter(|_| self.automatic());
        let checked = plan.map_or(0, |p| p.checked);
        let phase = if extracting {
            "extract"
        } else if !self.automatic() {
            "idle"
        } else if has_link_inputs
            && (plan.is_none()
                || (left < BATCH
                    && self.progress.claim.is_none()
                    && plan.is_some_and(|p| p.building())))
        {
            "scan"
        } else if left > 0 && (*pending == 0 || waiting) {
            "waiting"
        } else if left > 0 {
            "link"
        } else {
            "idle"
        };
        let mut result = json!({"phase":phase,"total":total,"extracted":done,
            "nodes":nodes,"skipped":skipped,"failed":failures,
            "checked":checked,"checks":checked+left,"links":plan.map_or(0,|p|p.links)});
        // Show a countdown only when all remaining requests are backing off.
        if !runnable
            && retry_at != u64::MAX
            && self.progress.claim.is_none()
            && matches!(phase, "extract" | "waiting")
        {
            result["retry_at_ms"] = json!(retry_at);
        }
        if plan.and_then(|p| p.stamp.as_deref()) == Some(FAILED_INDEX) {
            result["index_failed"] = json!(true);
            *retryable = true;
            review.push((0, json!({"path":"","reason":"localIndex"})));
        }
        if let Some((indexed, total)) = plan.and_then(|p| p.vectors) {
            result["vectors"] = json!({"indexed":indexed,"total":total});
        }
        result
    }

    pub(super) fn link_claim(&self, token: &str) -> Result<Option<&LinkClaim>> {
        self.claim_path(token)?;
        Ok(self
            .progress
            .claim
            .as_ref()
            .and_then(|c| c.linking.as_ref()))
    }

    pub(crate) fn is_link_job(&self, token: &str) -> Result<bool> {
        Ok(self.link_claim(token)?.is_some())
    }

    pub(super) fn link_claim_current(&self, batch: &LinkClaim) -> bool {
        batch
            .paths
            .iter()
            .all(|p| self.grant.eligible(p) && self.progress.files.get(p).is_some_and(extracted))
    }

    pub(super) fn validate_link_sources(&self, batch: &LinkClaim) -> Result<()> {
        ensure!(self.link_claim_current(batch), "Link inputs changed");
        let files: BTreeSet<_> = scan_source_tree(&self.root)?.files.into_iter().collect();
        for path in &batch.paths {
            ensure!(
                files.contains(path)
                    && read_note(&self.root, path, None)
                        .is_ok_and(|h| h == self.progress.files[path].completed),
                "Source changed during link review"
            );
        }
        Ok(())
    }

    /// One idle poll checks cheap change signals. Rerank only after extraction,
    /// graph changes, plugin opt-in/model changes or local vector cache writes.
    fn evidence(&self) -> (States, Concepts, BTreeMap<String, String>) {
        let mut states = States::new();
        let mut hints = Concepts::new();
        let mut owners = BTreeMap::new();
        for (path, t) in &self.progress.files {
            if !self.grant.eligible(path) || !extracted(t) || t.state.path() != path {
                continue;
            }
            for id in t.state.node_ids() {
                if t.supports(&id) {
                    owners.insert(id, path.clone());
                }
            }
            states.insert(path.clone(), t.state.clone());
            hints.extend(t.concepts.clone());
        }
        (states, hints, owners)
    }

    // The UI asks only while the browser is open. Send identities and
    // classification, not a second copy of the scene or any source text.
    pub(crate) fn preview(&self, vault: &Vault) -> Result<Value> {
        let (states, hints, owners) = self.evidence();
        let writable = vault.organizer_writable_nodes(&states)?;
        let mut nodes = vault.organizer_graph()?;
        nodes.retain(|n| {
            !n.id.contains("-org-") || (owners.contains_key(&n.id) && writable.contains(&n.id))
        });
        // Prefer a shared topic over a concept unique to this pair.
        let mut frequency = BTreeMap::new();
        for concept in hints.values().flatten() {
            *frequency.entry(concept).or_insert(0usize) += 1;
        }
        let mut rows = Vec::new();
        for (from, to, relation) in cross_links(&nodes, &owners) {
            let at = self
                .progress
                .linking
                .linked_at
                .get(&key(from, to))
                .copied()
                .unwrap_or_else(|| {
                    [from, to]
                        .iter()
                        .filter_map(|id| self.progress.files.get(owners.get(*id)?))
                        .map(|t| t.reviewed_at_ms)
                        .max()
                        .unwrap_or_default()
                });
            let topic = hints.get(from).zip(hints.get(to)).and_then(|(a, b)| {
                a.iter()
                    .filter(|name| b.contains(name))
                    .max_by_key(|name| frequency[name])
            });
            rows.push((
                at,
                json!({"from":from, "to":to, "relation":relation, "topic":topic}),
            ));
        }
        rows.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
        Ok(Value::Array(rows.into_iter().map(|(_, row)| row).collect()))
    }

    pub(crate) fn poll_links(
        &mut self,
        bridge: &TauriHostBridge,
        origin: &WriteOrigin,
    ) -> Result<Option<Value>> {
        if !self.automatic()
            || self.progress.claim.is_some()
            || self
                .progress
                .files
                .iter()
                .any(|(p, t)| self.grant.eligible(p) && t.due.is_some() && t.failures == 0)
            || !self
                .progress
                .files
                .iter()
                .any(|(p, t)| self.grant.eligible(p) && extracted(t))
        {
            return Ok(None);
        }
        self.progress.linking.refresh_ranking();
        // Only a completed local pass gets a durable model stamp. A worker
        // finishing (or interrupted by restart) wakes exactly one new ranking.
        let mut stamp = match self.grant.retrieval {
            Retrieval::Off => Some("terms-v2".into()),
            Retrieval::Plugin => organizer_vector_stamp(&self.root, &self.home),
            Retrieval::Local if bridge.organizer_index.download.status().is_some() => {
                Some(WAITING_MODEL.into())
            }
            Retrieval::Local => {
                let mut value = MODEL.to_owned();
                if let Some(plan) = self.progress.linking.plan.as_mut() {
                    if plan.building() {
                        let key = plan.stamp.as_deref().unwrap();
                        if let Some(done) = bridge.organizer_index.pending(key) {
                            value = key.to_owned();
                            if let Some((indexed, total)) = &mut plan.vectors {
                                *indexed = done.min(*total);
                            }
                        }
                    } else if plan.stamp.as_deref() == Some(FAILED_INDEX) {
                        value = FAILED_INDEX.to_owned();
                    }
                }
                Some(value)
            }
        };
        let graph = bridge.with_controller(|wb| {
            origin.check(wb)?;
            Ok(wb
                .vault
                .as_ref()
                .context("No project")?
                .db()
                .project_revision()?
                .graph)
        })?;
        let fresh = self
            .progress
            .linking
            .plan
            .as_ref()
            .is_some_and(|p| p.graph == graph && p.stamp == stamp);
        if fresh && !self.progress.linking.pending().any(|p| self.ready(p)) {
            return Ok(None);
        }
        let (states, hints, owners) = self.evidence();
        let (mut nodes, writable, graph) = bridge.with_controller(|wb| {
            origin.check(wb)?;
            let vault = wb.vault.as_ref().context("No project")?;
            let generation = vault.db().project_revision()?.graph;
            let nodes = vault.organizer_graph()?;
            let writable = vault.organizer_writable_nodes(&states)?;
            ensure!(
                generation == vault.db().project_revision()?.graph,
                "Graph changed during link scan"
            );
            Ok((nodes, writable, generation))
        })?;
        nodes.retain_mut(|n| {
            n.owned = owners.contains_key(&n.id) && writable.contains(&n.id);
            // Missing, moved, hand-edited or superseded managed points cannot
            // receive new links. Manual case nodes remain read-only targets.
            n.owned || !n.id.contains("-org-")
        });
        let versions: BTreeMap<_, _> = nodes
            .iter()
            .map(|n| (n.id.clone(), organizer_revision(n)))
            .collect();
        let current = self.progress.linking.plan.as_ref().is_some_and(|plan| {
            plan.graph == graph
                && plan.stamp == stamp
                && plan.pending.iter().all(|p| {
                    let (a, b) = if p.a < p.b {
                        (&p.a, &p.b)
                    } else {
                        (&p.b, &p.a)
                    };
                    versions
                        .get(a)
                        .zip(versions.get(b))
                        .is_some_and(|(x, y)| revision(x, y) == p.revision)
                })
        });
        if !current {
            let reviewed =
                |a: &str, b: &str| self.progress.linking.decided.contains_key(&key(a, b));
            let mut found = if self.plugin_retrieval() {
                organizer_pairs(&self.root, &self.home, &nodes, &hints, reviewed)?
            } else {
                let mut rows = Rows::default();
                let mut progress = None;
                if self.grant.retrieval == Retrieval::Local
                    && stamp.as_deref() != Some(WAITING_MODEL)
                {
                    let total = nodes.iter().filter(|n| n.owned).count();
                    match bridge
                        .organizer_index
                        .request(&self.home, &self.root, &nodes)
                    {
                        IndexStatus::Ready(ready) => {
                            stamp = Some(MODEL.into());
                            progress = Some((ready.vectors.len(), total));
                            rows = ready;
                        }
                        IndexStatus::Pending(key, done) => {
                            stamp = Some(key);
                            progress = Some((done, total));
                        }
                        IndexStatus::NeedsModel => {
                            bridge.organizer_index.download.advance(&self.home, true);
                            stamp = Some(WAITING_MODEL.into());
                        }
                        IndexStatus::Failed => stamp = Some(FAILED_INDEX.into()),
                    }
                }
                let mut local = organizer_pairs_local_with_spans(
                    &self.root,
                    &nodes,
                    &hints,
                    reviewed,
                    &rows.vectors,
                    &rows.spans,
                )?;
                local.vectors = progress;
                local
            };
            self.include_suggestions(&nodes, &owners, &mut found.pairs);
            let links = cross_links(&nodes, &owners);
            self.progress
                .linking
                .replan(graph, stamp, found, &links, &owners, &versions);
        }
        let pairs: Vec<_> = self
            .progress
            .linking
            .pending()
            .filter(|p| self.ready(p))
            .take(BATCH)
            .cloned()
            .collect();
        let coalesce = pairs.len() < BATCH
            && self
                .progress
                .linking
                .plan
                .as_ref()
                .filter(|p| p.building())
                .and_then(|p| p.stamp.as_deref())
                .is_some_and(|key| bridge.organizer_index.coalescing(key));
        if pairs.is_empty() || coalesce {
            if !current {
                self.persist()?;
            }
            return Ok(None);
        }
        let ids: BTreeSet<_> = pairs.iter().flat_map(|p| [&p.a, &p.b]).collect();
        let paths: BTreeSet<_> = ids
            .iter()
            .filter_map(|id| owners.get(*id).cloned())
            .collect();
        let path = paths.first().context("No writable endpoint")?.clone();
        let expected = versions
            .into_iter()
            .filter(|(id, _)| ids.contains(id))
            .collect::<BTreeMap<_, _>>();
        let context: Vec<_> = nodes
            .into_iter()
            .filter(|n| ids.contains(&n.id))
            .map(|mut n| {
                let spans = pairs.iter().filter_map(|p| p.evidence(&n.id)).collect();
                n.summarize_for_link(spans);
                n
            })
            .collect();
        let token = Uuid::new_v4().to_string();
        ensure!(context.len() == ids.len(), "Link targets changed");
        let inputs: Vec<_> = pairs.iter().map(|p| [&p.a, &p.b]).collect();
        let job = json!({"phase":"link","path":path,"token":token,"context":context,
            "pairs":inputs,"content":"","kinds":[]});
        let batch = LinkClaim {
            pairs,
            expected,
            paths,
        };
        self.validate_link_sources(&batch)?;
        bridge.with_controller(|wb| origin.check(wb))?;
        self.progress.claim = Some(Claim {
            manual: false,
            token,
            path,
            until: now_ms() + LEASE_MS,
            matches: OrganizerMatches::default(),
            linking: Some(batch),
        });
        self.persist()?;
        Ok(Some(job))
    }

    fn ready(&self, pair: &Pair) -> bool {
        self.progress
            .linking
            .failures
            .get(&pair.key())
            .is_none_or(|f| f.due.is_some_and(|t| t <= now_ms()))
    }

    pub(crate) fn apply_links(
        &mut self,
        token: &str,
        vault: &mut Vault,
        input: Value,
    ) -> Result<()> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Reply {
            decisions: Vec<OrganizerLink>,
        }
        let batch = self.link_claim(token)?.context("Expected a link job")?;
        self.validate_link_sources(batch)?;
        let reply: Reply = serde_json::from_value(input)?;
        let mut remaining: BTreeMap<_, _> = batch.pairs.iter().map(|p| (p.key(), p)).collect();
        let mut links = Vec::new();
        let mut retired = Vec::new();
        for link in reply.decisions {
            let pair = remaining
                .remove(&key(&link.from, &link.target))
                .context("Unknown or duplicate pair")?;
            if let Some(old) = &pair.previous {
                if *old == link.relation && (pair.a == link.from || *old == "links") {
                    continue;
                }
                retired.push(OrganizerLink {
                    from: pair.a.clone(),
                    target: pair.b.clone(),
                    relation: old.clone(),
                });
            }
            if link.relation != "none" {
                links.push(link);
            }
        }
        ensure!(remaining.is_empty(), "Incomplete pair review");
        let states = batch
            .paths
            .iter()
            .map(|p| (p.clone(), self.progress.files[p].state.clone()))
            .collect();
        let before = vault.db().project_revision()?;
        let next = vault.reconcile_organizer_links(&states, &batch.expected, &links, &retired)?;
        let reviewed: BTreeMap<_, _> = batch
            .pairs
            .iter()
            .map(|p| (p.key(), p.revision.clone()))
            .collect();
        for (p, state) in next {
            self.progress
                .files
                .get_mut(&p)
                .context("Source task missing")?
                .state = state;
        }
        let l = &mut self.progress.linking;
        l.failures.retain(|key, _| !reviewed.contains_key(key));
        if let Some(plan) = l.plan.as_mut() {
            plan.pending.retain(|p| !reviewed.contains_key(&p.key()));
            plan.checked += reviewed.len();
            plan.links = plan.links.saturating_sub(retired.len()) + links.len();
            // Our own edge-only mutation does not change the evidence used by
            // the remaining decisions or invalidate their endpoint versions.
            let after = vault.db().project_revision()?;
            let expected = if links.is_empty() && retired.is_empty() {
                before.graph
            } else {
                before.generation + 1
            };
            // Another writer may have changed unrelated nodes since polling.
            // Leave the old revision stale so the next poll reranks them.
            if before.graph == plan.graph && after.graph == expected {
                plan.graph = after.graph;
            }
        }
        for link in retired {
            l.linked_at.remove(&key(&link.from, &link.target));
        }
        for link in links {
            l.linked_at.insert(key(&link.from, &link.target), now_ms());
        }
        l.decided.extend(reviewed);
        self.progress.claim = None;
        self.persist()
    }

    pub(super) fn fail_links(&mut self, reason: &str) -> Result<()> {
        let claim = self.progress.claim.take().context("Missing link job")?;
        let batch = claim.linking.context("Expected a link job")?;
        for pair in batch.pairs {
            let failures = &mut self.progress.linking.failures;
            let attempts = failures.get(&pair.key()).map_or(0, |f| f.attempts);
            let due = matches!(reason, "failed" | "timeout")
                .then(|| now_ms() + [10, 30, 120, 600, 3600][attempts.min(4)] * 1000);
            failures.insert(
                pair.key(),
                Failure {
                    path: claim.path.clone(),
                    reason: reason.to_owned(),
                    revision: pair.revision,
                    attempts: attempts + 1,
                    due,
                },
            );
        }
        self.persist()
    }
}

fn cross_links<'a>(
    nodes: &'a [OrganizerContextNode],
    owners: &BTreeMap<String, String>,
) -> Vec<(&'a str, &'a str, &'a str)> {
    let visible: BTreeSet<_> = nodes.iter().map(|n| &n.id).collect();
    let mut seen = BTreeSet::new();
    let mut pairs = Vec::new();
    for n in nodes {
        for e in &n.edges {
            if owners.get(&n.id) != owners.get(&e.target)
                && visible.contains(&e.target)
                && seen.insert(key(&n.id, &e.target))
            {
                pairs.push((n.id.as_str(), e.target.as_str(), e.relation.as_str()));
            }
        }
    }
    pairs
}

#[test]
fn ranking_upgrade_discards_only_the_old_plan() {
    let mut checkpoint: LinkProgress = serde_json::from_value(json!({
        "plan": { "graph": 23, "stamp": MODEL, "vectors": [2, 2], "checked": 1, "links": 0, "pending": [] },
        "decided": { (key("a", "b")): "same-evidence" },
        "failures": {}
    })).unwrap();
    let mut plan = checkpoint.plan.take().unwrap();
    assert_eq!(plan.ranking, 0);
    plan.ranking = RANKING_VERSION;
    checkpoint.plan = Some(plan);
    checkpoint.refresh_ranking();
    checkpoint.plan.as_mut().unwrap().ranking = 0;
    checkpoint.refresh_ranking();
    assert!(checkpoint.plan.is_none());
    assert_eq!(checkpoint.decided[&key("a", "b")], "same-evidence");
}
