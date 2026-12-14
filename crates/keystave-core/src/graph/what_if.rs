use rusqlite::{params, OptionalExtension};

use crate::ast::{normalize_node_id, ParsedWhatIfDoc, UpsertNodeInput};
use crate::clock::resolve_recorded_at;
use crate::error::{KeystaveError, Result};
use crate::mode::ModeSchema;

use super::types::{BranchWhatIfRequest, BranchWhatIfResponse};
use super::{GraphDb, DETERMINISTIC_EPOCH, MAIN_BRANCH};

fn lookup_case_fts_meta(tx: &rusqlite::Transaction<'_>, case_id: &str) -> (String, String, String) {
    tx.query_row(
        "SELECT title, summary, tags_json FROM cases WHERE case_id = ?1",
        params![case_id],
        |row| {
            let title: String = row.get(0)?;
            let summary: String = row.get(1)?;
            let tags_json: String = row.get(2)?;
            let tags_joined = serde_json::from_str::<Vec<String>>(&tags_json)
                .unwrap_or_default()
                .join(" ");
            Ok((title, summary, tags_joined))
        },
    )
    .optional()
    .ok()
    .flatten()
    .unwrap_or_default()
}

fn copy_case_fts_to_branch(
    tx: &rusqlite::Transaction<'_>,
    target_branch: &str,
    source_branch: &str,
    case_id: &str,
) -> Result<()> {
    tx.execute(
        r#"
        INSERT INTO nodes_fts (
            node_id, branch_id, case_id, kind, class, entities, tags, case_title, case_summary, content
        )
        SELECT node_id, ?1, case_id, kind, class, entities, tags, case_title, case_summary, content
        FROM nodes_fts
        WHERE branch_id = ?2 AND case_id = ?3
        "#,
        params![target_branch, source_branch, case_id],
    )?;
    tx.execute(
        r#"
        INSERT INTO nodes_fts_words (
            node_id, branch_id, case_id, kind, class, entities, tags, case_title, case_summary, content
        )
        SELECT node_id, ?1, case_id, kind, class, entities, tags, case_title, case_summary, content
        FROM nodes_fts_words
        WHERE branch_id = ?2 AND case_id = ?3
        "#,
        params![target_branch, source_branch, case_id],
    )?;
    Ok(())
}

impl GraphDb {
    pub fn what_if_branch_ids(&self) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT branch_id FROM branches WHERE branch_id != 'main' ORDER BY branch_id",
        )?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<std::result::Result<Vec<String>, _>>()?;
        Ok(rows)
    }

    pub fn forget_what_if_branch(&mut self, branch_id: &str) -> Result<bool> {
        if branch_id == MAIN_BRANCH || branch_id.trim().is_empty() {
            return Ok(false);
        }
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM nodes WHERE branch_id = ?1", params![branch_id])?;
        tx.execute("DELETE FROM edges WHERE branch_id = ?1", params![branch_id])?;
        tx.execute(
            "DELETE FROM node_entities WHERE branch_id = ?1",
            params![branch_id],
        )?;
        tx.execute(
            "DELETE FROM nodes_fts WHERE branch_id = ?1",
            params![branch_id],
        )?;
        tx.execute(
            "DELETE FROM nodes_fts_words WHERE branch_id = ?1",
            params![branch_id],
        )?;
        let deleted = tx.execute(
            "DELETE FROM branches WHERE branch_id = ?1",
            params![branch_id],
        )?;
        tx.commit()?;
        Ok(deleted > 0)
    }

    /// Materializes an incremental `.keystave/what-if/<slug>.md` document over the current `main`
    /// baseline in SQLite and recomputes downstream `falsified` / `stale` cascades.
    pub fn sync_what_if_doc(
        &mut self,
        doc: &ParsedWhatIfDoc,
        mode_schema: &ModeSchema,
    ) -> Result<()> {
        let branch_id = if doc.frontmatter.branch.starts_with("what-if/") {
            doc.frontmatter.branch.clone()
        } else {
            format!("what-if/{}", doc.frontmatter.branch.trim_start_matches('/'))
        };
        let pivot_id = normalize_node_id(&doc.frontmatter.pivot);
        let created_at = if doc.frontmatter.created_at.trim().is_empty() {
            DETERMINISTIC_EPOCH
        } else {
            doc.frontmatter.created_at.trim()
        };

        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM nodes WHERE branch_id = ?1", params![branch_id])?;
        tx.execute("DELETE FROM edges WHERE branch_id = ?1", params![branch_id])?;
        tx.execute(
            "DELETE FROM node_entities WHERE branch_id = ?1",
            params![branch_id],
        )?;
        tx.execute(
            "DELETE FROM nodes_fts WHERE branch_id = ?1",
            params![branch_id],
        )?;
        tx.execute(
            "DELETE FROM nodes_fts_words WHERE branch_id = ?1",
            params![branch_id],
        )?;

        tx.execute(
            r#"
            INSERT OR REPLACE INTO branches (branch_id, parent_branch_id, case_id, pivot_node_id, title, hypothesis, created_at)
            VALUES (?1, 'main', ?2, ?3, ?4, ?5, ?6)
            "#,
            params![
                branch_id,
                doc.frontmatter.case_id,
                pivot_id,
                doc.frontmatter.title,
                doc.frontmatter.hypothesis,
                created_at,
            ],
        )?;

        tx.execute(
            r#"
            INSERT OR REPLACE INTO nodes (
                id, branch_id, case_id, tier, kind, class, maturity, rank,
                event_time, recorded_at, invalidated_at, revalidated_at, status, is_folded,
                content, section_heading, line_number, sources_json,
                layout_x, layout_y, layout_z
            )
            SELECT
                id, ?1, case_id, tier, kind, class, maturity, rank,
                event_time, recorded_at, invalidated_at, revalidated_at, status, is_folded,
                content, section_heading, line_number, COALESCE(sources_json, '[]'),
                layout_x, layout_y, 15.0
            FROM nodes
            WHERE branch_id = 'main' AND case_id = ?2 AND tier = 'case'
            "#,
            params![branch_id, doc.frontmatter.case_id],
        )?;

        tx.execute(
            r#"
            INSERT OR REPLACE INTO edges (source_id, target_id, branch_id, case_id, polarity, relation, created_at)
            SELECT source_id, target_id, ?1, case_id, polarity, relation, created_at
            FROM edges
            WHERE branch_id = 'main' AND case_id = ?2
            "#,
            params![branch_id, doc.frontmatter.case_id],
        )?;

        tx.execute(
            r#"
            INSERT OR REPLACE INTO node_entities (node_id, branch_id, entity_name, case_id, event_time)
            SELECT node_id, ?1, entity_name, case_id, event_time
            FROM node_entities
            WHERE branch_id = 'main' AND case_id = ?2
            "#,
            params![branch_id, doc.frontmatter.case_id],
        )?;

        copy_case_fts_to_branch(&tx, &branch_id, MAIN_BRANCH, &doc.frontmatter.case_id)?;
        let (case_title, case_summary, case_tags) =
            lookup_case_fts_meta(&tx, &doc.frontmatter.case_id);

        for (idx, ast_node) in doc.nodes.iter().enumerate() {
            let clean_id = normalize_node_id(&ast_node.id);
            tx.execute(
                "DELETE FROM edges WHERE branch_id = ?1 AND target_id = ?2 AND relation IN ('CAUSES', 'SUPPORTS')",
                params![branch_id, clean_id],
            )?;
            tx.execute(
                "DELETE FROM edges WHERE branch_id = ?1 AND source_id = ?2 AND relation IN ('DEPENDS_ON', 'LINKS', 'FALSIFIES', 'SUPERSEDES')",
                params![branch_id, clean_id],
            )?;
            tx.execute(
                "DELETE FROM node_entities WHERE branch_id = ?1 AND node_id = ?2",
                params![branch_id, clean_id],
            )?;
            tx.execute(
                "DELETE FROM nodes_fts WHERE branch_id = ?1 AND node_id = ?2",
                params![branch_id, clean_id],
            )?;
            tx.execute(
                "DELETE FROM nodes_fts_words WHERE branch_id = ?1 AND node_id = ?2",
                params![branch_id, clean_id],
            )?;
            Self::insert_ast_node_in_tx(
                &tx,
                &doc.frontmatter.case_id,
                &branch_id,
                &case_tags,
                &case_title,
                &case_summary,
                100 + idx,
                ast_node,
                mode_schema,
            )?;
        }

        tx.commit()?;
        self.reset_what_if_branch_statuses_to_baseline(&branch_id)?;
        self.recompute_falsification_cascades(&branch_id)?;
        Ok(())
    }

    pub fn branch_what_if(
        &mut self,
        req: &BranchWhatIfRequest,
        mode_schema: &ModeSchema,
    ) -> Result<BranchWhatIfResponse> {
        let branch_id = if req.branch_id.starts_with("what-if/") {
            req.branch_id.clone()
        } else {
            format!("what-if/{}", req.branch_id.trim_start_matches('/'))
        };
        let parent_branch = if req.parent_branch_id.is_empty() {
            MAIN_BRANCH.to_string()
        } else {
            req.parent_branch_id.clone()
        };
        let pivot_id = normalize_node_id(&req.pivot_node_id);

        let tx = self.conn.transaction()?;
        tx.execute(
            r#"
            INSERT OR REPLACE INTO branches (branch_id, parent_branch_id, case_id, pivot_node_id, title, hypothesis, created_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
            "#,
            params![
                branch_id,
                parent_branch,
                req.case_id,
                pivot_id,
                req.title,
                req.hypothesis,
                DETERMINISTIC_EPOCH,
            ],
        )?;

        tx.execute(
            r#"
            INSERT OR REPLACE INTO nodes (
                id, branch_id, case_id, tier, kind, class, maturity, rank,
                event_time, recorded_at, invalidated_at, revalidated_at, status, is_folded,
                content, section_heading, line_number, sources_json,
                layout_x, layout_y, layout_z
            )
            SELECT
                id, ?1, case_id, tier, kind, class, maturity, rank,
                event_time, recorded_at, invalidated_at, revalidated_at, status, is_folded,
                content, section_heading, line_number, COALESCE(sources_json, '[]'),
                layout_x, layout_y, 15.0
            FROM nodes
            WHERE branch_id = ?2 AND case_id = ?3 AND tier = 'case'
            "#,
            params![branch_id, parent_branch, req.case_id],
        )?;

        tx.execute(
            r#"
            INSERT OR REPLACE INTO edges (source_id, target_id, branch_id, case_id, polarity, relation, created_at)
            SELECT source_id, target_id, ?1, case_id, polarity, relation, created_at
            FROM edges
            WHERE branch_id = ?2 AND case_id = ?3
            "#,
            params![branch_id, parent_branch, req.case_id],
        )?;

        tx.execute(
            r#"
            INSERT OR REPLACE INTO node_entities (node_id, branch_id, entity_name, case_id, event_time)
            SELECT node_id, ?1, entity_name, case_id, event_time
            FROM node_entities
            WHERE branch_id = ?2 AND case_id = ?3
            "#,
            params![branch_id, parent_branch, req.case_id],
        )?;

        tx.execute(
            "DELETE FROM nodes_fts WHERE branch_id = ?1",
            params![branch_id],
        )?;
        tx.execute(
            "DELETE FROM nodes_fts_words WHERE branch_id = ?1",
            params![branch_id],
        )?;
        copy_case_fts_to_branch(&tx, &branch_id, &parent_branch, &req.case_id)?;
        let (case_title, case_summary, case_tags) = lookup_case_fts_meta(&tx, &req.case_id);

        let mut inserted_ids = Vec::new();
        for (idx, mut input) in req.nodes.iter().cloned().enumerate() {
            input.recorded_at = resolve_recorded_at(input.recorded_at.take(), None);
            let resolved = mode_schema.resolve_kind(&input.kind);
            let ast_node = input.into_ast_node(resolved.maturity_default, None);
            inserted_ids.push(ast_node.id.clone());
            tx.execute(
                "DELETE FROM nodes_fts WHERE branch_id = ?1 AND node_id = ?2",
                params![branch_id, ast_node.id],
            )?;
            tx.execute(
                "DELETE FROM nodes_fts_words WHERE branch_id = ?1 AND node_id = ?2",
                params![branch_id, ast_node.id],
            )?;
            Self::insert_ast_node_in_tx(
                &tx,
                &req.case_id,
                &branch_id,
                &case_tags,
                &case_title,
                &case_summary,
                100 + idx,
                &ast_node,
                mode_schema,
            )?;
        }

        tx.commit()?;
        self.recompute_falsification_cascades(&branch_id)?;

        Ok(BranchWhatIfResponse {
            branch_id,
            parent_branch_id: parent_branch,
            pivot_node_id: pivot_id,
            inserted_node_ids: inserted_ids,
        })
    }

    pub(super) fn reset_what_if_branch_statuses_to_baseline(&self, branch_id: &str) -> Result<()> {
        if branch_id == MAIN_BRANCH || branch_id.trim().is_empty() {
            return Ok(());
        }
        self.conn.execute(
            r#"
            UPDATE nodes
            SET status = COALESCE(
                (SELECT m.status FROM nodes m WHERE m.branch_id = 'main' AND m.id = nodes.id),
                CASE WHEN nodes.invalidated_at IS NOT NULL THEN 'falsified' ELSE 'active' END
            )
            WHERE branch_id = ?1
            "#,
            params![branch_id],
        )?;
        Ok(())
    }

    pub fn upsert_what_if_node(
        &mut self,
        branch_id_raw: &str,
        case_id: &str,
        mut input: UpsertNodeInput,
        mode_schema: &ModeSchema,
    ) -> Result<String> {
        let trimmed = branch_id_raw.trim();
        if trimmed.is_empty() || trimmed == MAIN_BRANCH {
            return Err(KeystaveError::InvalidInput(
                "upsert_what_if_node requires a non-main what-if/* branch".to_string(),
            ));
        }
        let branch_id = if trimmed.starts_with("what-if/") {
            trimmed.to_string()
        } else {
            format!("what-if/{}", trimmed.trim_start_matches('/'))
        };

        let mut clean_id = normalize_node_id(&input.id);
        if clean_id.is_empty() {
            let next_seq: usize = self
                .conn
                .query_row(
                    "SELECT COUNT(*) FROM nodes WHERE branch_id = ?1",
                    params![branch_id],
                    |r| r.get(0),
                )
                .unwrap_or(0)
                + 1;
            clean_id = format!("w-step-{next_seq:02}");
        }
        let collides_with_main: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM nodes WHERE branch_id = 'main' AND id = ?1)",
            params![clean_id],
            |r| r.get(0),
        )?;
        if collides_with_main {
            clean_id = format!("w-{clean_id}");
        }
        input.id = clean_id.clone();

        let existing_recorded: Option<Option<String>> = self
            .conn
            .query_row(
                "SELECT recorded_at FROM nodes WHERE branch_id = ?1 AND id = ?2",
                params![branch_id, clean_id],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .map(|rec| (rec != DETERMINISTIC_EPOCH).then_some(rec));
        input.recorded_at = resolve_recorded_at(input.recorded_at.take(), existing_recorded);

        let existing_line: Option<i64> = self
            .conn
            .query_row(
                "SELECT line_number FROM nodes WHERE branch_id = ?1 AND id = ?2",
                params![branch_id, clean_id],
                |r| r.get(0),
            )
            .optional()?;
        let line_no = if let Some(ln) = existing_line {
            ln.max(100) as usize
        } else {
            let max_ln: i64 = self
                .conn
                .query_row(
                    "SELECT COALESCE(MAX(line_number), 99) FROM nodes WHERE branch_id = ?1",
                    params![branch_id],
                    |r| r.get(0),
                )
                .unwrap_or(99);
            (max_ln.max(99) + 1) as usize
        };

        let resolved = mode_schema.resolve_kind(&input.kind);
        let ast_node = input.into_ast_node(resolved.maturity_default, None);

        let tx = self.conn.transaction()?;
        tx.execute(
            r#"
            INSERT OR IGNORE INTO branches (branch_id, parent_branch_id, pivot_node_id, title, hypothesis, created_at)
            VALUES (?1, 'main', NULL, ?2, '', ?3)
            "#,
            params![
                branch_id,
                branch_id.trim_start_matches("what-if/"),
                DETERMINISTIC_EPOCH,
            ],
        )?;
        tx.execute(
            "DELETE FROM edges WHERE branch_id = ?1 AND target_id = ?2 AND relation IN ('CAUSES', 'SUPPORTS')",
            params![branch_id, clean_id],
        )?;
        tx.execute(
            "DELETE FROM edges WHERE branch_id = ?1 AND source_id = ?2 AND relation IN ('DEPENDS_ON', 'LINKS', 'FALSIFIES', 'SUPERSEDES')",
            params![branch_id, clean_id],
        )?;
        tx.execute(
            "DELETE FROM node_entities WHERE branch_id = ?1 AND node_id = ?2",
            params![branch_id, clean_id],
        )?;
        tx.execute(
            "DELETE FROM nodes_fts WHERE branch_id = ?1 AND node_id = ?2",
            params![branch_id, clean_id],
        )?;
        tx.execute(
            "DELETE FROM nodes_fts_words WHERE branch_id = ?1 AND node_id = ?2",
            params![branch_id, clean_id],
        )?;
        let (case_title, case_summary, case_tags) = lookup_case_fts_meta(&tx, case_id);

        Self::insert_ast_node_in_tx(
            &tx,
            case_id,
            &branch_id,
            &case_tags,
            &case_title,
            &case_summary,
            line_no,
            &ast_node,
            mode_schema,
        )?;
        tx.commit()?;

        self.reset_what_if_branch_statuses_to_baseline(&branch_id)?;
        self.recompute_falsification_cascades(&branch_id)?;
        Ok(clean_id)
    }

    pub fn delete_what_if_node(&mut self, branch_id_raw: &str, node_id_raw: &str) -> Result<bool> {
        let trimmed = branch_id_raw.trim();
        if trimmed.is_empty() || trimmed == MAIN_BRANCH {
            return Err(KeystaveError::InvalidInput(
                "delete_what_if_node requires a non-main what-if/* branch".to_string(),
            ));
        }
        let branch_id = if trimmed.starts_with("what-if/") {
            trimmed.to_string()
        } else {
            format!("what-if/{}", trimmed.trim_start_matches('/'))
        };
        let clean_id = normalize_node_id(node_id_raw);
        if clean_id.is_empty() {
            return Ok(false);
        }
        let exists_on_main: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM nodes WHERE branch_id = 'main' AND id = ?1)",
            params![clean_id],
            |r| r.get(0),
        )?;
        if exists_on_main {
            return Err(KeystaveError::InvalidInput(format!(
                "Cannot delete baseline mainline node #{clean_id} from sandbox branch"
            )));
        }

        let tx = self.conn.transaction()?;
        let deleted = tx.execute(
            "DELETE FROM nodes WHERE branch_id = ?1 AND id = ?2",
            params![branch_id, clean_id],
        )?;
        tx.execute(
            "DELETE FROM edges WHERE branch_id = ?1 AND (source_id = ?2 OR target_id = ?2)",
            params![branch_id, clean_id],
        )?;
        tx.execute(
            "DELETE FROM node_entities WHERE branch_id = ?1 AND node_id = ?2",
            params![branch_id, clean_id],
        )?;
        tx.execute(
            "DELETE FROM nodes_fts WHERE branch_id = ?1 AND node_id = ?2",
            params![branch_id, clean_id],
        )?;
        tx.execute(
            "DELETE FROM nodes_fts_words WHERE branch_id = ?1 AND node_id = ?2",
            params![branch_id, clean_id],
        )?;
        tx.commit()?;

        self.reset_what_if_branch_statuses_to_baseline(&branch_id)?;
        self.recompute_falsification_cascades(&branch_id)?;
        Ok(deleted > 0)
    }
}
