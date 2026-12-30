use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use uuid::Uuid;

use crate::ast::{
    is_valid_node_id, normalize_node_id, render_what_if_markdown, AstNode, EdgeRelation,
    InlineEdgeGroup, NodeEdit, NodeStatus, UpsertNodeInput, WhatIfFrontmatter,
};
use crate::clock::{local_today, resolve_recorded_at};
use crate::error::{KeystaveError, Result};
use crate::graph::{BranchWhatIfRequest, BranchWhatIfResponse, MutationFileSnapshot, MAIN_BRANCH};
use crate::mode::NodeClass;

use super::batch::read_optional;
use super::sync::parse_branch;
use super::{UpsertCaseRequest, UpsertCaseResponse, Vault};

/// A deferred action names both the branch and the specific file it targeted.
/// Synchronous callers that want the current branch can still pass a plain id.
#[derive(Clone, Copy)]
pub struct WhatIfTarget<'a> {
    pub branch_id: &'a str,
    pub generation_id: Option<&'a str>,
}

impl<'a, S: AsRef<str> + ?Sized> From<&'a S> for WhatIfTarget<'a> {
    fn from(id: &'a S) -> Self {
        Self {
            branch_id: id.as_ref(),
            generation_id: None,
        }
    }
}

pub(super) struct StatusTarget {
    rel_path: String,
    raw: String,
    parsed: crate::ast::ParsedWhatIfDoc,
}

pub(super) enum StepWrite<'a> {
    // Generic MCP upsert may initialize a new sandbox from a case.
    Upsert,
    Append(Option<&'a str>),
    Edit(&'a NodeEdit),
    Assistant(&'a str),
}

// A step is local to the branch. A duplicate or a step shadowing the pivot
// would make the destination of incoming edges ambiguous.
fn step_ids(nodes: &[AstNode], pivot: &str) -> Result<BTreeSet<String>> {
    let mut ids = BTreeSet::new();
    for node in nodes {
        let id = normalize_node_id(&node.id);
        if !is_valid_node_id(&id) || id == pivot || !ids.insert(id.clone()) {
            return Err(KeystaveError::InvalidInput(format!(
                "Invalid or ambiguous what-if step #{id}. Choose a unique ID distinct from the pivot."
            )));
        }
    }
    Ok(ids)
}

fn attach_falsifies_edge(node: &mut AstNode, target_clean: &str) {
    if let Some(group) = node
        .edge_groups
        .iter_mut()
        .find(|eg| eg.relation == EdgeRelation::Falsifies)
    {
        if !group
            .target_ids
            .iter()
            .any(|tid| normalize_node_id(tid) == target_clean)
        {
            group.target_ids.push(target_clean.to_string());
        }
    } else {
        node.edge_groups.push(InlineEdgeGroup {
            relation: EdgeRelation::Falsifies,
            target_ids: vec![target_clean.to_string()],
        });
    }
}

impl Vault {
    pub(super) fn what_if_slug(raw_branch: &str) -> Result<&str> {
        let trimmed = raw_branch.trim().trim_end_matches(".md");
        let slug = trimmed
            .strip_prefix("what-if/")
            .unwrap_or(trimmed)
            .trim_matches('/');
        if slug.is_empty()
            || slug == MAIN_BRANCH
            || slug.contains('/')
            || slug.starts_with('.')
            || !is_valid_node_id(slug)
        {
            return Err(KeystaveError::InvalidInput(format!(
                "invalid what-if branch id '{raw_branch}'"
            )));
        }
        Ok(slug)
    }

    pub(super) fn normalize_what_if_branch_and_path(
        &self,
        raw_branch: &str,
    ) -> Result<(String, String, PathBuf)> {
        let slug = Self::what_if_slug(raw_branch)?;
        let branch_id = format!("what-if/{slug}");
        let rel_path = format!("what-if/{slug}.md");
        let abs_path = self.mutation_path(&rel_path)?;
        Ok((branch_id, rel_path, abs_path))
    }

    fn write_what_if_doc(
        &mut self,
        rel_path: &str,
        previous: Option<&str>,
        frontmatter: &WhatIfFrontmatter,
        nodes: &[AstNode],
    ) -> Result<()> {
        step_ids(nodes, &frontmatter.pivot)?;
        self.what_if_documents()?;
        let mut created;
        let (rendered, frontmatter) = if let Some(raw) = previous {
            (
                crate::ast::weave_what_if_steps(raw, frontmatter, nodes)?,
                frontmatter,
            )
        } else {
            created = frontmatter.clone();
            created.extra.insert(
                "generation_id".into(),
                serde_yaml::Value::String(Uuid::new_v4().simple().to_string()),
            );
            (render_what_if_markdown(&created, nodes), &created)
        };
        let parsed = parse_branch(Path::new(rel_path), &rendered)?;
        if parsed.frontmatter != *frontmatter || parsed.nodes.len() != nodes.len() {
            return Err(KeystaveError::InvalidInput(
                "Could not preserve the expected what-if steps and metadata in Markdown".into(),
            ));
        }
        for (expected, written) in nodes.iter().zip(&parsed.nodes) {
            expected.check_written_node(written)?;
        }
        let mode_schema = self.active_mode_schema()?;
        self.replace_file(rel_path, previous, Some(&rendered))?;
        let content_hash = blake3::hash(rendered.as_bytes());
        self.db
            .sync_what_if_projections([(parsed, content_hash)], &mode_schema)?;
        Ok(())
    }

    pub fn branch_what_if(&mut self, req: &BranchWhatIfRequest) -> Result<BranchWhatIfResponse> {
        self.with_write_batch(|vault| vault.branch_what_if_inner(req))
    }

    pub(crate) fn branch_what_if_from_tool(
        &mut self,
        req: &BranchWhatIfRequest,
        channel: &str,
    ) -> Result<BranchWhatIfResponse> {
        if !crate::graph::is_external_mcp(channel) {
            return self.branch_what_if(req);
        }
        self.with_write_batch(|vault| {
            let result = vault.branch_what_if_inner(req)?;
            let mutation_id = vault.record_step_mutation(
                &format!("{}.md", result.branch_id),
                None,
                req.case_id.trim(),
                channel,
                &format!("Created {}", result.branch_id),
            )?;
            vault.db.record_mcp_target(
                &mutation_id,
                channel,
                &result.branch_id,
                &result.inserted_node_ids,
                None,
            )?;
            Ok(result)
        })
    }

    fn branch_what_if_inner(&mut self, req: &BranchWhatIfRequest) -> Result<BranchWhatIfResponse> {
        let parent_branch = if req.parent_branch_id.trim().is_empty() {
            MAIN_BRANCH
        } else {
            req.parent_branch_id.trim()
        };
        if parent_branch != MAIN_BRANCH {
            return Err(KeystaveError::InvalidInput(format!(
                "nested what-if branches are not supported (parent must be 'main', got '{parent_branch}')"
            )));
        }
        let (branch_id, rel_path, _) = self.normalize_what_if_branch_and_path(&req.branch_id)?;
        let pivot_id = normalize_node_id(&req.pivot_node_id);
        let case_id = req.case_id.trim();
        if !req.pivot_node_id.trim().is_empty() {
            // The caller may have selected a pivot before the case changed.
            // Check the current mainline owner under the branch writer lock.
            self.sync_all()?;
            let belongs_to_case: bool = self.db.connection().query_row(
                "SELECT EXISTS(SELECT 1 FROM nodes
                 WHERE branch_id = ?1 AND id = ?2 AND tier = 'case' AND case_id = ?3)",
                [MAIN_BRANCH, &pivot_id, case_id],
                |row| row.get(0),
            )?;
            if !belongs_to_case {
                return Err(KeystaveError::InvalidInput(format!(
                    "Cannot create {branch_id}: pivot #{pivot_id} is not in mainline case '{case_id}'"
                )));
            }
        }
        let mode_schema = self.active_mode_schema()?;

        let mut inserted_ids = Vec::with_capacity(req.nodes.len());
        let mut ast_nodes = Vec::with_capacity(req.nodes.len());
        for mut input in req.nodes.iter().cloned() {
            input.recorded_at = resolve_recorded_at(input.recorded_at.take(), None);
            let resolved = mode_schema.resolve_kind(&input.kind);
            let ast_node = input.into_ast_node(resolved.maturity_default, None);
            inserted_ids.push(ast_node.id.clone());
            ast_nodes.push(ast_node);
        }

        let frontmatter = WhatIfFrontmatter {
            branch: branch_id.clone(),
            parent: MAIN_BRANCH.to_string(),
            case_id: case_id.to_string(),
            pivot: pivot_id.clone(),
            title: if req.title.trim().is_empty() {
                branch_id.trim_start_matches("what-if/").to_string()
            } else {
                req.title.trim().to_string()
            },
            hypothesis: req.hypothesis.trim().to_string(),
            created_at: local_today(),
            extra: std::collections::BTreeMap::new(),
        };
        self.write_what_if_doc(&rel_path, None, &frontmatter, &ast_nodes)?;

        Ok(BranchWhatIfResponse {
            branch_id,
            parent_branch_id: MAIN_BRANCH.to_string(),
            pivot_node_id: pivot_id,
            inserted_node_ids: inserted_ids,
        })
    }

    pub fn upsert_what_if_node(
        &mut self,
        branch_id: &str,
        case_id_filter: Option<&str>,
        input: UpsertNodeInput,
    ) -> Result<String> {
        let (branch_id, _, _) = self.normalize_what_if_branch_and_path(branch_id)?;
        let result = self.edit_node(
            &UpsertCaseRequest {
                branch_id,
                case_id: case_id_filter.unwrap_or_default().to_string(),
                nodes: vec![input],
                ..Default::default()
            },
            "what-if:step",
            NodeEdit::default(),
        )?;
        Ok(result.upserted_node_ids[0].clone())
    }

    pub(super) fn check_branch_generation(
        doc: &crate::ast::ParsedWhatIfDoc,
        raw: &str,
        expected: Option<&str>,
    ) -> Result<()> {
        if expected
            .is_some_and(|id| id != doc.frontmatter.generation_id(blake3::hash(raw.as_bytes())))
        {
            return Err(KeystaveError::InvalidInput(format!(
                "What-if branch {} changed since the operation started",
                doc.frontmatter.branch
            )));
        }
        Ok(())
    }

    /// The inspector creates a node without granting permission to create a branch.
    pub fn append_branch_nodes(
        &mut self,
        req: &UpsertCaseRequest,
        source_channel: &str,
        generation_id: &str,
    ) -> Result<UpsertCaseResponse> {
        self.with_write_batch(|vault| {
            vault.check_writable()?;
            vault.upsert_into_what_if(
                req,
                &req.branch_id,
                Instant::now(),
                source_channel,
                StepWrite::Append(Some(generation_id)),
            )
        })
    }

    /// An assistant turn can edit only the exact branch it started on.
    /// Validate that file inside the transaction that allocates and writes all steps.
    pub fn upsert_what_if_steps(
        &mut self,
        req: &UpsertCaseRequest,
        generation_id: &str,
    ) -> Result<UpsertCaseResponse> {
        self.with_write_batch(|vault| {
            vault.check_writable()?;
            vault.validate_tool_sources(req)?;
            vault.upsert_into_what_if(
                req,
                &req.branch_id,
                Instant::now(),
                "agent",
                StepWrite::Assistant(generation_id),
            )
        })
    }

    pub(super) fn upsert_into_what_if(
        &mut self,
        req: &UpsertCaseRequest,
        branch_id: &str,
        start: Instant,
        source_channel: &str,
        mode: StepWrite<'_>,
    ) -> Result<UpsertCaseResponse> {
        if !req.principles.is_empty() || !req.promote_node_ids.is_empty() {
            return Err(KeystaveError::InvalidInput(
                "Writing or promoting principles requires the main branch".into(),
            ));
        }
        if req.nodes.is_empty() {
            return Err(KeystaveError::InvalidInput(
                "A what-if upsert requires steps".into(),
            ));
        }
        let (normalized_branch, rel_path, abs_path) =
            self.normalize_what_if_branch_and_path(branch_id)?;
        let previous = read_optional(&abs_path)?;
        let existing_doc = previous
            .as_deref()
            .map(|raw| parse_branch(&abs_path, raw))
            .transpose()?;

        let assistant_edit = NodeEdit::default();
        let (append_only, edit, expected) = match mode {
            StepWrite::Upsert => (false, None, None),
            StepWrite::Append(generation) => (true, None, generation),
            StepWrite::Edit(edit) => (
                false,
                Some(edit),
                edit.expected_branch_generation.as_deref(),
            ),
            StepWrite::Assistant(id) => (false, Some(&assistant_edit), Some(id)),
        };
        if let (Some(doc), Some(raw)) = (&existing_doc, &previous) {
            Self::check_branch_generation(doc, raw, expected)?;
            let declared = doc.frontmatter.case_id.trim();
            if !declared.is_empty()
                && !req.case_id.trim().is_empty()
                && declared != req.case_id.trim()
            {
                return Err(KeystaveError::InvalidInput(format!(
                    "{normalized_branch} belongs to case {declared}, not {}",
                    req.case_id
                )));
            }
        } else if !matches!(mode, StepWrite::Upsert) {
            return Err(KeystaveError::InvalidInput(format!(
                "What-if branch {normalized_branch} no longer exists"
            )));
        }

        let resolved_case_id = existing_doc
            .as_ref()
            .map(|d| d.frontmatter.case_id.clone())
            .filter(|s| !s.trim().is_empty())
            .or_else(|| (!req.case_id.trim().is_empty()).then(|| req.case_id.trim().to_string()))
            .or_else(|| {
                self.db
                    .connection()
                    .query_row(
                        "SELECT COALESCE(case_id, '') FROM branches WHERE branch_id = ?1",
                        rusqlite::params![&normalized_branch],
                        |r| r.get::<_, String>(0),
                    )
                    .ok()
                    .filter(|s| !s.trim().is_empty())
            })
            .unwrap_or_default();
        if resolved_case_id.is_empty() {
            return Err(KeystaveError::InvalidInput(format!(
                "{normalized_branch} has no case to attach the step to; name a case_id"
            )));
        }

        let (mut doc, mut nodes) = if let Some(parsed) = existing_doc {
            (parsed.frontmatter, parsed.nodes)
        } else {
            (
                WhatIfFrontmatter {
                    branch: normalized_branch.clone(),
                    parent: MAIN_BRANCH.to_string(),
                    case_id: resolved_case_id.clone(),
                    pivot: String::new(),
                    title: normalized_branch.trim_start_matches("what-if/").to_string(),
                    hypothesis: String::new(),
                    created_at: local_today(),
                    extra: std::collections::BTreeMap::new(),
                },
                Vec::new(),
            )
        };
        if doc.case_id.trim().is_empty() {
            doc.case_id = resolved_case_id;
        }

        // Resolve all IDs and edits against one checked before-image. A multi-step
        // write commits once and undo restores the complete branch in one operation.
        let mode_schema = self.active_mode_schema()?;
        let existing_ids = step_ids(&nodes, &doc.pivot)?;
        let mut reserved = existing_ids.clone();
        let mut explicit_ids = BTreeSet::new();
        for input in &req.nodes {
            let requested = normalize_node_id(&input.id);
            if !requested.is_empty() && !explicit_ids.insert(requested.clone()) {
                return Err(KeystaveError::InvalidInput(format!(
                    "Duplicate what-if step #{requested} in upsert"
                )));
            }
        }
        let mut remapped_node_ids = BTreeMap::new();
        let mut upserted_node_ids = Vec::with_capacity(req.nodes.len());
        for input in &req.nodes {
            let requested = normalize_node_id(&input.id);
            let existing = existing_ids.contains(&requested);
            if existing && append_only {
                return Err(KeystaveError::InvalidInput(format!(
                    "Node #{requested} already exists in {rel_path}. Choose a different id."
                )));
            }
            let clean_id = if existing {
                requested.clone()
            } else {
                self.db.available_step_id(&normalized_branch, input, |id| {
                    id == doc.pivot
                        || reserved.contains(id)
                        || (id != requested && explicit_ids.contains(id))
                })?
            };
            if !requested.is_empty() && requested != clean_id {
                remapped_node_ids.insert(requested, clean_id.clone());
            }
            reserved.insert(clean_id.clone());
            upserted_node_ids.push(clean_id);
        }

        // Resolve all six relations after allocating the whole batch. Only
        // remap new edges. References inherited from the file keep their meaning.
        let mut unclassified_set = BTreeSet::new();
        for (mut input, clean_id) in req.nodes.iter().cloned().zip(&upserted_node_ids) {
            let requested = normalize_node_id(&input.id);
            for target in [
                &mut input.causes,
                &mut input.supports,
                &mut input.depends_on,
                &mut input.links,
                &mut input.falsifies,
                &mut input.supersedes,
            ]
            .into_iter()
            .flatten()
            {
                let id = normalize_node_id(target);
                // A reference to the baseline node this step shadows is not a self-loop.
                if id != requested {
                    if let Some(mapped) = remapped_node_ids.get(&id) {
                        target.clone_from(mapped);
                    }
                }
            }
            let position = nodes.iter().position(|n| &n.id == clean_id);
            input.id.clone_from(clean_id);
            let existing = position.map(|pos| &nodes[pos]);
            if existing.is_none() && edit.is_some() {
                input.event_time.get_or_insert_with(local_today);
            }
            if input.kind.trim().is_empty() {
                input.kind = existing.map_or("note", |node| &node.kind).to_string();
            }
            let resolved = mode_schema.resolve_kind(&input.kind);
            if resolved.class == NodeClass::Unclassified {
                unclassified_set.insert(resolved.kind);
            }
            let node = input.into_merged_ast_node(
                resolved.maturity_default,
                None,
                existing,
                edit,
                req.allow_replace_edges,
                None,
            )?;
            if let Some(pos) = position {
                nodes[pos] = node;
            } else {
                nodes.push(node);
            }
        }
        self.write_what_if_doc(&rel_path, previous.as_deref(), &doc, &nodes)?;
        let mutation_id = self.record_step_mutation(
            &rel_path,
            previous,
            &doc.case_id,
            source_channel,
            &format!(
                "Upserted {} step(s) into {normalized_branch}",
                upserted_node_ids.len()
            ),
        )?;
        self.db.record_mcp_target(
            &mutation_id,
            source_channel,
            &normalized_branch,
            &upserted_node_ids,
            None,
        )?;
        Ok(UpsertCaseResponse {
            case_id: doc.case_id,
            file_path: if matches!(mode, StepWrite::Assistant(_)) {
                rel_path
            } else {
                branch_id.to_string()
            },
            upserted_node_ids,
            remapped_node_ids,
            upserted_principle_ids: Vec::new(),
            unclassified_kinds: unclassified_set.into_iter().collect(),
            mutation_id,
            sync_elapsed_micros: start.elapsed().as_micros(),
        })
    }

    fn record_step_mutation(
        &self,
        rel_path: &str,
        previous_markdown: Option<String>,
        case_id: &str,
        source_channel: &str,
        summary: &str,
    ) -> Result<String> {
        let snapshots = [MutationFileSnapshot {
            rel_path: rel_path.to_string(),
            previous_markdown,
        }];
        let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
        self.db.record_mutation_with_snapshots(
            &mutation_id,
            case_id,
            rel_path,
            source_channel,
            summary,
            snapshots[0]
                .previous_markdown
                .as_deref()
                .unwrap_or_default(),
            &snapshots,
            &self.snapshot_hash_after(&snapshots)?,
            "",
        )?;
        Ok(mutation_id)
    }

    pub fn delete_what_if_node<'a>(
        &mut self,
        target: impl Into<WhatIfTarget<'a>>,
        node_id: &str,
    ) -> Result<bool> {
        self.with_write_batch(|vault| vault.delete_what_if_node_inner(target.into(), node_id))
    }

    fn delete_what_if_node_inner(
        &mut self,
        target: WhatIfTarget<'_>,
        node_id: &str,
    ) -> Result<bool> {
        let (normalized_branch, rel_path, abs_path) =
            self.normalize_what_if_branch_and_path(target.branch_id)?;
        let clean_id = normalize_node_id(node_id);
        if clean_id.is_empty() {
            return Ok(false);
        }
        let exists_on_main: bool = self.db.connection().query_row(
            "SELECT EXISTS(SELECT 1 FROM nodes WHERE branch_id = 'main' AND id = ?1)",
            rusqlite::params![clean_id],
            |r| r.get(0),
        )?;

        if let Some(raw) = read_optional(&abs_path)? {
            let mut parsed = parse_branch(&abs_path, &raw)?;
            Self::check_branch_generation(&parsed, &raw, target.generation_id)?;
            let before_len = parsed.nodes.len();
            parsed
                .nodes
                .retain(|n| normalize_node_id(&n.id) != clean_id);
            if parsed.nodes.len() == before_len {
                if exists_on_main {
                    return Err(KeystaveError::InvalidInput(format!(
                        "Cannot delete baseline mainline node #{clean_id} from sandbox branch"
                    )));
                }
                return Ok(false);
            }
            for peer in &mut parsed.nodes {
                for eg in &mut peer.edge_groups {
                    eg.target_ids
                        .retain(|tid| normalize_node_id(tid) != clean_id);
                }
                peer.edge_groups.retain(|eg| !eg.target_ids.is_empty());
            }
            self.write_what_if_doc(&rel_path, Some(&raw), &parsed.frontmatter, &parsed.nodes)?;
            self.record_step_mutation(
                &rel_path,
                Some(raw),
                &parsed.frontmatter.case_id,
                "what-if:delete",
                &format!("Deleted #{clean_id} from {normalized_branch}"),
            )?;
            return Ok(true);
        }

        if target.generation_id.is_some() {
            return Err(KeystaveError::InvalidInput(format!(
                "What-if branch {normalized_branch} no longer exists"
            )));
        }
        self.db.delete_what_if_node(&normalized_branch, &clean_id)
    }

    pub fn promote_what_if_branch<'a>(
        &mut self,
        target: impl Into<WhatIfTarget<'a>>,
        case_id: &str,
        source_channel: &str,
    ) -> Result<UpsertCaseResponse> {
        self.with_write_batch(|vault| {
            vault.promote_what_if_branch_inner(target.into(), case_id, source_channel, false)
        })
    }

    pub fn promote_what_if_from_tool(
        &mut self,
        target: WhatIfTarget<'_>,
        case_id: &str,
    ) -> Result<UpsertCaseResponse> {
        self.with_write_batch(|vault| {
            vault.promote_what_if_branch_inner(target, case_id, "what-if:promote", true)
        })
    }

    fn promotion_nodes(&self, mut nodes: Vec<AstNode>, pivot: &str) -> Result<Vec<AstNode>> {
        step_ids(&nodes, pivot)?;
        let remapped = self.db.promotion_id_map(
            nodes.iter().map(|n| n.id.as_str()),
            nodes
                .iter()
                .flat_map(|n| &n.edge_groups)
                .flat_map(|g| &g.target_ids)
                .map(String::as_str),
        )?;
        for node in &mut nodes {
            // Promotion puts the steps under a new heading. Carry any date
            // inherited from an authored section on the node itself.
            node.event_time = node.effective_event_time();
            if let Some(fresh) = remapped.get(&node.id) {
                node.id.clone_from(fresh);
            }
        }
        // Resolve all six relations only once the map includes forward references.
        for group in nodes.iter_mut().flat_map(|node| &mut node.edge_groups) {
            for target in &mut group.target_ids {
                if let Some(fresh) = remapped.get(&normalize_node_id(target)) {
                    target.clone_from(fresh);
                }
            }
        }
        Ok(nodes)
    }

    fn promote_what_if_branch_inner(
        &mut self,
        target: WhatIfTarget<'_>,
        case_id: &str,
        source_channel: &str,
        via_agent: bool,
    ) -> Result<UpsertCaseResponse> {
        let (normalized_branch, wi_rel_path, wi_abs_path) =
            self.normalize_what_if_branch_and_path(target.branch_id)?;
        let prev_wi_markdown = fs::read_to_string(&wi_abs_path)?;
        let parsed_wi = parse_branch(&wi_abs_path, &prev_wi_markdown)?;
        Self::check_branch_generation(&parsed_wi, &prev_wi_markdown, target.generation_id)?;
        parsed_wi.check_promotion_body(&prev_wi_markdown)?;
        // Reconcile external edits in the same writer transaction as allocation
        // and promotion, including changes to other cases and principles.
        self.sync_all()?;
        let piv = normalize_node_id(&parsed_wi.frontmatter.pivot);
        if !piv.is_empty() && !self.main_id_exists(&piv)? {
            return Err(KeystaveError::InvalidInput(format!(
                "Cannot promote {normalized_branch}: pivot node #{piv} no longer exists on main (baseline_changed)"
            )));
        }

        let target_case_id = if case_id.trim().is_empty() {
            parsed_wi.frontmatter.case_id
        } else {
            case_id.trim().to_string()
        };
        let branch_title = parsed_wi.frontmatter.title;
        if parsed_wi.nodes.is_empty() {
            return Err(KeystaveError::InvalidInput(format!(
                "{normalized_branch} has no steps to promote"
            )));
        }
        let nodes_to_promote = self.promotion_nodes(parsed_wi.nodes, &piv)?;

        // Remove this branch from replay while updating main. Both changes share
        // the same file journal and SQLite transaction, including the undo entry.
        self.replace_file(&wi_rel_path, Some(&prev_wi_markdown), None)?;
        self.db.forget_what_if_branch(&normalized_branch)?;
        let upsert_res = self.upsert_checked(
            &UpsertCaseRequest {
                case_id: target_case_id.clone(),
                case_meta: None,
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some(format!("Promoted from {normalized_branch}")),
                nodes: nodes_to_promote
                    .iter()
                    .map(AstNode::to_upsert_node_input)
                    .collect(),
                principles_file: None,
                principles: Vec::new(),
                promote_node_ids: Vec::new(),
                allow_replace_edges: false,
            },
            source_channel,
            true,
            None,
            super::mutations::CaseWrite::Promotion(nodes_to_promote, via_agent),
        )?;

        // Use exactly the before-image that upsert checked and replaced.
        let mut snapshots = self
            .db
            .undoable_mutation(Some(&upsert_res.mutation_id))?
            .ok_or(KeystaveError::NothingToUndo)?
            .snapshots;
        snapshots.push(MutationFileSnapshot {
            rel_path: wi_rel_path,
            previous_markdown: Some(prev_wi_markdown),
        });
        let files_json = serde_json::to_string(&snapshots)?;
        let after_hash = self.snapshot_hash_after(&snapshots)?;
        let summary =
            format!("promote {normalized_branch} ({branch_title}) -> {target_case_id}.md");
        let changed = self.db.connection().execute(
            "UPDATE mutation_log SET files_snapshot_json = ?1, summary = ?2, after_hash = ?3 WHERE mutation_id = ?4",
            rusqlite::params![files_json, summary, after_hash, upsert_res.mutation_id],
        )?;
        if changed != 1 {
            return Err(KeystaveError::InvalidInput(
                "Missing promotion undo record".into(),
            ));
        }

        Ok(upsert_res)
    }

    pub fn discard_what_if_branch<'a>(
        &mut self,
        target: impl Into<WhatIfTarget<'a>>,
    ) -> Result<()> {
        self.with_write_batch(|vault| vault.discard_what_if_branch_inner(target.into()))
    }

    fn discard_what_if_branch_inner(&mut self, target: WhatIfTarget<'_>) -> Result<()> {
        if target.branch_id == MAIN_BRANCH || target.branch_id.trim().is_empty() {
            return Ok(());
        }
        self.what_if_documents()?;
        let (normalized_branch, wi_rel_path, wi_abs_path) =
            self.normalize_what_if_branch_and_path(target.branch_id)?;
        if let Some(wi_md) = read_optional(&wi_abs_path)? {
            let parsed = parse_branch(&wi_abs_path, &wi_md)?;
            Self::check_branch_generation(&parsed, &wi_md, target.generation_id)?;
            let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
            let summary = format!("discard {normalized_branch} ({})", parsed.frontmatter.title);
            self.replace_file(&wi_rel_path, Some(&wi_md), None)?;
            let snapshots = [MutationFileSnapshot {
                rel_path: wi_rel_path.clone(),
                previous_markdown: Some(wi_md.clone()),
            }];
            self.db.record_mutation_with_snapshots(
                &mutation_id,
                &parsed.frontmatter.case_id,
                &wi_rel_path,
                "what-if:discard",
                &summary,
                &wi_md,
                &snapshots,
                &self.snapshot_hash_after(&snapshots)?,
                "",
            )?;
        } else if target.generation_id.is_some() {
            return Err(KeystaveError::InvalidInput(format!(
                "What-if branch {normalized_branch} no longer exists"
            )));
        }
        self.db.forget_what_if_branch(&normalized_branch)?;
        Ok(())
    }

    // Even a UUID-backed branch may have changed on disk without a
    // watcher notification. Do not let a vanished step become a baseline
    // invalidation, especially if main has since acquired the same id.
    pub(super) fn prepare_status_target(
        &mut self,
        branch: &str,
        case: &str,
        target: &str,
        generation_id: Option<&str>,
    ) -> Result<Option<StatusTarget>> {
        if branch.trim().is_empty() || branch == MAIN_BRANCH {
            return Ok(None);
        }
        let id = normalize_node_id(target);
        let (_, rel_path, abs_path) = self.normalize_what_if_branch_and_path(branch)?;
        let raw = read_optional(&abs_path)?.ok_or_else(|| {
            KeystaveError::InvalidInput(format!("What-if branch {branch} no longer exists"))
        })?;
        let parsed = parse_branch(&abs_path, &raw)?;
        Self::check_branch_generation(&parsed, &raw, generation_id)?;
        let owner = |vault: &Self| {
            use rusqlite::OptionalExtension;
            let sql =
                "SELECT is_branch_step FROM nodes WHERE branch_id=?1 AND id=?2 AND case_id=?3";
            vault
                .db
                .connection()
                .query_row(sql, [branch, id.as_str(), case], |row| {
                    row.get::<_, bool>(0)
                })
                .optional()
        };
        let before = owner(self)?;
        self.sync_all()?;
        let current = owner(self)?;
        let authored = parsed.nodes.iter().any(|node| node.id == id);
        if current != Some(authored) || (before.is_some() && before != current) {
            return Err(KeystaveError::NodeNotFound(id));
        }
        Ok(Some(StatusTarget {
            rel_path,
            raw,
            parsed,
        }))
    }

    pub(super) fn persist_what_if_invalidation(
        &mut self,
        status_target: StatusTarget,
        target_node_id: &str,
        falsified_by_node_id: Option<&str>,
        invalidated_at: &str,
        source_channel: &str,
    ) -> Result<()> {
        let StatusTarget {
            rel_path,
            raw,
            mut parsed,
        } = status_target;
        let branch_id = &parsed.frontmatter.branch;
        let target_clean = normalize_node_id(target_node_id);
        if target_clean.is_empty() {
            return Ok(());
        }
        let falsifier_clean = falsified_by_node_id
            .map(normalize_node_id)
            .filter(|s| !s.is_empty());

        if let Some(target_idx) = parsed
            .nodes
            .iter()
            .position(|n| normalize_node_id(&n.id) == target_clean)
        {
            parsed.nodes[target_idx].status = NodeStatus::Falsified;
            parsed.nodes[target_idx].invalidated_at = Some(invalidated_at.to_string());
            parsed.nodes[target_idx].revalidated_at = None;
            if let Some(ref fid) = falsifier_clean {
                if let Some(f_idx) = parsed
                    .nodes
                    .iter()
                    .position(|n| normalize_node_id(&n.id) == *fid)
                {
                    attach_falsifies_edge(&mut parsed.nodes[f_idx], &target_clean);
                }
            }
        } else if let Some(f_idx) = falsifier_clean.as_ref().and_then(|fid| {
            parsed
                .nodes
                .iter()
                .position(|n| normalize_node_id(&n.id) == *fid)
        }) {
            attach_falsifies_edge(&mut parsed.nodes[f_idx], &target_clean);
        } else {
            let inv_id = format!("w-inv-{target_clean}");
            if let Some(inv_idx) = parsed
                .nodes
                .iter()
                .position(|n| normalize_node_id(&n.id) == inv_id)
            {
                attach_falsifies_edge(&mut parsed.nodes[inv_idx], &target_clean);
            } else {
                let mode_schema = self.active_mode_schema()?;
                let resolved = mode_schema.resolve_kind("note");
                let input = UpsertNodeInput {
                    id: inv_id,
                    kind: "note".to_string(),
                    maturity: None,
                    event_time: Some(invalidated_at.to_string()),
                    entities: Vec::new(),
                    is_folded: Some(false),
                    recorded_at: resolve_recorded_at(None, None),
                    invalidated_at: None,
                    content: format!("模拟失效：#{target_clean}"),
                    causes: Vec::new(),
                    supports: Vec::new(),
                    depends_on: Vec::new(),
                    links: Vec::new(),
                    falsifies: vec![format!("#{target_clean}")],
                    supersedes: Vec::new(),
                    sources: Vec::new(),
                };
                parsed
                    .nodes
                    .push(input.into_ast_node(resolved.maturity_default, None));
            }
        }

        self.write_what_if_doc(&rel_path, Some(&raw), &parsed.frontmatter, &parsed.nodes)?;
        let mutation_id = self.record_step_mutation(
            &rel_path,
            Some(raw),
            &parsed.frontmatter.case_id,
            source_channel,
            &format!("Invalidated #{target_clean} in {branch_id}"),
        )?;
        self.db.record_mcp_target(
            &mutation_id,
            source_channel,
            branch_id,
            &[target_clean],
            None,
        )?;
        Ok(())
    }

    pub(super) fn persist_what_if_revalidation(
        &mut self,
        response: &crate::RevalidateResponse,
        source_channel: &str,
        status_target: StatusTarget,
    ) -> Result<()> {
        let StatusTarget {
            rel_path,
            raw,
            mut parsed,
        } = status_target;
        // The delta file only owns steps. Never rewrite the inherited mainline.
        let Some(target) = parsed
            .nodes
            .iter_mut()
            .find(|n| n.id == response.target_node_id)
        else {
            return Ok(());
        };
        target.status = NodeStatus::Active;
        target.invalidated_at = None;
        target.revalidated_at = Some(response.revalidated_at.clone());
        for node in &mut parsed.nodes {
            if node.status == NodeStatus::Stale
                && response.cleared_downstream_nodes.contains(&node.id)
            {
                node.status = NodeStatus::Active;
            }
        }
        self.write_what_if_doc(&rel_path, Some(&raw), &parsed.frontmatter, &parsed.nodes)?;
        self.record_step_mutation(
            &rel_path,
            Some(raw),
            &parsed.frontmatter.case_id,
            source_channel,
            &format!(
                "Revalidated #{} in {}",
                response.target_node_id, response.branch_id
            ),
        )?;
        Ok(())
    }

    pub fn update_what_if_branch_meta<'a>(
        &mut self,
        target: impl Into<WhatIfTarget<'a>>,
        title: Option<&str>,
        hypothesis: Option<&str>,
    ) -> Result<()> {
        self.with_write_batch(|vault| {
            vault.update_what_if_branch_meta_inner(target.into(), title, hypothesis)
        })
    }

    fn update_what_if_branch_meta_inner(
        &mut self,
        target: WhatIfTarget<'_>,
        title: Option<&str>,
        hypothesis: Option<&str>,
    ) -> Result<()> {
        let (normalized_branch, rel_path, abs_path) =
            self.normalize_what_if_branch_and_path(target.branch_id)?;
        if !abs_path.is_file() {
            return Err(KeystaveError::InvalidInput(format!(
                "what-if branch '{normalized_branch}' does not exist"
            )));
        }
        let raw = fs::read_to_string(&abs_path)?;
        let mut parsed = parse_branch(&abs_path, &raw)?;
        Self::check_branch_generation(&parsed, &raw, target.generation_id)?;
        let title = title
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != parsed.frontmatter.title);
        let hypothesis = hypothesis
            .map(str::trim)
            .filter(|s| *s != parsed.frontmatter.hypothesis);
        if title.is_none() && hypothesis.is_none() {
            return Ok(());
        }
        if let Some(value) = title {
            parsed.frontmatter.title = value.to_owned();
        }
        if let Some(value) = hypothesis {
            parsed.frontmatter.hypothesis = value.to_owned();
        }
        self.write_what_if_doc(&rel_path, Some(&raw), &parsed.frontmatter, &parsed.nodes)?;
        self.record_step_mutation(
            &rel_path,
            Some(raw),
            &parsed.frontmatter.case_id,
            "what-if:metadata",
            &format!("Updated {normalized_branch} metadata"),
        )?;
        Ok(())
    }

    pub fn clone_what_if_branch<'a>(
        &mut self,
        target: impl Into<WhatIfTarget<'a>>,
        target_branch_id: &str,
        title: Option<&str>,
        hypothesis: Option<&str>,
    ) -> Result<BranchWhatIfResponse> {
        self.with_write_batch(|vault| {
            vault.clone_what_if_branch_inner(target.into(), target_branch_id, title, hypothesis)
        })
    }

    fn clone_what_if_branch_inner(
        &mut self,
        target: WhatIfTarget<'_>,
        target_branch_id: &str,
        title: Option<&str>,
        hypothesis: Option<&str>,
    ) -> Result<BranchWhatIfResponse> {
        let (src_branch, _src_rel, src_abs) =
            self.normalize_what_if_branch_and_path(target.branch_id)?;
        let (dst_branch, dst_rel, dst_abs) =
            self.normalize_what_if_branch_and_path(target_branch_id)?;
        if src_branch == dst_branch {
            return Err(KeystaveError::InvalidInput(format!(
                "cannot clone branch '{src_branch}' onto itself"
            )));
        }
        if !src_abs.is_file() {
            return Err(KeystaveError::InvalidInput(format!(
                "source what-if branch '{src_branch}' does not exist"
            )));
        }
        if dst_abs.exists() {
            return Err(KeystaveError::InvalidInput(format!(
                "target what-if branch '{dst_branch}' already exists"
            )));
        }
        let raw = fs::read_to_string(&src_abs)?;
        let parsed = parse_branch(&src_abs, &raw)?;
        Self::check_branch_generation(&parsed, &raw, target.generation_id)?;
        let default_title = if parsed.frontmatter.title.trim().is_empty() {
            dst_branch.trim_start_matches("what-if/").to_string()
        } else {
            format!("{} (Copy)", parsed.frontmatter.title.trim())
        };
        let resolved_title = title
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or(default_title);
        let resolved_hypothesis = hypothesis
            .map(|h| h.trim().to_string())
            .filter(|h| !h.is_empty())
            .unwrap_or_else(|| parsed.frontmatter.hypothesis.clone());

        let dst_frontmatter = WhatIfFrontmatter {
            branch: dst_branch.clone(),
            parent: MAIN_BRANCH.to_string(),
            case_id: parsed.frontmatter.case_id.clone(),
            pivot: parsed.frontmatter.pivot.clone(),
            title: resolved_title,
            hypothesis: resolved_hypothesis,
            created_at: local_today(),
            extra: parsed.frontmatter.extra.clone(),
        };
        let inserted_node_ids: Vec<String> = parsed.nodes.iter().map(|n| n.id.clone()).collect();
        self.write_what_if_doc(&dst_rel, None, &dst_frontmatter, &parsed.nodes)?;

        Ok(BranchWhatIfResponse {
            branch_id: dst_branch,
            parent_branch_id: MAIN_BRANCH.to_string(),
            pivot_node_id: normalize_node_id(&parsed.frontmatter.pivot),
            inserted_node_ids,
        })
    }
}
