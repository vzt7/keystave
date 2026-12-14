use std::collections::BTreeSet;
use std::fs;
use std::time::Instant;

use uuid::Uuid;

use crate::ast::{
    normalize_kind, normalize_node_id, parse_case_markdown, parse_principles_markdown,
    remove_or_redirect_node_in_case_markdown, weave_invalidation_into_case_markdown,
    weave_revalidation_into_case_markdown, weave_upsert_into_case_markdown,
    weave_upsert_into_principles_markdown, AstNode, PrincipleItem, UpsertNodeInput,
};
use crate::clock::resolve_recorded_at;
use crate::error::{KeystaveError, Result};
use crate::graph::{
    BranchWhatIfRequest, InvalidateRequest, InvalidateResponse, MutationFileSnapshot,
    RecallRequest, RecallResponse, RevalidateRequest, RevalidateResponse, MAIN_BRANCH,
};
use crate::mode::NodeClass;

use super::paths::atomic_write_string;
use super::{UndoResponse, UpsertCaseRequest, UpsertCaseResponse, Vault};

fn refuse_dropping_edges(existing_markdown: &str, nodes: &[UpsertNodeInput]) -> Result<()> {
    let Ok(doc) = parse_case_markdown(existing_markdown) else {
        return Ok(());
    };
    for node in nodes {
        let lists_edges = [
            &node.causes,
            &node.supports,
            &node.depends_on,
            &node.links,
            &node.falsifies,
            &node.supersedes,
        ]
        .iter()
        .any(|ids| !ids.is_empty());
        if lists_edges {
            continue;
        }
        let id = normalize_node_id(&node.id);
        let existing_edges: usize = doc
            .nodes
            .iter()
            .filter(|n| normalize_node_id(&n.id) == id)
            .flat_map(|n| n.edge_groups.iter())
            .map(|g| g.target_ids.len())
            .sum();
        if existing_edges > 0 {
            return Err(KeystaveError::InvalidInput(format!(
                "#{id} already exists with {existing_edges} edge(s); rewriting it without listing them would drop them. Repeat its edges, or edit its text in place."
            )));
        }
    }
    Ok(())
}

impl Vault {
    pub fn upsert(
        &mut self,
        req: &UpsertCaseRequest,
        source_channel: &str,
    ) -> Result<UpsertCaseResponse> {
        self.check_writable()?;
        let start = Instant::now();
        let branch = req.branch_id.trim();
        if !branch.is_empty() && branch != MAIN_BRANCH {
            return self.upsert_into_what_if(req, branch, start);
        }

        if req.case_id.trim().is_empty() && req.principles.is_empty() {
            return Err(KeystaveError::InvalidInput(
                "UpsertCaseRequest requires `case_id` (or `principles`)".to_string(),
            ));
        }

        let mode_schema = self.active_mode_schema()?;
        if mode_schema.read_only_newer_schema {
            return Err(KeystaveError::InvalidInput(format!(
                "Mode `{}` uses a newer schema version and is read-only",
                mode_schema.id
            )));
        }

        let mut snapshots: Vec<MutationFileSnapshot> = Vec::new();
        let mut upserted_node_ids = Vec::new();
        let mut upserted_principle_ids = Vec::new();
        let mut unclassified_set: BTreeSet<String> = BTreeSet::new();
        let mut primary_rel_path = String::new();
        let mut after_hash = String::new();

        // 1. Optional case upsert + optional candidate promotion from this case
        if !req.case_id.trim().is_empty()
            && (!req.nodes.is_empty()
                || req.case_meta.is_some()
                || !req.promote_node_ids.is_empty())
        {
            let case_file = self
                .root
                .join(".keystave")
                .join("cases")
                .join(format!("{}.md", req.case_id));
            let rel_path = format!("cases/{}.md", req.case_id);
            primary_rel_path = rel_path.clone();

            let previous_markdown = if case_file.exists() {
                Some(fs::read_to_string(&case_file)?)
            } else {
                None
            };
            if !req.allow_replace_edges {
                if let Some(raw) = previous_markdown.as_deref() {
                    refuse_dropping_edges(raw, &req.nodes)?;
                }
            }
            let previous_doc = previous_markdown
                .as_deref()
                .and_then(|raw| parse_case_markdown(raw).ok());

            let previous_recorded: std::collections::HashMap<String, Option<String>> = previous_doc
                .as_ref()
                .map(|d| {
                    d.nodes
                        .iter()
                        .map(|n| (normalize_node_id(&n.id), n.recorded_at.clone()))
                        .collect()
                })
                .unwrap_or_default();

            let ast_nodes: Vec<AstNode> = req
                .nodes
                .iter()
                .cloned()
                .map(|mut input| {
                    let existing = previous_recorded
                        .get(&normalize_node_id(&input.id))
                        .cloned();
                    input.recorded_at = resolve_recorded_at(input.recorded_at.take(), existing);
                    let resolved = mode_schema.resolve_kind(&input.kind);
                    if resolved.class == NodeClass::Unclassified {
                        unclassified_set.insert(resolved.kind.clone());
                    }
                    input.into_ast_node(resolved.maturity_default, req.section_heading.clone())
                })
                .collect();

            upserted_node_ids = ast_nodes.iter().map(|n| n.id.clone()).collect();

            let mut updated_markdown = weave_upsert_into_case_markdown(
                previous_markdown.as_deref(),
                &req.case_id,
                req.case_meta.as_ref(),
                req.section_heading.as_deref(),
                &ast_nodes,
            )?;

            // Handle inline promotion of candidate nodes from this case into `principles/core-principles.md`
            let mut promoted_items: Vec<PrincipleItem> = Vec::new();
            if !req.promote_node_ids.is_empty() {
                let parsed_for_promote = parse_case_markdown(&updated_markdown)?;
                for raw_pid in &req.promote_node_ids {
                    let clean_pid = normalize_node_id(raw_pid);
                    if let Some(cand) = parsed_for_promote.nodes.iter().find(|n| n.id == clean_pid)
                    {
                        let new_prin_id = if clean_pid.starts_with("prin-") {
                            clean_pid.clone()
                        } else {
                            format!("prin-{clean_pid}")
                        };
                        let mut derived: Vec<String> = cand
                            .edge_groups
                            .iter()
                            .filter(|eg| {
                                eg.relation.polarity() == crate::ast::EdgePolarity::Positive
                            })
                            .flat_map(|eg| eg.target_ids.iter().cloned())
                            .collect();
                        if derived.is_empty() {
                            derived.push(req.case_id.clone());
                        }
                        let title: String = cand.content.chars().take(32).collect();
                        promoted_items.push(PrincipleItem {
                            id: new_prin_id.clone(),
                            kind: cand.kind.clone(),
                            title,
                            tags: parsed_for_promote.frontmatter.tags.clone(),
                            derived_from: derived,
                            content: cand.content.clone(),
                            line_number: 0,
                        });
                        updated_markdown = remove_or_redirect_node_in_case_markdown(
                            &updated_markdown,
                            &clean_pid,
                            Some(&new_prin_id),
                        )?;
                    }
                }
            }

            snapshots.push(MutationFileSnapshot {
                rel_path: rel_path.clone(),
                previous_markdown: previous_markdown.clone(),
            });

            atomic_write_string(&case_file, &updated_markdown)?;
            after_hash = blake3::hash(updated_markdown.as_bytes())
                .to_hex()
                .to_string();
            let parsed_doc = parse_case_markdown(&updated_markdown)?;
            self.db
                .sync_case_doc(&rel_path, &after_hash, &parsed_doc, &mode_schema)?;
            let _ = self.sync_what_if_branches();

            if !promoted_items.is_empty() {
                let target_pset = req
                    .principles_file
                    .as_deref()
                    .map(|s| s.trim().trim_end_matches(".md"))
                    .filter(|s| !s.is_empty() && !s.contains('/') && !s.starts_with('.'))
                    .unwrap_or("core-principles");
                let prin_ids = self.write_principle_items_with_snapshot(
                    target_pset,
                    &promoted_items,
                    &mut snapshots,
                )?;
                upserted_principle_ids.extend(prin_ids);
            }
        }

        // 2. Optional direct `principles` upsert into `principles/<principles_file>.md`
        if !req.principles.is_empty() {
            let target_pset = req
                .principles_file
                .as_deref()
                .map(|s| s.trim().trim_end_matches(".md"))
                .filter(|s| !s.is_empty() && !s.contains('/') && !s.starts_with('.'))
                .unwrap_or("core-principles");
            let items: Vec<PrincipleItem> = req
                .principles
                .iter()
                .map(|p| PrincipleItem {
                    id: normalize_node_id(&p.id),
                    kind: normalize_kind(&p.kind),
                    title: p.title.clone(),
                    tags: p.tags.clone(),
                    derived_from: p.derived_from.clone(),
                    content: p.content.clone(),
                    line_number: 0,
                })
                .collect();
            let prin_ids =
                self.write_principle_items_with_snapshot(target_pset, &items, &mut snapshots)?;
            if primary_rel_path.is_empty() {
                primary_rel_path = format!("principles/{target_pset}.md");
                after_hash = blake3::hash(prin_ids.join(",").as_bytes())
                    .to_hex()
                    .to_string();
            }
            upserted_principle_ids.extend(prin_ids);
        }

        let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
        let first_prev = snapshots
            .first()
            .and_then(|s| s.previous_markdown.as_deref())
            .unwrap_or("");
        let summary = if !upserted_node_ids.is_empty() && !upserted_principle_ids.is_empty() {
            format!(
                "Upserted {} node(s) into {} and {} principle(s)",
                upserted_node_ids.len(),
                req.case_id,
                upserted_principle_ids.len()
            )
        } else if !upserted_principle_ids.is_empty() {
            format!("Upserted {} principle(s)", upserted_principle_ids.len())
        } else {
            format!(
                "Upserted {} node(s) into {}",
                upserted_node_ids.len(),
                req.case_id
            )
        };
        let mut_case_id = if req.case_id.trim().is_empty() {
            "principles"
        } else {
            req.case_id.as_str()
        };

        self.db.record_mutation_with_snapshots(
            &mutation_id,
            mut_case_id,
            &primary_rel_path,
            source_channel,
            &summary,
            first_prev,
            &snapshots,
            &after_hash,
            "",
        )?;

        Ok(UpsertCaseResponse {
            case_id: req.case_id.clone(),
            file_path: primary_rel_path,
            upserted_node_ids,
            upserted_principle_ids,
            unclassified_kinds: unclassified_set.into_iter().collect(),
            mutation_id,
            sync_elapsed_micros: start.elapsed().as_micros(),
        })
    }

    fn write_principle_items_with_snapshot(
        &mut self,
        principles_set: &str,
        items: &[PrincipleItem],
        snapshots: &mut Vec<MutationFileSnapshot>,
    ) -> Result<Vec<String>> {
        let rel_path = format!("principles/{principles_set}.md");
        let abs_path = Self::resolve_rel_path_in_root(&self.root, &rel_path)?;
        let prev = abs_path
            .exists()
            .then(|| fs::read_to_string(&abs_path))
            .transpose()?;
        if !snapshots.iter().any(|s| s.rel_path == rel_path) {
            snapshots.push(MutationFileSnapshot {
                rel_path: rel_path.clone(),
                previous_markdown: prev.clone(),
            });
        }
        let updated =
            weave_upsert_into_principles_markdown(prev.as_deref(), principles_set, items)?;
        atomic_write_string(&abs_path, &updated)?;
        let hash = blake3::hash(updated.as_bytes()).to_hex().to_string();
        let parsed = parse_principles_markdown(&updated)?;
        self.db.sync_principles_doc(&rel_path, &hash, &parsed)?;
        Ok(items.iter().map(|i| normalize_node_id(&i.id)).collect())
    }

    pub fn invalidate(
        &mut self,
        req: &InvalidateRequest,
        source_channel: &str,
    ) -> Result<InvalidateResponse> {
        self.check_writable()?;
        let res = self.db.invalidate_node(req)?;

        if req.branch_id == MAIN_BRANCH || req.branch_id.is_empty() {
            let case_file = self
                .root
                .join(".keystave")
                .join("cases")
                .join(format!("{}.md", req.case_id));
            let rel_path = format!("cases/{}.md", req.case_id);
            if !case_file.exists() {
                return Err(KeystaveError::CaseNotFound(req.case_id.clone()));
            }
            let previous_markdown = fs::read_to_string(&case_file)?;
            let updated_markdown = weave_invalidation_into_case_markdown(
                &previous_markdown,
                &res.target_node_id,
                &res.invalidated_at,
                req.falsified_by_node_id.as_deref(),
                &res.stale_downstream_nodes,
            )?;

            atomic_write_string(&case_file, &updated_markdown)?;
            let after_hash = blake3::hash(updated_markdown.as_bytes())
                .to_hex()
                .to_string();
            let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
            let summary = format!(
                "Invalidated #{} (@{}) with {} stale downstream node(s)",
                res.target_node_id,
                res.invalidated_at,
                res.stale_downstream_nodes.len()
            );

            self.db.record_mutation(
                &mutation_id,
                &req.case_id,
                &rel_path,
                source_channel,
                &summary,
                &previous_markdown,
                &after_hash,
            )?;

            let parsed_doc = parse_case_markdown(&updated_markdown)?;
            let mode_schema = self.active_mode_schema()?;
            self.db
                .sync_case_doc(&rel_path, &after_hash, &parsed_doc, &mode_schema)?;
            let _ = self.sync_what_if_branches();
        } else {
            self.persist_what_if_invalidation(
                &req.branch_id,
                &res.target_node_id,
                req.falsified_by_node_id.as_deref(),
                &res.invalidated_at,
            )?;
        }

        Ok(res)
    }

    pub fn revalidate(
        &mut self,
        req: &RevalidateRequest,
        source_channel: &str,
    ) -> Result<RevalidateResponse> {
        self.check_writable()?;
        let res = self.db.revalidate_node(req)?;

        if req.branch_id == MAIN_BRANCH || req.branch_id.trim().is_empty() {
            let case_file = self
                .root
                .join(".keystave")
                .join("cases")
                .join(format!("{}.md", req.case_id));
            let rel_path = format!("cases/{}.md", req.case_id);
            if !case_file.exists() {
                return Err(KeystaveError::CaseNotFound(req.case_id.clone()));
            }
            let previous_markdown = fs::read_to_string(&case_file)?;
            let updated_markdown = weave_revalidation_into_case_markdown(
                &previous_markdown,
                &res.target_node_id,
                &res.revalidated_at,
                &res.cleared_downstream_nodes,
            )?;

            atomic_write_string(&case_file, &updated_markdown)?;
            let after_hash = blake3::hash(updated_markdown.as_bytes())
                .to_hex()
                .to_string();
            let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
            let summary = format!(
                "Re-validated #{} (@{}) as still active",
                res.target_node_id, res.revalidated_at
            );

            self.db.record_mutation(
                &mutation_id,
                &req.case_id,
                &rel_path,
                source_channel,
                &summary,
                &previous_markdown,
                &after_hash,
            )?;

            let parsed_doc = parse_case_markdown(&updated_markdown)?;
            let mode_schema = self.active_mode_schema()?;
            self.db
                .sync_case_doc(&rel_path, &after_hash, &parsed_doc, &mode_schema)?;
            let _ = self.sync_what_if_branches();
        }

        Ok(res)
    }

    /// Removes a mainline node (and cleans up intra-case edge references to it) from `cases/<case_id>.md`
    /// with an undoable `mutation_log` snapshot.
    pub fn delete_case_node(
        &mut self,
        case_id: &str,
        node_id: &str,
        source_channel: &str,
    ) -> Result<UndoResponse> {
        self.check_writable()?;
        let clean_case = case_id.trim();
        let clean_id = normalize_node_id(node_id);
        if clean_case.is_empty() || clean_id.is_empty() {
            return Err(KeystaveError::InvalidInput(
                "delete_case_node requires non-empty case_id and node_id".to_string(),
            ));
        }
        let rel_path = format!("cases/{clean_case}.md");
        let case_file = Self::resolve_rel_path_in_root(&self.root, &rel_path)?;
        if !case_file.exists() {
            return Err(KeystaveError::CaseNotFound(clean_case.to_string()));
        }
        let previous_markdown = fs::read_to_string(&case_file)?;
        let parsed_before = parse_case_markdown(&previous_markdown)?;
        if !parsed_before
            .nodes
            .iter()
            .any(|n| normalize_node_id(&n.id) == clean_id)
        {
            return Err(KeystaveError::NodeNotFound(clean_id));
        }
        let updated_markdown =
            remove_or_redirect_node_in_case_markdown(&previous_markdown, &clean_id, None)?;
        atomic_write_string(&case_file, &updated_markdown)?;
        let after_hash = blake3::hash(updated_markdown.as_bytes())
            .to_hex()
            .to_string();
        let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
        let summary = format!("Deleted #{clean_id} from {clean_case}");
        let snapshots = vec![MutationFileSnapshot {
            rel_path: rel_path.clone(),
            previous_markdown: Some(previous_markdown.clone()),
        }];
        self.db.record_mutation_with_snapshots(
            &mutation_id,
            clean_case,
            &rel_path,
            source_channel,
            &summary,
            &previous_markdown,
            &snapshots,
            &after_hash,
            "",
        )?;
        let parsed_after = parse_case_markdown(&updated_markdown)?;
        let mode_schema = self.active_mode_schema()?;
        self.db
            .sync_case_doc(&rel_path, &after_hash, &parsed_after, &mode_schema)?;
        let _ = self.sync_what_if_branches();

        Ok(UndoResponse {
            mutation_id,
            case_id: clean_case.to_string(),
            file_path: rel_path,
        })
    }

    pub fn undo(&mut self) -> Result<UndoResponse> {
        self.undo_mutation(None)
    }

    pub fn undo_mutation(&mut self, mutation_id: Option<&str>) -> Result<UndoResponse> {
        self.check_writable()?;
        let Some((
            mutation_id,
            case_id,
            rel_file_path,
            previous_markdown,
            source_channel,
            what_if_snapshot_json,
            file_snapshots,
        )) = self.db.pop_undoable_mutation_full(mutation_id)?
        else {
            return Err(KeystaveError::NothingToUndo);
        };

        let is_legacy_what_if_discard = file_snapshots.is_empty()
            && (source_channel == "what-if:discard" || source_channel == "what-if-discard");

        if !is_legacy_what_if_discard {
            let mut mode_files_restored = false;
            if !file_snapshots.is_empty() {
                for snap in &file_snapshots {
                    if snap.rel_path == ".keystave/project.json"
                        || snap.rel_path.starts_with(".keystave/modes/")
                    {
                        mode_files_restored = true;
                    }
                    let target_path = Self::resolve_rel_path_in_root(&self.root, &snap.rel_path)
                        .unwrap_or_else(|_| self.root.join(&snap.rel_path));
                    match &snap.previous_markdown {
                        None => {
                            if target_path.exists() {
                                fs::remove_file(&target_path)?;
                            }
                            let _ = self.db.forget_document(&snap.rel_path);
                        }
                        Some(prev_content) => {
                            atomic_write_string(&target_path, prev_content)?;
                            self.sync_file(&target_path)?;
                        }
                    }
                }
            } else {
                let target_path = Self::resolve_rel_path_in_root(&self.root, &rel_file_path)
                    .unwrap_or_else(|_| self.root.join(&rel_file_path));
                if previous_markdown.is_empty() {
                    if target_path.exists() {
                        fs::remove_file(&target_path)?;
                    }
                    let _ = self.db.forget_document(&rel_file_path);
                } else {
                    atomic_write_string(&target_path, &previous_markdown)?;
                    self.sync_file(&target_path)?;
                }
            }
            if mode_files_restored {
                self.invalidate_mode_cache();
                if let Ok(schema) = self.active_mode_schema() {
                    self.db.reclassify_nodes_with_mode(&schema)?;
                }
                let _ = self.sync_what_if_branches();
            }
        }

        if !what_if_snapshot_json.trim().is_empty() && file_snapshots.is_empty() {
            if let Ok(snap_req) =
                serde_json::from_str::<BranchWhatIfRequest>(&what_if_snapshot_json)
            {
                let _ = self.branch_what_if(&snap_req)?;
            }
        }

        self.db.mark_mutation_undone(&mutation_id)?;

        Ok(UndoResponse {
            mutation_id,
            case_id,
            file_path: rel_file_path,
        })
    }

    pub fn clear_mutation_log(&mut self) -> Result<usize> {
        self.check_writable()?;
        self.db.clear_mutation_log()
    }

    pub fn recall(&self, req: &RecallRequest) -> Result<RecallResponse> {
        self.db.recall(req)
    }

    pub fn recall_with_providers(
        &self,
        req: &RecallRequest,
        providers: &[&dyn crate::graph::RecallSeedProvider],
    ) -> Result<RecallResponse> {
        self.db.recall_with_providers(req, providers)
    }

    pub fn grounds_of(
        &self,
        branch_id: &str,
        target_node_id: &str,
    ) -> Result<Vec<crate::graph::RecalledNode>> {
        self.db.grounds_of(branch_id, target_node_id)
    }

    pub fn submit_natural_language_dump(
        &mut self,
        case_id: &str,
        section_heading: Option<String>,
        raw_text: &str,
        default_date: &str,
        source_channel: &str,
    ) -> Result<UpsertCaseResponse> {
        let mode_schema = self.active_mode_schema()?;
        let recall_query: String = raw_text.trim().chars().take(240).collect();
        let recall_ctx = self
            .recall(&RecallRequest {
                query: (!recall_query.is_empty()).then_some(recall_query),
                include_principles: true,
                ..Default::default()
            })
            .ok();

        let router = crate::router::StructurerRouter::new(self.config.router.clone());
        let ctx = crate::router::StructuringContext {
            case_id: case_id.to_string(),
            section_heading,
            raw_text: raw_text.to_string(),
        };
        let upsert_req = router.structure_natural_language(
            &ctx,
            &mode_schema,
            recall_ctx.as_ref(),
            default_date,
        )?;
        self.upsert(&upsert_req, source_channel)
    }

    pub fn extract_source_into_case(
        &mut self,
        case_id: &str,
        section_heading: Option<String>,
        raw_text: &str,
        source_citation: &str,
        default_date: &str,
        source_channel: &str,
    ) -> Result<UpsertCaseResponse> {
        let mode_schema = self.active_mode_schema()?;
        let recall_query: String = raw_text.trim().chars().take(240).collect();
        let recall_ctx = self
            .recall(&RecallRequest {
                query: (!recall_query.is_empty()).then_some(recall_query),
                include_principles: true,
                ..Default::default()
            })
            .ok();

        let router = crate::router::StructurerRouter::new(self.config.router.clone());
        let ctx = crate::router::StructuringContext {
            case_id: case_id.to_string(),
            section_heading,
            raw_text: raw_text.to_string(),
        };
        let mut upsert_req = router.structure_natural_language(
            &ctx,
            &mode_schema,
            recall_ctx.as_ref(),
            default_date,
        )?;
        let citation = source_citation.trim().to_string();
        let existing_count = self
            .db
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM nodes WHERE case_id = ?1 AND branch_id = 'main'",
                rusqlite::params![case_id],
                |r| r.get::<_, usize>(0),
            )
            .unwrap_or(0);
        let mut prev_id: Option<String> = None;
        for (i, node) in upsert_req.nodes.iter_mut().enumerate() {
            let prefix = mode_schema.resolve_kind(&node.kind).class.id_prefix();
            let new_id = format!("{prefix}-src-{:02}", existing_count + i + 1);
            if let Some(ref pid) = prev_id {
                node.causes = vec![format!("#{pid}")];
            } else {
                node.causes.clear();
            }
            node.id = new_id.clone();
            prev_id = Some(new_id);
            if !citation.is_empty() && !node.sources.contains(&citation) {
                node.sources.push(citation.clone());
            }
        }
        self.upsert(&upsert_req, source_channel)
    }
}
