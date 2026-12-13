use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;
use std::time::Instant;

use uuid::Uuid;

use crate::ast::{
    is_valid_node_id, normalize_node_id, parse_what_if_markdown, render_what_if_markdown, AstNode,
    EdgeRelation, InlineEdgeGroup, NodeStatus, UpsertNodeInput, WhatIfFrontmatter,
};
use crate::clock::{local_today, resolve_recorded_at};
use crate::error::{KeystaveError, Result};
use crate::graph::{BranchWhatIfRequest, BranchWhatIfResponse, MutationFileSnapshot, MAIN_BRANCH};
use crate::mode::NodeClass;

use super::paths::atomic_write_string;
use super::{UpsertCaseRequest, UpsertCaseResponse, Vault};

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
    pub(super) fn normalize_what_if_branch_and_path(
        &self,
        raw_branch: &str,
    ) -> Result<(String, String, PathBuf)> {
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
        let branch_id = format!("what-if/{slug}");
        let rel_path = format!("what-if/{slug}.md");
        let abs_path = Self::resolve_rel_path_in_root(&self.root, &rel_path)?;
        Ok((branch_id, rel_path, abs_path))
    }

    pub fn branch_what_if(&mut self, req: &BranchWhatIfRequest) -> Result<BranchWhatIfResponse> {
        self.check_writable()?;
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
        let (branch_id, _rel_path, abs_path) =
            self.normalize_what_if_branch_and_path(&req.branch_id)?;
        let pivot_id = normalize_node_id(&req.pivot_node_id);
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
            case_id: req.case_id.trim().to_string(),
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
        let rendered = render_what_if_markdown(&frontmatter, &ast_nodes);
        atomic_write_string(&abs_path, &rendered)?;
        let parsed = parse_what_if_markdown(&rendered)?;
        self.db.sync_what_if_doc(&parsed, &mode_schema)?;

        Ok(BranchWhatIfResponse {
            branch_id,
            parent_branch_id: MAIN_BRANCH.to_string(),
            pivot_node_id: pivot_id,
            inserted_node_ids: inserted_ids,
        })
    }

    pub(super) fn upsert_into_what_if(
        &mut self,
        req: &UpsertCaseRequest,
        branch: &str,
        start: Instant,
    ) -> Result<UpsertCaseResponse> {
        let mode_schema = self.active_mode_schema()?;
        let mut upserted_node_ids = Vec::with_capacity(req.nodes.len());
        let mut unclassified_set = BTreeSet::new();
        for node in &req.nodes {
            let res = mode_schema.resolve_kind(&node.kind);
            if res.class == NodeClass::Unclassified {
                unclassified_set.insert(res.kind);
            }
            upserted_node_ids.push(self.upsert_what_if_node(
                branch,
                Some(&req.case_id),
                node.clone(),
            )?);
        }
        Ok(UpsertCaseResponse {
            case_id: req.case_id.clone(),
            file_path: branch.to_string(),
            upserted_node_ids,
            upserted_principle_ids: Vec::new(),
            unclassified_kinds: unclassified_set.into_iter().collect(),
            mutation_id: String::new(),
            sync_elapsed_micros: start.elapsed().as_micros(),
        })
    }

    pub fn upsert_what_if_node(
        &mut self,
        branch_id: &str,
        case_id_filter: Option<&str>,
        mut input: UpsertNodeInput,
    ) -> Result<String> {
        self.check_writable()?;
        let (normalized_branch, _rel_path, abs_path) =
            self.normalize_what_if_branch_and_path(branch_id)?;
        let existing_doc = if abs_path.is_file() {
            parse_what_if_markdown(&fs::read_to_string(&abs_path)?).ok()
        } else {
            None
        };

        let resolved_case_id = existing_doc
            .as_ref()
            .map(|d| d.frontmatter.case_id.clone())
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                case_id_filter
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            })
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

        let mut clean_id = normalize_node_id(&input.id);
        if clean_id.is_empty() {
            let mut seq = nodes.len() + 1;
            loop {
                let candidate = format!("w-step-{seq:02}");
                if !nodes.iter().any(|n| normalize_node_id(&n.id) == candidate) {
                    clean_id = candidate;
                    break;
                }
                seq += 1;
            }
        }
        let already_in_branch_doc = nodes.iter().any(|n| normalize_node_id(&n.id) == clean_id);
        if !already_in_branch_doc {
            let collides_with_main: bool = self.db.connection().query_row(
                "SELECT EXISTS(SELECT 1 FROM nodes WHERE branch_id = 'main' AND id = ?1)",
                rusqlite::params![clean_id],
                |r| r.get(0),
            )?;
            if collides_with_main {
                clean_id = format!("w-{clean_id}");
            }
        }
        input.id = clean_id.clone();

        let prev_recorded = nodes
            .iter()
            .find(|n| normalize_node_id(&n.id) == clean_id)
            .map(|n| n.recorded_at.clone());
        input.recorded_at = resolve_recorded_at(input.recorded_at.take(), prev_recorded);

        let mode_schema = self.active_mode_schema()?;
        let resolved = mode_schema.resolve_kind(&input.kind);
        let ast_node = input.into_ast_node(resolved.maturity_default, None);

        if let Some(pos) = nodes
            .iter()
            .position(|n| normalize_node_id(&n.id) == clean_id)
        {
            nodes[pos] = ast_node;
        } else {
            nodes.push(ast_node);
        }

        let rendered = render_what_if_markdown(&doc, &nodes);
        atomic_write_string(&abs_path, &rendered)?;
        let parsed = parse_what_if_markdown(&rendered)?;
        self.db.sync_what_if_doc(&parsed, &mode_schema)?;
        Ok(clean_id)
    }

    pub fn delete_what_if_node(&mut self, branch_id: &str, node_id: &str) -> Result<bool> {
        self.check_writable()?;
        let (normalized_branch, _rel_path, abs_path) =
            self.normalize_what_if_branch_and_path(branch_id)?;
        let clean_id = normalize_node_id(node_id);
        if clean_id.is_empty() {
            return Ok(false);
        }
        let exists_on_main: bool = self.db.connection().query_row(
            "SELECT EXISTS(SELECT 1 FROM nodes WHERE branch_id = 'main' AND id = ?1)",
            rusqlite::params![clean_id],
            |r| r.get(0),
        )?;

        if abs_path.is_file() {
            let raw = fs::read_to_string(&abs_path)?;
            let mut parsed = parse_what_if_markdown(&raw)?;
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
            let rendered = render_what_if_markdown(&parsed.frontmatter, &parsed.nodes);
            atomic_write_string(&abs_path, &rendered)?;
            let reparsed = parse_what_if_markdown(&rendered)?;
            let mode_schema = self.active_mode_schema()?;
            self.db.sync_what_if_doc(&reparsed, &mode_schema)?;
            return Ok(true);
        }

        self.db.delete_what_if_node(&normalized_branch, &clean_id)
    }

    pub fn promote_what_if_branch(
        &mut self,
        branch_id: &str,
        case_id: &str,
        source_channel: &str,
    ) -> Result<UpsertCaseResponse> {
        self.check_writable()?;
        let (normalized_branch, wi_rel_path, wi_abs_path) =
            self.normalize_what_if_branch_and_path(branch_id)?;
        let prev_wi_markdown = wi_abs_path
            .is_file()
            .then(|| fs::read_to_string(&wi_abs_path))
            .transpose()?;
        let parsed_wi = prev_wi_markdown
            .as_deref()
            .and_then(|raw| parse_what_if_markdown(raw).ok());

        // Enforce `baseline_changed` guard: if the branch's pivot disappeared from `main`, refuse promote!
        let pivot_to_check = parsed_wi
            .as_ref()
            .map(|d| normalize_node_id(&d.frontmatter.pivot))
            .filter(|s| !s.is_empty())
            .or_else(|| {
                self.db
                    .connection()
                    .query_row(
                        "SELECT COALESCE(pivot_node_id, '') FROM branches WHERE branch_id = ?1",
                        rusqlite::params![&normalized_branch],
                        |r| r.get::<_, String>(0),
                    )
                    .ok()
                    .map(|s| normalize_node_id(&s))
                    .filter(|s| !s.is_empty())
            });
        if let Some(ref piv) = pivot_to_check {
            let pivot_on_main: bool = self.db.connection().query_row(
                "SELECT EXISTS(SELECT 1 FROM nodes WHERE branch_id = 'main' AND id = ?1)",
                rusqlite::params![piv],
                |r| r.get(0),
            )?;
            if !pivot_on_main {
                return Err(KeystaveError::InvalidInput(format!(
                    "Cannot promote {normalized_branch}: pivot node #{piv} no longer exists on main (baseline_changed)"
                )));
            }
        }

        let target_case_id = if !case_id.trim().is_empty() {
            case_id.trim().to_string()
        } else if let Some(ref p) = parsed_wi {
            p.frontmatter.case_id.clone()
        } else {
            let db_case_id: String = self
                .db
                .connection()
                .query_row(
                    "SELECT COALESCE(case_id, '') FROM branches WHERE branch_id = ?1",
                    rusqlite::params![&normalized_branch],
                    |r| r.get(0),
                )
                .unwrap_or_default();
            if db_case_id.trim().is_empty() {
                return Err(KeystaveError::InvalidInput(format!(
                    "{normalized_branch} has no case_id to promote into"
                )));
            }
            db_case_id
        };
        let branch_title = parsed_wi
            .as_ref()
            .map(|d| d.frontmatter.title.clone())
            .unwrap_or_else(|| normalized_branch.trim_start_matches("what-if/").to_string());

        let nodes_to_promote: Vec<UpsertNodeInput> = if let Some(ref p) = parsed_wi {
            p.nodes.iter().map(AstNode::to_upsert_node_input).collect()
        } else {
            Vec::new()
        };

        let case_rel_path = format!("cases/{target_case_id}.md");
        let case_abs_path = Self::resolve_rel_path_in_root(&self.root, &case_rel_path)?;
        let prev_case_markdown = case_abs_path
            .is_file()
            .then(|| fs::read_to_string(&case_abs_path))
            .transpose()?;

        let upsert_res = self.upsert(
            &UpsertCaseRequest {
                case_id: target_case_id.clone(),
                case_meta: None,
                branch_id: MAIN_BRANCH.to_string(),
                section_heading: Some(format!("Promoted from {normalized_branch}")),
                nodes: nodes_to_promote,
                principles_file: None,
                principles: Vec::new(),
                promote_node_ids: Vec::new(),
                allow_replace_edges: true,
            },
            source_channel,
        )?;

        if wi_abs_path.exists() {
            fs::remove_file(&wi_abs_path)?;
        }
        let _ = self.db.forget_what_if_branch(&normalized_branch)?;

        let mut combined_snapshots = vec![MutationFileSnapshot {
            rel_path: case_rel_path,
            previous_markdown: prev_case_markdown,
        }];
        if let Some(wi_md) = prev_wi_markdown {
            combined_snapshots.push(MutationFileSnapshot {
                rel_path: wi_rel_path,
                previous_markdown: Some(wi_md),
            });
        }
        let files_json = serde_json::to_string(&combined_snapshots)?;
        let summary =
            format!("promote {normalized_branch} ({branch_title}) -> {target_case_id}.md");
        let _ = self.db.connection().execute(
            "UPDATE mutation_log SET files_snapshot_json = ?1, summary = ?2 WHERE mutation_id = ?3",
            rusqlite::params![files_json, summary, upsert_res.mutation_id],
        );

        Ok(upsert_res)
    }

    pub fn discard_what_if_branch(&mut self, branch_id: &str) -> Result<()> {
        self.check_writable()?;
        if branch_id == MAIN_BRANCH || branch_id.trim().is_empty() {
            return Ok(());
        }
        let (normalized_branch, wi_rel_path, wi_abs_path) =
            self.normalize_what_if_branch_and_path(branch_id)?;
        let prev_wi_markdown = wi_abs_path
            .is_file()
            .then(|| fs::read_to_string(&wi_abs_path))
            .transpose()?;

        if let Some(wi_md) = prev_wi_markdown {
            let parsed = parse_what_if_markdown(&wi_md).ok();
            let case_id = parsed
                .as_ref()
                .map(|d| d.frontmatter.case_id.clone())
                .unwrap_or_else(|| "what-if".to_string());
            let title = parsed
                .as_ref()
                .map(|d| d.frontmatter.title.clone())
                .unwrap_or_else(|| normalized_branch.clone());
            let mutation_id = format!("mut-{}", &Uuid::new_v4().simple().to_string()[..12]);
            let summary = format!("discard {normalized_branch} ({title})");
            let after_hash = blake3::hash(normalized_branch.as_bytes())
                .to_hex()
                .to_string();
            let snapshots = vec![MutationFileSnapshot {
                rel_path: wi_rel_path.clone(),
                previous_markdown: Some(wi_md.clone()),
            }];
            self.db.record_mutation_with_snapshots(
                &mutation_id,
                &case_id,
                &wi_rel_path,
                "what-if:discard",
                &summary,
                &wi_md,
                &snapshots,
                &after_hash,
                "",
            )?;
        }

        if wi_abs_path.exists() {
            fs::remove_file(&wi_abs_path)?;
        }
        let _ = self.db.forget_what_if_branch(&normalized_branch)?;
        Ok(())
    }

    pub(super) fn persist_what_if_invalidation(
        &mut self,
        branch_id: &str,
        target_node_id: &str,
        falsified_by_node_id: Option<&str>,
        invalidated_at: &str,
    ) -> Result<()> {
        let (_normalized_branch, _rel_path, abs_path) =
            self.normalize_what_if_branch_and_path(branch_id)?;
        if !abs_path.is_file() {
            return Ok(());
        }
        let raw = fs::read_to_string(&abs_path)?;
        let mut parsed = parse_what_if_markdown(&raw)?;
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

        let rendered = render_what_if_markdown(&parsed.frontmatter, &parsed.nodes);
        atomic_write_string(&abs_path, &rendered)?;
        let reparsed = parse_what_if_markdown(&rendered)?;
        let mode_schema = self.active_mode_schema()?;
        self.db.sync_what_if_doc(&reparsed, &mode_schema)?;
        Ok(())
    }

    pub fn update_what_if_branch_meta(
        &mut self,
        branch_id: &str,
        title: Option<&str>,
        hypothesis: Option<&str>,
    ) -> Result<()> {
        self.check_writable()?;
        let (normalized_branch, _rel_path, abs_path) =
            self.normalize_what_if_branch_and_path(branch_id)?;
        if !abs_path.is_file() {
            return Err(KeystaveError::InvalidInput(format!(
                "what-if branch '{normalized_branch}' does not exist"
            )));
        }
        let raw = fs::read_to_string(&abs_path)?;
        let mut parsed = parse_what_if_markdown(&raw)?;
        if let Some(new_title) = title.map(str::trim).filter(|s| !s.is_empty()) {
            parsed.frontmatter.title = new_title.to_string();
        }
        if let Some(new_hyp) = hypothesis {
            parsed.frontmatter.hypothesis = new_hyp.trim().to_string();
        }
        let rendered = render_what_if_markdown(&parsed.frontmatter, &parsed.nodes);
        atomic_write_string(&abs_path, &rendered)?;
        let reparsed = parse_what_if_markdown(&rendered)?;
        let mode_schema = self.active_mode_schema()?;
        self.db.sync_what_if_doc(&reparsed, &mode_schema)?;
        Ok(())
    }

    pub fn clone_what_if_branch(
        &mut self,
        source_branch_id: &str,
        target_branch_id: &str,
        title: Option<&str>,
        hypothesis: Option<&str>,
    ) -> Result<BranchWhatIfResponse> {
        self.check_writable()?;
        let (src_branch, _src_rel, src_abs) =
            self.normalize_what_if_branch_and_path(source_branch_id)?;
        let (dst_branch, _dst_rel, dst_abs) =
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
        let parsed = parse_what_if_markdown(&raw)?;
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
        let rendered = render_what_if_markdown(&dst_frontmatter, &parsed.nodes);
        atomic_write_string(&dst_abs, &rendered)?;
        let reparsed = parse_what_if_markdown(&rendered)?;
        let mode_schema = self.active_mode_schema()?;
        self.db.sync_what_if_doc(&reparsed, &mode_schema)?;

        Ok(BranchWhatIfResponse {
            branch_id: dst_branch,
            parent_branch_id: MAIN_BRANCH.to_string(),
            pivot_node_id: normalize_node_id(&parsed.frontmatter.pivot),
            inserted_node_ids,
        })
    }
}
