use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use anyhow::{bail, Context, Result};
use keystave_core::{
    local_today, read_project_summary, InvalidateRequest, NodeEdit, RevalidateRequest,
    StructurerRouter, StructuringContext, UpsertCaseRequest, UpsertCaseResponse, UpsertNodeInput,
    Vault,
};

use super::helpers::{
    build_safe_source_rel_path, copy_external_entry_filtered, default_active_file,
    extract_title_from_md, list_markdown_files_and_dirs_in_vault, move_path_to_trash,
    normalize_rel_path_slashes, same_path,
};
use super::source_passage::{EXTRACTION_HINT, NOTE_PROMPT};
use super::types::{
    CmdKDumpResult, CreatedDocument, LiveGrowthTelemetry, UndoRefreshResult, WorkbenchHudSnapshot,
    WorkbenchRevisions, INBOX_CASE_ID,
};
use super::WorkbenchController;

impl WorkbenchController {
    /// The case id of the document open in the editor, when it is a case.
    pub(super) fn open_case_id(&self) -> Option<String> {
        self.active_file_path
            .strip_prefix("cases/")
            .and_then(|rel| Path::new(rel).file_stem())
            .and_then(|stem| stem.to_str())
            .filter(|stem| !stem.is_empty())
            .map(str::to_string)
    }

    /// The vault's first case, if it has any.
    pub(super) fn first_case_id(&self) -> Option<String> {
        self.vault
            .as_ref()?
            .overview()
            .ok()
            .and_then(|ov| ov.cases.first().map(|c| c.case_id.clone()))
    }

    /// The case a write targets when its caller names none: the open case, else the vault's
    /// first case, else [`INBOX_CASE_ID`] (which the write creates).
    pub(super) fn implicit_target_case(&self) -> String {
        self.open_case_id()
            .or_else(|| self.first_case_id())
            .unwrap_or_else(|| INBOX_CASE_ID.to_string())
    }

    /// IPC 6: `submit_cmd_k_dump({ case_id?: string, raw_text: string })`
    pub fn submit_cmd_k_dump(
        &mut self,
        case_id: Option<String>,
        raw_text: &str,
    ) -> Result<CmdKDumpResult> {
        let start = Instant::now();
        let target_case = case_id.unwrap_or_else(|| self.implicit_target_case());
        let upsert =
            self.append_capture(target_case, "Cmd+K Captures", raw_text, None, "gui-cmd-k")?;
        let frame = self.view.step(&self.current_scene, 1.0 / 120.0);
        Ok(CmdKDumpResult {
            upsert,
            total_elapsed_micros: start.elapsed().as_micros(),
            frame,
        })
    }

    fn append_capture(
        &mut self,
        case_id: String,
        heading: &str,
        raw_text: &str,
        passage: Option<(&str, &str, &str)>,
        source_channel: &str,
    ) -> Result<UpsertCaseResponse> {
        // Check before resolving credentials. Sandbox steps use the dedicated branch writer.
        let branch = self.active_branch_id.clone();
        if branch != "main" {
            bail!("Structured capture requires main. Switch to main or add a what-if step.");
        }
        let config = self.try_request_router_config(StructurerRouter::supports_endpoint)?;
        let router = StructurerRouter::new(config);
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        let upsert = vault.append_checked_capture(
            &router,
            &branch,
            StructuringContext {
                case_id,
                section_heading: Some(heading.to_string()),
                raw_text: raw_text.to_string(),
            },
            passage.map(|(citation, _, _)| citation),
            &local_today(),
            source_channel,
            passage.map(|(_, path, raw)| (path, raw)),
        )?;
        let next_scene = vault.compute_layout(show_overlay, true)?;

        self.active_file_path = upsert.file_path.clone();
        self.current_scene = next_scene;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        if let Some(last_id) = upsert.upserted_node_ids.last() {
            if let Some(node) = self
                .current_scene
                .nodes
                .iter()
                .find(|n| &n.node_id == last_id)
            {
                let pos = self.view.camera.interpolate_node(node);
                self.view.camera.fly_to_position(pos);
            }
        }

        Ok(upsert)
    }

    /// IPC 7: `undo_last_mutation({ mutation_id?: string })`
    pub fn undo_last_mutation(&mut self, mutation_id: Option<String>) -> Result<UndoRefreshResult> {
        self.undo_with_origin(mutation_id, false)
    }

    pub fn undo_with_origin(
        &mut self,
        mutation_id: Option<String>,
        via_agent: bool,
    ) -> Result<UndoRefreshResult> {
        let start = Instant::now();
        let branch = self.active_branch_id.clone();
        let vault = self.require_vault_mut()?;
        let undo = if via_agent {
            let id = mutation_id
                .as_deref()
                .filter(|id| !id.trim().is_empty())
                .ok_or_else(|| anyhow::anyhow!("Missing tool mutation id"))?;
            vault.undo_from_tool(id, &branch)?
        } else {
            vault.undo_in_branch(mutation_id.as_deref(), &branch)?
        };
        let removed_branch =
            branch != "main" && !vault.db().what_if_branch_ids()?.contains(&branch);
        let next_scene = vault.compute_layout(true, true)?;
        if removed_branch {
            self.active_branch_id = "main".into();
        }
        let vault = self.require_vault()?;
        if Vault::resolve_rel_path_in_root(vault.root(), &self.active_file_path)
            .map_or(true, |p| !p.exists())
        {
            self.active_file_path = default_active_file(vault);
        }
        self.show_what_if_overlay = true;
        self.current_scene = next_scene;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        let frame = self.view.step(&self.current_scene, 1.0 / 120.0);
        Ok(UndoRefreshResult {
            undo,
            total_elapsed_micros: start.elapsed().as_micros(),
            frame,
        })
    }

    /// IPC: Clears recorded `mutation_log` entries in `.keystave/graph.sqlite` without touching `.md` files.
    pub fn clear_mutation_log(&mut self) -> Result<WorkbenchHudSnapshot> {
        self.ensure_project_writable()?;
        let vault = self.require_vault_mut()?;
        vault.clear_mutation_log()?;
        self.snapshot_state()
    }

    /// Confirms that a `stale` node remains valid (`(revalidated @date)`), weaves the revalidation
    /// into `cases/<case_id>.md` with an Undo snapshot, and refreshes the 3D scene and HUD state.
    pub fn revalidate_stale_node(
        &mut self,
        case_id: &str,
        node_id: &str,
        branch_id: Option<String>,
        revalidated_at: Option<String>,
        generation_id: Option<&str>,
    ) -> Result<WorkbenchHudSnapshot> {
        let resolved_branch = branch_id
            .filter(|b| !b.trim().is_empty())
            .unwrap_or_else(|| self.active_branch_id.clone());
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        vault.revalidate_at_generation(
            &RevalidateRequest {
                case_id: case_id.trim().to_string(),
                branch_id: resolved_branch,
                target_node_id: node_id.trim().to_string(),
                revalidated_at,
            },
            "hud-inspect",
            generation_id,
        )?;
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// Non-destructively invalidates a node (`(falsified @date)`) from the HUD inspect card,
    /// cascading `(stale)` to downstream dependents, recording an Undo snapshot, and refreshing the scene.
    pub fn invalidate_node_from_hud(
        &mut self,
        case_id: &str,
        target_node_id: &str,
        falsified_by_node_id: Option<String>,
        invalidated_at: Option<String>,
        branch_id: Option<String>,
        generation_id: Option<&str>,
    ) -> Result<WorkbenchHudSnapshot> {
        let resolved_branch = branch_id
            .filter(|b| !b.trim().is_empty())
            .unwrap_or_else(|| self.active_branch_id.clone());
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        vault.invalidate_at_generation(
            &InvalidateRequest {
                case_id: case_id.trim().to_string(),
                branch_id: resolved_branch,
                target_node_id: target_node_id.trim().to_string(),
                falsified_by_node_id,
                invalidated_at,
            },
            "hud-inspect",
            generation_id,
        )?;
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 8: Opens a vault file (`sources/...`, `cases/*.md`, `principles/*.md`, or `what-if/*.md`) in the active CodeMirror 6 tab.
    pub fn open_markdown_file(&mut self, rel_path: &str) -> Result<WorkbenchHudSnapshot> {
        self.select_markdown_file(rel_path)?;
        self.snapshot_state()
    }

    /// Let the synchronized snapshot decide whether the caller still has the current scene
    /// before cloning or serializing the graph.
    pub fn open_markdown_file_delta(
        &mut self,
        rel_path: &str,
        known_revisions: Option<WorkbenchRevisions>,
    ) -> Result<serde_json::Value> {
        self.select_markdown_file(rel_path)?;
        self.snapshot_state_delta(known_revisions)
    }

    fn select_markdown_file(&mut self, rel_path: &str) -> Result<()> {
        let root = self.require_vault()?.root();
        let _ = Vault::resolve_rel_path_in_root(root, rel_path)?;
        self.active_file_path = normalize_rel_path_slashes(rel_path);
        self.revisions.files += 1;
        Ok(())
    }

    /// Pin project-level storage to the canonical directory that supplied the state.
    /// A project ID can survive relocation. Return the validated path for off-thread I/O.
    pub fn require_project_root(&self, project_id: &str, project_root: &str) -> Result<PathBuf> {
        if self.active_project_id != project_id {
            bail!("The project or branch changed before the operation");
        }
        let root = fs::canonicalize(self.require_vault()?.root())?;
        if root.to_string_lossy() != project_root
            || !keystave_core::projects::project_identity_matches(&root, project_id)
        {
            bail!("The project or branch changed before the operation");
        }
        Ok(root)
    }

    /// Verify the identity captured before a confirmation, editor flush or agent turn.
    /// The host must hold the controller lock through the following operation.
    pub fn require_project_scope(
        &self,
        project_id: &str,
        project_root: &str,
        branch_id: &str,
    ) -> Result<()> {
        if self.active_branch_id != branch_id {
            bail!("The project or branch changed before the operation");
        }
        self.require_project_root(project_id, project_root)
            .map(|_| ())
    }

    /// IPC 9. The caller must echo the document binding and bytes it actually edited.
    /// A delayed save to the previous file must not refocus it.
    pub fn save_editor_document(
        &mut self,
        project_id: &str,
        project_root: &str,
        branch_id: &str,
        rel_path: &str,
        expected_content: &str,
        content: &str,
    ) -> Result<WorkbenchHudSnapshot> {
        self.ensure_project_writable()?;
        self.require_project_scope(project_id, project_root, branch_id)?;
        self.require_vault_mut()?.save_source_document(
            rel_path,
            content,
            Some(expected_content),
            "editor-cm6",
        )?;
        self.refresh_project_projection()?;
        self.snapshot_state()
    }

    /// Synchronous headless create-or-update. The desktop editor uses `save_editor_document`.
    /// Structured documents (`cases/*`, `principles/*`, `what-if/*`) are read-only in the editor.
    pub fn save_markdown_file(
        &mut self,
        rel_path: &str,
        content: &str,
    ) -> Result<WorkbenchHudSnapshot> {
        let clean_rel = normalize_rel_path_slashes(rel_path);
        if !clean_rel.starts_with("sources/") {
            bail!(
                "Structured document `{clean_rel}` is read-only in the editor; use the structured node inspector or assistant tools instead."
            );
        }
        self.write_and_sync_markdown_file(&clean_rel, content, "editor-cm6")
    }

    pub(super) fn write_and_sync_markdown_file(
        &mut self,
        rel_path: &str,
        content: &str,
        channel: &str,
    ) -> Result<WorkbenchHudSnapshot> {
        self.ensure_project_writable()?;
        let clean_rel = normalize_rel_path_slashes(rel_path);
        self.require_vault_mut()?
            .save_source_document(&clean_rel, content, None, channel)?;
        self.refresh_written_document(clean_rel)
    }

    fn refresh_written_document(&mut self, clean_rel: String) -> Result<WorkbenchHudSnapshot> {
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        let is_indexed = !clean_rel.starts_with("sources/");
        let next_scene = if is_indexed {
            Some(vault.compute_layout(show_overlay, true)?)
        } else {
            None
        };
        self.active_file_path = clean_rel;
        if let Some(scene) = next_scene {
            self.current_scene = scene;
            self.revisions.scene += 1;
            self.revisions.files += 1;
            self.revisions.mutations += 1;
        } else {
            let before = self.revisions.files;
            self.refresh_project_projection()?;
            if self.revisions.files == before {
                // A no-op save can still make another file active.
                self.revisions.files += 1;
            }
        }
        self.snapshot_state()
    }

    /// IPC 9B: The inspector uses `None` for create-only, even with a user-supplied id.
    pub fn upsert_structured_node(
        &mut self,
        case_id: &str,
        branch_id: Option<String>,
        node: UpsertNodeInput,
        section_heading: Option<String>,
        edit: Option<NodeEdit>,
        generation_id: Option<String>,
    ) -> Result<(WorkbenchHudSnapshot, String)> {
        self.ensure_project_writable()?;
        let resolved_branch = branch_id
            .filter(|b| !b.trim().is_empty())
            .unwrap_or_else(|| self.active_branch_id.clone());
        let target_case = if case_id.trim().is_empty() {
            self.implicit_target_case()
        } else {
            case_id.trim().to_string()
        };
        let show_overlay = self.show_what_if_overlay || resolved_branch != "main";
        let vault = self.require_vault_mut()?;
        let request = UpsertCaseRequest {
            case_id: target_case,
            branch_id: resolved_branch.clone(),
            section_heading,
            nodes: vec![node],
            ..Default::default()
        };
        let result = match (edit, generation_id) {
            (Some(mut edit), generation) => {
                edit.expected_branch_generation = generation;
                vault.edit_node(&request, "hud-inspector", edit)?
            }
            (None, Some(generation)) if resolved_branch != "main" => {
                vault.append_branch_nodes(&request, "hud-inspector", &generation)?
            }
            (None, _) => vault.append_nodes(&request, "hud-inspector")?,
        };
        let id = result
            .upserted_node_ids
            .into_iter()
            .next()
            .context("Missing node id")?;
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        if resolved_branch != "main" {
            self.active_branch_id = resolved_branch;
            self.show_what_if_overlay = true;
        } else {
            self.active_file_path = result.file_path;
        }
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        Ok((self.snapshot_state()?, id))
    }

    /// IPC 9C: Deletes a structured node from `cases/<case_id>.md` (or from a `what-if/*` branch)
    /// with an undoable `mutation_log` snapshot.
    pub fn delete_structured_node(
        &mut self,
        case_id: &str,
        node_id: &str,
        branch_id: Option<String>,
        generation_id: Option<&str>,
    ) -> Result<WorkbenchHudSnapshot> {
        self.ensure_project_writable()?;
        let resolved_branch = branch_id
            .filter(|b| !b.trim().is_empty())
            .unwrap_or_else(|| self.active_branch_id.clone());
        let show_overlay = self.show_what_if_overlay;
        if resolved_branch != "main" {
            let vault = self.require_vault_mut()?;
            let _ = vault.delete_what_if_node(
                keystave_core::WhatIfTarget {
                    branch_id: &resolved_branch,
                    generation_id,
                },
                node_id,
            )?;
            self.current_scene = vault.compute_layout(show_overlay, true)?;
        } else {
            let vault = self.require_vault_mut()?;
            let _ = vault.delete_case_node(case_id, node_id, "hud-inspector")?;
            self.current_scene = vault.compute_layout(show_overlay, true)?;
        }
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    /// IPC 9D: Promotes a case-resident node into `principles/<principles_file>.md` (`core-principles`
    /// by default) and redirects intra-case edges in one atomic undoable multi-file mutation.
    pub fn promote_node_to_principle(
        &mut self,
        case_id: &str,
        node_id: &str,
        principles_file: Option<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        self.ensure_project_writable()?;
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        let _ = vault.upsert(
            &UpsertCaseRequest {
                case_id: case_id.trim().to_string(),
                case_meta: None,
                branch_id: "main".to_string(),
                section_heading: None,
                nodes: Vec::new(),
                principles_file,
                principles: Vec::new(),
                promote_node_ids: vec![node_id.trim().to_string()],
                allow_replace_edges: false,
            },
            "hud-inspector",
        )?;
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }

    fn created_document(
        &mut self,
        file_path: String,
        mutation_id: String,
    ) -> Result<(WorkbenchHudSnapshot, CreatedDocument)> {
        let receipt = CreatedDocument {
            project_id: self.active_project_id.clone(),
            branch_id: self.active_branch_id.clone(),
            file_path: file_path.clone(),
            mutation_id,
        };
        Ok((self.refresh_written_document(file_path)?, receipt))
    }

    /// IPC 10: Creates a new Case `.md` file in `.keystave/cases/<case_id>.md` (`cases/<case_id>.md`).
    pub fn create_markdown_file(
        &mut self,
        case_id: &str,
        title: &str,
    ) -> Result<WorkbenchHudSnapshot> {
        self.create_markdown_file_with_receipt(case_id, title)
            .map(|(snapshot, _)| snapshot)
    }

    pub fn create_markdown_file_with_receipt(
        &mut self,
        case_id: &str,
        title: &str,
    ) -> Result<(WorkbenchHudSnapshot, CreatedDocument)> {
        self.require_document_creation()?;
        let clean_slug: String = case_id
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c.to_ascii_lowercase()
                } else {
                    '-'
                }
            })
            .collect();
        let slug = clean_slug.trim_matches('-');
        let slug = if slug.is_empty() { "new-case" } else { slug };
        let rel_path = format!("cases/{slug}.md");
        let active_summary = read_project_summary(
            self.require_vault()?.root(),
            &self.active_project_id,
            &self.active_project_id,
        );
        let active_mode = match active_summary.mode.as_str() {
            "universal_core" | "venture_decision" | "research_inquiry" | "knowledge_inquiry"
            | "narrative_engine" | "adr_architect" => active_summary.mode.as_str(),
            _ => "decision_os",
        };
        let (track, first_tag, first_text) = match active_mode {
            "universal_core" => ("Universal-Life", "记录", "初始客观事件与见闻记录"),
            "adr_architect" => (
                "System-Architecture",
                "现象",
                "初始系统现象、压测指标与故障现场记录",
            ),
            "venture_decision" => ("Venture-Strategy", "局势", "初始市场局势与核心筹码记录"),
            "research_inquiry" => ("Deep-Probe", "线索", "初始一手调查线索与实证记录"),
            "knowledge_inquiry" => ("Inquiry-Stream", "摘录", "初始原典摘录或见闻记录"),
            "narrative_engine" => ("Main-Storyline", "设定", "初始时代背景与正史设定记录"),
            _ => ("Core-Track", "痛点", "初始关键痛点与经历记录"),
        };
        let today = local_today();
        let yaml_title = serde_json::to_string(title)?;
        let title = title.replace(['\r', '\n'], " ");
        let mutation_id = self.require_vault_mut()?.write_case_template(&rel_path, |id| {
            format!(
                "---\ncase_id: {slug}\ntitle: {yaml_title}\ntrack: {track}\ntags: [draft]\nstatus: active\n---\n\n# {title}\n\n## 核心脉络\n- [{first_tag}] #{id} @{today} {first_text}\n"
            )
        })?;
        self.created_document(rel_path, mutation_id)
    }

    /// IPC 13: Distills a reusable Principle entry (`[principle] #prin-xxx`) into `principles/core-principles.md`,
    /// records a reversible mutation log snapshot, syncs SQLite, and refreshes the 2D/3D scene.
    pub fn distill_principle(
        &mut self,
        principle_id: Option<String>,
        title: &str,
        content: &str,
        tags: Vec<String>,
        derived_from: Vec<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        self.distill_principle_with_result(principle_id, title, content, tags, derived_from)
            .map(|(snapshot, _)| snapshot)
    }

    pub fn distill_principle_with_result(
        &mut self,
        principle_id: Option<String>,
        title: &str,
        content: &str,
        tags: Vec<String>,
        derived_from: Vec<String>,
    ) -> Result<(
        WorkbenchHudSnapshot,
        keystave_core::DistillPrincipleResponse,
    )> {
        if self.active_branch_id != "main" {
            bail!("Distilling a principle requires the main branch.");
        }
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        let result = vault.distill_principle(keystave_core::UpsertPrincipleInput {
            id: principle_id.unwrap_or_default(),
            kind: "principle".to_owned(),
            title: title.to_owned(),
            content: content.to_owned(),
            tags: if tags.is_empty() {
                vec!["distilled".to_string(), "governance".to_string()]
            } else {
                tags
            },
            derived_from,
        })?;
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        Ok((self.snapshot_state()?, result))
    }

    fn require_document_creation(&self) -> Result<()> {
        self.ensure_project_writable()?;
        if self.active_branch_id != "main" {
            bail!("Creating a document requires the main branch.");
        }
        Ok(())
    }

    /// IPC 16: Creates a new free-form Source / Raw Notes manuscript (`sources/<slug>.md`)
    /// at the project root (or nested folder when `source_id` contains `/` or via [`Self::create_source_file_in_dir`]).
    pub fn create_source_file(
        &mut self,
        source_id: &str,
        title: &str,
        content: Option<String>,
        linked_case_id: Option<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        self.create_source_file_in_dir(source_id, title, content, linked_case_id, None)
    }

    /// Creates a free-form Source note inside an optional nested `parent_dir` (e.g. `"docs/arch"` or `"sources/docs/arch"`).
    /// Preserves Unicode filenames cleanly while rejecting path traversal or dot-prefixed segments.
    pub fn create_source_file_in_dir(
        &mut self,
        source_id: &str,
        title: &str,
        content: Option<String>,
        linked_case_id: Option<String>,
        parent_dir: Option<&str>,
    ) -> Result<WorkbenchHudSnapshot> {
        self.create_source_file_in_dir_with_receipt(
            source_id,
            title,
            content,
            linked_case_id,
            parent_dir,
        )
        .map(|(snapshot, _)| snapshot)
    }

    pub fn create_source_file_in_dir_with_receipt(
        &mut self,
        source_id: &str,
        title: &str,
        content: Option<String>,
        linked_case_id: Option<String>,
        parent_dir: Option<&str>,
    ) -> Result<(WorkbenchHudSnapshot, CreatedDocument)> {
        self.require_document_creation()?;
        let root = self.require_vault()?.root().to_path_buf();
        let rel_path = build_safe_source_rel_path(&root, source_id, parent_dir)?;
        // Link the note to a case only when one exists; a vault without cases links none.
        let linked_case = linked_case_id
            .filter(|c| !c.trim().is_empty())
            .or_else(|| self.open_case_id())
            .or_else(|| self.first_case_id());

        let effective_title = if title.trim().is_empty() {
            Path::new(&rel_path)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("隨寫")
        } else {
            title.trim()
        };

        let body = content.filter(|c| !c.trim().is_empty()).unwrap_or_else(|| {
            let link_line = linked_case
                .map(|case| format!("> 关联卷宗：`cases/{case}.md`\n"))
                .unwrap_or_default();
            let today = local_today();
            format!(
                "# {effective_title}\n\n> 类型：自由随写 / 原始事实来源（未提炼手稿）\n{link_line}\n## 原始记录与随笔\n- {today} {NOTE_PROMPT}\n- {EXTRACTION_HINT}\n"
            )
        });

        let mutation_id = self
            .require_vault_mut()?
            .create_source_document(&rel_path, &body)?;
        self.created_document(rel_path, mutation_id)
    }

    /// Creates a new subdirectory inside `<project_dir>` for the nested `sources` Explorer tree.
    pub fn create_source_directory(&mut self, rel_dir: &str) -> Result<WorkbenchHudSnapshot> {
        self.ensure_project_writable()?;
        let root = self.require_vault()?.root().to_path_buf();
        let (clean_sub, abs_dir) = Vault::resolve_source_dir_in_root(&root, rel_dir)?;
        if clean_sub.is_empty() {
            bail!("Folder name cannot be empty");
        }
        if abs_dir.is_file() {
            bail!("A file already exists at `sources/{clean_sub}`");
        }
        if abs_dir.is_dir() {
            bail!("Folder `sources/{clean_sub}` already exists");
        }
        fs::create_dir_all(&abs_dir)?;
        self.revisions.files += 1;
        self.snapshot_state()
    }

    /// Moves or renames a source file or source directory inside `<project_dir>`, atomically
    /// rewriting matching `@source: sources/<old>...` citations in cases and sandboxes
    /// (with `mutation_log` Undo snapshots) and keeping `active_file_path` in sync.
    pub fn move_source_entry(
        &mut self,
        from_rel: &str,
        to_rel: &str,
    ) -> Result<WorkbenchHudSnapshot> {
        let (snap, _) = self.move_source_entry_with_count(from_rel, to_rel)?;
        Ok(snap)
    }

    /// Moves or renames a source file or folder like [`Self::move_source_entry`], returning both
    /// the refreshed snapshot and the number of documents with updated citations.
    pub fn move_source_entry_with_count(
        &mut self,
        from_rel: &str,
        to_rel: &str,
    ) -> Result<(WorkbenchHudSnapshot, usize)> {
        let root = self.require_vault()?.root().to_path_buf();
        let clean_from_input = normalize_rel_path_slashes(from_rel);
        let clean_to_input = normalize_rel_path_slashes(to_rel);

        let as_file = clean_from_input
            .starts_with("sources/")
            .then(|| Vault::resolve_rel_path_in_root(&root, &clean_from_input).ok())
            .flatten()
            .filter(|p| p.is_file());

        let rewritten_cases = if as_file.is_some() {
            if !clean_to_input.starts_with("sources/") {
                bail!("Target source file path must start with `sources/`: {to_rel}");
            }
            let abs_to = Vault::resolve_rel_path_in_root(&root, &clean_to_input)?;
            if clean_from_input == clean_to_input {
                return Ok((self.snapshot_state()?, 0));
            }
            if abs_to.exists() {
                bail!("Destination `{clean_to_input}` already exists");
            }
            let count =
                self.require_vault_mut()?
                    .move_source(&clean_from_input, &clean_to_input, false)?;
            if self.active_file_path == clean_from_input {
                self.active_file_path = clean_to_input;
            }
            count
        } else {
            let (from_sub, abs_from) = Vault::resolve_source_dir_in_root(&root, &clean_from_input)?;
            if from_sub.is_empty() {
                bail!("Cannot move or rename the project root directory");
            }
            if !abs_from.is_dir() {
                bail!("Source entry `{from_rel}` does not exist");
            }
            let (to_sub, abs_to) = Vault::resolve_source_dir_in_root(&root, &clean_to_input)?;
            if to_sub.is_empty() {
                bail!("Target folder path cannot be the project root directory");
            }
            if from_sub == to_sub {
                return Ok((self.snapshot_state()?, 0));
            }
            if to_sub.starts_with(&format!("{from_sub}/")) {
                bail!(
                    "Cannot move folder `sources/{from_sub}` into its own subfolder `sources/{to_sub}`"
                );
            }
            if abs_to.exists() {
                bail!("Destination `sources/{to_sub}` already exists");
            }
            let old_source_rel = format!("sources/{from_sub}");
            let new_source_rel = format!("sources/{to_sub}");
            let count =
                self.require_vault_mut()?
                    .move_source(&old_source_rel, &new_source_rel, true)?;
            let old_prefix = format!("{old_source_rel}/");
            if self.active_file_path.starts_with(&old_prefix) {
                let tail = &self.active_file_path[old_source_rel.len()..];
                self.active_file_path = format!("{new_source_rel}{tail}");
            }
            count
        };

        if rewritten_cases > 0 {
            let show_overlay = self.show_what_if_overlay;
            self.current_scene = self
                .require_vault_mut()?
                .compute_layout(show_overlay, true)?;
            self.revisions.scene += 1;
        }
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        Ok((self.snapshot_state()?, rewritten_cases))
    }

    /// Structured tiers require their own transactional operations and undo records.
    pub fn trash_vault_entry(&mut self, rel_path: &str) -> Result<WorkbenchHudSnapshot> {
        self.ensure_project_writable()?;
        let root = self.require_vault()?.root().to_path_buf();
        let rel = normalize_rel_path_slashes(rel_path);
        if !rel.starts_with("sources/") {
            bail!("Only source entries can be moved to Trash");
        }
        let (sub, target) = Vault::resolve_source_dir_in_root(&root, &rel)?;
        if sub.is_empty()
            || target.is_symlink()
            || !(target.is_dir()
                || target.is_file() && Vault::is_supported_source_extension(&target))
        {
            bail!("Invalid source entry: {rel}");
        }
        move_path_to_trash(&target)?;
        let rel = format!("sources/{sub}");
        if self.active_file_path == rel || self.active_file_path.starts_with(&format!("{rel}/")) {
            self.active_file_path = default_active_file(self.require_vault()?);
        }
        self.revisions.files += 1;
        self.snapshot_state()
    }

    /// Copies external OS files or folders dropped from Finder / Explorer into `target_dir` under
    /// `<project_dir>`, skipping hidden metadata (`.git`, `.DS_Store`, `.keystave`) and refusing
    /// silent overwrites.
    pub fn import_external_paths_to_source_dir(
        &mut self,
        external_paths: &[PathBuf],
        target_dir: &str,
    ) -> Result<WorkbenchHudSnapshot> {
        self.import_external_paths_with_count(external_paths, target_dir)
            .map(|(snapshot, _)| snapshot)
    }

    /// The sidebar reports copied files, excluding filtered entries and counting nested files.
    pub fn import_external_paths_with_count(
        &mut self,
        external_paths: &[PathBuf],
        target_dir: &str,
    ) -> Result<(WorkbenchHudSnapshot, usize)> {
        self.ensure_project_writable()?;
        if external_paths.is_empty() {
            bail!("No external files or folders provided");
        }
        let root = self.require_vault()?.root().to_path_buf();
        let (_clean_sub, dest_dir) = Vault::resolve_source_dir_in_root(&root, target_dir)?;
        // Validate all destinations before publishing any file. Staging in the
        // destination filesystem also detects case/normalization aliases.
        let nearest = dest_dir
            .ancestors()
            .find(|p| p.exists())
            .context("No destination directory")?;
        let canonical_parent = fs::canonicalize(nearest)?;
        let mut names = HashSet::new();
        let mut plan = Vec::new();
        for src in external_paths {
            let Some(name) = src.file_name() else {
                bail!("Cannot import a filesystem root");
            };
            if name.to_string_lossy().starts_with('.') {
                continue;
            }
            if src.is_symlink() {
                bail!("Cannot import a symbolic link: {}", src.display());
            }
            let canon_src = fs::canonicalize(src)?;
            let dst = dest_dir.join(name);
            if same_path(&canon_src, &dst) {
                continue;
            }
            if canonical_parent.starts_with(&canon_src)
                || root.canonicalize()?.starts_with(&canon_src)
            {
                bail!("Cannot import a directory into itself: {}", src.display());
            }
            if !names.insert(name) || dst.try_exists()? || dst.is_symlink() {
                bail!(
                    "{} already exists in the target folder",
                    name.to_string_lossy()
                );
            }
            plan.push((canon_src, name, dst));
        }
        if plan.is_empty() {
            return Ok((self.snapshot_state()?, 0));
        }
        let stage = tempfile::Builder::new()
            .prefix(".ks-import-")
            .tempdir_in(nearest)?;
        let mut copied = 0;
        let mut first_imported_source = None;
        let mut staged_versions = Vec::with_capacity(plan.len());
        for (source, name, _) in &plan {
            let temp = stage.path().join(name);
            if temp.try_exists()? {
                bail!("Duplicate import target: {}", name.to_string_lossy());
            }
            copied += copy_external_entry_filtered(
                source,
                &temp,
                stage.path(),
                &mut first_imported_source,
            )?;
            staged_versions.push(keystave_core::vault::source_tree_hash(&temp)?);
        }
        // Copying a large tree can outlive an upgrade by another instance.
        self.ensure_project_writable()?;
        fs::create_dir_all(&dest_dir)?;
        for (index, (_, name, dst)) in plan.iter().enumerate() {
            if let Err(err) = keystave_core::vault::rename_new(&stage.path().join(name), dst) {
                for ((_, prior, installed), version) in
                    plan[..index].iter().zip(&staged_versions).rev()
                {
                    let rollback = stage.path().join(prior);
                    if let Err(reason) = keystave_core::vault::rename_new(installed, &rollback) {
                        self.revisions.files += 1;
                        bail!(
                            "Import failed ({err}), partial import remains at {} ({reason})",
                            installed.display()
                        );
                    }
                    // TempDir removes staged data on drop. Preserve a published entry
                    // if another writer changed it before we could roll it back.
                    if keystave_core::vault::source_tree_hash(&rollback)
                        .as_ref()
                        .ok()
                        != Some(version)
                    {
                        self.revisions.files += 1;
                        if keystave_core::vault::rename_new(&rollback, installed).is_err() {
                            let saved = stage.keep();
                            bail!(
                                "Import failed ({err}), changed files preserved in {}",
                                saved.display()
                            );
                        }
                        bail!(
                            "Import failed ({err}), changed entry preserved at {}",
                            installed.display()
                        );
                    }
                }
                return Err(err.into());
            }
        }
        let first_imported_source = first_imported_source.and_then(|rel| {
            let path = dest_dir.join(rel.strip_prefix("sources/")?);
            Vault::rel_path_from_abs(&root, &path)
        });
        if let Some(first_rel) = first_imported_source {
            self.active_file_path = first_rel;
        }
        self.revisions.files += 1;
        Ok((self.snapshot_state()?, copied))
    }

    /// IPC 17: Distills raw prose or excerpts from a `sources/...` manuscript into structured
    /// `[fact]` / `[note]` / `[decision]` nodes in `cases/<case_id>.md` with an automatic `- @source:` link.
    pub fn extract_from_source_to_case(
        &mut self,
        source_path: Option<String>,
        case_id: Option<String>,
        raw_excerpt: Option<String>,
        line_range: Option<String>,
    ) -> Result<WorkbenchHudSnapshot> {
        if self.active_branch_id != "main" {
            bail!("Switch to main before extracting a source into a case.");
        }
        let root = self.require_vault()?.root().to_path_buf();
        // The named source, else the open one, else the vault's first; a vault without source
        // notes has nothing to cite, so the write is refused rather than citing a sample note.
        let resolved_source_path = match source_path {
            Some(path) if path.trim().is_empty() => bail!("Missing source path"),
            Some(path) => normalize_rel_path_slashes(&path),
            None if self.active_file_path.starts_with("sources/") => self.active_file_path.clone(),
            None => list_markdown_files_and_dirs_in_vault(self.require_vault()?)
                .0
                .into_iter()
                .find(|f| f.kind == "source")
                .map(|f| f.rel_path)
                .context("no source note to extract from: name one with `source_path`")?,
        };

        let clean_source_path = if resolved_source_path.starts_with("sources/") {
            resolved_source_path
        } else if Vault::is_supported_source_extension(Path::new(&resolved_source_path)) {
            format!("sources/{resolved_source_path}")
        } else {
            format!(
                "sources/{}.md",
                resolved_source_path
                    .trim_start_matches("sources/")
                    .trim_end_matches(".md")
            )
        };

        let abs_source = Vault::resolve_rel_path_in_root(&root, &clean_source_path)?;
        self.ensure_project_writable()?;
        if !abs_source.is_file() {
            bail!("Source note is missing or not a regular file: {clean_source_path}");
        }
        let source_raw = fs::read_to_string(&abs_source)
            .with_context(|| format!("Could not read source note {clean_source_path}"))?;
        let (excerpt_text, anchor) = super::source_passage::resolve(
            &source_raw,
            raw_excerpt.as_deref(),
            line_range.as_deref(),
        )?;
        let source_title =
            extract_title_from_md(&source_raw).unwrap_or_else(|| clean_source_path.clone());

        let inferred_case_from_source = source_raw.lines().find_map(|line| {
            let pos = line.find("cases/")?;
            let after = &line[pos + 6..];
            let end = after.find(".md")?;
            let cid = after[..end].trim();
            if cid.is_empty() {
                None
            } else {
                Some(cid.to_string())
            }
        });

        let target_case = case_id
            .filter(|s| !s.trim().is_empty())
            .or(inferred_case_from_source)
            .unwrap_or_else(|| self.implicit_target_case());

        let citation = format!("{clean_source_path}#{anchor} \"{source_title}\"");
        self.append_capture(
            target_case,
            "从来源手稿提炼 (Distilled from Sources)",
            &excerpt_text,
            Some((&citation, &clean_source_path, &source_raw)),
            "source-distiller",
        )?;
        self.snapshot_state()
    }

    /// Brings edits made outside Keystave (another editor, `git pull`, a file manager) into the
    /// workbench. `paths` come from `keystave_core::VaultWatcher`; when one is an indexed case or
    /// principles or branch document, syncs the index and refreshes a lagging
    /// scene, and moves off an open document that was deleted. External changes to source notes or
    /// source subdirectories bump `revisions.files` so the HUD refreshes the nested file tree.
    pub fn sync_external_changes(&mut self, paths: &[PathBuf]) -> Result<bool> {
        if self.project_config_unreadable {
            return Ok(false);
        }
        let Some(ref mut vault) = self.vault else {
            return Ok(false);
        };
        let root = vault.root().to_path_buf();
        let canon_root = fs::canonicalize(&root).unwrap_or_else(|_| root.clone());
        let mut touches_active_sources = false;
        let mut notes = Vec::new();
        let mut directory_changed = false;
        let mut touches_active_index = false;

        for path in paths {
            let resolved = path
                .parent()
                .and_then(|dir| fs::canonicalize(dir).ok())
                .zip(path.file_name())
                .map(|(dir, name)| dir.join(name))
                .unwrap_or_else(|| path.clone());
            let rel = resolved
                .strip_prefix(&canon_root)
                .or_else(|_| resolved.strip_prefix(&root))
                .ok();
            let Some(rel) = rel else {
                continue;
            };
            let comps: Vec<String> = rel
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect();
            if comps.is_empty() {
                continue;
            }
            if comps[0] == ".keystave" {
                if comps.len() == 3
                    && matches!(comps[1].as_str(), "cases" | "principles" | "what-if")
                    && comps[2].ends_with(".md")
                    && !comps[2].starts_with('.')
                {
                    touches_active_index = true;
                }
                continue;
            }
            if comps.iter().any(|c| c.starts_with('.')) {
                continue;
            }
            touches_active_sources = true;
            if Vault::is_supported_source_extension(&resolved) {
                notes.push(format!("sources/{}", comps.join("/")));
            } else {
                directory_changed = true;
            }
        }

        if !touches_active_sources && !touches_active_index {
            return Ok(false);
        }
        if touches_active_index || directory_changed {
            vault.sync_all()?;
        } else if !notes.is_empty() {
            vault.sync_causal_sources(&notes)?;
        }
        let before = self.revisions.files;
        let refreshed = self.refresh_project_projection()?;
        if touches_active_sources && self.revisions.files == before {
            let vault = self.require_vault()?;
            let open_gone = Vault::resolve_rel_path_in_root(vault.root(), &self.active_file_path)
                .map(|p| !p.exists())
                .unwrap_or(true);
            if open_gone && self.active_file_path.starts_with("sources/") {
                self.active_file_path = default_active_file(vault);
            }
            self.revisions.files += 1;
        }
        Ok(refreshed)
    }

    /// Dual-End Live Growth Linkage (`<100ms`):
    /// When an external MCP process (`cc` / Cursor) modifies a `.md` file on disk,
    /// incrementally syncs the file into SQLite, recomputes the 3D layout, flies the camera
    /// to the newly grown node, and renders the updated 3D scene.
    pub fn sync_external_file_and_grow(&mut self, rel_path: &Path) -> Result<LiveGrowthTelemetry> {
        let start = Instant::now();
        let before_ids: HashSet<String> = self
            .current_scene
            .nodes
            .iter()
            .map(|n| n.node_id.clone())
            .collect();
        let show_overlay = self.show_what_if_overlay;

        let vault = self.require_vault_mut()?;
        vault.sync_file(rel_path)?;
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;

        let mut newly_grown_node_ids = Vec::new();
        for node in &self.current_scene.nodes {
            if !before_ids.contains(&node.node_id) {
                newly_grown_node_ids.push(node.node_id.clone());
                let pos = self.view.camera.interpolate_node(node);
                self.view.camera.fly_to_position(pos);
            }
        }

        let frame = self.view.step(&self.current_scene, 1.0 / 120.0);
        Ok(LiveGrowthTelemetry {
            synced_file: rel_path.to_string_lossy().to_string(),
            newly_grown_node_ids,
            total_elapsed_micros: start.elapsed().as_micros(),
            frame,
        })
    }

    /// IPC 19F: Rebuilds the active project's SQLite index from `.md` files (`ks rebuild` equivalent) from the System Tray.
    pub fn rebuild_active_vault_index(&mut self) -> Result<WorkbenchHudSnapshot> {
        let show_overlay = self.show_what_if_overlay;
        let vault = self.require_vault_mut()?;
        vault.rebuild()?;
        self.current_scene = vault.compute_layout(show_overlay, true)?;
        self.revisions.scene += 1;
        self.revisions.files += 1;
        self.revisions.mutations += 1;
        self.snapshot_state()
    }
}
