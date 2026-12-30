use std::collections::HashSet;

use anyhow::{bail, Result};
use keystave_core::{
    local_today, sanitize_project_slug as sanitize_slug, BranchWhatIfRequest, BranchWhatIfResponse,
    EdgeRelation, NodeEdit, NodeMaturity, UpsertCaseRequest, UpsertCaseResponse, UpsertNodeInput,
    WhatIfTarget,
};

use super::{WorkbenchController, WorkbenchHudSnapshot};
use crate::scene_view::FrameTelemetry;

/// Optional multi-edge and semantic tag metadata attached when writing a What-If sandbox step.
#[derive(Debug, Default, Clone)]
pub struct WhatIfStepExtras {
    pub generation_id: Option<String>,
    pub require_existing: bool,
    pub expected_content: Option<String>,
    pub expected_kind: Option<String>,
    pub maturity: Option<NodeMaturity>,
    pub previous_target_node_id: Option<String>,
    pub previous_relation: Option<String>,
    pub entities: Option<Vec<String>>,
    pub sources: Option<Vec<String>>,
    pub causes: Vec<String>,
    pub supports: Vec<String>,
    pub depends_on: Vec<String>,
    pub links: Vec<String>,
    pub falsifies: Vec<String>,
    pub supersedes: Vec<String>,
}

fn step_relation(raw: &str) -> Result<EdgeRelation> {
    EdgeRelation::from_label(raw).ok_or_else(|| anyhow::anyhow!("Unknown what-if relation {raw}"))
}

fn push_unique_ref(list: &mut Vec<String>, raw: &str) {
    let clean = raw.trim().trim_start_matches('#');
    if clean.is_empty() {
        return;
    }
    let formatted = format!("#{clean}");
    if !list.iter().any(|existing| existing == &formatted) {
        list.push(formatted);
    }
}

fn normalize_ref_list(raw: Vec<String>) -> Vec<String> {
    let mut out = Vec::with_capacity(raw.len());
    for item in raw {
        push_unique_ref(&mut out, &item);
    }
    out
}

fn normalize_entity_list(raw: Vec<String>) -> Vec<String> {
    let mut out = Vec::with_capacity(raw.len());
    for item in raw {
        let clean = item.trim().trim_start_matches('@').trim();
        if !clean.is_empty() && !out.iter().any(|e| e == clean) {
            out.push(clean.to_string());
        }
    }
    out
}

fn normalize_source_list(raw: Vec<String>) -> Vec<String> {
    let mut out = Vec::with_capacity(raw.len());
    for item in raw {
        let trimmed = item.trim();
        let stripped = trimmed
            .strip_prefix("- @source:")
            .or_else(|| trimmed.strip_prefix("@source:"))
            .unwrap_or(trimmed)
            .trim();
        if !stripped.is_empty() && !out.iter().any(|s| s == stripped) {
            out.push(stripped.to_string());
        }
    }
    out
}

impl WorkbenchController {
    /// IPC 5: `set_active_branch({ branch_id: string, show_what_if_overlay: boolean })`
    pub fn set_active_branch(
        &mut self,
        branch_id: String,
        show_what_if_overlay: bool,
    ) -> Result<FrameTelemetry> {
        self.refresh_project_projection()?;
        self.active_branch_id = branch_id;
        self.show_what_if_overlay = show_what_if_overlay;
        if let Some(ref mut vault) = self.vault {
            self.current_scene = vault.compute_layout(self.show_what_if_overlay, true)?;
        }
        self.revisions.scene += 1;
        Ok(self.view.step(&self.current_scene, 0.0))
    }

    /// IPC 14: Creates a `what-if/<slug>` scenario branch and activates it on the canvas.
    #[allow(clippy::too_many_arguments)]
    pub fn create_what_if_branch(
        &mut self,
        branch_slug: &str,
        case_id: Option<String>,
        pivot_node_id: Option<String>,
        title: &str,
        hypothesis: &str,
        decision_content: Option<&str>,
        initial_relation: Option<&str>,
    ) -> Result<WorkbenchHudSnapshot> {
        self.create_what_if_branch_with_result(
            branch_slug,
            case_id,
            pivot_node_id,
            title,
            hypothesis,
            decision_content,
            initial_relation,
        )
        .map(|(snap, _)| snap)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_what_if_branch_with_result(
        &mut self,
        branch_slug: &str,
        case_id: Option<String>,
        pivot_node_id: Option<String>,
        title: &str,
        hypothesis: &str,
        decision_content: Option<&str>,
        initial_relation: Option<&str>,
    ) -> Result<(WorkbenchHudSnapshot, BranchWhatIfResponse)> {
        let raw_slug = branch_slug.trim().trim_start_matches("what-if/");
        let ascii_candidate = sanitize_slug(raw_slug, "");
        let title_candidate = sanitize_slug(title, "");
        let existing_branches: HashSet<String> = {
            let mut set: HashSet<String> = self
                .current_scene
                .nodes
                .iter()
                .map(|n| n.branch_id.clone())
                .collect();
            if let Some(ref vault) = self.vault {
                if let Ok(ids) = vault.db().what_if_branch_ids() {
                    set.extend(ids);
                }
            }
            set
        };
        let slug = if !ascii_candidate.is_empty() {
            ascii_candidate
        } else if !title_candidate.is_empty()
            && !existing_branches.contains(&format!("what-if/{title_candidate}"))
        {
            title_candidate
        } else {
            let mut idx = 1usize;
            loop {
                let candidate = format!("scenario-{idx}");
                if !existing_branches.contains(&format!("what-if/{candidate}")) {
                    break candidate;
                }
                idx += 1;
            }
        };
        let branch_id = format!("what-if/{slug}");

        let requested_pivot = pivot_node_id
            .filter(|p| !p.trim().is_empty())
            .map(|p| p.trim().trim_start_matches('#').to_string());
        if requested_pivot.as_deref() == Some("") {
            bail!("Invalid what-if pivot node id");
        }

        let target_case = case_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                requested_pivot.as_ref().and_then(|piv| {
                    self.current_scene
                        .nodes
                        .iter()
                        .find(|n| n.branch_id == "main" && n.node_id.trim_start_matches('#') == piv)
                        .map(|n| n.case_id.clone())
                })
            })
            .unwrap_or_else(|| self.implicit_target_case());

        // The node the branch forks from: the caller's, else the case's first mainline node. A
        // case without nodes has no pivot, and the hypothesis then hangs off nothing.
        let pivot: Option<String> = requested_pivot
            .or_else(|| {
                self.current_scene
                    .nodes
                    .iter()
                    .find(|n| n.case_id == target_case && n.branch_id == "main")
                    .map(|n| n.node_id.trim_start_matches('#').to_string())
            })
            .map(|p| format!("#{p}"));
        let today = local_today();

        // Keep ordinary scenarios distinct in the preview. Core also checks
        // the live destination at promotion, including clones and older files.
        let mut used: HashSet<_> = self
            .current_scene
            .nodes
            .iter()
            .map(|n| n.node_id.trim_start_matches('#'))
            .collect();
        if let Some(id) = pivot.as_deref() {
            used.insert(id.trim_start_matches('#'));
        }
        let mut suffix = 1;
        let (note_id, dec_id) = loop {
            let note = format!("w-hyp-{suffix:02}");
            let decision = format!("w-dec-{suffix:02}");
            if !used.contains(note.as_str()) && !used.contains(decision.as_str()) {
                break (note, decision);
            }
            suffix += 1;
        };

        let pivot_targets: Vec<String> = pivot.clone().into_iter().collect();
        let (hyp_causes, hyp_falsifies, hyp_supersedes) = match initial_relation
            .unwrap_or("causes")
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "falsifies" => (Vec::new(), pivot_targets, Vec::new()),
            "supersedes" => (Vec::new(), Vec::new(), pivot_targets),
            _ => (pivot_targets, Vec::new(), Vec::new()),
        };

        let mut branch_nodes = vec![UpsertNodeInput {
            id: note_id.clone(),
            kind: "note".to_string(),
            maturity: None,
            event_time: Some(today.clone()),
            entities: vec![],
            is_folded: Some(false),
            recorded_at: None,
            invalidated_at: None,
            content: hypothesis.to_string(),
            causes: hyp_causes,
            supports: vec![],
            depends_on: vec![],
            links: vec![],
            falsifies: hyp_falsifies,
            supersedes: hyp_supersedes,
            sources: vec![],
        }];

        if let Some(dec_text) = decision_content.map(str::trim).filter(|s| !s.is_empty()) {
            branch_nodes.push(UpsertNodeInput {
                id: dec_id,
                kind: "decision".to_string(),
                maturity: None,
                event_time: Some(today),
                entities: vec![],
                is_folded: Some(false),
                recorded_at: None,
                invalidated_at: None,
                content: dec_text.to_string(),
                causes: vec![format!("#{note_id}")],
                supports: vec![],
                depends_on: vec![],
                links: vec![],
                falsifies: vec![],
                supersedes: vec![],
                sources: vec![],
            });
        }

        let vault = self.require_vault_mut()?;
        let result = vault.branch_what_if(&BranchWhatIfRequest {
            branch_id: branch_id.clone(),
            parent_branch_id: "main".to_string(),
            pivot_node_id: pivot.clone().unwrap_or_default(),
            case_id: target_case,
            title: title.to_string(),
            hypothesis: hypothesis.to_string(),
            nodes: branch_nodes,
        })?;
        let next_scene = vault.compute_layout(true, true)?;

        self.active_branch_id = branch_id;
        self.show_what_if_overlay = true;
        self.current_scene = next_scene;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        Ok((self.snapshot_state()?, result))
    }

    /// IPC 14B: Promotes a `what-if/<slug>` sandbox branch into the mainline `.md` file and returns to `main`.
    pub fn promote_what_if_branch<'a>(
        &mut self,
        target: impl Into<WhatIfTarget<'a>>,
        case_id: Option<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        self.promote_with_origin(target, case_id, false)
    }

    pub fn promote_with_origin<'a>(
        &mut self,
        target: impl Into<WhatIfTarget<'a>>,
        case_id: Option<String>,
        via_agent: bool,
    ) -> Result<WorkbenchHudSnapshot> {
        let target = target.into();
        let branch_id = target.branch_id;
        let normalized_branch = if branch_id.starts_with("what-if/") || branch_id == "main" {
            branch_id.to_string()
        } else {
            format!("what-if/{}", sanitize_slug(branch_id, "agent-plan"))
        };
        // An omitted target resolves from the branch file in the promotion
        // transaction, even when the overlay is hidden or another case is open.
        let target_case = case_id.unwrap_or_default();
        let vault = self.require_vault_mut()?;
        let target = WhatIfTarget {
            branch_id: &normalized_branch,
            ..target
        };
        let upsert = if via_agent {
            vault.promote_what_if_from_tool(target, &target_case)?
        } else {
            vault.promote_what_if_branch(target, &target_case, "what-if:promote")?
        };
        let next_scene = vault.compute_layout(true, true)?;
        self.active_file_path = upsert.file_path;
        self.active_branch_id = "main".to_string();
        self.show_what_if_overlay = true;
        self.current_scene = next_scene;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 14C: Discards a `what-if/<slug>` sandbox branch from SQLite without modifying mainline `.md` files.
    pub fn discard_what_if_branch<'a>(
        &mut self,
        target: impl Into<WhatIfTarget<'a>>,
    ) -> Result<WorkbenchHudSnapshot> {
        let target = target.into();
        let branch_id = target.branch_id;
        let normalized_branch = if branch_id.starts_with("what-if/") || branch_id == "main" {
            branch_id.to_string()
        } else {
            format!("what-if/{}", sanitize_slug(branch_id, "agent-plan"))
        };
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        vault.discard_what_if_branch(WhatIfTarget {
            branch_id: &normalized_branch,
            ..target
        })?;
        let next_scene = vault.compute_layout(show_overlay, true)?;
        if self.active_branch_id == normalized_branch {
            self.active_branch_id = "main".to_string();
        }
        self.current_scene = next_scene;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// Assistant steps share a single write batch, mutation and scene refresh.
    pub fn upsert_what_if_steps(
        &mut self,
        branch_id: String,
        generation_id: &str,
        case_id: Option<String>,
        mut nodes: Vec<UpsertNodeInput>,
    ) -> Result<(WorkbenchHudSnapshot, UpsertCaseResponse)> {
        if !branch_id.starts_with("what-if/") || branch_id != self.active_branch_id {
            bail!("The active what-if branch changed before the write");
        }
        for input in &mut nodes {
            input.kind = input.kind.trim().to_owned();
            input.content = input.content.trim().to_owned();
            if input.content.is_empty() {
                bail!("An assistant step needs nonempty content");
            }
            input.entities = normalize_entity_list(std::mem::take(&mut input.entities));
            input.sources = normalize_source_list(std::mem::take(&mut input.sources));
            for targets in [
                &mut input.causes,
                &mut input.supports,
                &mut input.depends_on,
                &mut input.links,
                &mut input.falsifies,
                &mut input.supersedes,
            ] {
                *targets = normalize_ref_list(std::mem::take(targets));
            }
            input.event_time = input.event_time.take().filter(|s| !s.trim().is_empty());
        }
        let vault = self.require_vault_mut()?;
        let receipt = vault.upsert_what_if_steps(
            &UpsertCaseRequest {
                branch_id,
                case_id: case_id.unwrap_or_default(),
                nodes,
                ..Default::default()
            },
            generation_id,
        )?;
        self.current_scene = vault.compute_layout(true, true)?;
        self.show_what_if_overlay = true;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        Ok((self.snapshot_state()?, receipt))
    }

    /// IPC 14D: Appends or edits an individual deduction node inside a `what-if/<slug>` sandbox branch
    /// without touching mainline `.md` files. Supports optional multi-edges, `@entity`, `@time`, and `@source`.
    #[allow(clippy::too_many_arguments)]
    pub fn upsert_what_if_step(
        &mut self,
        branch_id: &str,
        case_id: Option<String>,
        node_id: Option<String>,
        kind: &str,
        content: &str,
        target_node_id: &str,
        relation: &str,
        event_time: Option<String>,
        extras: WhatIfStepExtras,
    ) -> Result<(WorkbenchHudSnapshot, String)> {
        let normalized_branch = if branch_id.starts_with("what-if/") {
            branch_id.to_string()
        } else {
            format!("what-if/{}", sanitize_slug(branch_id, "agent-plan"))
        };
        let target_clean = target_node_id.trim().trim_start_matches('#');

        let mut causes = normalize_ref_list(extras.causes);
        let mut supports = normalize_ref_list(extras.supports);
        let mut depends_on = normalize_ref_list(extras.depends_on);
        let mut links = normalize_ref_list(extras.links);
        let mut falsifies = normalize_ref_list(extras.falsifies);
        let mut supersedes = normalize_ref_list(extras.supersedes);

        if !target_clean.is_empty() {
            match step_relation(relation)? {
                EdgeRelation::Supports => push_unique_ref(&mut supports, target_clean),
                EdgeRelation::DependsOn => push_unique_ref(&mut depends_on, target_clean),
                EdgeRelation::Links => push_unique_ref(&mut links, target_clean),
                EdgeRelation::Falsifies => push_unique_ref(&mut falsifies, target_clean),
                EdgeRelation::Supersedes => push_unique_ref(&mut supersedes, target_clean),
                EdgeRelation::Causes => push_unique_ref(&mut causes, target_clean),
            }
        }

        let remove_edges = match (extras.previous_relation, extras.previous_target_node_id) {
            (Some(relation), Some(target)) => vec![(step_relation(&relation)?, target)],
            (None, None) => vec![],
            _ => bail!("A previous edge requires both a relation and a target"),
        };
        let edit = NodeEdit {
            require_existing: extras.require_existing,
            expected_content: extras.expected_content,
            expected_kind: extras.expected_kind,
            expected_branch_generation: extras.generation_id,
            clear_event_time: event_time.as_ref().is_some_and(|s| s.trim().is_empty()),
            replace_entities: extras.entities.is_some(),
            replace_sources: extras.sources.is_some(),
            remove_edges,
        };

        let input = UpsertNodeInput {
            // Keep new steps anonymous until Core holds the branch write lock.
            id: node_id.unwrap_or_default(),
            kind: kind.trim().to_string(),
            maturity: extras.maturity,
            event_time: event_time.filter(|s| !s.trim().is_empty()),
            entities: normalize_entity_list(extras.entities.unwrap_or_default()),
            is_folded: None,
            recorded_at: None,
            invalidated_at: None,
            content: content.trim().to_string(),
            causes,
            supports,
            depends_on,
            links,
            falsifies,
            supersedes,
            sources: normalize_source_list(extras.sources.unwrap_or_default()),
        };

        let vault = self.require_vault_mut()?;
        let result = vault.edit_node(
            &UpsertCaseRequest {
                branch_id: normalized_branch.clone(),
                case_id: case_id.unwrap_or_default(),
                nodes: vec![input],
                ..Default::default()
            },
            "what-if:step",
            edit,
        )?;
        let id = result.upserted_node_ids[0].clone();
        let next_scene = vault.compute_layout(true, true)?;
        self.active_branch_id = normalized_branch;
        self.show_what_if_overlay = true;
        self.current_scene = next_scene;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        Ok((self.snapshot_state()?, id))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn upsert_what_if_node(
        &mut self,
        branch_id: &str,
        case_id: Option<String>,
        node_id: Option<String>,
        kind: &str,
        content: &str,
        target_node_id: &str,
        relation: &str,
        event_time: Option<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        self.upsert_what_if_step(
            branch_id,
            case_id,
            node_id,
            kind,
            content,
            target_node_id,
            relation,
            event_time,
            WhatIfStepExtras::default(),
        )
        .map(|(snapshot, _)| snapshot)
    }

    /// IPC 14F: Updates display `title` and/or `hypothesis` metadata on a `what-if/<slug>` branch.
    pub fn update_what_if_branch_meta<'a>(
        &mut self,
        target: impl Into<WhatIfTarget<'a>>,
        title: Option<&str>,
        hypothesis: Option<&str>,
    ) -> Result<WorkbenchHudSnapshot> {
        let target = target.into();
        let branch_id = target.branch_id;
        let normalized_branch = if branch_id.starts_with("what-if/") || branch_id == "main" {
            branch_id.to_string()
        } else {
            format!("what-if/{}", sanitize_slug(branch_id, "agent-plan"))
        };
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        vault.update_what_if_branch_meta(
            WhatIfTarget {
                branch_id: &normalized_branch,
                ..target
            },
            title,
            hypothesis,
        )?;
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 14G: Clones an existing `what-if/<slug>` branch (with all steps, edges, entities, and sources)
    /// into a new isolated `what-if/<copy-slug>` branch and activates it.
    pub fn clone_what_if_branch<'a>(
        &mut self,
        target: impl Into<WhatIfTarget<'a>>,
        branch_slug: Option<&str>,
        title: Option<&str>,
        hypothesis: Option<&str>,
    ) -> Result<WorkbenchHudSnapshot> {
        let target = target.into();
        let source_branch_id = target.branch_id;
        let raw_src = source_branch_id.trim();
        if raw_src.is_empty() || raw_src == "main" {
            bail!("clone_what_if_branch requires a non-main what-if/* source branch");
        }
        let normalized_src = if raw_src.starts_with("what-if/") {
            raw_src.to_string()
        } else {
            format!("what-if/{}", sanitize_slug(raw_src, "agent-plan"))
        };

        let existing_branches: HashSet<String> = {
            let mut set: HashSet<String> = self
                .current_scene
                .nodes
                .iter()
                .map(|n| n.branch_id.clone())
                .collect();
            if let Some(ref vault) = self.vault {
                if let Ok(ids) = vault.db().what_if_branch_ids() {
                    set.extend(ids);
                }
            }
            set
        };

        let req_slug = branch_slug
            .map(|s| sanitize_slug(s.trim().trim_start_matches("what-if/"), ""))
            .filter(|s| !s.is_empty());
        let title_slug = title
            .map(|t| sanitize_slug(t, ""))
            .filter(|s| !s.is_empty());

        let dst_slug = if let Some(s) =
            req_slug.filter(|s| !existing_branches.contains(&format!("what-if/{s}")))
        {
            s
        } else if let Some(s) =
            title_slug.filter(|s| !existing_branches.contains(&format!("what-if/{s}")))
        {
            s
        } else {
            let src_slug = normalized_src.trim_start_matches("what-if/");
            let base = sanitize_slug(&format!("{src_slug}-copy"), "scenario");
            let mut candidate = base.clone();
            if existing_branches.contains(&format!("what-if/{candidate}")) {
                let mut idx = 2usize;
                loop {
                    let next = format!("{base}-{idx}");
                    if !existing_branches.contains(&format!("what-if/{next}")) {
                        candidate = next;
                        break;
                    }
                    idx += 1;
                }
            }
            candidate
        };
        let target_branch_id = format!("what-if/{dst_slug}");

        let vault = self.require_vault_mut()?;
        let _ = vault.clone_what_if_branch(
            WhatIfTarget {
                branch_id: &normalized_src,
                ..target
            },
            &target_branch_id,
            title,
            hypothesis,
        )?;
        let next_scene = vault.compute_layout(true, true)?;
        self.active_branch_id = target_branch_id;
        self.show_what_if_overlay = true;
        self.current_scene = next_scene;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 14E: Deletes an individual counterfactual node from a `what-if/<slug>` sandbox branch without touching `.md` files.
    pub fn delete_what_if_node<'a>(
        &mut self,
        target: impl Into<WhatIfTarget<'a>>,
        node_id: &str,
    ) -> Result<WorkbenchHudSnapshot> {
        let target = target.into();
        let branch_id = target.branch_id;
        let normalized_branch = if branch_id.starts_with("what-if/") {
            branch_id.to_string()
        } else {
            format!("what-if/{}", sanitize_slug(branch_id, "agent-plan"))
        };
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        let _ = vault.delete_what_if_node(
            WhatIfTarget {
                branch_id: &normalized_branch,
                ..target
            },
            node_id,
        )?;
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }
}
