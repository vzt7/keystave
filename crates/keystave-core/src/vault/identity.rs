//! Mainline ids are project-wide. Resolve all auto-generated ids while holding
//! the same writer lock as the subsequent Markdown and graph updates.
use std::collections::{HashMap, HashSet};

use super::{UpsertCaseRequest, Vault};
use crate::ast::normalize_node_id;
use crate::error::{KeystaveError, Result};
use crate::graph::{GraphDb, MAIN_BRANCH};
use crate::mode::ModeSchema;

impl UpsertCaseRequest {
    pub(super) fn target_principles_set(&self) -> &str {
        self.principles_file
            .as_deref()
            .map(|s| s.trim().trim_end_matches(".md"))
            .filter(|s| !s.is_empty() && !s.contains('/') && !s.starts_with('.'))
            .unwrap_or("core-principles")
    }
}

impl Vault {
    /// Reserve explicit ids before allocating any anonymous rows, including
    /// when a later row requests the same id the allocator would try first.
    pub(super) fn assign_anonymous_ids(
        &self,
        req: &mut UpsertCaseRequest,
        mode: &ModeSchema,
    ) -> Result<()> {
        let mut reserved: HashSet<_> = req
            .nodes
            .iter()
            .map(|n| normalize_node_id(&n.id))
            .chain(req.principles.iter().map(|p| normalize_node_id(&p.id)))
            .collect();
        let mut counters = HashMap::new();
        let mut occupied = self
            .db
            .connection()
            .prepare_cached("SELECT EXISTS(SELECT 1 FROM nodes WHERE id = ?1)")?;
        for node in req.nodes.iter_mut().filter(|n| n.id.is_empty()) {
            let prefix = mode.resolve_kind(&node.kind).class.id_prefix();
            let seq = counters.entry(prefix).or_insert(101);
            loop {
                let id = format!("{prefix}-{seq}");
                *seq += 1;
                if !reserved.contains(&id) && !occupied.query_row([&id], |r| r.get::<_, bool>(0))? {
                    reserved.insert(id.clone());
                    node.id = id;
                    break;
                }
            }
        }
        Ok(())
    }

    pub(super) fn validate_upsert_ids(&self, req: &UpsertCaseRequest) -> Result<()> {
        if !req.nodes.is_empty() {
            GraphDb::validate_main_ids(
                self.db.connection(),
                &format!("cases/{}.md", req.case_id),
                req.nodes.iter().map(|n| n.id.as_str()),
            )?;
        }
        if req.principles.is_empty() && req.promote_node_ids.is_empty() {
            return Ok(());
        }

        let mut reserved: HashSet<_> = req.nodes.iter().map(|n| normalize_node_id(&n.id)).collect();
        if !req.principles.is_empty() {
            GraphDb::validate_main_ids(
                self.db.connection(),
                &format!("principles/{}.md", req.target_principles_set()),
                req.principles.iter().map(|p| p.id.as_str()),
            )?;
            for principle in &req.principles {
                let id = normalize_node_id(&principle.id);
                if !reserved.insert(id.clone()) {
                    return Err(KeystaveError::InvalidInput(format!(
                        "Duplicate node id #{id} in upsert"
                    )));
                }
            }
        }
        for raw in &req.promote_node_ids {
            let source = normalize_node_id(raw);
            // Moving an existing prin-* from the case preserves its identity.
            // A generated prin-* must never rewrite an existing principle.
            if !source.starts_with("prin-") {
                let target = format!("prin-{source}");
                if !reserved.insert(target.clone()) || self.main_id_exists(&target)? {
                    return Err(KeystaveError::InvalidInput(format!(
                        "Cannot promote #{source}: #{target} is already in use"
                    )));
                }
            }
        }
        Ok(())
    }

    pub(super) fn main_id_exists(&self, id: &str) -> Result<bool> {
        Ok(self
            .db
            .connection()
            .prepare_cached("SELECT EXISTS(SELECT 1 FROM nodes WHERE id = ?1 AND branch_id = ?2)")?
            .query_row([id, MAIN_BRANCH], |r| r.get(0))?)
    }

    pub(super) fn next_free_id(&self, stem: &str, seq: &mut usize, width: usize) -> Result<String> {
        loop {
            let id = format!("{stem}-{:0width$}", *seq);
            *seq += 1;
            if !self.main_id_exists(&id)? {
                return Ok(id);
            }
        }
    }

    pub fn write_case_template(
        &mut self,
        rel_path: &str,
        render: impl FnOnce(&str) -> String,
    ) -> Result<String> {
        if !rel_path.starts_with("cases/") || !rel_path.ends_with(".md") {
            return Err(KeystaveError::InvalidInput(format!(
                "Invalid case path: {rel_path}"
            )));
        }
        self.with_write_batch(|vault| {
            let id = vault.next_free_id("f", &mut 1, 3)?;
            vault.write_document_inner(rel_path, &render(&id), true, None, "desktop")
        })
    }

    pub(super) fn assign_capture_ids(
        &self,
        req: &mut UpsertCaseRequest,
        mode: &ModeSchema,
        source: Option<&str>,
    ) -> Result<()> {
        let tag = if source.is_some() { "src" } else { "auto" };
        let mut seq = 1;
        let mut assigned = HashMap::new();
        for node in &mut req.nodes {
            let old = normalize_node_id(&node.id);
            let prefix = mode.resolve_kind(&node.kind).class.id_prefix();
            node.id = self.next_free_id(&format!("{prefix}-{tag}"), &mut seq, 2)?;
            if assigned
                .insert(old.clone(), format!("#{}", node.id))
                .is_some()
            {
                return Err(KeystaveError::InvalidInput(format!(
                    "Duplicate node id #{old} in capture"
                )));
            }
        }

        // Resolve both forward and backward references within this capture.
        // External targets (e.g. recalled principles) must exist on main.
        let mut external = HashSet::new();
        for node in &mut req.nodes {
            for ids in [
                &mut node.causes,
                &mut node.supports,
                &mut node.depends_on,
                &mut node.links,
                &mut node.falsifies,
                &mut node.supersedes,
            ] {
                for id in ids {
                    let target = normalize_node_id(id);
                    if let Some(new) = assigned.get(&target) {
                        if new.strip_prefix('#') == Some(&node.id) {
                            return Err(KeystaveError::InvalidInput(
                                "Self-reference in capture".into(),
                            ));
                        }
                        id.clone_from(new);
                    } else if !external.contains(&target) {
                        if !self.main_id_exists(&target)? {
                            return Err(KeystaveError::InvalidInput(format!(
                                "Unknown target #{target} in capture"
                            )));
                        }
                        external.insert(target);
                    }
                }
            }
            if let Some(citation) = source {
                if !citation.is_empty() && !node.sources.iter().any(|s| s == citation) {
                    node.sources.push(citation.to_owned());
                }
            }
        }
        Ok(())
    }
}

#[test]
fn source_capture_remaps_explicit_relations_without_overwriting_them() {
    use crate::ast::UpsertNodeInput;

    let tmp = tempfile::tempdir().unwrap();
    let mut vault = Vault::init_bare(tmp.path()).unwrap();
    std::fs::write(
        tmp.path().join(".keystave/cases/prior.md"),
        "---\ncase_id: prior\ntitle: Prior\n---\n- [fact] #existing Prior evidence\n",
    )
    .unwrap();
    vault.sync_all().unwrap();
    let source = "sources/trace.md#L1-L3";
    let mut req = UpsertCaseRequest {
        nodes: ["cause", "other", "result"]
            .into_iter()
            .map(|id| UpsertNodeInput {
                id: id.into(),
                kind: "fact".into(),
                ..Default::default()
            })
            .collect(),
        ..Default::default()
    };
    req.nodes[0].sources.push(source.into());
    req.nodes[0].links = vec!["#other".into(), "#existing".into()];
    req.nodes[2].causes = vec!["#cause".into()];
    let mode = ModeSchema::builtin("universal_core").unwrap();
    for target in ["#result", "#missing"] {
        let mut bad = req.clone();
        bad.nodes[2].causes = vec![target.into()];
        assert!(vault
            .assign_capture_ids(&mut bad, &mode, Some(source))
            .is_err());
    }
    vault
        .assign_capture_ids(&mut req, &mode, Some(source))
        .unwrap();

    let nodes = req.nodes;
    assert!(nodes.iter().all(|node| node.sources == [source]));
    assert_eq!(
        nodes[0].links,
        [format!("#{}", nodes[1].id), "#existing".into()]
    );
    assert!(nodes[1].causes.is_empty());
    assert_eq!(nodes[2].causes, [format!("#{}", nodes[0].id)]);
}
