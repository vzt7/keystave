use std::collections::{BTreeMap, BTreeSet, VecDeque};

use rusqlite::{params, OptionalExtension};

use crate::ast::normalize_node_id;
use crate::error::Result;
use crate::mode::{NodeClass, NodeMaturity};

use super::types::{
    EntityTrajectoryPoint, MatchedPrinciple, RecallRequest, RecallResponse, RecalledEdge,
    RecalledNode, RelatedCaseSummary,
};
use super::{compute_effective_status, is_visible_at_time, GraphDb, MAIN_BRANCH};

impl GraphDb {
    pub fn recall(&self, req: &RecallRequest) -> Result<RecallResponse> {
        let branch_id = if req.branch_id.is_empty() {
            MAIN_BRANCH
        } else {
            req.branch_id.as_str()
        };

        let mut seed_node_ids: BTreeSet<String> = BTreeSet::new();
        let mut entity_trajectories: BTreeMap<String, Vec<EntityTrajectoryPoint>> = BTreeMap::new();

        // 1. Entity lookup & trajectories (`@entity`)
        let mut entity_stmt = self.conn.prepare_cached(
            r#"
            SELECT n.case_id, n.id, n.kind, n.class, n.event_time, n.recorded_at, n.invalidated_at, n.status, n.content
            FROM node_entities ne
            JOIN nodes n ON n.id = ne.node_id AND n.branch_id = ne.branch_id
            WHERE ne.branch_id = ?1 AND ne.entity_name = ?2
            ORDER BY COALESCE(n.event_time, ''), n.line_number, n.id
            "#,
        )?;
        for raw_entity in &req.entities {
            let ent = raw_entity
                .trim()
                .trim_start_matches('@')
                .trim_start_matches('[')
                .trim_end_matches(']')
                .trim();
            if ent.is_empty() {
                continue;
            }
            let rows = entity_stmt.query_map(params![branch_id, ent], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, String>(8)?,
                ))
            })?;

            let mut points = Vec::new();
            for r in rows {
                let (
                    case_id,
                    node_id,
                    kind,
                    class_str,
                    event_time,
                    recorded_at,
                    invalidated_at,
                    status,
                    content,
                ) = r?;
                if !is_visible_at_time(
                    req.as_of_time.as_deref(),
                    event_time.as_deref(),
                    &recorded_at,
                ) {
                    continue;
                }
                let effective_status = compute_effective_status(
                    req.as_of_time.as_deref(),
                    &status,
                    invalidated_at.as_deref(),
                );
                let effective_inv = if effective_status == "falsified" {
                    invalidated_at
                } else {
                    None
                };
                seed_node_ids.insert(node_id.clone());
                points.push(EntityTrajectoryPoint {
                    project_id: None,
                    case_id,
                    node_id,
                    kind,
                    class: NodeClass::parse_any(&class_str),
                    event_time,
                    status: effective_status,
                    invalidated_at: effective_inv,
                    content,
                });
            }
            entity_trajectories.insert(ent.to_string(), points);
        }

        // 2. Query search (FTS5 trigram + substring token matching for CJK / short terms)
        let has_query = req
            .query
            .as_deref()
            .map(|q| !q.trim().is_empty())
            .unwrap_or(false);
        if let Some(ref q) = req.query {
            let trimmed_q = q.trim();
            if !trimmed_q.is_empty() {
                let terms: Vec<&str> = trimmed_q
                    .split(|c: char| c.is_whitespace() || c == ',' || c == '，' || c == '、')
                    .filter(|s| !s.is_empty())
                    .collect();

                for term in &terms {
                    let mut fts_hits = 0usize;
                    if term.chars().count() >= 3 {
                        let fts_escaped = format!("\"{}\"", term.replace('"', "\"\""));
                        if let Ok(mut stmt) = self.conn.prepare_cached(
                            "SELECT node_id FROM nodes_fts WHERE branch_id = ?1 AND nodes_fts MATCH ?2",
                        ) {
                            if let Ok(rows) =
                                stmt.query_map(params![branch_id, fts_escaped], |r| r.get::<_, String>(0))
                            {
                                for id in rows.flatten() {
                                    seed_node_ids.insert(id);
                                    fts_hits += 1;
                                }
                            }
                        }
                    }

                    if fts_hits == 0 {
                        let like_pat = format!("%{term}%");
                        let mut stmt = self.conn.prepare_cached(
                            r#"
                            SELECT id FROM nodes
                            WHERE branch_id = ?1 AND (content LIKE ?2 OR id LIKE ?2 OR case_id LIKE ?2 OR kind LIKE ?2)
                            UNION
                            SELECT node_id FROM node_entities
                            WHERE branch_id = ?1 AND entity_name LIKE ?2
                            UNION
                            SELECT n.id FROM nodes n
                            JOIN cases c ON c.case_id = n.case_id
                            WHERE n.branch_id = ?1 AND (c.title LIKE ?2 OR c.summary LIKE ?2 OR c.tags_json LIKE ?2)
                            "#,
                        )?;
                        let ids = stmt
                            .query_map(params![branch_id, like_pat], |r| r.get::<_, String>(0))?;
                        for id in ids {
                            seed_node_ids.insert(id?);
                        }
                    }
                }
            }
        }

        // 3. When neither `query` nor `entities` was specified, seed from `case_ids` / `tags` / `classes` (or all nodes)
        if !has_query && req.entities.is_empty() {
            for cid in &req.case_ids {
                let mut stmt = self
                    .conn
                    .prepare_cached("SELECT id FROM nodes WHERE branch_id = ?1 AND case_id = ?2")?;
                let ids = stmt.query_map(params![branch_id, cid], |r| r.get::<_, String>(0))?;
                for id in ids {
                    seed_node_ids.insert(id?);
                }
            }

            for tag in &req.tags {
                let pattern = format!("%\"{}\"%", tag.trim());
                let mut stmt = self.conn.prepare_cached(
                    r#"
                    SELECT n.id
                    FROM nodes n
                    JOIN cases c ON c.case_id = n.case_id
                    WHERE n.branch_id = ?1 AND c.tags_json LIKE ?2
                    "#,
                )?;
                let ids = stmt.query_map(params![branch_id, pattern], |r| r.get::<_, String>(0))?;
                for id in ids {
                    seed_node_ids.insert(id?);
                }
            }

            if seed_node_ids.is_empty() && !req.classes.is_empty() {
                for cls in &req.classes {
                    let mut stmt = self.conn.prepare_cached(
                        "SELECT id FROM nodes WHERE branch_id = ?1 AND tier = 'case' AND class = ?2",
                    )?;
                    let ids = stmt
                        .query_map(params![branch_id, cls.as_str()], |r| r.get::<_, String>(0))?;
                    for id in ids {
                        seed_node_ids.insert(id?);
                    }
                }
            }

            if seed_node_ids.is_empty()
                && req.case_ids.is_empty()
                && req.tags.is_empty()
                && req.classes.is_empty()
            {
                let mut stmt = self
                    .conn
                    .prepare_cached("SELECT id FROM nodes WHERE branch_id = ?1")?;
                let ids = stmt.query_map(params![branch_id], |r| r.get::<_, String>(0))?;
                for id in ids {
                    seed_node_ids.insert(id?);
                }
            }
        }

        // 4. Expand `hop_depth` hops across positive and negative edges in `branch_id`
        let mut visited_ids = seed_node_ids.clone();
        let mut queue: VecDeque<(String, usize)> =
            seed_node_ids.into_iter().map(|id| (id, 0)).collect();

        let mut hop_stmt = self.conn.prepare_cached(
            r#"
            SELECT target_id FROM edges WHERE branch_id = ?1 AND source_id = ?2
            UNION
            SELECT source_id FROM edges WHERE branch_id = ?1 AND target_id = ?2
            "#,
        )?;
        while let Some((curr_id, depth)) = queue.pop_front() {
            if depth >= req.hop_depth {
                continue;
            }
            let neighbors =
                hop_stmt.query_map(params![branch_id, curr_id], |r| r.get::<_, String>(0))?;
            for nb in neighbors {
                let nb_id = nb?;
                if visited_ids.insert(nb_id.clone()) {
                    queue.push_back((nb_id, depth + 1));
                }
            }
        }

        // 6. Fetch recalled nodes, separating Tier-3 `principles/*.md` rows from Tier-2 case nodes
        let mut recalled_nodes = Vec::new();
        let mut visible_node_ids = BTreeSet::new();
        let mut touched_case_ids = BTreeSet::new();
        let mut linked_principle_ids = BTreeSet::new();

        let mut node_stmt = self.conn.prepare_cached(
            r#"
            SELECT id, case_id, branch_id, tier, kind, class, maturity,
                   event_time, recorded_at, invalidated_at, status, is_folded, content, COALESCE(sources_json, '[]')
            FROM nodes
            WHERE branch_id = ?1 AND id = ?2
            "#,
        )?;
        let mut ent_stmt = self.conn.prepare_cached(
            "SELECT entity_name FROM node_entities WHERE branch_id = ?1 AND node_id = ?2 ORDER BY entity_name",
        )?;

        for node_id in &visited_ids {
            let row_opt = node_stmt
                .query_row(params![branch_id, node_id], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, String>(4)?,
                        row.get::<_, String>(5)?,
                        row.get::<_, String>(6)?,
                        row.get::<_, Option<String>>(7)?,
                        row.get::<_, String>(8)?,
                        row.get::<_, Option<String>>(9)?,
                        row.get::<_, String>(10)?,
                        row.get::<_, i64>(11)? != 0,
                        row.get::<_, String>(12)?,
                        row.get::<_, String>(13)?,
                    ))
                })
                .optional()?;

            if let Some((
                id,
                case_id,
                b_id,
                tier,
                kind,
                class_str,
                maturity_str,
                event_time,
                recorded_at,
                invalidated_at,
                status,
                is_folded,
                content,
                sources_json,
            )) = row_opt
            {
                // Tier-3 principle rows live in `principles` table and surface via `matched_principles`.
                // Tier-2 `class == 'principle'` rows inside `cases/*.md` are principle candidates and stay recalled!
                if tier == "principle" {
                    linked_principle_ids.insert(id);
                    continue;
                }

                let class = NodeClass::parse_any(&class_str);
                let maturity =
                    NodeMaturity::parse_opt(&maturity_str).unwrap_or(NodeMaturity::Working);

                if !req.classes.is_empty() && !req.classes.contains(&class) {
                    continue;
                }
                if !req.maturity.is_empty() && !req.maturity.contains(&maturity) {
                    continue;
                }

                if !is_visible_at_time(
                    req.as_of_time.as_deref(),
                    event_time.as_deref(),
                    &recorded_at,
                ) {
                    continue;
                }

                let effective_status = compute_effective_status(
                    req.as_of_time.as_deref(),
                    &status,
                    invalidated_at.as_deref(),
                );

                if is_folded
                    && !req.include_folded
                    && effective_status == "active"
                    && req.as_of_time.is_none()
                {
                    continue;
                }

                let entities: Vec<String> = ent_stmt
                    .query_map(params![branch_id, id], |r| r.get(0))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                let sources: Vec<String> = serde_json::from_str(&sources_json).unwrap_or_default();

                visible_node_ids.insert(id.clone());
                touched_case_ids.insert(case_id.clone());

                recalled_nodes.push(RecalledNode {
                    project_id: None,
                    id,
                    case_id,
                    branch_id: b_id,
                    kind,
                    class,
                    maturity,
                    is_principle_candidate: class == NodeClass::Principle,
                    event_time,
                    recorded_at,
                    invalidated_at: if effective_status == "falsified" {
                        invalidated_at
                    } else {
                        None
                    },
                    status: effective_status,
                    is_folded,
                    entities,
                    content,
                    sources,
                });
            }
        }

        if req.as_of_time.is_some() {
            let falsified_at_time: BTreeSet<String> = recalled_nodes
                .iter()
                .filter(|n| n.status == "falsified")
                .map(|n| n.id.clone())
                .collect();
            let mut stale_at_time = BTreeSet::new();
            for fid in &falsified_at_time {
                for dep in self.find_downstream_dependent_nodes(branch_id, fid)? {
                    stale_at_time.insert(dep);
                }
            }
            for node in &mut recalled_nodes {
                if node.status != "falsified" {
                    if stale_at_time.contains(&node.id) {
                        node.status = "stale".to_string();
                    } else {
                        node.status = "active".to_string();
                    }
                }
            }
        }

        // 7. Collect edges between visible nodes (or linking to principles)
        let mut recalled_edges = Vec::new();
        let mut edge_stmt = self.conn.prepare_cached(
            "SELECT source_id, target_id, polarity, relation FROM edges WHERE branch_id = ?1 AND source_id = ?2 ORDER BY target_id, relation",
        )?;
        for src_id in &visible_node_ids {
            let rows = edge_stmt.query_map(params![branch_id, src_id], |r| {
                Ok(RecalledEdge {
                    project_id: None,
                    source_id: r.get(0)?,
                    target_id: r.get(1)?,
                    polarity: r.get(2)?,
                    relation: r.get(3)?,
                })
            })?;
            for e in rows {
                let edge = e?;
                if visible_node_ids.contains(&edge.target_id)
                    || linked_principle_ids.contains(&edge.target_id)
                {
                    recalled_edges.push(edge);
                }
            }
        }

        // 8. Fetch related case summaries
        let mut related_cases = Vec::new();
        for cid in &touched_case_ids {
            if let Some(c) = self
                .conn
                .query_row(
                    "SELECT case_id, title, track, tags_json, status, summary FROM cases WHERE case_id = ?1",
                    params![cid],
                    |row| {
                        let tags_str: String = row.get(3)?;
                        let tags: Vec<String> = serde_json::from_str(&tags_str).unwrap_or_default();
                        Ok(RelatedCaseSummary {
                            project_id: None,
                            case_id: row.get(0)?,
                            title: row.get(1)?,
                            track: row.get(2)?,
                            tags,
                            status: row.get(4)?,
                            summary: row.get(5)?,
                        })
                    },
                )
                .optional()?
            {
                related_cases.push(c);
            }
        }

        // 9. Recall matched principles (`principles/*.md`)
        let mut matched_principles = Vec::new();
        if req.include_principles {
            let case_tag_set: BTreeSet<String> = related_cases
                .iter()
                .flat_map(|c| c.tags.iter().cloned())
                .chain(req.tags.iter().cloned())
                .collect();

            let mut p_stmt = self.conn.prepare(
                "SELECT id, kind, title, content, tags_json, derived_from_json FROM principles ORDER BY id",
            )?;
            let p_rows = p_stmt.query_map([], |row| {
                let tags_str: String = row.get(4)?;
                let df_str: String = row.get(5)?;
                Ok(MatchedPrinciple {
                    project_id: None,
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    title: row.get(2)?,
                    content: row.get(3)?,
                    tags: serde_json::from_str(&tags_str).unwrap_or_default(),
                    derived_from: serde_json::from_str(&df_str).unwrap_or_default(),
                })
            })?;

            let mut all_principles = Vec::new();
            for pr in p_rows {
                let p = pr?;
                let mut is_match = linked_principle_ids.contains(&p.id)
                    || p.derived_from.iter().any(|d| {
                        let clean_d = normalize_node_id(d);
                        touched_case_ids.contains(&clean_d) || visible_node_ids.contains(&clean_d)
                    })
                    || p.tags.iter().any(|t| case_tag_set.contains(t));

                if !is_match {
                    if let Some(ref q) = req.query {
                        for term in q
                            .split(|c: char| {
                                c.is_whitespace() || c == ',' || c == '，' || c == '、'
                            })
                            .filter(|s| !s.is_empty())
                        {
                            if p.title.contains(term)
                                || p.content.contains(term)
                                || p.tags.iter().any(|t| t.contains(term))
                            {
                                is_match = true;
                                break;
                            }
                        }
                    }
                }
                if is_match {
                    matched_principles.push(p.clone());
                }
                all_principles.push(p);
            }

            if matched_principles.is_empty() && !all_principles.is_empty() {
                matched_principles = all_principles;
            }
        }

        Ok(RecallResponse {
            project_id: None,
            searched_projects: Vec::new(),
            matched_principles,
            entity_trajectories,
            nodes: recalled_nodes,
            edges: recalled_edges,
            related_cases,
        })
    }
}
