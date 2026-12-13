use std::collections::HashSet;

use anyhow::Result;
use keystave_core::{
    local_today, sanitize_project_slug as sanitize_slug, BranchWhatIfRequest, UpsertNodeInput,
};

use super::{WorkbenchController, WorkbenchHudSnapshot};
use crate::scene_view::FrameTelemetry;

impl WorkbenchController {
    /// IPC 5: `set_active_branch({ branch_id: string, show_what_if_overlay: boolean })`
    pub fn set_active_branch(
        &mut self,
        branch_id: String,
        show_what_if_overlay: bool,
    ) -> Result<FrameTelemetry> {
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
            .map(|p| p.trim().trim_start_matches('#').to_string())
            .filter(|p| !p.is_empty());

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

        let suffix = self
            .current_scene
            .nodes
            .iter()
            .filter(|n| n.branch_id == branch_id)
            .count()
            + 1;
        let note_id = format!("w-hyp-{:02}", suffix);
        let dec_id = format!("w-dec-{:02}", suffix);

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
        let _ = vault.branch_what_if(&BranchWhatIfRequest {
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
        self.snapshot_state()
    }

    /// IPC 14B: Promotes a `what-if/<slug>` sandbox branch into the mainline `.md` file and returns to `main`.
    pub fn promote_what_if_branch(
        &mut self,
        branch_id: &str,
        case_id: Option<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        let normalized_branch = if branch_id.starts_with("what-if/") || branch_id == "main" {
            branch_id.to_string()
        } else {
            format!("what-if/{}", sanitize_slug(branch_id, "agent-plan"))
        };
        let target_case = case_id
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                self.current_scene
                    .nodes
                    .iter()
                    .find(|n| n.branch_id == normalized_branch)
                    .map(|n| n.case_id.clone())
            })
            .unwrap_or_else(|| self.implicit_target_case());

        let vault = self.require_vault_mut()?;
        let upsert =
            vault.promote_what_if_branch(&normalized_branch, &target_case, "what-if:promote")?;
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
    pub fn discard_what_if_branch(&mut self, branch_id: &str) -> Result<WorkbenchHudSnapshot> {
        let normalized_branch = if branch_id.starts_with("what-if/") || branch_id == "main" {
            branch_id.to_string()
        } else {
            format!("what-if/{}", sanitize_slug(branch_id, "agent-plan"))
        };
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        vault.discard_what_if_branch(&normalized_branch)?;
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

    /// IPC 14D: Appends or edits an individual counterfactual deduction node inside a `what-if/<slug>` sandbox branch
    /// without touching mainline `.md` files.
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
        let normalized_branch = if branch_id.starts_with("what-if/") {
            branch_id.to_string()
        } else {
            format!("what-if/{}", sanitize_slug(branch_id, "agent-plan"))
        };
        let target_clean = target_node_id.trim().trim_start_matches('#');
        let target_ref = if target_clean.is_empty() {
            None
        } else {
            Some(format!("#{target_clean}"))
        };

        let mut causes = Vec::new();
        let mut supports = Vec::new();
        let mut depends_on = Vec::new();
        let mut links = Vec::new();
        let mut falsifies = Vec::new();
        let mut supersedes = Vec::new();

        if let Some(t_ref) = target_ref {
            match relation.trim().to_ascii_lowercase().as_str() {
                "supports" => supports.push(t_ref),
                "depends_on" => depends_on.push(t_ref),
                "links" => links.push(t_ref),
                "falsifies" => falsifies.push(t_ref),
                "supersedes" => supersedes.push(t_ref),
                _ => causes.push(t_ref),
            }
        }

        let resolved_id = node_id
            .map(|s| s.trim().trim_start_matches('#').to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                let existing_ids: HashSet<String> = self
                    .current_scene
                    .nodes
                    .iter()
                    .filter(|n| n.branch_id == normalized_branch || n.branch_id == "main")
                    .map(|n| n.node_id.trim_start_matches('#').to_string())
                    .collect();
                let prefix = match kind.trim() {
                    "decision" => "w-dec",
                    "outcome" => "w-out",
                    "fact" => "w-evt",
                    _ => "w-hyp",
                };
                let mut seq = 1usize;
                loop {
                    let candidate = format!("{prefix}-{seq:02}");
                    if !existing_ids.contains(&candidate) {
                        break candidate;
                    }
                    seq += 1;
                }
            });

        let ts = event_time
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(local_today);

        let input = UpsertNodeInput {
            id: resolved_id,
            kind: if kind.trim().is_empty() {
                "note".to_string()
            } else {
                kind.trim().to_string()
            },
            maturity: None,
            event_time: Some(ts),
            entities: vec![],
            is_folded: Some(false),
            recorded_at: None,
            invalidated_at: None,
            content: content.trim().to_string(),
            causes,
            supports,
            depends_on,
            links,
            falsifies,
            supersedes,
            sources: vec![],
        };

        let vault = self.require_vault_mut()?;
        let _ = vault.upsert_what_if_node(&normalized_branch, case_id.as_deref(), input)?;
        let next_scene = vault.compute_layout(true, true)?;
        self.active_branch_id = normalized_branch;
        self.show_what_if_overlay = true;
        self.current_scene = next_scene;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 14E: Deletes an individual counterfactual node from a `what-if/<slug>` sandbox branch without touching `.md` files.
    pub fn delete_what_if_node(
        &mut self,
        branch_id: &str,
        node_id: &str,
    ) -> Result<WorkbenchHudSnapshot> {
        let normalized_branch = if branch_id.starts_with("what-if/") {
            branch_id.to_string()
        } else {
            format!("what-if/{}", sanitize_slug(branch_id, "agent-plan"))
        };
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        let _ = vault.delete_what_if_node(&normalized_branch, node_id)?;
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }
}
