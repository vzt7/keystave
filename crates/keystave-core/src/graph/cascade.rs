use std::collections::{BTreeSet, VecDeque};

use rusqlite::{params, OptionalExtension};

use crate::ast::normalize_node_id;
use crate::error::{KeystaveError, Result};
use crate::mode::{NodeClass, NodeMaturity};

use super::types::{
    InvalidateRequest, InvalidateResponse, RecalledNode, RevalidateRequest, RevalidateResponse,
};
use super::{
    compute_effective_status, is_visible_at_time, GraphDb, DETERMINISTIC_EPOCH, MAIN_BRANCH,
};

impl GraphDb {
    pub fn recompute_falsification_cascades(&self, branch_id: &str) -> Result<()> {
        let mut stmt = self.conn.prepare(
            r#"
            SELECT DISTINCT n.id
            FROM nodes n
            WHERE n.branch_id = ?1 AND n.status = 'falsified'
            UNION
            SELECT DISTINCT e.target_id
            FROM edges e
            WHERE e.branch_id = ?1 AND e.polarity = 'negative'
            "#,
        )?;
        let falsified_ids: Vec<String> = stmt
            .query_map(params![branch_id], |row| row.get(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        for fid in falsified_ids {
            let downstream = self.find_unrevalidated_downstream_nodes(branch_id, &fid)?;
            self.conn.execute(
                "UPDATE nodes SET status = 'falsified', revalidated_at = NULL WHERE branch_id = ?1 AND id = ?2",
                params![branch_id, fid],
            )?;
            for dep_id in downstream {
                if dep_id != fid {
                    self.conn.execute(
                        "UPDATE nodes SET status = 'stale' WHERE branch_id = ?1 AND id = ?2 AND status = 'active' AND revalidated_at IS NULL",
                        params![branch_id, dep_id],
                    )?;
                }
            }
        }
        Ok(())
    }

    pub(super) fn find_unrevalidated_downstream_nodes(
        &self,
        branch_id: &str,
        target_id: &str,
    ) -> Result<Vec<String>> {
        let norm_target = normalize_node_id(target_id);
        let mut stmt = self.conn.prepare(
            r#"
            WITH RECURSIVE downstream_chain(node_id) AS (
                SELECT ?1
                UNION
                SELECT
                    CASE
                        WHEN e.relation IN ('CAUSES', 'SUPPORTS') THEN e.target_id
                        WHEN e.relation = 'DEPENDS_ON' THEN e.source_id
                    END AS next_node_id
                FROM edges e
                JOIN downstream_chain dc ON (
                    (e.relation IN ('CAUSES', 'SUPPORTS') AND e.source_id = dc.node_id)
                    OR (e.relation = 'DEPENDS_ON' AND e.target_id = dc.node_id)
                )
                JOIN nodes n_next ON n_next.branch_id = e.branch_id AND n_next.id = (
                    CASE
                        WHEN e.relation IN ('CAUSES', 'SUPPORTS') THEN e.target_id
                        WHEN e.relation = 'DEPENDS_ON' THEN e.source_id
                    END
                )
                WHERE e.branch_id = ?2
                  AND e.polarity = 'positive'
                  AND NOT (n_next.status = 'active' AND n_next.revalidated_at IS NOT NULL)
            )
            SELECT node_id FROM downstream_chain WHERE node_id != ?1 ORDER BY node_id
            "#,
        )?;

        let rows = stmt
            .query_map(params![norm_target, branch_id], |row| row.get(0))?
            .collect::<std::result::Result<Vec<String>, _>>()?;
        Ok(rows)
    }

    /// Bi-temporal variant of [`Self::find_unrevalidated_downstream_nodes`] evaluated at `as_of_time`.
    /// Only traverses intermediate/downstream nodes visible at `as_of_time` (per `recorded_at` and
    /// `event_time`) and stops at any node that had already been revalidated by `as_of_time` while
    /// not itself falsified at `as_of_time`.
    pub(super) fn find_unrevalidated_downstream_nodes_as_of(
        &self,
        branch_id: &str,
        target_id: &str,
        as_of_time: &str,
    ) -> Result<Vec<String>> {
        let norm_target = normalize_node_id(target_id);
        let mut stmt = self.conn.prepare_cached(
            r#"
            WITH RECURSIVE downstream_chain(node_id) AS (
                SELECT ?1
                UNION
                SELECT
                    CASE
                        WHEN e.relation IN ('CAUSES', 'SUPPORTS') THEN e.target_id
                        WHEN e.relation = 'DEPENDS_ON' THEN e.source_id
                    END AS next_node_id
                FROM edges e
                JOIN downstream_chain dc ON (
                    (e.relation IN ('CAUSES', 'SUPPORTS') AND e.source_id = dc.node_id)
                    OR (e.relation = 'DEPENDS_ON' AND e.target_id = dc.node_id)
                )
                JOIN nodes n_next ON n_next.branch_id = e.branch_id AND n_next.id = (
                    CASE
                        WHEN e.relation IN ('CAUSES', 'SUPPORTS') THEN e.target_id
                        WHEN e.relation = 'DEPENDS_ON' THEN e.source_id
                    END
                )
                WHERE e.branch_id = ?2
                  AND e.polarity = 'positive'
                  AND (n_next.recorded_at = ?4 OR n_next.recorded_at <= ?3)
                  AND (n_next.event_time IS NULL OR n_next.event_time = '' OR n_next.event_time <= ?3)
                  AND NOT (
                      (n_next.invalidated_at IS NULL OR n_next.invalidated_at = '' OR n_next.invalidated_at > ?3)
                      AND n_next.revalidated_at IS NOT NULL
                      AND (n_next.revalidated_at = '' OR n_next.revalidated_at <= ?3)
                  )
            )
            SELECT node_id FROM downstream_chain WHERE node_id != ?1 ORDER BY node_id
            "#,
        )?;

        let rows = stmt
            .query_map(
                params![norm_target, branch_id, as_of_time, DETERMINISTIC_EPOCH],
                |row| row.get(0),
            )?
            .collect::<std::result::Result<Vec<String>, _>>()?;
        Ok(rows)
    }

    pub fn find_downstream_dependent_nodes(
        &self,
        branch_id: &str,
        target_id: &str,
    ) -> Result<Vec<String>> {
        let norm_target = normalize_node_id(target_id);
        let mut stmt = self.conn.prepare(
            r#"
            WITH RECURSIVE downstream_chain(node_id) AS (
                SELECT ?1
                UNION
                SELECT
                    CASE
                        WHEN e.relation IN ('CAUSES', 'SUPPORTS') THEN e.target_id
                        WHEN e.relation = 'DEPENDS_ON' THEN e.source_id
                    END AS next_node_id
                FROM edges e
                JOIN downstream_chain dc ON (
                    (e.relation IN ('CAUSES', 'SUPPORTS') AND e.source_id = dc.node_id)
                    OR (e.relation = 'DEPENDS_ON' AND e.target_id = dc.node_id)
                )
                WHERE e.branch_id = ?2
                  AND e.polarity = 'positive'
            )
            SELECT node_id FROM downstream_chain WHERE node_id != ?1 ORDER BY node_id
            "#,
        )?;

        let rows = stmt
            .query_map(params![norm_target, branch_id], |row| row.get(0))?
            .collect::<std::result::Result<Vec<String>, _>>()?;
        Ok(rows)
    }

    /// Traverses upstream positive support edges (`CAUSES`, `SUPPORTS`, `DEPENDS_ON`) up to 16 hops
    /// to return the grounding chain behind a `decision` or `claim` node.
    pub fn grounds_of(&self, branch_id: &str, target_node_id: &str) -> Result<Vec<RecalledNode>> {
        let b_id = if branch_id.trim().is_empty() {
            MAIN_BRANCH
        } else {
            branch_id.trim()
        };
        let root_id = normalize_node_id(target_node_id);
        let mut visited: BTreeSet<String> = BTreeSet::new();
        visited.insert(root_id.clone());
        let mut queue: VecDeque<(String, usize)> = VecDeque::from([(root_id.clone(), 0)]);

        let mut up_stmt = self.conn.prepare_cached(
            r#"
            SELECT source_id FROM edges
            WHERE branch_id = ?1 AND target_id = ?2 AND relation IN ('CAUSES', 'SUPPORTS')
            UNION
            SELECT target_id FROM edges
            WHERE branch_id = ?1 AND source_id = ?2 AND relation = 'DEPENDS_ON'
            "#,
        )?;

        let mut upstream_ids = Vec::new();
        while let Some((curr, depth)) = queue.pop_front() {
            if depth >= 16 {
                continue;
            }
            let parents = up_stmt.query_map(params![b_id, curr], |r| r.get::<_, String>(0))?;
            for p in parents {
                let pid = p?;
                if visited.insert(pid.clone()) {
                    upstream_ids.push(pid.clone());
                    queue.push_back((pid, depth + 1));
                }
            }
        }

        let mut out = Vec::new();
        for uid in upstream_ids {
            if let Some(node) = self.fetch_recalled_node_by_id(b_id, &uid, None, true)? {
                out.push(node);
            }
        }
        out.sort_by(|a, b| {
            a.class
                .default_rank()
                .cmp(&b.class.default_rank())
                .then_with(|| a.event_time.cmp(&b.event_time))
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(out)
    }

    pub(super) fn fetch_recalled_node_by_id(
        &self,
        branch_id: &str,
        node_id: &str,
        as_of_time: Option<&str>,
        include_folded: bool,
    ) -> Result<Option<RecalledNode>> {
        let row_opt = self
            .conn
            .prepare_cached(
                r#"
                SELECT id, case_id, branch_id, tier, kind, class, maturity,
                       event_time, recorded_at, invalidated_at, status, is_folded, content, COALESCE(sources_json, '[]')
                FROM nodes
                WHERE branch_id = ?1 AND id = ?2
                "#,
            )?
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

        let Some((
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
        else {
            return Ok(None);
        };

        if tier == "principle" {
            return Ok(None);
        }

        if !is_visible_at_time(as_of_time, event_time.as_deref(), &recorded_at) {
            return Ok(None);
        }

        let effective_status =
            compute_effective_status(as_of_time, &status, invalidated_at.as_deref());

        if is_folded && !include_folded && effective_status == "active" && as_of_time.is_none() {
            return Ok(None);
        }

        let mut ent_stmt = self.conn.prepare_cached(
            "SELECT entity_name FROM node_entities WHERE branch_id = ?1 AND node_id = ?2 ORDER BY entity_name",
        )?;
        let entities: Vec<String> = ent_stmt
            .query_map(params![branch_id, id], |r| r.get(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let sources: Vec<String> = serde_json::from_str(&sources_json).unwrap_or_default();
        let class = NodeClass::parse_any(&class_str);
        let maturity = NodeMaturity::parse_opt(&maturity_str).unwrap_or(NodeMaturity::Working);

        Ok(Some(RecalledNode {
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
        }))
    }

    pub fn invalidate_node(&mut self, req: &InvalidateRequest) -> Result<InvalidateResponse> {
        let target_id = normalize_node_id(&req.target_node_id);
        let invalidated_at = req
            .invalidated_at
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(crate::clock::local_today);

        let exists: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM nodes WHERE id = ?1 AND branch_id = ?2)",
            params![target_id, req.branch_id],
            |row| row.get(0),
        )?;
        if !exists {
            return Err(KeystaveError::NodeNotFound(target_id));
        }

        let downstream = self.find_downstream_dependent_nodes(&req.branch_id, &target_id)?;

        let tx = self.conn.savepoint()?;
        tx.execute(
            "UPDATE nodes SET status = 'falsified', invalidated_at = ?1, revalidated_at = NULL WHERE id = ?2 AND branch_id = ?3",
            params![invalidated_at, target_id, req.branch_id],
        )?;

        if let Some(ref by_raw) = req.falsified_by_node_id {
            let by_id = normalize_node_id(by_raw);
            if !by_id.is_empty() {
                tx.execute(
                    r#"
                    INSERT OR REPLACE INTO edges (source_id, target_id, branch_id, case_id, polarity, relation, created_at)
                    VALUES (?1, ?2, ?3, ?4, 'negative', 'FALSIFIES', ?5)
                    "#,
                    params![
                        by_id,
                        target_id,
                        req.branch_id,
                        req.case_id,
                        DETERMINISTIC_EPOCH
                    ],
                )?;
            }
        }

        for dep_id in &downstream {
            tx.execute(
                "UPDATE nodes SET status = 'stale', revalidated_at = NULL WHERE id = ?1 AND branch_id = ?2 AND status = 'active'",
                params![dep_id, req.branch_id],
            )?;
        }
        Self::mark_what_if_dirty(&tx, &req.branch_id)?;
        tx.commit()?;

        Ok(InvalidateResponse {
            case_id: req.case_id.clone(),
            branch_id: req.branch_id.clone(),
            falsified_node: format!("#{target_id} (falsified @{invalidated_at})"),
            target_node_id: target_id,
            invalidated_at,
            stale_downstream_nodes: downstream,
        })
    }

    pub fn revalidate_node(&mut self, req: &RevalidateRequest) -> Result<RevalidateResponse> {
        let target_id = normalize_node_id(&req.target_node_id);
        let branch_id = if req.branch_id.trim().is_empty() {
            MAIN_BRANCH.to_string()
        } else {
            req.branch_id.trim().to_string()
        };
        let revalidated_at = req
            .revalidated_at
            .as_deref()
            .map(str::trim)
            .map(|s| s.trim_start_matches('@').trim())
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(crate::clock::local_today);

        let exists: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM nodes WHERE id = ?1 AND branch_id = ?2)",
            params![target_id, branch_id],
            |row| row.get(0),
        )?;
        if !exists {
            return Err(KeystaveError::NodeNotFound(target_id));
        }

        let candidate_downstream = self.find_downstream_dependent_nodes(&branch_id, &target_id)?;

        let tx = self.conn.savepoint()?;
        tx.execute(
            "UPDATE nodes SET status = 'active', invalidated_at = NULL, revalidated_at = ?1 WHERE id = ?2 AND branch_id = ?3",
            params![revalidated_at, target_id, branch_id],
        )?;
        for dep_id in &candidate_downstream {
            tx.execute(
                "UPDATE nodes SET status = 'active' WHERE id = ?1 AND branch_id = ?2 AND status = 'stale'",
                params![dep_id, branch_id],
            )?;
        }
        Self::mark_what_if_dirty(&tx, &branch_id)?;
        tx.commit()?;

        self.recompute_falsification_cascades(&branch_id)?;

        let mut cleared_downstream_nodes = Vec::new();
        for dep_id in candidate_downstream {
            let status: Option<String> = self
                .conn
                .query_row(
                    "SELECT status FROM nodes WHERE id = ?1 AND branch_id = ?2",
                    params![dep_id, branch_id],
                    |r| r.get(0),
                )
                .optional()?;
            if status.as_deref() == Some("active") {
                cleared_downstream_nodes.push(dep_id);
            }
        }

        Ok(RevalidateResponse {
            case_id: req.case_id.clone(),
            branch_id,
            target_node_id: target_id,
            revalidated_at,
            cleared_downstream_nodes,
        })
    }
}
