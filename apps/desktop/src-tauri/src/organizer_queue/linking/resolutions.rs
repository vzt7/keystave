// Claims live on the authoring Markdown node. The queue remembers only
// what to offer and the exact versions a decision was based on.
use super::*;
use keystave_core::vault::OrganizerCauseReview;

#[derive(Serialize, Deserialize)]
pub(crate) struct Finding {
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
        let [a, b] = self.paths.each_ref().map(|path| q.authorized_peer(path));
        let (a, b) = (a?, b?);
        Some(digest(
            format!(
                "{}:{}:{}",
                self.claim.revision,
                a.source_digest(),
                b.source_digest()
            )
            .as_bytes(),
        ))
    }

    pub(crate) fn row(&self, q: &Queue, path: &str) -> Option<Value> {
        if !self.claim.suspended {
            return None;
        }
        let c = &self.claim;
        let evidence = if c.summary.is_empty() {
            (c.line_start != 0).then(|| format!("{path}#L{}", c.line_start))
        } else {
            Some(format!("{path}#L{}  {}", c.line_start, c.summary))
        };
        Some(
            json!({"id":self.token(q),"path":path,"reason":format!("#{} → #{}",c.cause,c.effect),
                    "effect":self.endpoints[0],"cause":self.endpoints[1],"evidence":evidence}),
        )
    }
}

impl Queue {
    pub(crate) fn authorized_peer(&self, path: &str) -> Option<&OrganizerState> {
        let t = self.progress.files.get(path)?;
        (self.grant.eligible(path) && t.can_link() && t.state.path() == path).then_some(&t.state)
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
        // A finding can be waiting for a long time. A later edit to either
        // source invalidates its previous recommendation, even if that point
        // was omitted and no longer appears in the active edge index.
        let mut pending: Vec<_> = std::mem::take(&mut result.cause_reviews)
            .into_iter()
            .map(|c| (c, false, path.to_owned()))
            .collect();
        let mut obsolete = BTreeSet::new();
        let incoming: BTreeSet<_> = pending
            .iter()
            .map(|(c, _, _)| key(&c.effect, &c.cause))
            .collect();
        for (owner, t) in &self.progress.files {
            for f in &t.findings {
                if incoming.contains(&f.key()) {
                    continue;
                }
                let ids = [&f.claim.effect, &f.claim.cause];
                let mut revised = false;
                let mut relocated = false;
                for (i, id) in ids
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| f.paths[*i] == path || f.paths[*i] == prior.path())
                {
                    revised |= prior.passage_revision(id) != result.state.passage_revision(id);
                    relocated |=
                        f.paths[i] != path || prior.source_digest() != result.state.source_digest();
                }
                if !relocated && !revised {
                    continue;
                }
                if !f.claim.suspended && revised {
                    obsolete.insert(f.key());
                    continue;
                }
                let mut claim = f.claim.clone();
                if revised {
                    claim.summary.clear();
                    claim.line_start = 0;
                    claim.line_end = 0;
                    claim.decision = CorrectionDecision::Uncertain;
                }
                pending.push((claim, f.offered, owner.clone()));
            }
        }
        if pending.is_empty() && obsolete.is_empty() {
            return Ok(());
        }
        let mut fresh = Vec::new();
        let mut replaced = obsolete;
        let mut dedicated = BTreeSet::new();
        for (claim, offered, destination) in pending {
            let pair = key(&claim.effect, &claim.cause);
            if !claim.suspended && !self.progress.linking.decided.contains_key(&pair) {
                continue;
            }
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
                if claim.suspended {
                    result.review.push(claim.effect.clone());
                }
                continue;
            };
            if claim.suspended {
                dedicated.insert(claim.effect.clone());
                dedicated.insert(claim.cause.clone());
            }
            replaced.insert(pair);
            fresh.push((
                destination,
                Finding {
                    claim,
                    paths: [a, b],
                    versions,
                    endpoints: [effect, cause],
                    offered,
                },
            ));
        }
        result.review.retain(|id| !dedicated.contains(id));
        for task in self.progress.files.values_mut() {
            task.findings.retain(|f| !replaced.contains(&f.key()));
            task.corrections
                .retain(|(a, b)| !replaced.contains(&key(a, b)));
        }
        for (owner, finding) in fresh {
            self.progress
                .files
                .get_mut(&owner)
                .context("Missing source")?
                .findings
                .push(finding);
        }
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
            .files
            .values()
            .flat_map(|t| &t.findings)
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
            let task = self
                .progress
                .files
                .get_mut(&path)
                .context("Missing claim owner")?;
            task.state = state;
            task.findings.retain(|f| f.key() != k);
        }
        self.progress.linking.decided.insert(k, pair.revision);
        self.progress.linking.reset_plan();
        self.persist()
    }
}
