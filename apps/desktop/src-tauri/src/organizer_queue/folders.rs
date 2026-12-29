//! Destination and recursive grants are independent. Never infer consent
//! from the directory last used for capture, including after a pause.
use super::*;
use crate::ipc_payloads::OrganizerPayload;
use keystave_renderer::WorkbenchController;

fn beneath(path: &str, dir: &str) -> bool {
    path == dir || path.strip_prefix(dir).is_some_and(|s| s.starts_with('/'))
}

impl Grant {
    pub(super) fn destination(&self) -> &str {
        self.capture
            .as_deref()
            .unwrap_or(if self.folder.is_empty() {
                "Inbox"
            } else {
                &self.folder
            })
    }

    pub(super) fn includes(&self, rel: &str) -> bool {
        if self.rules.is_empty() {
            return self.folder.is_empty()
                || rel
                    .strip_prefix(&self.folder)
                    .is_some_and(|s| s.starts_with('/'));
        }
        let mut path = rel;
        while let Some((parent, _)) = path.rsplit_once('/') {
            if let Some(included) = self.rules.get(parent) {
                return *included;
            }
            path = parent;
        }
        false
    }
}

impl Queue {
    fn directory(&self, dir: &str) -> Result<PathBuf> {
        ensure!(!dir.is_empty(), "Choose a folder");
        check_folder(dir)?;
        let (_, abs) = Vault::resolve_source_dir_in_root(&self.root, &format!("sources/{dir}"))?;
        for path in abs.ancestors().take_while(|p| *p != self.root) {
            ensure!(
                !path.is_symlink() && (!path.try_exists()? || path.is_dir()),
                "Invalid folder: {dir}"
            );
        }
        Ok(abs)
    }

    pub(crate) fn configure_request(&mut self, p: &OrganizerPayload) -> Result<()> {
        let enabled = p.enabled.context("Missing consent")?;
        self.load()?;
        if let Some(raw) = &p.retrieval {
            let retrieval: Retrieval = serde_json::from_value(json!(raw))?;
            if retrieval != self.grant.retrieval {
                self.progress.linking.reset_plan();
                self.grant.retrieval = retrieval;
            }
        }
        if let Some(folder) = &p.folder {
            ensure!(
                p.entire.is_none() && p.include.is_none() && p.exclude.is_none(),
                "Conflicting scopes"
            );
            return self.configure(enabled, folder);
        }
        let mut rules = BTreeMap::new();
        for (dirs, selected) in [(&p.include, true), (&p.exclude, false)] {
            for dir in dirs.iter().flatten() {
                ensure!(!dir.is_empty(), "Empty folder");
                check_folder(dir)?;
                ensure!(
                    rules.insert(dir.clone(), selected).is_none(),
                    "Repeated folder"
                );
            }
        }
        let folder = if p.entire == Some(true) {
            ensure!(rules.is_empty(), "Conflicting scopes");
            String::new()
        } else {
            rules
                .iter()
                .find(|(_, yes)| **yes)
                .context("Choose at least one folder")?
                .0
                .clone()
        };
        self.grant.capture = Some(self.grant.destination().to_owned());
        self.set_scope(enabled, &folder, rules)
    }

    pub(crate) fn pause(&mut self) -> Result<()> {
        self.load()?;
        self.set_scope(false, &self.grant.folder.clone(), self.grant.rules.clone())
    }

    pub(crate) fn destination(&mut self, p: &OrganizerPayload) -> Result<()> {
        self.load()?;
        let folder = p.folder.as_deref().context("Missing folder")?;
        let prev = self.grant.destination();
        ensure!(p.previous.as_deref() == Some(prev), "Save location changed");
        let abs = self.directory(folder)?;
        if p.new_folder == Some(true) {
            ensure!(!abs.try_exists()?, "Folder already exists");
        } else {
            ensure!(abs.is_dir(), "Folder no longer exists");
        }
        // Never make a change to capture revive, cancel or enlarge a grant.
        self.grant.capture = Some(folder.to_string());
        if self.grant.provider.is_empty() && !self.grant.enabled {
            self.grant.folder = folder.to_string();
            self.grant.rules.clear();
        }
        write_private(&self.grant_path, &serde_json::to_vec(&self.grant)?)
    }

    // Only the explicit in-place rename can move a grant, and only to a
    // nonexistent sibling. An ordinary change of destination cannot do so.
    pub(crate) fn rename_capture(
        &mut self,
        wb: &mut WorkbenchController,
        from: &str,
        to: &str,
    ) -> Result<Value> {
        self.load()?;
        let old = from.strip_prefix("sources/").context("Invalid source")?;
        let new = to.strip_prefix("sources/").context("Invalid destination")?;
        ensure!(
            old == self.grant.destination() && self.directory(old)?.is_dir(),
            "Save location changed"
        );
        ensure!(
            Path::new(old).parent() == Path::new(new).parent()
                && !self.directory(new)?.try_exists()?,
            "Invalid rename destination"
        );
        ensure!(
            !self.grant.rules.keys().any(|p| beneath(p, new)) && !beneath(&self.grant.folder, new),
            "The destination already has organizer rules"
        );
        ensure!(
            !self.progress.files.keys().any(|p| beneath(p, to)),
            "The destination already has organizer history"
        );
        let (snap, updated_citations) = wb.move_source_entry_with_count(from, to)?;
        let id = &snap
            .overview
            .recent_mutations
            .iter()
            .find(|m| {
                !m.undone
                    && m.source_move
                        .as_ref()
                        .is_some_and(|v| v.from == from && v.to == to)
            })
            .context("Missing rename receipt")?
            .mutation_id;
        self.grant
            .renames
            .insert(id.clone(), (old.to_owned(), new.to_owned()));
        self.follow_folder(wb, old, new)?;
        Ok(json!({"snapshot":snap,"result":{"updated_citations":updated_citations}}))
    }

    pub(crate) fn follow_undo(&mut self, wb: &WorkbenchController, id: &str) -> Result<()> {
        if let Some((old, new)) = self.grant.renames.remove(id) {
            if self.directory(&old)?.is_dir() && !self.directory(&new)?.try_exists()? {
                self.follow_folder(wb, &new, &old)?;
            }
        }
        Ok(())
    }

    fn follow_folder(&mut self, wb: &WorkbenchController, old: &str, new: &str) -> Result<()> {
        let remap = |path: &str| {
            if beneath(path, old) {
                format!("{new}{}", &path[old.len()..])
            } else {
                path.to_owned()
            }
        };
        let source = |path: &str| {
            format!(
                "sources/{}",
                remap(path.strip_prefix("sources/").unwrap_or(path))
            )
        };
        self.grant.capture = Some(remap(self.grant.destination()));
        self.grant.folder = remap(&self.grant.folder);
        self.grant.rules = std::mem::take(&mut self.grant.rules)
            .into_iter()
            .map(|(path, flag)| (remap(&path), flag))
            .collect();
        if !self.untrusted_progress {
            self.progress.claim = None;
            self.progress.linking.reset_plan();
            self.progress.linking.follow_folder(
                wb.vault.as_ref().context("No project")?,
                old,
                new,
            )?;
            self.progress
                .reviews
                .follow_move(wb.vault.as_ref().context("No project")?, source)?;
            self.grant.manual.files = std::mem::take(&mut self.grant.manual.files)
                .into_iter()
                .map(|(path, hash)| (source(&path), hash))
                .collect();
            self.progress.files = std::mem::take(&mut self.progress.files)
                .into_iter()
                .map(|(path, mut task)| {
                    let next = source(&path);
                    if next != path {
                        task.state.follow_source_move(&path, &next);
                        task.stamp = None;
                    }
                    (next, task)
                })
                .collect();
            if let Some(last) = &mut self.progress.last {
                last.path = source(&last.path);
            }
            if self.grant.digest.is_some() {
                self.persist()?;
            }
        }
        write_private(&self.grant_path, &serde_json::to_vec(&self.grant)?)
    }
}
