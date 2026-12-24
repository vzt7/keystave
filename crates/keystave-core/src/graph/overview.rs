use std::collections::{BTreeMap, BTreeSet};

use rusqlite::params;

use crate::error::Result;
use crate::mode::ModeSchema;

use super::sync::normalize_source_citation_rel_path;
use super::types::{
    EntityStat, MutationRecord, OverviewResponse, RelatedCaseSummary, SchemaFinding,
    UnclassifiedKindUse, WhatIfBranchDetail,
};
use super::{GraphDb, MAIN_BRANCH};

fn resolve_lint_severity<'a>(
    mode_schema: &'a ModeSchema,
    code: &str,
    default_sev: &'a str,
) -> Option<&'a str> {
    match mode_schema
        .lint
        .get(code)
        .map(|s| s.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("off" | "ignore" | "none" | "false") => None,
        Some("warn" | "warning") => Some("warn"),
        Some("info" | "note") => Some("info"),
        _ => Some(default_sev),
    }
}

impl GraphDb {
    pub fn overview(&self) -> Result<OverviewResponse> {
        let total_cases: usize = self
            .conn
            .query_row("SELECT COUNT(*) FROM cases", [], |r| r.get(0))?;
        let active_nodes: usize = self.conn.query_row(
            "SELECT COUNT(*) FROM nodes WHERE branch_id = 'main' AND tier = 'case' AND status = 'active'",
            [],
            |r| r.get(0),
        )?;
        let falsified_nodes: usize = self.conn.query_row(
            "SELECT COUNT(*) FROM nodes WHERE branch_id = 'main' AND tier = 'case' AND status = 'falsified'",
            [],
            |r| r.get(0),
        )?;
        let stale_nodes: usize = self.conn.query_row(
            "SELECT COUNT(*) FROM nodes WHERE branch_id = 'main' AND tier = 'case' AND status = 'stale'",
            [],
            |r| r.get(0),
        )?;
        let total_edges: usize = self.conn.query_row(
            "SELECT COUNT(*) FROM edges WHERE branch_id = 'main'",
            [],
            |r| r.get(0),
        )?;
        let total_principles: usize =
            self.conn
                .query_row("SELECT COUNT(*) FROM principles", [], |r| r.get(0))?;

        let mut case_stmt = self.conn.prepare(
            "SELECT case_id, title, track, tags_json, status, summary FROM cases ORDER BY case_id",
        )?;
        let cases: Vec<RelatedCaseSummary> = case_stmt
            .query_map([], |row| {
                let tags_str: String = row.get(3)?;
                Ok(RelatedCaseSummary {
                    project_id: None,
                    case_id: row.get(0)?,
                    title: row.get(1)?,
                    track: row.get(2)?,
                    tags: serde_json::from_str(&tags_str).unwrap_or_default(),
                    status: row.get(4)?,
                    summary: row.get(5)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        let tracks: Vec<String> = cases
            .iter()
            .map(|c| c.track.clone())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();

        let mut ent_stmt = self.conn.prepare(
            r#"
            SELECT entity_name, COUNT(DISTINCT node_id) AS n_cnt, COUNT(DISTINCT case_id) AS c_cnt
            FROM node_entities
            WHERE branch_id = 'main'
            GROUP BY entity_name
            ORDER BY n_cnt DESC, entity_name ASC
            "#,
        )?;
        let top_entities: Vec<EntityStat> = ent_stmt
            .query_map([], |row| {
                Ok(EntityStat {
                    entity_name: row.get(0)?,
                    node_count: row.get(1)?,
                    case_count: row.get(2)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        let mut br_stmt = self
            .conn
            .prepare("SELECT branch_id FROM branches ORDER BY branch_id")?;
        let branches: Vec<String> = br_stmt
            .query_map([], |row| row.get(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        let mut wi_stmt = self.conn.prepare(
            r#"
            SELECT b.branch_id,
                   b.parent_branch_id,
                   COALESCE(b.pivot_node_id, ''),
                   COALESCE(NULLIF(b.case_id, ''), (SELECT n.case_id FROM nodes n WHERE n.branch_id = b.branch_id LIMIT 1), ''),
                   b.title,
                   COALESCE(b.hypothesis, ''),
                   (SELECT COUNT(*) FROM nodes n WHERE n.branch_id = b.branch_id AND n.is_branch_step = 1),
                   CASE
                       WHEN COALESCE(b.pivot_node_id, '') != ''
                        AND NOT EXISTS (
                            SELECT 1 FROM nodes m WHERE m.branch_id = 'main' AND m.id = b.pivot_node_id
                        )
                       THEN 1 ELSE 0
                   END,
                   b.generation_id
            FROM branches b
            WHERE b.branch_id != 'main'
            ORDER BY b.branch_id
            "#,
        )?;
        let what_if_details: Vec<WhatIfBranchDetail> = wi_stmt
            .query_map([], |row| {
                Ok(WhatIfBranchDetail {
                    branch_id: row.get(0)?,
                    parent_branch_id: row.get(1)?,
                    pivot_node_id: row.get(2)?,
                    case_id: row.get(3)?,
                    title: row.get(4)?,
                    hypothesis: row.get(5)?,
                    node_count: row.get(6)?,
                    baseline_changed: row.get::<_, i64>(7)? != 0,
                    generation_id: row.get(8)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        let mut unc_stmt = self.conn.prepare(
            r#"
            SELECT kind, case_id
            FROM nodes
            WHERE branch_id = 'main' AND tier = 'case' AND class = 'unclassified'
            ORDER BY kind, case_id
            "#,
        )?;
        let unc_rows =
            unc_stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut unc_map: BTreeMap<String, (usize, BTreeSet<String>)> = BTreeMap::new();
        for ur in unc_rows {
            let (kind, cid) = ur?;
            let entry = unc_map.entry(kind).or_insert_with(|| (0, BTreeSet::new()));
            entry.0 += 1;
            entry.1.insert(cid);
        }
        let unclassified_kinds: Vec<UnclassifiedKindUse> = unc_map
            .into_iter()
            .map(|(kind, (count, case_set))| UnclassifiedKindUse {
                kind,
                count,
                case_ids: case_set.into_iter().collect(),
            })
            .collect();

        let root = super::schema::snapshot_root_expr(&self.conn)?;
        let mut mut_stmt = self.conn.prepare(&format!(
            r#"
            SELECT mutation_id, case_id, file_path, source_channel, summary, after_hash, undone, created_at, COALESCE(previous_markdown, ''),
                   CASE WHEN source_channel = 'explorer-move' AND json_valid(files_snapshot_json)
                        THEN json_extract(files_snapshot_json, '$.source_move') END, canvas_target_json, {root},
                   CASE WHEN {root} IS NOT NULL OR (source_channel='organizer' AND previous_markdown='')
                        THEN files_snapshot_json END
            FROM mutation_log
            ORDER BY rowid DESC
            LIMIT 10
            "#,
        ))?;
        let mut blocks = super::undo_blocks::Reader::default();
        let mut recent_mutations = Vec::new();
        let mut rows = mut_stmt.query([])?;
        while let Some(row) = rows.next()? {
            let file_path: String = row.get(2)?;
            // A damaged before-image only disables this preview. Keep its
            // identity and status visible and leave undo's strict checks intact.
            let preview = (|| -> Result<String> {
                let files: Option<String> = row.get(12)?;
                if let Some(root) = row.get::<_, Option<Vec<u8>>>(11)? {
                    return blocks.read(
                        &self.conn,
                        &file_path,
                        files.as_deref().unwrap_or_default(),
                        &root,
                    );
                }
                if let Some(files) = files {
                    // An absent root must not make a compact entry look like
                    // the creation of a new file.
                    serde_json::from_str::<super::MutationFiles<super::MutationFileSnapshot>>(
                        &files,
                    )?;
                }
                Ok(row.get(8)?)
            })();
            recent_mutations.push(MutationRecord {
                mutation_id: row.get(0)?,
                case_id: row.get(1)?,
                file_path,
                source_channel: row.get(3)?,
                summary: row.get(4)?,
                after_hash: row.get(5)?,
                undone: row.get::<_, i64>(6)? != 0,
                created_at: row.get(7)?,
                snapshot_unavailable: preview.is_err(),
                previous_markdown: preview.unwrap_or_default(),
                canvas_target: row
                    .get::<_, Option<String>>(10)?
                    .and_then(|s| serde_json::from_str(&s).ok()),
                source_move: row
                    .get::<_, Option<String>>(9)?
                    .and_then(|s| serde_json::from_str(&s).ok()),
            });
        }

        Ok(OverviewResponse {
            total_cases,
            active_nodes,
            falsified_nodes,
            stale_nodes,
            total_edges,
            total_principles,
            tracks,
            cases,
            top_entities,
            branches,
            what_if_details,
            recent_mutations,
            active_mode: None,
            mcp_project_scope: None,
            active_project_id: None,
            available_projects: Vec::new(),
            unclassified_kinds,
            source_inventory: None,
            schema_findings: None,
        })
    }

    /// Evaluates streamlined high-confidence schema & structural lint rules for `branch_id`,
    /// honoring severity overrides (`off` | `info` | `warn`) in `mode_schema.lint`.
    pub fn lint_findings(
        &self,
        branch_id: &str,
        mode_schema: &ModeSchema,
    ) -> Result<Vec<SchemaFinding>> {
        let b_id = if branch_id.trim().is_empty() {
            MAIN_BRANCH
        } else {
            branch_id.trim()
        };

        struct NodeRow {
            id: String,
            case_id: String,
            tier: String,
            kind: String,
            class: String,
            maturity: String,
            status: String,
            has_sources: bool,
        }
        let nodes: Vec<NodeRow> = {
            let mut stmt = self.conn.prepare(
                r#"
                SELECT id, case_id, tier, kind, class, maturity, status, COALESCE(sources_json, '[]')
                FROM nodes
                WHERE branch_id = ?1
                ORDER BY case_id, id
                "#,
            )?;
            let rows = stmt.query_map(params![b_id], |r| {
                let sources_json: String = r.get(7)?;
                let has_sources = serde_json::from_str::<Vec<String>>(&sources_json)
                    .map(|v| !v.is_empty())
                    .unwrap_or(false);
                Ok(NodeRow {
                    id: r.get(0)?,
                    case_id: r.get(1)?,
                    tier: r.get(2)?,
                    kind: r.get(3)?,
                    class: r.get(4)?,
                    maturity: r.get(5)?,
                    status: r.get(6)?,
                    has_sources,
                })
            })?;
            rows.collect::<std::result::Result<Vec<_>, _>>()?
        };

        let mut derived_principles: BTreeSet<String> = BTreeSet::new();
        {
            let mut p_stmt = self
                .conn
                .prepare("SELECT id, COALESCE(derived_from_json, '[]') FROM principles")?;
            let p_rows =
                p_stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for row in p_rows {
                let (pid, df_json) = row?;
                if serde_json::from_str::<Vec<String>>(&df_json)
                    .map(|v| !v.is_empty())
                    .unwrap_or(false)
                {
                    derived_principles.insert(pid);
                }
            }
        }

        let mut class_by_id: BTreeMap<String, String> = BTreeMap::new();
        for n in &nodes {
            class_by_id.insert(n.id.clone(), n.class.clone());
        }

        struct EdgeRow {
            source_id: String,
            target_id: String,
            case_id: String,
            relation: String,
        }
        let edges: Vec<EdgeRow> = {
            let mut stmt = self.conn.prepare(
                r#"
                SELECT source_id, target_id, case_id, relation
                FROM edges
                WHERE branch_id = ?1
                ORDER BY case_id, source_id, target_id, relation
                "#,
            )?;
            let rows = stmt.query_map(params![b_id], |r| {
                Ok(EdgeRow {
                    source_id: r.get(0)?,
                    target_id: r.get(1)?,
                    case_id: r.get(2)?,
                    relation: r.get(3)?,
                })
            })?;
            rows.collect::<std::result::Result<Vec<_>, _>>()?
        };

        let mut incoming_grounds: BTreeMap<String, usize> = BTreeMap::new();
        let mut incident_edges: BTreeMap<String, usize> = BTreeMap::new();
        let mut has_goal_path_neighbor: BTreeSet<String> = BTreeSet::new();

        for e in &edges {
            *incident_edges.entry(e.source_id.clone()).or_insert(0) += 1;
            *incident_edges.entry(e.target_id.clone()).or_insert(0) += 1;
            if e.relation == "CAUSES" || e.relation == "SUPPORTS" {
                *incoming_grounds.entry(e.target_id.clone()).or_insert(0) += 1;
            } else if e.relation == "DEPENDS_ON" {
                *incoming_grounds.entry(e.source_id.clone()).or_insert(0) += 1;
            }
            if matches!(
                class_by_id.get(&e.source_id).map(String::as_str),
                Some("decision" | "option" | "claim")
            ) {
                has_goal_path_neighbor.insert(e.target_id.clone());
            }
            if matches!(
                class_by_id.get(&e.target_id).map(String::as_str),
                Some("decision" | "option" | "claim")
            ) {
                has_goal_path_neighbor.insert(e.source_id.clone());
            }
        }

        let mut findings = Vec::new();
        let push_if_enabled = |out: &mut Vec<SchemaFinding>,
                               code: &str,
                               default_sev: &str,
                               node_id: Option<String>,
                               case_id: Option<String>,
                               message: String| {
            if let Some(sev) = resolve_lint_severity(mode_schema, code, default_sev) {
                out.push(SchemaFinding {
                    code: code.to_string(),
                    severity: sev.to_string(),
                    node_id,
                    case_id,
                    message,
                });
            }
        };

        for n in &nodes {
            let grounds = incoming_grounds.get(&n.id).copied().unwrap_or(0);
            let incident = incident_edges.get(&n.id).copied().unwrap_or(0);

            if n.tier == "case"
                && n.class == "decision"
                && n.status == "active"
                && grounds == 0
                && !n.has_sources
            {
                push_if_enabled(
                    &mut findings,
                    "decision_without_grounds",
                    "warn",
                    Some(n.id.clone()),
                    Some(n.case_id.clone()),
                    format!(
                        "Active decision #{} ([{}]) has no incoming causes/supports/depends_on grounds or @source citation",
                        n.id, n.kind
                    ),
                );
            }
            if n.maturity == "settled" && (n.status == "stale" || n.status == "falsified") {
                push_if_enabled(
                    &mut findings,
                    "settled_but_stale",
                    "warn",
                    Some(n.id.clone()),
                    Some(n.case_id.clone()),
                    format!(
                        "Settled node #{} ([{}]) currently has status '{}'; review or re-validate",
                        n.id, n.kind, n.status
                    ),
                );
            }
            if n.tier == "case"
                && n.class == "claim"
                && n.status == "active"
                && n.maturity != "draft"
                && grounds == 0
                && !n.has_sources
            {
                push_if_enabled(
                    &mut findings,
                    "claim_without_evidence",
                    "info",
                    Some(n.id.clone()),
                    Some(n.case_id.clone()),
                    format!(
                        "Non-draft claim #{} ([{}]) has no upstream grounding edges or @source citation",
                        n.id, n.kind
                    ),
                );
            }
            if n.tier == "case" && n.class == "outcome" && n.status != "falsified" && incident == 0
            {
                push_if_enabled(
                    &mut findings,
                    "outcome_orphan",
                    "info",
                    Some(n.id.clone()),
                    Some(n.case_id.clone()),
                    format!(
                        "Outcome #{} ([{}]) is disconnected from any upstream decision or evidence",
                        n.id, n.kind
                    ),
                );
            }
            if n.tier == "case"
                && n.class == "goal"
                && n.status == "active"
                && !has_goal_path_neighbor.contains(&n.id)
            {
                push_if_enabled(
                    &mut findings,
                    "goal_without_path",
                    "info",
                    Some(n.id.clone()),
                    Some(n.case_id.clone()),
                    format!(
                        "Active goal #{} ([{}]) has no connected option, decision, or claim path",
                        n.id, n.kind
                    ),
                );
            }
            if n.class == "principle"
                && n.status == "active"
                && incident == 0
                && !n.has_sources
                && !derived_principles.contains(&n.id)
            {
                push_if_enabled(
                    &mut findings,
                    "principle_without_derivation",
                    "info",
                    Some(n.id.clone()),
                    Some(n.case_id.clone()),
                    format!(
                        "Principle #{} ([{}]) has no linked case derivation or @source",
                        n.id, n.kind
                    ),
                );
            }
            if n.tier == "case" && n.class == "unclassified" {
                push_if_enabled(
                    &mut findings,
                    "unclassified_kind",
                    "info",
                    Some(n.id.clone()),
                    Some(n.case_id.clone()),
                    format!(
                        "Node #{} uses unknown kind [{}]; classify it in the active mode",
                        n.id, n.kind
                    ),
                );
            }
        }

        for e in &edges {
            if e.source_id == e.target_id {
                push_if_enabled(
                    &mut findings,
                    "self_loop_edge",
                    "warn",
                    Some(e.source_id.clone()),
                    (!e.case_id.is_empty()).then(|| e.case_id.clone()),
                    format!(
                        "Self-loop edge #{} -[{}]-> #{}",
                        e.source_id, e.relation, e.target_id
                    ),
                );
            }
            let src_class = class_by_id.get(&e.source_id).map(String::as_str);
            let dst_class = class_by_id.get(&e.target_id).map(String::as_str);
            if (e.relation == "CAUSES" || e.relation == "SUPPORTS")
                && src_class == Some("claim")
                && dst_class == Some("evidence")
            {
                push_if_enabled(
                    &mut findings,
                    "reversed_evidence_grounding",
                    "warn",
                    Some(e.source_id.clone()),
                    (!e.case_id.is_empty()).then(|| e.case_id.clone()),
                    format!(
                        "Reversed grounding edge: claim #{} -[{}]-> evidence #{} (evidence should support claim)",
                        e.source_id, e.relation, e.target_id
                    ),
                );
            }
            if e.relation == "FALSIFIES" && dst_class == Some("question") {
                push_if_enabled(
                    &mut findings,
                    "falsifies_question",
                    "warn",
                    Some(e.target_id.clone()),
                    (!e.case_id.is_empty()).then(|| e.case_id.clone()),
                    format!(
                        "Edge #{} falsifies question #{}; questions should be answered or superseded rather than falsified",
                        e.source_id, e.target_id
                    ),
                );
            }
        }

        findings.sort_by(|a, b| {
            let sev_rank = |s: &str| if s == "warn" { 0u8 } else { 1u8 };
            sev_rank(&a.severity)
                .cmp(&sev_rank(&b.severity))
                .then_with(|| a.code.cmp(&b.code))
                .then_with(|| a.case_id.cmp(&b.case_id))
                .then_with(|| a.node_id.cmp(&b.node_id))
        });
        Ok(findings)
    }

    pub fn source_citation_counts(&self) -> Result<BTreeMap<String, usize>> {
        let mut stmt = self.conn.prepare(
            "SELECT sources_json FROM nodes WHERE branch_id = 'main' AND sources_json != '[]'",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut counts: BTreeMap<String, usize> = BTreeMap::new();
        for row in rows {
            let raw_json = row?;
            let Ok(entries) = serde_json::from_str::<Vec<String>>(&raw_json) else {
                continue;
            };
            let mut seen_in_node: BTreeSet<String> = BTreeSet::new();
            for raw in entries {
                if let Some(rel) = normalize_source_citation_rel_path(&raw) {
                    if seen_in_node.insert(rel.clone()) {
                        *counts.entry(rel).or_insert(0) += 1;
                    }
                }
            }
        }
        Ok(counts)
    }
}
