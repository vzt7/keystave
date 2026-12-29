use std::collections::{btree_map::Entry, BTreeMap};

use rusqlite::{params, OptionalExtension};

use crate::ast::{normalize_node_id, ParsedWhatIfDoc, UpsertNodeInput};
use crate::clock::resolve_recorded_at;
use crate::error::{KeystaveError, Result};
use crate::mode::ModeSchema;

use super::types::{BranchWhatIfRequest, BranchWhatIfResponse};
use super::{GraphDb, DETERMINISTIC_EPOCH, MAIN_BRANCH};

fn lookup_case_fts_meta(tx: &rusqlite::Connection, case_id: &str) -> (String, String, String) {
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
    tx: &rusqlite::Connection,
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
    fn mode_projection_hash(schema: &ModeSchema) -> Result<blake3::Hash> {
        Ok(blake3::hash(&serde_json::to_vec(&(
            schema.schema,
            &schema.id,
            &schema.classes,
            &schema.kinds,
            &schema.visual,
        ))?))
    }

    pub(super) fn record_mode_projection(
        conn: &rusqlite::Connection,
        schema: &ModeSchema,
    ) -> Result<()> {
        conn.execute(
            "UPDATE branches SET projection_hash = ?1 WHERE branch_id = 'main'",
            [Self::mode_projection_hash(schema)?.as_bytes()],
        )?;
        Ok(())
    }

    // A direct graph mutation has no corresponding file hash. The next sync
    // must consult Markdown even if the file itself has not changed.
    pub(super) fn mark_what_if_dirty(conn: &rusqlite::Connection, branch: &str) -> Result<()> {
        if branch != MAIN_BRANCH {
            conn.execute(
                "UPDATE branches SET projection_hash = NULL WHERE branch_id = ?1",
                [branch],
            )?;
        }
        Ok(())
    }

    fn projection_matches(&self, branch_id: &str, hash: &blake3::Hash) -> Result<bool> {
        Ok(self.conn.prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM branches WHERE branch_id = ?1 AND projection_hash = ?2 AND (branch_id='main' OR generation_id != ''))",
        )?.query_row(params![branch_id, hash.as_bytes()], |row| row.get(0))?)
    }

    fn case_projection_hash(&self, case_id: &str) -> Result<blake3::Hash> {
        let mut hash = blake3::Hasher::new();
        let content_hash: Option<String> = self
            .conn
            .prepare_cached("SELECT content_hash FROM cases WHERE case_id = ?1")?
            .query_row([case_id], |row| row.get(0))
            .optional()?;
        hash.update(content_hash.as_deref().unwrap_or_default().as_bytes());
        // A source correction can change inherited links without touching the case.
        let mut links = self.conn.prepare_cached(
            "SELECT cause,effect FROM cause_proofs
            WHERE case_id=?1 AND blocked!=0 ORDER BY cause,effect",
        )?;
        let mut rows = links.query([case_id])?;
        while let Some(row) = rows.next()? {
            hash.update(&serde_json::to_vec(&(
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
            ))?);
        }
        // Cross-case cascades change statuses without changing this case's Markdown.
        let mut stmt = self.conn.prepare_cached(
            "SELECT id, status, invalidated_at, revalidated_at FROM nodes
             WHERE case_id = ?1 AND branch_id = 'main' AND tier = 'case'
             AND (status != 'active' OR invalidated_at IS NOT NULL OR revalidated_at IS NOT NULL)
             ORDER BY id",
        )?;
        let mut rows = stmt.query([case_id])?;
        while let Some(row) = rows.next()? {
            hash.update(&serde_json::to_vec(&(
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))?);
        }
        Ok(hash.finalize())
    }

    /// The main row records the mode used by the shared index. Each branch records
    /// all inputs to its last successful replay in the same outer transaction.
    pub(crate) fn sync_what_if_projections(
        &mut self,
        docs: impl IntoIterator<Item = (ParsedWhatIfDoc, blake3::Hash)>,
        schema: &ModeSchema,
    ) -> Result<usize> {
        let mode = Self::mode_projection_hash(schema)?;
        if !self.projection_matches(MAIN_BRANCH, &mode)? {
            self.reclassify_nodes_with_mode(schema)?;
        }
        let mut baselines = BTreeMap::new();
        let mut changed = 0;
        for (doc, content_hash) in docs {
            let case_id = &doc.frontmatter.case_id;
            let baseline = match baselines.entry(case_id.clone()) {
                Entry::Occupied(entry) => entry.into_mut(),
                Entry::Vacant(entry) => entry.insert(self.case_projection_hash(case_id)?),
            };
            let projection = blake3::Hasher::new()
                // Rebuild older projections once to detach shadowed main edges.
                .update(b"branch-step-ownership-v2")
                .update(mode.as_bytes())
                .update(baseline.as_bytes())
                .update(content_hash.as_bytes())
                .finalize();
            let branch = &doc.frontmatter.branch;
            if !self.projection_matches(branch, &projection)? {
                self.sync_what_if_doc(&doc, schema)?;
                self.conn.execute(
                    "UPDATE branches SET projection_hash = ?1, generation_id = ?2 WHERE branch_id = ?3",
                    params![projection.as_bytes(), doc.frontmatter.generation_id(content_hash), branch],
                )?;
                changed += 1;
            }
        }
        Ok(changed)
    }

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
        let tx = self.conn.savepoint()?;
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

        let tx = self.conn.savepoint()?;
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

        // A local step may share a main id, especially after a sibling
        // promotion. Keep the inherited node in a separate namespace until
        // cascades have crossed it. '~' is not a valid authored id character.
        // Move both endpoints before inserting any local forward references.
        let mut shadowed = false;
        for node in &doc.nodes {
            let id = normalize_node_id(&node.id);
            if !tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM nodes WHERE branch_id='main' AND id=?1)",
                [&id],
                |row| row.get::<_, bool>(0),
            )? {
                continue;
            }
            shadowed = true;
            tx.execute(
                "UPDATE nodes SET id='~'||id WHERE branch_id=?1 AND id=?2",
                params![branch_id, id],
            )?;
            tx.execute(
                "UPDATE edges SET source_id='~'||source_id WHERE branch_id=?1 AND source_id=?2",
                params![branch_id, id],
            )?;
            tx.execute(
                "UPDATE edges SET target_id='~'||target_id WHERE branch_id=?1 AND target_id=?2",
                params![branch_id, id],
            )?;
        }
        for (idx, ast_node) in doc.nodes.iter().enumerate() {
            let clean_id = normalize_node_id(&ast_node.id);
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

        // The temporary ids and their edges never leave the savepoint.
        Self::recompute_cascades(&tx, &branch_id)?;
        if shadowed {
            tx.execute(
                "DELETE FROM edges WHERE branch_id=?1 AND (source_id GLOB '~*' OR target_id GLOB '~*')",
                [&branch_id],
            )?;
            tx.execute(
                "DELETE FROM nodes WHERE branch_id=?1 AND id GLOB '~*'",
                [&branch_id],
            )?;
        }
        tx.commit()?;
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

        let tx = self.conn.savepoint()?;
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
                (SELECT m.status FROM nodes m WHERE m.branch_id = 'main' AND m.id = nodes.id AND nodes.is_branch_step = 0),
                CASE WHEN nodes.invalidated_at IS NOT NULL THEN 'falsified' ELSE 'active' END
            )
            WHERE branch_id = ?1
            "#,
            params![branch_id],
        )?;
        Ok(())
    }

    /// A generated ID must be free on main, in the projection and in the file.
    /// Only an explicitly requested step ID can edit a previous step.
    pub(crate) fn available_step_id(
        &self,
        branch: &str,
        input: &UpsertNodeInput,
        reserved: impl Fn(&str) -> bool,
    ) -> Result<String> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM nodes WHERE branch_id IN ('main', ?1) AND id = ?2)",
        )?;
        let mut occupied = |scope: &str, id: &str| -> Result<bool> {
            Ok(reserved(id) || stmt.query_row(params![scope, id], |row| row.get(0))?)
        };
        let mut id = normalize_node_id(&input.id);
        if !id.is_empty() {
            if !occupied(MAIN_BRANCH, &id)? {
                return Ok(id);
            }
            loop {
                id = format!("w-{id}");
                if !occupied(branch, &id)? {
                    return Ok(id);
                }
            }
        }
        let prefix = match input.kind.trim() {
            "decision" => "w-dec",
            "outcome" => "w-out",
            "fact" => "w-evt",
            _ => "w-hyp",
        };
        let mut seq = 1;
        loop {
            let candidate = format!("{prefix}-{seq:02}");
            if !occupied(branch, &candidate)? {
                return Ok(candidate);
            }
            seq += 1;
        }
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

        let clean_id = self.available_step_id(&branch_id, &input, |_| false)?;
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

        let tx = self.conn.savepoint()?;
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
        Self::mark_what_if_dirty(&tx, &branch_id)?;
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

        let tx = self.conn.savepoint()?;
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
        Self::mark_what_if_dirty(&tx, &branch_id)?;
        tx.commit()?;

        self.reset_what_if_branch_statuses_to_baseline(&branch_id)?;
        self.recompute_falsification_cascades(&branch_id)?;
        Ok(deleted > 0)
    }
}
