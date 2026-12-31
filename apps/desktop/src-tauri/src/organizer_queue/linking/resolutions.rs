// The graph owns the verdict. Keep one indexed review per leased pair, with
// the original evidence owner and the versions required for a safe decision.
use super::*;

impl LinkProgress {
    // A direct statement can reopen an old search result, never a
    // handoff verdict. Apply this to legacy recommendations as well.
    fn actionable(&self, k: &str, claim: &OrganizerCauseReview) -> bool {
        claim.suspended
            || claim.decision == CorrectionDecision::Confirm
                && self.decided.contains_key(k)
                && !self.handoffs.contains_key(k)
    }
}

#[derive(Default, Serialize, Deserialize)]
pub(crate) struct Reviews {
    pub(super) entries: BTreeMap<String, Finding>,
    by_source: BTreeMap<String, BTreeSet<String>>,
    #[serde(default)]
    pub(in crate::organizer_queue) checked: Option<(u64, u64)>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    observed: BTreeMap<String, String>,
    // Same incident, different original node IDs. Never discard the
    // original findings: undo or a corrected source can separate them.
    #[serde(default)]
    aliases: Option<BTreeMap<String, String>>,
    #[serde(skip)]
    migrate: bool,
}

impl Reviews {
    pub(crate) fn legacy() -> Self {
        Self {
            migrate: true,
            ..Self::default()
        }
    }

    pub(in crate::organizer_queue) fn load(
        &mut self,
        files: &mut BTreeMap<String, Task>,
        linking: &LinkProgress,
    ) -> bool {
        if std::mem::take(&mut self.migrate) {
            for (owner, t) in files {
                for mut f in std::mem::take(&mut t.findings) {
                    f.owner.clone_from(owner);
                    // An older recommendation did not require directed
                    // evidence. Keep it actionable only by the user.
                    if f.claim.suspended {
                        f.claim.decision = CorrectionDecision::Uncertain;
                    }
                    self.insert(f);
                }
            }
        }
        // Older sidecars cached projections under a graph revision. The
        // blocked side can change without that revision advancing.
        let obsolete: Vec<_> = self
            .entries
            .iter()
            .filter(|(k, f)| f.claim.is_projected() || !linking.actionable(k, &f.claim))
            .map(|(k, _)| k.clone())
            .collect();
        for k in &obsolete {
            self.remove(k);
        }
        !obsolete.is_empty()
    }

    pub(crate) fn follow_move(
        &mut self,
        vault: &Vault,
        remap: impl Fn(&str) -> String,
    ) -> Result<()> {
        let moved: Vec<_> = self
            .entries
            .iter()
            .filter(|(_, f)| f.evidence_paths().any(|p| remap(p) != p))
            .map(|(k, _)| k.clone())
            .collect();
        for k in moved {
            let f = self.remove(&k).unwrap();
            if let Some(mut updated) = Finding::current(vault, remap(&f.owner), f.claim)? {
                updated.dispute = f.dispute.and_then(|s| {
                    let (path, anchor) = s.rsplit_once('#')?;
                    Some(format!("{}#{anchor}", remap(path)))
                });
                self.insert(updated);
            }
        }
        Ok(())
    }

    pub(super) fn remove(&mut self, k: &str) -> Option<Finding> {
        let f = self.entries.remove(k)?;
        for path in &f.paths {
            if let Some(keys) = self.by_source.get_mut(path) {
                keys.remove(k);
                if keys.is_empty() {
                    self.by_source.remove(path);
                }
            }
        }
        Some(f)
    }

    fn insert(&mut self, f: Finding) {
        let k = f.key();
        self.remove(&k);
        for path in &f.paths {
            self.by_source
                .entry(path.clone())
                .or_default()
                .insert(k.clone());
        }
        self.entries.insert(k, f);
    }

    fn alias(&self, k: &str) -> Option<&String> {
        self.aliases.as_ref()?.get(k)
    }

    fn affected(&self, path: &str) -> impl Iterator<Item = &Finding> {
        self.by_source
            .get(path)
            .into_iter()
            .flatten()
            .filter_map(|k| self.entries.get(k))
    }

    pub(in crate::organizer_queue) fn rows<'a>(
        &'a self,
        q: &'a Queue,
        vault: Option<&Vault>,
        rows: &mut Vec<(u64, ReviewRow<'a>)>,
    ) -> Result<()> {
        // A deferred correction may also be on a page of live holds.
        // Resolve overlaps in one indexed query without describing every pair.
        let deferred = self
            .entries
            .values()
            .filter(|f| f.claim.deferred)
            .map(|f| f.claim.endpoints());
        let projected = vault
            .map(|v| v.organizer_projected_subset(deferred))
            .transpose()?
            .unwrap_or_default();
        // Pausing can limit the list to the last manual selection. Keep
        // its grouped question visible even when a different, uncontested
        // member represents it. This grants no additional source access.
        let selected_groups: BTreeSet<_> = self
            .aliases
            .iter()
            .flatten()
            .filter_map(|(id, group)| {
                let member = self.entries.get(id)?;
                (id != group
                    && q.visible(&member.owner)
                    && q.authorized_peer(&member.owner).is_some())
                .then_some(group)
            })
            .collect();
        // A new directed statement after a previous non-causal decision
        // is actionable even if no other provider batch runs.
        for (k, f) in &self.entries {
            if self.alias(k).is_some() {
                continue;
            }
            if f.claim.deferred
                && projected.contains(&(f.claim.effect.clone(), f.claim.cause.clone()))
            {
                continue;
            }
            if let Some(task) = q.progress.files.get(&f.owner).filter(|t| {
                t.blocked.is_none()
                    && (q.visible(&f.owner)
                        || selected_groups.contains(k) && q.authorized_peer(&f.owner).is_some())
            }) {
                rows.push((task.reviewed_at_ms, ReviewRow::Cause(f)));
            }
        }
        Ok(())
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Finding {
    #[serde(default)]
    owner: String,
    // Undo can restore an identical marker. Previously consumed buttons
    // cannot authorize a decision on the reopened row.
    #[serde(default)]
    ticket: String,
    pub(super) claim: OrganizerCauseReview,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    dispute: Option<String>,
    paths: [String; 2],
    // Only bounded extracted point labels and citations, never the note.
    endpoints: [Value; 2],
    versions: BTreeMap<String, String>,
}

fn describe_point(
    vault: &Vault,
    id: &str,
    versions: &mut BTreeMap<String, String>,
    historical: bool,
) -> Result<Option<(String, Value)>> {
    let Some(mut n) = vault.organizer_candidate(id)? else {
        return Ok(historical.then(|| {
            (
                String::new(),
                json!({"id":id,"sources":[],"content":format!("#{id}")}),
            )
        }));
    };
    // A historical point can lack a line anchor. It remains
    // inspectable, but its absent path cannot authorize a write.
    let source = n
        .sources
        .first()
        .and_then(|s| s.rsplit_once("#L"))
        .map_or("", |(p, _)| p)
        .to_owned();
    if source.is_empty() && !historical {
        return Ok(None);
    }
    versions.insert(id.to_owned(), organizer_revision(&n));
    n.summarize();
    n.sources.truncate(1);
    Ok(Some((
        source,
        json!({"id":id,"sources":n.sources,"content":n.content}),
    )))
}

// Transient page cache. Never persist note text or promote a failed
// extraction to a completed one just because a passage can be located.
#[derive(Default)]
pub(crate) struct Probe {
    version: Option<String>,
    citations: Option<BTreeMap<String, String>>,
}

impl Finding {
    pub(super) fn key(&self) -> String {
        key(&self.claim.effect, &self.claim.cause)
    }

    // Both kinds of hold can involve reports besides the two authors. Bind
    // exactly the reports displayed for this directed edge, not the other
    // claims a node happens to carry.
    fn evidence_paths(&self) -> impl Iterator<Item = &str> {
        let reports = self.endpoints[0]["sources"]
            .as_array()
            .into_iter()
            .flatten()
            .skip(1)
            .map(|s| {
                s.as_str()
                    .and_then(|s| s.rsplit_once("#L"))
                    .map_or("", |(p, _)| p)
            });
        self.paths.iter().map(String::as_str).chain(reports)
    }

    fn token(&self, q: &Queue) -> Option<String> {
        if self.claim.deferred {
            return None;
        }
        let a = q.authorized_peer(&self.paths[0])?;
        let b = q.authorized_peer(&self.paths[1])?;
        if !a.tracks_point(&self.claim.effect) || !b.tracks_point(&self.claim.cause) {
            return None;
        }
        let mut revision = format!(
            "{}:{}:{}:{}",
            self.ticket,
            self.claim.revision,
            a.source_digest(),
            b.source_digest()
        );
        for path in self.evidence_paths().skip(2) {
            revision.push(':');
            revision.push_str(path);
            revision.push(':');
            revision.push_str(q.authorized_peer(path)?.source_digest());
        }
        // The pair is a lookup key only. Validate the entire token, including
        // the directed revision, before accepting any user decision.
        serde_json::to_string(&(
            &self.claim.effect,
            &self.claim.cause,
            digest(revision.as_bytes()),
        ))
        .ok()
    }

    // Report availability can change without a new queue checkpoint.
    // Bind only live citations for the named pair, for both types of hold.
    pub(crate) fn with_reports(mut self, vault: &Vault, q: &Queue) -> Result<Self> {
        let statement = self.citation().filter(|_| !self.claim.suspended);
        let k = self.key();
        let cause = self.endpoints[1]["sources"][0].clone();
        if let Some(sources) = self.endpoints[0]["sources"].as_array_mut() {
            sources.truncate(1);
            if let Some(src) =
                statement.filter(|src| sources.first().and_then(Value::as_str) != Some(src))
            {
                sources.push(Value::String(src));
            }
            let reviews = &q.progress.reviews;
            for (id, owner) in reviews.aliases.iter().flatten() {
                if owner != &k || owner == id {
                    continue;
                }
                let Some(other) = reviews.entries.get(id) else {
                    continue;
                };
                // Include an edited copy while it awaits extraction. Its
                // pending checkpoint must expire the entire group's token.
                if other.paths.iter().any(|p| q.recorded_peer(p).is_none()) {
                    continue;
                }
                // Identical text restored after another extraction does
                // not make a consumed or expired group token valid again.
                self.ticket.push(':');
                self.ticket.push_str(&other.ticket);
                if self.dispute.is_none() {
                    self.dispute.clone_from(&other.dispute);
                }
                for citation in other
                    .endpoints
                    .iter()
                    .filter_map(|n| n["sources"][0].as_str().map(str::to_owned))
                    .chain(other.citation())
                {
                    let src = Value::String(citation);
                    if !sources.contains(&src) && cause != src {
                        sources.push(src);
                    }
                }
            }
            for s in vault.organizer_supporting_sources(&self.claim.effect, &self.claim.cause)? {
                sources.push(Value::String(s));
            }
        }
        Ok(self)
    }

    fn citation(&self) -> Option<String> {
        let path = &self.owner;
        let c = &self.claim;
        (c.line_start != 0).then(|| {
            if c.line_end > c.line_start {
                format!("{path}#L{}-L{}", c.line_start, c.line_end)
            } else {
                format!("{path}#L{}", c.line_start)
            }
        })
    }

    pub(crate) fn row(&self, q: &Queue, probes: &mut BTreeMap<String, Probe>) -> Value {
        // An editor save may precede the next scan. The writer independently
        // verifies actual bytes before accepting any decision.
        let token = self.token(q).filter(|_| {
            self.evidence_paths()
                .all(|p| q.source_version(p, probes) == Some(q.progress.files[p].digest.as_str()))
        });
        let path = &self.owner;
        let c = &self.claim;
        let (change, statement) = if c.suspended {
            (self.citation(), None)
        } else {
            (self.dispute.clone(), self.citation())
        };
        let evidence = if c.summary.is_empty() {
            (c.line_start != 0).then(|| format!("{path}#L{}", c.line_start))
        } else {
            Some(format!("{path}#L{}  {}", c.line_start, c.summary))
        };
        json!({"id":token,"path":path,"reason":format!("#{} → #{}",c.cause,c.effect),
                "effect":self.endpoints[0],"cause":self.endpoints[1],"change":change,"statement":statement,"evidence":evidence})
    }

    fn current(vault: &Vault, owner: String, claim: OrganizerCauseReview) -> Result<Option<Self>> {
        let mut versions = BTreeMap::new();
        let mut describe =
            |id: &str| describe_point(vault, id, &mut versions, claim.is_projected());
        let (Some((a, effect)), Some((b, cause))) =
            (describe(&claim.effect)?, describe(&claim.cause)?)
        else {
            return Ok(None);
        };
        Ok(Some(Self {
            ticket: if claim.is_projected() {
                vault.db().project_revision()?.graph.to_string()
            } else {
                Uuid::new_v4().to_string()
            },
            owner,
            claim,
            dispute: None,
            paths: [a, b],
            endpoints: [effect, cause],
            versions,
        }))
    }
}

impl Queue {
    #[cfg(test)]
    pub(crate) fn test_merge_reviews(&mut self, prior: Option<Reviews>) -> Result<Reviews> {
        let mut taken = Reviews::default();
        let reviews = &mut self.progress.reviews;
        if let Some(old) = prior {
            for f in old.entries.into_values() {
                reviews.insert(f);
            }
            reviews.aliases = None;
        } else {
            taken = std::mem::take(reviews);
        }
        self.persist()?;
        Ok(taken)
    }

    pub(crate) fn refresh_reviews(&mut self, vault: &mut Vault) -> Result<()> {
        if self.checkpoint_pending {
            return Ok(());
        }
        vault.refresh_external_projection()?;
        let mut revision = vault.db().project_revision()?;
        let checked = self.progress.reviews.checked;
        if checked == Some((revision.graph, revision.files))
            && self.progress.reviews.aliases.is_some()
        {
            return Ok(());
        }
        let reopened = checked.is_none_or(|(graph, _)| graph != revision.graph)
            && self.reconcile_reviews(vault)?;
        // Restoring source bytes can recover a suspended proof without a
        // graph change. Cache unsuccessful checks as well as successful ones.
        let verify = !self.untrusted_progress
            && !self.progress.files.is_empty()
            && (vault.needs_organizer_history()? || self.grant.deferred_reports);
        if verify {
            self.progress.verify_history(vault)?;
            revision = vault.db().project_revision()?;
        }
        let reviews = &self.progress.reviews;
        let mut nominations: Vec<_> = reviews
            .entries
            .values()
            .filter(|f| !f.claim.suspended)
            .collect();
        nominations.sort_by_key(|f| (f.token(self).is_none(), f.dispute.is_some()));
        let aliases = vault
            .organizer_review_aliases(nominations.into_iter().map(|f| &f.claim))?
            .into_iter()
            .map(|((e, c), (a, b))| (key(&e, &c), key(&a, &b)))
            .collect();
        let changed = reviews.aliases.as_ref() != Some(&aliases);
        self.progress.reviews.aliases = Some(aliases);
        self.progress.reviews.checked = Some((revision.graph, revision.files));
        if reopened
            || verify
            || changed && !self.untrusted_progress && !self.progress.reviews.entries.is_empty()
        {
            self.persist()?;
        }
        Ok(())
    }

    fn peer_task(&self, path: &str) -> Option<&super::Task> {
        let t = self.progress.files.get(path)?;
        (!self.untrusted_progress && self.grant.eligible(path) && t.state.path() == path)
            .then_some(t)
    }

    pub(crate) fn recorded_peer(&self, path: &str) -> Option<&OrganizerState> {
        let t = self.peer_task(path)?;
        (t.blocked.as_deref() != Some("missing")).then_some(&t.state)
    }

    pub(crate) fn authorized_peer(&self, path: &str) -> Option<&OrganizerState> {
        let t = self.peer_task(path)?;
        t.can_link().then_some(&t.state)
    }

    // Unlike a suspended cause, a suggestion awaiting its first decision
    // has no claim in Markdown. A recorded peer can identify it even when
    // a failed extraction currently prevents that peer from accepting writes.
    pub(crate) fn pending_for(&self, path: &str) -> Vec<&OrganizerCauseReview> {
        self.progress
            .reviews
            .affected(path)
            .filter(|f| {
                !f.claim.suspended
                    && self.progress.reviews.alias(&f.key()).is_none()
                    && f.paths.iter().all(|p| self.recorded_peer(p).is_some())
            })
            .map(|f| &f.claim)
            .collect()
    }

    // The effect was itself awaiting extraction when the cause was corrected.
    // Recheck its dispute locally in that extraction, never by leasing a job.
    pub(crate) fn deferred_for(&self, path: &str) -> Vec<OrganizerCauseReview> {
        self.progress
            .reviews
            .affected(path)
            .filter(|f| {
                f.claim.deferred
                    && f.paths[0] == path
                    && self.authorized_peer(&f.paths[1]).is_some()
            })
            .map(|f| f.claim.clone())
            .collect()
    }

    // A restored author establishes ownership, not the truth of a proposed
    // link. Use the same two-note check after extraction and after undo.
    fn checked_claims(
        &self,
        vault: &Vault,
        incoming: impl Iterator<Item = (String, OrganizerCauseReview)>,
    ) -> Result<Vec<(String, OrganizerCauseReview)>> {
        let claims: Vec<_> = incoming.collect();
        let mut valid = vault.organizer_nominations(
            claims.iter().map(|(_, r)| r),
            Some(&|path| self.pending_for(path)),
        )?;
        let mut checked = Vec::with_capacity(claims.len());
        for (owner, mut claim) in claims {
            if !claim.suspended {
                let Some(([_, anchor], incident)) =
                    valid.remove(&(claim.effect.clone(), claim.cause.clone()))
                else {
                    continue;
                };
                claim.incident = incident;
                (claim.line_start, claim.line_end) =
                    keystave_core::vault::source_line_bounds(&anchor, usize::MAX)?;
            }
            checked.push((owner, claim));
        }
        Ok(checked)
    }

    // CLI, MCP and desktop undo all advance the same graph. Reconcile the
    // affected markers before a token can be offered or consumed.
    fn reconcile_reviews(&mut self, vault: &Vault) -> Result<bool> {
        let reviews = &mut self.progress.reviews;
        let pending: Vec<_> = reviews
            .entries
            .values()
            .filter(|f| f.claim.suspended && !f.claim.deferred)
            .map(|f| (f.key(), f.claim.effect.clone()))
            .collect();
        let mut undone = BTreeMap::new();
        let changes = vault.changed_organizer_reviews(
            self.progress.files.values_mut().map(|t| &mut t.state),
            pending.iter().map(|(_, id)| id.clone()).collect(),
            &mut reviews.observed,
            &mut undone,
        )?;
        if changes.is_empty() {
            return Ok(false);
        }
        let mut old: BTreeMap<_, _> = pending
            .into_iter()
            .filter(|(_, id)| changes.contains_key(id))
            .filter_map(|(k, _)| Some((k.clone(), reviews.remove(&k)?)))
            .collect();
        // Re-nominate only after a byte-identical managed author is back.
        // The ordinary graph pass verifies both hops and skips existing edges.
        if !undone.is_empty() {
            self.progress.linking.handoffs.retain(|key, choice| {
                if !matches!(choice, HandoffDecision::Connected { .. }) {
                    return true;
                }
                let Some((a, b)) = key.split_once('\0') else {
                    return true;
                };
                let mut restored = false;
                for (id, other) in [(a, b), (b, a)] {
                    if let Some(task) = undone.get(id).and_then(|p| self.progress.files.get_mut(p))
                    {
                        task.junctions.insert((id.into(), other.into()));
                        restored = true;
                    }
                }
                !restored
            });
        }
        let mut changed = !undone.is_empty();
        for (owner, claim) in self.checked_claims(vault, changes.into_values().flatten())? {
            let k = key(&claim.effect, &claim.cause);
            if !self.progress.linking.actionable(&k, &claim) {
                continue;
            }
            if let Some(f) = old
                .remove(&k)
                .filter(|f| f.claim.revision == claim.revision)
            {
                self.progress.reviews.insert(f);
            } else if let Some(f) = Finding::current(vault, owner, claim)? {
                changed = true;
                self.progress.reviews.insert(f);
            }
        }
        if changed || !old.is_empty() {
            if self
                .progress
                .claim
                .as_ref()
                .is_some_and(|job| job.linking.is_some())
            {
                self.progress.claim = None;
            }
            self.progress.linking.reset_plan();
        }
        Ok(true)
    }

    pub(super) fn record_changes(
        &mut self,
        vault: &Vault,
        path: &str,
        result: &mut OrganizerResult,
    ) -> Result<()> {
        let suspended: BTreeSet<_> = result
            .cause_reviews
            .iter()
            .filter(|c| c.suspended && !c.deferred)
            .map(|c| c.effect.as_str())
            .collect();
        result
            .state
            .remember_suspended(&self.progress.files[path].state, &suspended);
        for (other, mut state) in std::mem::take(&mut result.related_states) {
            let peer = self
                .progress
                .files
                .get_mut(&other)
                .context("Missing peer")?;
            state.remember_suspended(&peer.state, &suspended);
            peer.state = state;
        }
        let prior = &self.progress.files[path].state;
        if result.preserve_evidence || prior.path().is_empty() {
            return Ok(());
        }
        let reviews = &mut self.progress.reviews;
        let mut dedicated = BTreeSet::new();
        let mut incoming = BTreeMap::new();
        for claim in std::mem::take(&mut result.cause_reviews) {
            let k = key(&claim.effect, &claim.cause);
            if !self.progress.linking.actionable(&k, &claim) {
                continue;
            }
            // A delayed application still cites the cause note, not the
            // effect that happened to become writable last.
            let owner = reviews
                .entries
                .get(&k)
                .filter(|f| {
                    f.claim.deferred
                        && f.claim.summary == claim.summary
                        && claim.line_start == f.claim.line_start
                })
                .map_or(path, |f| &f.owner);
            incoming.insert(k, (owner.to_owned(), claim));
        }
        let mut obsolete = Vec::new();
        for f in reviews.affected(prior.path()) {
            let k = f.key();
            if incoming.contains_key(&k) {
                continue;
            }
            let affected = || {
                [&f.claim.effect, &f.claim.cause]
                    .into_iter()
                    .zip(&f.paths)
                    .filter_map(|(id, p)| (p == prior.path()).then_some(id))
            };
            let revised = affected()
                .any(|id| prior.passage_revision(id) != result.state.passage_revision(id));
            if !revised
                && prior.path() == path
                && prior.source_digest() == result.state.source_digest()
            {
                continue;
            }
            // With changed text, only a recorded incident can identify the
            // original question. Core rechecks both points and the statement.
            let mut claim = f.claim.clone();
            if !claim.suspended && revised {
                if claim.incident.is_none() {
                    claim.incident = f
                        .paths
                        .iter()
                        .position(|p| p == prior.path())
                        .and_then(|i| {
                            vault.organizer_prior_incident(
                                prior,
                                f.endpoints[i]["sources"][0].as_str()?,
                                (
                                    f.endpoints[1]["content"].as_str()?,
                                    f.endpoints[0]["content"].as_str()?,
                                ),
                            )
                        });
                }
                if claim.incident.is_none()
                    || affected().any(|id| result.state.passage_revision(id).is_none())
                {
                    obsolete.push(k);
                    continue;
                }
            }
            if claim.suspended
                && (revised
                    || (f.owner == prior.path()
                        && prior.source_digest() != result.state.source_digest()))
            {
                claim.summary.clear();
                claim.line_start = 0;
                claim.line_end = 0;
                claim.decision = CorrectionDecision::Uncertain;
            }
            let owner = if f.owner == prior.path() {
                path
            } else {
                &f.owner
            };
            incoming.insert(k, (owner.to_owned(), claim));
        }
        for k in obsolete {
            reviews.remove(&k);
        }
        // Recheck an existing question before any new copy, regardless of ID
        // ordering. Neither may see its old self as a competing decision.
        let mut renewed = Vec::new();
        let mut new = Vec::new();
        // A pending duplicate remains an evidence source. Revalidate it
        // without treating its own group as a competing nomination.
        let copies: BTreeSet<_> = reviews
            .aliases
            .iter()
            .flatten()
            .filter(|(k, owner)| k != owner && reviews.entries.contains_key(*owner))
            .flat_map(|(k, owner)| [k.clone(), owner.clone()])
            .collect();
        for (k, (owner, mut c)) in incoming {
            if !c.suspended && copies.contains(&k) && reviews.remove(&k).is_some() {
                let dispute = vault.organizer_nomination_dispute(&c)?;
                if dispute.is_none() {
                    let Some(([_, anchor], incident)) = vault
                        .organizer_nominations(std::iter::once(&c), None)?
                        .remove(&(c.effect.clone(), c.cause.clone()))
                    else {
                        continue;
                    };
                    c.incident = incident;
                    (c.line_start, c.line_end) =
                        keystave_core::vault::source_line_bounds(&anchor, usize::MAX)?;
                }
                if let Some(mut f) = Finding::current(vault, owner, c)? {
                    f.dispute = dispute;
                    reviews.insert(f);
                }
                continue;
            }
            let claim = (owner, c);
            if reviews.remove(&k).is_some() {
                renewed.push(claim);
            } else {
                new.push(claim);
            }
        }
        for (owner, claim) in self.checked_claims(vault, renewed.into_iter().chain(new))? {
            let fallback = claim.suspended.then(|| claim.effect.clone());
            let Some(f) = Finding::current(vault, owner, claim)? else {
                result.review.extend(fallback);
                continue;
            };
            if f.claim.suspended {
                dedicated.extend([f.claim.effect.clone(), f.claim.cause.clone()]);
            }
            self.progress.reviews.insert(f);
        }
        result.review.retain(|id| !dedicated.contains(id));
        Ok(())
    }

    fn review_finding(&self, vault: &Vault, effect: &str, cause: &str) -> Result<Option<Finding>> {
        if let Some(f) = self
            .progress
            .reviews
            .entries
            .get(&key(effect, cause))
            .filter(|f| {
                f.claim.effect == effect
                    && f.claim.cause == cause
                    && self.progress.reviews.alias(&f.key()).is_none()
            })
        {
            return Ok(Some(f.clone().with_reports(vault, self)?));
        }
        let Some(claim) = vault.organizer_projected_review(effect, cause)? else {
            return Ok(None);
        };
        Finding::current(vault, String::new(), claim)?
            .map(|f| f.with_reports(vault, self))
            .transpose()
    }

    pub(crate) fn projected_rows(
        &self,
        vault: &Vault,
        offset: usize,
        limit: usize,
        probes: &mut BTreeMap<String, Probe>,
    ) -> Result<Vec<Value>> {
        let mut rows = Vec::new();
        for (owner, claim) in vault.organizer_projected_review_page(offset, limit)? {
            if let Some(f) = self
                .progress
                .reviews
                .entries
                .get(&key(&claim.effect, &claim.cause))
                .filter(|f| f.claim.deferred)
            {
                rows.push(f.clone().with_reports(vault, self)?.row(self, probes));
            } else if let Some(f) = Finding::current(vault, owner, claim)? {
                rows.push(f.with_reports(vault, self)?.row(self, probes));
            }
        }
        Ok(rows)
    }

    // Reuse one digest per file on the visible page. Ordinary corrections
    // still require a completed extraction of these exact bytes.
    fn source_version<'a>(
        &self,
        path: &str,
        probes: &'a mut BTreeMap<String, Probe>,
    ) -> Option<&'a str> {
        probes
            .entry(path.to_owned())
            .or_insert_with(|| {
                let t = &self.progress.files[path];
                let version = if t
                    .stamp
                    .as_ref()
                    .is_some_and(|s| source_stamp(&self.root, path).ok().as_ref() == Some(s))
                {
                    Some(t.digest.clone())
                } else {
                    read_note(&self.root, path, None).ok()
                };
                Probe {
                    version,
                    citations: None,
                }
            })
            .version
            .as_deref()
    }

    // Materialize only the visible page. A local verdict and an automatic
    // review both lease the two original authors and the shared occurrence.
    pub(in crate::organizer_queue) fn join_review(
        &self,
        vault: &Vault,
        pair: &Pair,
        probes: &mut BTreeMap<String, Probe>,
    ) -> Result<(Value, LinkClaim)> {
        let graph = vault.db().project_revision()?.graph;
        let mut expected = BTreeMap::new();
        let mut describe = |id: &str| {
            describe_point(vault, id, &mut expected, false)?.context("Missing continuation")
        };
        let (path, mut effect) = describe(&pair.a)?;
        let (other, mut cause) = describe(&pair.b)?;
        let (witness, mut via) = describe(pair.via.as_deref().context("Missing witness")?)?;
        let paths = BTreeSet::from([path.clone(), other.clone(), witness.clone()]);
        let mut versions = BTreeMap::new();
        let mut ready = true;
        for (p, point) in [
            (&path, &mut effect),
            (&other, &mut cause),
            (&witness, &mut via),
        ] {
            let Some(task) = self.peer_task(p).filter(|t| t.can_join()) else {
                ready = false;
                continue;
            };
            let Some(version) = self.source_version(p, probes).map(str::to_owned) else {
                ready = false;
                continue;
            };
            if version != task.state.source_digest() {
                let current = probes.get_mut(p).unwrap().citations.get_or_insert_with(|| {
                    let mut text = String::new();
                    if read_note(&self.root, p, Some(&mut text)).as_ref() != Ok(&version) {
                        return BTreeMap::new();
                    }
                    vault
                        .organizer_current_citations(&task.state, &text)
                        .unwrap_or_default()
                });
                let citation = point["id"].as_str().and_then(|id| current.get(id));
                ready &= citation.is_some();
                point["sources"] = json!(citation.into_iter().collect::<Vec<_>>());
            }
            versions.insert(p.clone(), version);
        }
        let versions = ready.then_some(versions);
        let id = if let Some(versions) = &versions {
            let stamp = digest(&serde_json::to_vec(&(
                graph, &expected, versions, &effect, &cause, &via,
            ))?);
            Some(serde_json::to_string(&(&pair.a, &pair.b, stamp))?)
        } else {
            None
        };
        let row = json!({"id":id,"path":path,"reason":format!("#{} → #{}",pair.b,pair.a),
            "cause":cause,"effect":effect,"via":via});
        Ok((
            row,
            LinkClaim {
                paths,
                expected,
                pairs: vec![pair.clone()],
                extra: 1,
                local: versions,
            },
        ))
    }

    pub(crate) fn resolve_cause(
        &mut self,
        vault: &mut Vault,
        token: &str,
        decision: &str,
        confirmed: bool,
    ) -> Result<()> {
        ensure!(
            self.progress.claim.is_none(),
            "Wait for the current extraction"
        );
        let (effect, cause, _): (String, String, String) =
            serde_json::from_str(token).context("Review has expired")?;
        let keep = match decision {
            "keep" => true,
            "withdraw" => false,
            "connect" | "reject" => {
                self.refresh_joins(vault)?;
                let pair = self
                    .progress
                    .linking
                    .joins(vault.db().project_revision()?.graph)
                    .iter()
                    .find(|j| j.a == effect && j.b == cause)
                    .context("Continuation has expired")?;
                let (row, batch) = self.join_review(vault, pair, &mut BTreeMap::new())?;
                ensure!(row["id"] == token, "Continuation has expired");
                let relation = if decision == "connect" {
                    let detail = self.review_detail(vault, &row)?;
                    ensure!(
                        detail.complete && detail.changes.is_empty(),
                        "Incomplete or disputed continuation"
                    );
                    "causes"
                } else {
                    "none"
                };
                return self.commit(vault, |queue, vault| {
                    queue.commit_links(
                        vault,
                        batch,
                        vec![OrganizerLink {
                            from: effect,
                            target: cause,
                            relation: relation.into(),
                        }],
                    )
                });
            }
            _ => bail!("Unknown decision"),
        };
        let f = self
            .review_finding(vault, &effect, &cause)?
            .filter(|f| f.token(self).as_deref() == Some(token))
            .context("Review has expired")?;
        if keep {
            let row = f.row(self, &mut BTreeMap::new());
            let detail = self.review_detail(vault, &row)?;
            ensure!(
                row["id"] == token && detail.complete,
                "Review the current passages first"
            );
            ensure!(
                confirmed || detail.changes.is_empty(),
                "Confirm the disputed passages first"
            );
        }
        let states = f
            .evidence_paths()
            .map(|p| {
                Ok((
                    p.to_owned(),
                    self.authorized_peer(p).context("Changed evidence")?.clone(),
                ))
            })
            .collect::<Result<_>>()?;
        let pair = Pair::new(f.claim.effect.clone(), f.claim.cause.clone(), &f.versions);
        let k = pair.key();
        self.commit(vault, |queue, vault| {
            let reviews = &queue.progress.reviews;
            let reports: Vec<_> = reviews
                .aliases
                .iter()
                .flatten()
                .filter(|(id, owner)| **owner == k && id != owner)
                .filter_map(|(id, _)| reviews.entries.get(id)?.citation())
                .collect();
            let next = vault.resolve_organizer_review_with_reports(
                &states,
                &f.versions,
                (f.claim, keep),
                &|path| queue.pending_for(path),
                &reports,
            )?;
            for (path, state) in next {
                queue
                    .progress
                    .files
                    .get_mut(&path)
                    .context("Missing claim owner")?
                    .state = state;
            }
            queue.progress.reviews.remove(&k);
            queue.progress.linking.decided.insert(k, pair.revision);
            queue.progress.linking.reset_plan();
            Ok(())
        })?;
        self.refresh_reviews(vault)
    }
}

#[test]
fn old_review_rows_recover_once_and_index_both_sources() -> Result<()> {
    let mut prior = serde_json::to_value(Progress::default())?;
    prior.as_object_mut().unwrap().remove("reviews");
    let mut task = serde_json::to_value(Task::default())?;
    task["findings"] = json!([{
        "claim":{"effect":"stop","cause":"pump","revision":"v1","suspended":true,
            "line_start":2,"line_end":2,"decision":"confirm","summary":""},
        "paths":["stop.md","pump.md"],"endpoints":[{},{}],"versions":{}
    }]);
    let mut old_nomination = task["findings"][0].clone();
    old_nomination["claim"]["effect"] = json!("other");
    old_nomination["claim"]["suspended"] = json!(false);
    task["findings"]
        .as_array_mut()
        .unwrap()
        .push(old_nomination);
    prior["files"]["pump.md"] = task;
    let rejected = key("pump", "other");
    prior["linking"]["decided"][&rejected] = json!("same");
    prior["linking"]["manual"][&rejected] = json!({"peer":"peer","evidence":"refused"});
    let mut migrated: Progress = serde_json::from_value(prior)?;
    migrated
        .reviews
        .load(&mut migrated.files, &migrated.linking);
    let updated = serde_json::to_value(&migrated)?;
    assert!(updated["files"]["pump.md"].get("findings").is_none());
    let mut next: Progress = serde_json::from_value(updated)?;
    next.reviews.load(&mut next.files, &next.linking);
    let r = &mut next.reviews;
    assert_eq!(r.entries.len(), 1);
    assert_eq!(r.affected("stop.md").next().unwrap().owner, "pump.md");
    assert_eq!(
        r.affected("pump.md").next().unwrap().claim.decision,
        CorrectionDecision::Uncertain
    );
    assert!(r.affected("other.md").next().is_none());
    r.remove(&key("pump", "stop"));
    assert!(r.by_source.is_empty());
    Ok(())
}
