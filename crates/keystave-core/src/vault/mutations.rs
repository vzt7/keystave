use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::time::Instant;

use uuid::Uuid;

use crate::ast::{
    normalize_kind, normalize_node_id, parse_case_markdown, parse_principles_markdown,
    remove_or_redirect_node_in_case_markdown, weave_case_nodes,
    weave_invalidation_into_case_markdown, weave_revalidation_into_case_markdown,
    weave_upsert_into_principles_markdown, AstNode, NodeEdit, PrincipleItem,
};
use crate::error::{KeystaveError, Result};
use crate::graph::{
    InvalidateRequest, InvalidateResponse, MutationFileSnapshot, RecallRequest, RecallResponse,
    RevalidateRequest, RevalidateResponse, MAIN_BRANCH,
};
use crate::mode::NodeClass;
use crate::router::{StructurerRouter, StructuringContext};

use super::batch::read_optional;
use super::{UndoResponse, UpsertCaseRequest, UpsertCaseResponse, Vault};

// Cause, source citation and stamp. One report per path for each directed pair.
type CitationEdit = (String, String, String);

#[derive(Default)]
pub(super) struct CauseRecords {
    pub inactive: BTreeMap<String, Vec<crate::ast::InactiveCause>>,
    pub proofs: BTreeMap<String, crate::ast::CauseProofs>,
    pub citations: BTreeMap<String, Vec<CitationEdit>>,
}

pub(super) enum CaseWrite<'a> {
    Normal,
    Tool,
    Promotion(Vec<AstNode>, bool),
    /// The organizer inspected this exact case (or its absence) before
    /// deciding which nodes and edges were still safe to update.
    Organizer(Option<&'a str>, &'a CauseRecords),
}

struct WrittenUpsert {
    snapshots: Vec<MutationFileSnapshot>,
    primary_rel_path: String,
    upserted_node_ids: Vec<String>,
    upserted_principle_ids: Vec<String>,
    unclassified_set: BTreeSet<String>,
}

impl Vault {
    /// Apply the fields the editor changed to a single node in the current file.
    pub fn edit_node(
        &mut self,
        req: &UpsertCaseRequest,
        source_channel: &str,
        edit: NodeEdit,
    ) -> Result<UpsertCaseResponse> {
        if req.nodes.len() != 1 {
            return Err(KeystaveError::InvalidInput(
                "A node edit requires one node".into(),
            ));
        }
        self.with_write_batch(|vault| vault.upsert_inner(req, source_channel, false, Some(&edit)))
    }

    pub fn upsert(
        &mut self,
        req: &UpsertCaseRequest,
        source_channel: &str,
    ) -> Result<UpsertCaseResponse> {
        self.with_write_batch(|vault| vault.upsert_inner(req, source_channel, false, None))
    }

    /// An explicit id in a creation form must never select an existing node for editing.
    pub fn append_nodes(
        &mut self,
        req: &UpsertCaseRequest,
        source_channel: &str,
    ) -> Result<UpsertCaseResponse> {
        self.with_write_batch(|vault| vault.upsert_inner(req, source_channel, true, None))
    }

    pub(super) fn upsert_inner(
        &mut self,
        req: &UpsertCaseRequest,
        source_channel: &str,
        append_only: bool,
        edit: Option<&NodeEdit>,
    ) -> Result<UpsertCaseResponse> {
        self.upsert_checked(req, source_channel, append_only, edit, CaseWrite::Normal)
    }

    // Only branch promotion can carry an already-authored lifecycle. Ordinary
    // inputs still go through the merge rules and cannot forge review state.
    pub(super) fn upsert_checked(
        &mut self,
        req: &UpsertCaseRequest,
        source_channel: &str,
        append_only: bool,
        edit: Option<&NodeEdit>,
        write: CaseWrite<'_>,
    ) -> Result<UpsertCaseResponse> {
        self.check_writable()?;
        let start = Instant::now();
        let branch = req.branch_id.trim();
        if !branch.is_empty() && branch != MAIN_BRANCH {
            use super::what_if::StepWrite;
            let mode = match edit {
                Some(edit) => StepWrite::Edit(edit),
                None if append_only => StepWrite::Append(None),
                None => StepWrite::Upsert,
            };
            return self.upsert_into_what_if(req, branch, start, source_channel, mode);
        }

        let written = self.write_main(req, append_only, edit, write)?;
        self.finish_upsert(written, req, source_channel, start)
    }

    /// All destinations of a note or a link batch share one journal,
    /// index transaction, sandbox replay and history entry.
    pub(super) fn write_organizer_cases<'a>(
        &mut self,
        requests: impl IntoIterator<Item = (UpsertCaseRequest, Option<&'a str>)>,
        records: &CauseRecords,
    ) -> Result<Option<String>> {
        let mut requests = requests.into_iter();
        let Some((first, before)) = requests.next() else {
            return Ok(None);
        };
        let start = Instant::now();
        self.validate_tool_sources(&first)?;
        let mut written =
            self.write_main(&first, false, None, CaseWrite::Organizer(before, records))?;
        for (req, before) in requests {
            self.validate_tool_sources(&req)?;
            let other =
                self.write_main(&req, false, None, CaseWrite::Organizer(before, records))?;
            written.snapshots.extend(other.snapshots);
            written.upserted_node_ids.extend(other.upserted_node_ids);
        }
        self.sync_what_if_branches()?;
        Ok(Some(
            self.finish_upsert(written, &first, "organizer", start)?
                .mutation_id,
        ))
    }

    fn write_main(
        &mut self,
        req: &UpsertCaseRequest,
        append_only: bool,
        edit: Option<&NodeEdit>,
        write: CaseWrite<'_>,
    ) -> Result<WrittenUpsert> {
        let organizer = matches!(write, CaseWrite::Organizer(..));
        let tool = matches!(write, CaseWrite::Tool | CaseWrite::Promotion(_, true));
        if req.case_id.trim().is_empty()
            && (req.principles.is_empty()
                || !req.nodes.is_empty()
                || req.case_meta.is_some()
                || !req.promote_node_ids.is_empty())
        {
            return Err(KeystaveError::InvalidInput(
                "Only a principles-only upsert may omit case_id on main".to_string(),
            ));
        }

        let mode_schema = self.active_mode_schema()?;
        if mode_schema.read_only_newer_schema {
            return Err(KeystaveError::InvalidInput(format!(
                "Mode `{}` uses a newer schema version and is read-only",
                mode_schema.id
            )));
        }

        let original_nodes = &req.nodes;
        let mut assigned;
        let req = if original_nodes.iter().any(|n| n.id.is_empty()) {
            // Include folded nodes and direct Markdown edits, even when the
            // caller's scene was captured before another writer committed.
            self.sync_all()?;
            assigned = req.clone();
            self.assign_anonymous_ids(&mut assigned, &mode_schema)?;
            &assigned
        } else {
            req
        };
        self.validate_upsert_ids(req)?;
        let mut snapshots: Vec<MutationFileSnapshot> = Vec::new();
        let mut upserted_node_ids = Vec::new();
        let mut upserted_principle_ids = Vec::new();
        let mut unclassified_set: BTreeSet<String> = BTreeSet::new();
        let mut primary_rel_path = String::new();

        // 1. Optional case upsert + optional candidate promotion from this case
        if !req.case_id.trim().is_empty()
            && (!req.nodes.is_empty()
                || req.case_meta.is_some()
                || !req.promote_node_ids.is_empty())
        {
            let rel_path = format!("cases/{}.md", req.case_id);
            let case_file = self.mutation_path(&rel_path)?;
            primary_rel_path = rel_path.clone();

            let previous_markdown = read_optional(&case_file)?;
            if matches!(write, CaseWrite::Organizer(before,..) if before != previous_markdown.as_deref())
            {
                return Err(KeystaveError::InvalidInput(format!(
                    "Write conflict: {rel_path} changed while organizing"
                )));
            }
            let previous_doc = previous_markdown
                .as_deref()
                .map(parse_case_markdown)
                .transpose()?;
            let previous_nodes: std::collections::HashMap<_, _> = previous_doc
                .iter()
                .flat_map(|d| &d.nodes)
                .map(|n| (n.id.as_str(), n))
                .collect();

            // An external editor can race allocation despite the project writer lock.
            for (original, node) in original_nodes.iter().zip(&req.nodes) {
                if (append_only || original.id.is_empty())
                    && previous_nodes.contains_key(normalize_node_id(&node.id).as_str())
                {
                    return Err(KeystaveError::InvalidInput(format!(
                        "Node #{} already exists in {rel_path}. Choose a different id.",
                        node.id
                    )));
                }
            }

            let ast_nodes: Vec<AstNode> = if let CaseWrite::Promotion(nodes, _) = write {
                nodes
            } else {
                req.nodes
                    .iter()
                    .cloned()
                    .map(|mut input| {
                        let existing = previous_nodes
                            .get(normalize_node_id(&input.id).as_str())
                            .copied();
                        if input.kind.trim().is_empty() {
                            input.kind = existing.map_or("claim", |node| &node.kind).to_string();
                        }
                        let resolved = mode_schema.resolve_kind(&input.kind);
                        if resolved.class == NodeClass::Unclassified {
                            unclassified_set.insert(resolved.kind.clone());
                        }
                        let records = match &write {
                            CaseWrite::Organizer(_, records) => Some(*records),
                            _ => None,
                        };
                        let inactive = records.and_then(|r| r.inactive.get(&existing?.id));
                        let mut ast = input.into_merged_ast_node(
                            resolved.maturity_default,
                            req.section_heading.clone(),
                            existing,
                            edit,
                            req.allow_replace_edges,
                            inactive.map(Vec::as_slice),
                        )?;
                        if let Some(records) = records {
                            if let Some(stamps) = records.proofs.get(&ast.id) {
                                ast.cause_proofs.extend(stamps.clone());
                            }
                            if let Some(rows) = records.citations.get(&ast.id) {
                                // A historical account can have multiple anchors
                                // on the same path. Replace each path in one pass.
                                let replaced: BTreeSet<_> = rows
                                    .iter()
                                    .filter_map(|(cause, s, _)| {
                                        Some((cause.as_str(), s.rsplit_once('#')?.0))
                                    })
                                    .collect();
                                for (cause, group) in &mut ast.cause_sources {
                                    group.retain(|s, _| {
                                        s.rsplit_once('#').is_none_or(|(p, _)| {
                                            !replaced.contains(&(cause.as_str(), p))
                                        })
                                    });
                                }
                                for (cause, citation, stamp) in rows {
                                    let group = ast.cause_sources.entry(cause.clone()).or_default();
                                    group.insert(citation.clone(), stamp.clone());
                                }
                            }
                        }
                        Ok(ast)
                    })
                    .collect::<Result<_>>()?
            };

            upserted_node_ids = ast_nodes.iter().map(|n| n.id.clone()).collect();

            let mut updated_markdown = weave_case_nodes(
                previous_markdown.as_deref(),
                &req.case_id,
                req.case_meta.as_ref(),
                req.section_heading.as_deref(),
                &ast_nodes,
                false,
            )?;

            // Fences, task markers and multiline fields can hide nodes from
            // the parser even when all their bytes were emitted. Check the
            // complete node set before replacing anything or issuing receipts.
            let mut parsed_doc = parse_case_markdown(&updated_markdown)?;
            let mut expected = previous_nodes;
            for node in &ast_nodes {
                expected.insert(&node.id, node);
            }
            for node in &parsed_doc.nodes {
                let original = expected.remove(node.id.as_str()).ok_or_else(|| {
                    KeystaveError::InvalidInput(format!(
                        "Unexpected node #{} in {rel_path}",
                        node.id
                    ))
                })?;
                original.check_written_node(node)?;
            }
            if let Some(id) = expected.keys().next() {
                return Err(KeystaveError::InvalidInput(format!(
                    "Missing node #{id} in {rel_path}. Check for unclosed code fences or comments."
                )));
            }

            // Handle inline promotion of candidate nodes from this case into `principles/core-principles.md`
            let mut promoted_items: Vec<PrincipleItem> = Vec::new();
            if !req.promote_node_ids.is_empty() {
                for raw_pid in &req.promote_node_ids {
                    let clean_pid = normalize_node_id(raw_pid);
                    if let Some(cand) = parsed_doc.nodes.iter().find(|n| n.id == clean_pid) {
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
                            tags: parsed_doc.frontmatter.tags.clone(),
                            derived_from: derived,
                            content: cand.content.clone(),
                            line_number: 0,
                        });
                        updated_markdown = remove_or_redirect_node_in_case_markdown(
                            &updated_markdown,
                            &clean_pid,
                            Some(&new_prin_id),
                        )?;
                    } else {
                        return Err(KeystaveError::InvalidInput(format!(
                            "Cannot promote missing node #{clean_pid} in {rel_path}"
                        )));
                    }
                }
                parsed_doc = parse_case_markdown(&updated_markdown)?;
            }

            // Check the final, round-tripped identities and citations.
            // Promotions can redirect edges even when no nodes were supplied.
            if tool {
                self.check_tool_claims(previous_doc.as_ref(), &parsed_doc, false)?;
            }
            snapshots.push(MutationFileSnapshot {
                rel_path: rel_path.clone(),
                previous_markdown: previous_markdown.clone(),
            });

            self.replace_file(
                &rel_path,
                previous_markdown.as_deref(),
                Some(&updated_markdown),
            )?;
            let after_hash = blake3::hash(updated_markdown.as_bytes())
                .to_hex()
                .to_string();
            self.db
                .sync_case_doc(&rel_path, &after_hash, &parsed_doc, &mode_schema)?;
            if !organizer {
                self.sync_what_if_branches()?;
            }

            if !promoted_items.is_empty() {
                let prin_ids = self.write_principle_items_with_snapshot(
                    req.target_principles_set(),
                    &promoted_items,
                    &mut snapshots,
                    true,
                )?;
                upserted_principle_ids.extend(prin_ids);
            }
        }

        // 2. Optional direct `principles` upsert into `principles/<principles_file>.md`
        if !req.principles.is_empty() {
            let target_pset = req.target_principles_set();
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
            let prin_ids = self.write_principle_items_with_snapshot(
                target_pset,
                &items,
                &mut snapshots,
                false,
            )?;
            if primary_rel_path.is_empty() {
                primary_rel_path = format!("principles/{target_pset}.md");
            }
            upserted_principle_ids.extend(prin_ids);
        }

        if snapshots.is_empty() {
            return Err(KeystaveError::InvalidInput(
                "Upsert requires a document change".into(),
            ));
        }
        Ok(WrittenUpsert {
            snapshots,
            primary_rel_path,
            upserted_node_ids,
            upserted_principle_ids,
            unclassified_set,
        })
    }

    fn finish_upsert(
        &self,
        written: WrittenUpsert,
        req: &UpsertCaseRequest,
        source_channel: &str,
        start: Instant,
    ) -> Result<UpsertCaseResponse> {
        let WrittenUpsert {
            snapshots,
            primary_rel_path,
            upserted_node_ids,
            upserted_principle_ids,
            unclassified_set,
        } = written;
        let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
        let after_hash = self.snapshot_hash_after(&snapshots)?;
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
        } else if snapshots.len() > 1 {
            format!(
                "Upserted {} node(s) into {} cases",
                upserted_node_ids.len(),
                snapshots.len()
            )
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

        self.db.record_mcp_target(
            &mutation_id,
            source_channel,
            MAIN_BRANCH,
            &upserted_node_ids,
            (!upserted_principle_ids.is_empty()).then_some((
                req.target_principles_set(),
                upserted_principle_ids.as_slice(),
            )),
        )?;

        Ok(UpsertCaseResponse {
            case_id: req.case_id.clone(),
            file_path: primary_rel_path,
            upserted_node_ids,
            remapped_node_ids: Default::default(),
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
        append_only: bool,
    ) -> Result<Vec<String>> {
        let rel_path = format!("principles/{principles_set}.md");
        let abs_path = Self::resolve_rel_path_in_root(&self.root, &rel_path)?;
        let prev = read_optional(&abs_path)?;
        if append_only {
            if let Some(raw) = &prev {
                let doc = parse_principles_markdown(raw)?;
                if let Some(item) = items
                    .iter()
                    .find(|p| doc.principles.iter().any(|q| p.id == q.id))
                {
                    return Err(KeystaveError::InvalidInput(format!(
                        "Cannot promote to #{}: already in use in {rel_path}",
                        item.id
                    )));
                }
            }
        }
        if !snapshots.iter().any(|s| s.rel_path == rel_path) {
            snapshots.push(MutationFileSnapshot {
                rel_path: rel_path.clone(),
                previous_markdown: prev.clone(),
            });
        }
        let updated =
            weave_upsert_into_principles_markdown(prev.as_deref(), principles_set, items)?;
        // A heading in an open fence or comment is ordinary prose. Never
        // consume the candidate node until its destination record survives.
        let parsed = parse_principles_markdown(&updated)?;
        let written: std::collections::HashMap<_, _> = parsed
            .principles
            .iter()
            .map(|p| (p.id.as_str(), p))
            .collect();
        for item in items {
            let mut expected = item.canonical();
            let row = written.get(expected.id.as_str());
            if !row.is_some_and(|row| {
                expected.line_number = row.line_number;
                **row == expected
            }) {
                return Err(KeystaveError::InvalidInput(format!(
                    "Could not preserve principle #{} in {rel_path}. Check for unclosed code fences or comments.",
                    expected.id
                )));
            }
        }
        self.replace_file(&rel_path, prev.as_deref(), Some(&updated))?;
        let hash = blake3::hash(updated.as_bytes()).to_hex().to_string();
        self.db.sync_principles_doc(&rel_path, &hash, &parsed)?;
        Ok(items.iter().map(|i| normalize_node_id(&i.id)).collect())
    }

    pub fn invalidate(
        &mut self,
        req: &InvalidateRequest,
        source_channel: &str,
    ) -> Result<InvalidateResponse> {
        self.invalidate_at_generation(req, source_channel, None)
    }

    pub fn invalidate_at_generation(
        &mut self,
        req: &InvalidateRequest,
        source_channel: &str,
        generation_id: Option<&str>,
    ) -> Result<InvalidateResponse> {
        self.with_write_batch(|vault| vault.invalidate_inner(req, source_channel, generation_id))
    }

    pub(crate) fn invalidate_from_tool(
        &mut self,
        req: &InvalidateRequest,
        channel: &str,
        generation: Option<&str>,
    ) -> Result<InvalidateResponse> {
        self.with_write_batch(|vault| {
            if matches!(req.branch_id.trim(), "" | "main") {
                // The target and the author of FALSIFIES are both edited.
                vault
                    .check_tool_status(&req.target_node_id, req.falsified_by_node_id.as_deref())?;
            }
            vault.invalidate_inner(req, channel, generation)
        })
    }

    fn invalidate_inner(
        &mut self,
        req: &InvalidateRequest,
        source_channel: &str,
        generation_id: Option<&str>,
    ) -> Result<InvalidateResponse> {
        self.check_writable()?;
        let branch = self.prepare_status_target(
            &req.branch_id,
            &req.case_id,
            &req.target_node_id,
            generation_id,
        )?;
        let res = self.db.invalidate_node(req)?;

        if let Some(target) = branch {
            self.persist_what_if_invalidation(
                target,
                &res.target_node_id,
                req.falsified_by_node_id.as_deref(),
                &res.invalidated_at,
                source_channel,
            )?;
        } else {
            let rel_path = format!("cases/{}.md", req.case_id);
            let case_file = self.mutation_path(&rel_path)?;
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

            self.replace_file(&rel_path, Some(&previous_markdown), Some(&updated_markdown))?;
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

            self.db.record_mcp_target(
                &mutation_id,
                source_channel,
                MAIN_BRANCH,
                std::slice::from_ref(&res.target_node_id),
                None,
            )?;

            let parsed_doc = parse_case_markdown(&updated_markdown)?;
            let mode_schema = self.active_mode_schema()?;
            self.db
                .sync_case_doc(&rel_path, &after_hash, &parsed_doc, &mode_schema)?;
            self.sync_what_if_branches()?;
        }

        Ok(res)
    }

    pub fn revalidate(
        &mut self,
        req: &RevalidateRequest,
        source_channel: &str,
    ) -> Result<RevalidateResponse> {
        self.revalidate_at_generation(req, source_channel, None)
    }

    pub fn revalidate_at_generation(
        &mut self,
        req: &RevalidateRequest,
        source_channel: &str,
        generation_id: Option<&str>,
    ) -> Result<RevalidateResponse> {
        self.with_write_batch(|vault| vault.revalidate_inner(req, source_channel, generation_id))
    }

    fn revalidate_inner(
        &mut self,
        req: &RevalidateRequest,
        source_channel: &str,
        generation_id: Option<&str>,
    ) -> Result<RevalidateResponse> {
        self.check_writable()?;
        let branch = self.prepare_status_target(
            &req.branch_id,
            &req.case_id,
            &req.target_node_id,
            generation_id,
        )?;
        let res = self.db.revalidate_node(req)?;

        if let Some(target) = branch {
            self.persist_what_if_revalidation(&res, source_channel, target)?;
        } else {
            let rel_path = format!("cases/{}.md", req.case_id);
            let case_file = self.mutation_path(&rel_path)?;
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

            self.replace_file(&rel_path, Some(&previous_markdown), Some(&updated_markdown))?;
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
            self.sync_what_if_branches()?;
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
        self.with_write_batch(|vault| {
            vault.delete_case_node_inner(case_id, node_id, source_channel)
        })
    }

    fn delete_case_node_inner(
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
        self.replace_file(&rel_path, Some(&previous_markdown), Some(&updated_markdown))?;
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
        self.sync_what_if_branches()?;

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
        self.with_write_batch(|vault| vault.undo_mutation_inner(mutation_id, None, false))
    }

    pub fn clear_mutation_log(&mut self) -> Result<usize> {
        self.with_write_batch(|vault| vault.db.clear_mutation_log())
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
        self.append_capture_with_router(
            &StructurerRouter::new(self.config.router.clone()),
            MAIN_BRANCH,
            StructuringContext {
                case_id: case_id.to_owned(),
                section_heading,
                raw_text: raw_text.to_owned(),
            },
            None,
            default_date,
            source_channel,
        )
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
        self.append_capture_with_router(
            &StructurerRouter::new(self.config.router.clone()),
            MAIN_BRANCH,
            StructuringContext {
                case_id: case_id.to_owned(),
                section_heading,
                raw_text: raw_text.to_owned(),
            },
            Some(source_citation),
            default_date,
            source_channel,
        )
    }

    /// A host can supply its effective router for this capture only. Never copy a
    /// hydrated host credential or an inherited setting into project configuration.
    pub fn append_capture_with_router(
        &mut self,
        router: &StructurerRouter,
        branch_id: &str,
        ctx: StructuringContext,
        citation: Option<&str>,
        default_date: &str,
        source_channel: &str,
    ) -> Result<UpsertCaseResponse> {
        self.append_checked_capture(
            router,
            branch_id,
            ctx,
            citation,
            default_date,
            source_channel,
            None,
        )
    }

    /// Pin the exact source bytes that the host selected before resolving the model.
    /// No project lock is held over the network request.
    #[allow(clippy::too_many_arguments)]
    pub fn append_checked_capture(
        &mut self,
        router: &StructurerRouter,
        branch_id: &str,
        ctx: StructuringContext,
        citation: Option<&str>,
        default_date: &str,
        source_channel: &str,
        source: Option<(&str, &str)>,
    ) -> Result<UpsertCaseResponse> {
        if branch_id != MAIN_BRANCH {
            return Err(KeystaveError::InvalidInput(
                "Structured capture can only append to main".into(),
            ));
        }
        let mode_schema = self.active_mode_schema()?;
        // Only the model uses candidate principles. Avoid a graph search for
        // every passage when structured capture is known to run offline.
        let recall_ctx = if router.uses_model_context() {
            let query: String = ctx.raw_text.trim().chars().take(240).collect();
            self.recall(&RecallRequest {
                query: (!query.is_empty()).then_some(query),
                include_principles: true,
                ..Default::default()
            })
            .ok()
        } else {
            None
        };

        let draft = router.structure_natural_language(
            &ctx,
            &mode_schema,
            recall_ctx.as_ref(),
            default_date,
        )?;
        // A generated draft may propose ids that already exist. Only its nodes
        // and metadata belong to this capture, scoped to the caller's case.
        let mut request = UpsertCaseRequest {
            case_id: ctx.case_id,
            branch_id: branch_id.to_owned(),
            section_heading: draft.section_heading,
            case_meta: draft.case_meta,
            nodes: draft.nodes,
            ..Default::default()
        };
        self.with_write_batch(|vault| {
            if let Some((rel, expected)) = source {
                let path = vault.mutation_path(rel)?;
                if !rel.starts_with("sources/")
                    || read_optional(&path)?.as_deref() != Some(expected)
                {
                    return Err(KeystaveError::InvalidInput(format!(
                        "Source changed during extraction: {rel}"
                    )));
                }
            }
            // Include edits made directly in the destination since its last sync.
            let path = vault.mutation_path(&format!("cases/{}.md", request.case_id))?;
            if path.try_exists()? {
                vault.sync_file(&path)?;
                // An appended passage cannot rename or reopen an existing
                // case, or change the title used to verify a managed topic.
                request.case_meta = None;
            }
            // Check provider-suggested local citations as well as the selected passage.
            vault.validate_tool_sources(&request)?;
            vault.assign_capture_ids(&mut request, &mode_schema, citation.map(str::trim))?;
            vault.upsert_checked(&request, source_channel, true, None, CaseWrite::Tool)
        })
    }
}
