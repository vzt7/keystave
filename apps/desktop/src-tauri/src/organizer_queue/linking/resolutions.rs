// The graph owns the verdict. Keep one indexed review per leased pair, with
// the original evidence owner and the versions required for a safe decision.
use super::*;

#[derive(Default, Serialize, Deserialize)]
pub(crate) struct Reviews {
    pub(super) entries: BTreeMap<String, Finding>,
    by_source: BTreeMap<String, BTreeSet<String>>,
    #[serde(default)]
    graph: Option<u64>,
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

    pub(crate) fn load(&mut self, files: &mut BTreeMap<String, Task>) {
        if std::mem::take(&mut self.migrate) {
            for (owner, t) in files {
                for mut f in std::mem::take(&mut t.findings) {
                    f.owner.clone_from(owner);
                    // An older recommendation did not require directed
                    // evidence. Keep it actionable only by the user.
                    if f.claim.suspended {
                        f.claim.decision = CorrectionDecision::Uncertain;
                        f.offered = true;
                    }
                    self.insert(f);
                }
            }
        }
    }

    pub(crate) fn follow_move(
        &mut self,
        vault: &Vault,
        remap: impl Fn(&str) -> String,
    ) -> Result<()> {
        let moved: Vec<_> = self
            .entries
            .iter()
            .filter(|(_, f)| f.paths.iter().any(|p| remap(p) != *p))
            .map(|(k, _)| k.clone())
            .collect();
        for k in moved {
            let f = self.remove(&k).unwrap();
            if let Some(updated) = Finding::current(vault, remap(&f.owner), f.claim, f.offered)? {
                self.insert(updated);
            }
        }
        Ok(())
    }

    pub(super) fn is_empty(&self) -> bool {
        self.entries.is_empty()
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

    fn affected(&self, path: &str) -> impl Iterator<Item = &Finding> {
        self.by_source
            .get(path)
            .into_iter()
            .flatten()
            .filter_map(|k| self.entries.get(k))
    }

    pub(crate) fn rows<'a>(&'a self, q: &'a Queue) -> impl Iterator<Item = (u64, Value)> + 'a {
        let mut current = BTreeMap::new();
        self.entries.values().filter_map(move |f| {
            let task = q.progress.files.get(&f.owner);
            // A historical graph can have no trusted checkpoint. Its
            // citations remain inspectable without granting write access.
            if !f.claim.suspended
                || !f.claim.is_projected()
                    && (!q.visible(&f.owner) || task.is_none_or(|t| t.blocked.is_some()))
            {
                return None;
            }
            // A save can precede the queue's next scan. Probe metadata only
            // once per source and always recheck actual bytes at decision time.
            let token = f.token(q).filter(|_| {
                !f.claim.is_projected()
                    || f.paths.iter().all(|p| {
                        *current.entry(p).or_insert_with(|| {
                            let t = &q.progress.files[p];
                            source_stamp(&q.root, p).is_ok_and(|s| t.stamp.as_ref() == Some(&s))
                        })
                    })
            });
            Some((task.map_or(0, |t| t.reviewed_at_ms), f.row(token)))
        })
    }
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Finding {
    #[serde(default)]
    owner: String,
    // Undo can restore an identical marker. Previously consumed buttons
    // cannot authorize a decision on the reopened row.
    #[serde(default)]
    ticket: String,
    pub(super) claim: OrganizerCauseReview,
    paths: [String; 2],
    // Only bounded extracted point labels and citations, never the note.
    endpoints: [Value; 2],
    versions: BTreeMap<String, String>,
    #[serde(default)]
    pub(super) offered: bool,
}

impl Finding {
    pub(super) fn key(&self) -> String {
        key(&self.claim.effect, &self.claim.cause)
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
        Some(digest(
            format!(
                "{}:{}:{}:{}",
                self.ticket,
                self.claim.revision,
                a.source_digest(),
                b.source_digest()
            )
            .as_bytes(),
        ))
    }

    fn row(&self, token: Option<String>) -> Value {
        let path = &self.owner;
        let c = &self.claim;
        let evidence = if c.summary.is_empty() {
            (c.line_start != 0).then(|| format!("{path}#L{}", c.line_start))
        } else {
            Some(format!("{path}#L{}  {}", c.line_start, c.summary))
        };
        json!({"id":token,"path":path,"reason":format!("#{} → #{}",c.cause,c.effect),
                "effect":self.endpoints[0],"cause":self.endpoints[1],"evidence":evidence})
    }

    fn current(
        vault: &Vault,
        owner: String,
        claim: OrganizerCauseReview,
        offered: bool,
    ) -> Result<Option<Self>> {
        let mut versions = BTreeMap::new();
        let mut describe = |id: &str| -> Result<Option<_>> {
            let Some(mut n) = vault.organizer_candidate(id)? else {
                return Ok(None);
            };
            let Some((source, _)) = n.sources.first().and_then(|s| s.rsplit_once("#L")) else {
                return Ok(None);
            };
            let source = source.to_owned();
            versions.insert(id.to_owned(), organizer_revision(&n));
            n.summarize();
            Ok(Some((
                source,
                json!({"id":id,"sources":n.sources,"content":n.content}),
            )))
        };
        let (Some((a, effect)), Some((b, cause))) =
            (describe(&claim.effect)?, describe(&claim.cause)?)
        else {
            return Ok(None);
        };
        Ok(Some(Self {
            ticket: Uuid::new_v4().to_string(),
            owner,
            claim,
            paths: [a, b],
            endpoints: [effect, cause],
            versions,
            offered,
        }))
    }
}

impl Queue {
    pub(crate) fn refresh_reviews(&mut self, vault: &mut Vault) -> Result<()> {
        let mut graph = vault.db().project_revision()?.graph;
        if self.progress.reviews.graph == Some(graph) {
            return Ok(());
        }
        // Only authenticated extraction checkpoints can establish a historical
        // baseline. A scan's latest observed digest is never evidence.
        if !self.untrusted_progress
            && !self.progress.files.is_empty()
            && vault.needs_organizer_history()?
            && vault.verify_organizer_history(
                self.progress
                    .files
                    .iter()
                    .filter_map(|(path, t)| (t.state.path() == path).then_some(&t.state)),
            )?
        {
            graph = vault.db().project_revision()?.graph;
        }
        let reviews = &mut self.progress.reviews;
        let old: Vec<_> = reviews
            .entries
            .iter()
            .filter(|(_, f)| f.claim.is_projected())
            .map(|(k, _)| k.clone())
            .collect();
        for k in old {
            reviews.remove(&k);
        }
        for (owner, claim) in vault.organizer_projected_reviews()? {
            let k = key(&claim.effect, &claim.cause);
            // An actual pending marker or deferred correction takes precedence.
            if reviews.entries.get(&k).is_some_and(|f| f.claim.suspended) {
                continue;
            }
            if let Some(mut f) = Finding::current(vault, owner, claim, true)? {
                // A read-only status request needn't persist a ticket. Undo
                // advances the graph, so an old decision never becomes reusable.
                f.ticket = graph.to_string();
                reviews.insert(f);
            }
        }
        reviews.graph = Some(graph);
        Ok(())
    }

    pub(crate) fn authorized_peer(&self, path: &str) -> Option<&OrganizerState> {
        let t = self.progress.files.get(path)?;
        (self.grant.eligible(path) && t.can_link() && t.state.path() == path).then_some(&t.state)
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

    // A successful undo can remove a pending marker or put one back. Only
    // the exact verified Markdown decides which actions are available.
    pub(crate) fn follow_cause_undo(&mut self, vault: &Vault) -> Result<()> {
        let reviews = &mut self.progress.reviews;
        let pending: Vec<_> = reviews
            .entries
            .values()
            .filter(|f| f.claim.suspended && !f.claim.deferred && !f.claim.is_projected())
            .map(|f| (f.key(), f.claim.effect.clone()))
            .collect();
        let rows = vault.organizer_reviews_after_undo(
            self.progress.files.values_mut().map(|t| &mut t.state),
            pending.iter().map(|(_, id)| id.clone()).collect(),
        )?;
        if pending.len() == rows.len()
            && rows.iter().all(|(_, r)| {
                reviews
                    .entries
                    .get(&key(&r.effect, &r.cause))
                    .is_some_and(|f| f.claim.revision == r.revision)
            })
        {
            return Ok(());
        }
        let mut old: BTreeMap<_, _> = pending
            .into_iter()
            .filter_map(|(k, _)| Some((k.clone(), reviews.remove(&k)?)))
            .collect();
        for (owner, claim) in rows {
            let k = key(&claim.effect, &claim.cause);
            if let Some(previous) = old
                .remove(&k)
                .filter(|f| f.claim.revision == claim.revision)
            {
                reviews.insert(previous);
            } else if let Some(f) = Finding::current(vault, owner, claim, true)? {
                reviews.insert(f);
            }
        }
        if self
            .progress
            .claim
            .as_ref()
            .is_some_and(|job| job.linking.is_some())
        {
            self.progress.claim = None;
        }
        self.progress.linking.reset_plan();
        self.persist()
    }

    pub(super) fn record_changes(
        &mut self,
        vault: &Vault,
        path: &str,
        result: &mut OrganizerResult,
    ) -> Result<()> {
        for (other, state) in std::mem::take(&mut result.related_states) {
            self.progress
                .files
                .get_mut(&other)
                .context("Missing peer")?
                .state = state;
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
            if !claim.suspended && !self.progress.linking.decided.contains_key(&k) {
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
            incoming.insert(k, (claim, false, owner.to_owned()));
        }
        let mut obsolete = Vec::new();
        for f in reviews.affected(prior.path()) {
            let k = f.key();
            if f.claim.is_projected() || incoming.contains_key(&k) {
                continue;
            }
            let revised = [&f.claim.effect, &f.claim.cause]
                .iter()
                .enumerate()
                .any(|(i, id)| {
                    f.paths[i] == prior.path()
                        && prior.passage_revision(id) != result.state.passage_revision(id)
                });
            if !revised
                && prior.path() == path
                && prior.source_digest() == result.state.source_digest()
            {
                continue;
            }
            if !f.claim.suspended && revised {
                obsolete.push(k);
                continue;
            }
            let mut claim = f.claim.clone();
            if revised
                || (f.owner == prior.path()
                    && prior.source_digest() != result.state.source_digest())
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
            incoming.insert(k, (claim, f.offered, owner.to_owned()));
        }
        for k in obsolete {
            reviews.remove(&k);
        }
        for (claim, offered, owner) in incoming.into_values() {
            let fallback = claim.suspended.then(|| claim.effect.clone());
            let Some(f) = Finding::current(vault, owner, claim, offered)? else {
                result.review.extend(fallback);
                continue;
            };
            if f.claim.suspended {
                dedicated.extend([f.claim.effect.clone(), f.claim.cause.clone()]);
            }
            for p in &f.paths {
                if let Some(task) = self.progress.files.get_mut(p) {
                    if task
                        .corrections
                        .remove(&(f.claim.effect.clone(), f.claim.cause.clone()))
                    {
                        let label = format!("#{} → #{}", f.claim.cause, f.claim.effect);
                        task.review.retain(|r| *r != label);
                    }
                }
            }
            reviews.insert(f);
        }
        result.review.retain(|id| !dedicated.contains(id));
        Ok(())
    }

    pub(crate) fn resolve_cause(
        &mut self,
        vault: &mut Vault,
        token: &str,
        decision: &str,
    ) -> Result<()> {
        ensure!(
            self.progress.claim.is_none(),
            "Wait for the current extraction"
        );
        let keep = match decision {
            "keep" => true,
            "withdraw" => false,
            _ => bail!("Unknown decision"),
        };
        let f = self
            .progress
            .reviews
            .entries
            .values()
            .find(|f| f.claim.suspended && f.token(self).as_deref() == Some(token))
            .context("Review has expired")?;
        let states = f
            .paths
            .iter()
            .map(|p| {
                Ok((
                    p.clone(),
                    self.authorized_peer(p).context("Changed evidence")?.clone(),
                ))
            })
            .collect::<Result<_>>()?;
        let pair = Pair::new(f.claim.effect.clone(), f.claim.cause.clone(), &f.versions);
        let next = vault.resolve_organizer_links(
            &states,
            &f.versions,
            &[],
            &[],
            &[(f.claim.clone(), keep)],
        )?;
        let k = pair.key();
        for (path, state) in next {
            self.progress
                .files
                .get_mut(&path)
                .context("Missing claim owner")?
                .state = state;
        }
        self.progress.reviews.remove(&k);
        self.progress.linking.decided.insert(k, pair.revision);
        self.progress.linking.reset_plan();
        self.persist()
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
    prior["files"]["pump.md"] = task;
    let mut migrated: Progress = serde_json::from_value(prior)?;
    migrated.reviews.load(&mut migrated.files);
    let updated = serde_json::to_value(&migrated)?;
    assert!(updated["files"]["pump.md"].get("findings").is_none());
    let mut next: Progress = serde_json::from_value(updated)?;
    next.reviews.load(&mut next.files);
    let r = &mut next.reviews;
    assert_eq!(r.entries.len(), 1);
    assert_eq!(r.affected("stop.md").next().unwrap().owner, "pump.md");
    assert!(r.affected("pump.md").next().unwrap().offered);
    assert!(r.affected("other.md").next().is_none());
    r.remove(&key("pump", "stop"));
    assert!(r.by_source.is_empty());
    Ok(())
}
