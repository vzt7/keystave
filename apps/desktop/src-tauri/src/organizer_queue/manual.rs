//! One selection authorizes only the chosen paths, provider and exact bytes.
//! The automatic folder grant and its link-review authorization stay separate.
use super::*;

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Selection {
    pub(super) provider: String,
    // A consumed entry keeps the last batch visible without permission to run.
    pub(super) files: BTreeMap<String, Option<String>>,
    pub(super) pending: bool,
}

impl Queue {
    fn selection(&self) -> Option<&Selection> {
        let selected = &self.grant.manual;
        (!self.untrusted_progress
            && selected.provider == self.provider
            && !selected.files.is_empty())
        .then_some(selected)
    }

    pub(super) fn manual(&self, path: &str) -> bool {
        self.selection()
            .and_then(|s| s.files.get(path)?.as_deref())
            .is_some_and(|hash| {
                self.progress
                    .files
                    .get(path)
                    .is_some_and(|t| t.digest == hash)
            })
    }

    pub(super) fn manual_pending(&self) -> usize {
        self.selection().map_or(0, |_| self.selected_pending())
    }

    // Recovery can run after the active provider changed. Update the original
    // grant's tray hint without authorizing jobs under the new provider.
    pub(super) fn selected_pending(&self) -> usize {
        self.grant
            .manual
            .files
            .iter()
            .filter(|(path, hash)| {
                self.progress
                    .files
                    .get(*path)
                    .is_some_and(|t| hash.as_ref() == Some(&t.digest) && t.due.is_some())
            })
            .count()
    }

    pub(super) fn visible(&self, path: &str) -> bool {
        self.visible_with_grant(path, self.grant.eligible(path))
    }

    pub(super) fn visible_with_grant(&self, path: &str, eligible: bool) -> bool {
        let selected = self.selection();
        selected.is_some_and(|s| s.files.contains_key(path))
            || ((self.automatic() || selected.is_none()) && eligible)
    }

    pub(super) fn finish_manual(&mut self, path: &str) {
        if let Some(hash) = self.grant.manual.files.get_mut(path) {
            *hash = None;
        }
    }

    pub(crate) fn enqueue(&mut self, paths: &[String]) -> Result<Value> {
        ensure!(!paths.is_empty(), "Choose at least one note");
        self.load()?;
        ensure!(
            !self.untrusted_progress,
            "Extraction checkpoints need review"
        );
        ensure!(
            Vault::sources_visible(&self.root, paths.iter().map(String::as_str))?,
            "Invalid or missing source"
        );
        // Retire stale tokens before a new grant could validate the old path.
        if self
            .progress
            .claim
            .as_ref()
            .is_some_and(|c| self.claim_path(&c.token).is_err())
        {
            self.progress.claim = None;
        }
        if self.grant.manual.provider != self.provider {
            self.grant.manual = Selection {
                provider: self.provider.clone(),
                ..Default::default()
            };
        } else if self.manual_pending() == 0 {
            // Keep failed versions available for explicit retry.
            self.grant.manual.files.retain(|_, hash| hash.is_some());
        }

        let now = now_ms();
        let (mut queued, mut reused, mut skipped) = (0, 0, 0);
        let mut seen = BTreeSet::new();
        for path in paths {
            if !seen.insert(path) {
                continue;
            }
            let active = self.progress.claim.as_ref().is_some_and(|claim| {
                claim.linking.is_none()
                    && claim.path == *path
                    && claim.until > now
                    && self.claim_path(&claim.token).is_ok()
            });
            let task = self.progress.files.entry(path.clone()).or_default();
            let previous = task.digest.clone();
            if let Err(reason) = observe_source(&self.root, path, task, now, true) {
                if active {
                    self.progress.claim = None;
                }
                task.block(reason);
                self.grant.manual.files.insert(path.clone(), None);
                skipped += 1;
                continue;
            }
            if active && previous == task.digest {
                // In particular, never change the identity of a running automatic job.
                reused += 1;
                continue;
            }
            if active {
                // The old proposal must never be applied against the newly selected bytes.
                self.progress.claim = None;
            }
            if task.completed == task.digest
                && (task.state.path().is_empty() || task.state.path() == path)
            {
                self.grant.manual.files.insert(path.clone(), None);
                skipped += 1;
                continue;
            }
            let selected = self.grant.manual.files.entry(path.clone()).or_default();
            if selected.as_ref() == Some(&task.digest) && task.due.is_some() {
                reused += 1;
                continue;
            }
            *selected = Some(task.digest.clone());
            task.due = Some(now);
            task.failures = 0;
            task.review.clear();
            queued += 1;
        }
        self.persist()?;
        // An unchanged completed note may only have changed the displayed selection.
        write_private(&self.grant_path, &serde_json::to_vec(&self.grant)?)?;
        Ok(json!({"queued":queued, "reused":reused, "skipped":skipped}))
    }

    pub(crate) fn decline(&mut self, token: &str) -> Result<()> {
        let path = self.claim_path(token)?.to_owned();
        ensure!(
            self.progress.claim.as_ref().unwrap().manual,
            "Expected a manual job"
        );
        let task = self.progress.files.get_mut(&path).context("Missing task")?;
        // Keep the observed digest, but do not claim to have extracted this version.
        task.due = None;
        task.failures = 0;
        task.review.clear();
        self.finish_manual(&path);
        self.progress.claim = None;
        self.persist()
    }
}
