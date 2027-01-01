use std::collections::{HashMap, HashSet};

use rusqlite::{params, Connection, OptionalExtension};

use crate::ast::{
    is_valid_node_id, normalize_node_id, AstNode, ParsedCaseDoc, ParsedPrinciplesDoc,
};
use crate::error::{KeystaveError, Result};
use crate::mode::{ModeSchema, NodeClass};

use super::{GraphDb, DETERMINISTIC_EPOCH, MAIN_BRANCH};

pub(super) fn normalize_source_citation_rel_path(raw: &str) -> Option<String> {
    let trimmed = raw
        .trim()
        .trim_start_matches('-')
        .trim()
        .trim_start_matches("@source:")
        .trim_start_matches("@引用:")
        .trim_start_matches("@来源:")
        .trim();
    let token = trimmed.split_whitespace().next()?;
    let path_part = token.split('#').next()?.replace('\\', "/");
    if path_part.starts_with("sources/") && path_part.len() > "sources/".len() {
        Some(path_part)
    } else {
        None
    }
}

impl GraphDb {
    // Both checkpoint and case reports have one live location in
    // cause_sources. Rebuild only this effect's derived citations, once per
    // change, without replacing the author's relocated primary citation.
    pub(crate) fn publish_reports(conn: &Connection, effect: &str) -> Result<()> {
        let mut refs =
            conn.prepare_cached("SELECT path,anchor FROM cause_sources WHERE effect=?1")?;
        let mut paths = HashSet::new();
        let mut reports = std::collections::BTreeSet::new();
        let mut rows = refs.query([effect])?;
        while let Some(row) = rows.next()? {
            let (path, anchor): (String, String) = (row.get(0)?, row.get(1)?);
            reports.insert(format!("{path}#{anchor}"));
            paths.insert(path);
        }
        let current: String = conn
            .prepare_cached("SELECT sources_json FROM nodes WHERE id=?1 AND branch_id='main'")?
            .query_row([effect], |r| r.get(0))?;
        let mut citations: Vec<String> = serde_json::from_str(&current)?;
        // The first source belongs to the node, even when a second
        // observation happens to cite the same file.
        let mut primary = true;
        citations.retain(|s| {
            std::mem::take(&mut primary)
                || !s.rsplit_once('#').is_some_and(|(p, _)| paths.contains(p))
        });
        citations.extend(reports);
        let updated = serde_json::to_string(&citations)?;
        if updated != current {
            conn.prepare_cached(
                "UPDATE nodes SET sources_json=?2 WHERE id=?1 AND branch_id='main'",
            )?
            .execute(params![effect, updated])?;
            Self::mark_citation_move(conn, effect)?;
        }
        Ok(())
    }

    // Both writes share the index transaction and its next generation.
    // Moving a citation never invalidates layout or requests model work.
    pub(crate) fn mark_citation_move(conn: &Connection, id: &str) -> Result<()> {
        conn.prepare_cached(
            "UPDATE cause_points SET moved_at=(SELECT generation+1 FROM project_revision WHERE id=1)
             WHERE id=?1",
        )?
        .execute([id])?;
        Ok(())
    }

    /// Return only the citations relocated since the reader's scene snapshot.
    pub fn moved_citations(&self, since: u64) -> Result<HashMap<String, Vec<String>>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT p.id,n.sources_json FROM cause_points p CROSS JOIN nodes n
             ON n.branch_id='main' AND n.id=p.id WHERE p.moved_at>?1",
        )?;
        let mut rows = stmt.query([since])?;
        let mut moved = HashMap::new();
        while let Some(row) = rows.next()? {
            moved.insert(
                row.get(0)?,
                serde_json::from_str(&row.get::<_, String>(1)?)?,
            );
        }
        Ok(moved)
    }

    // A historical grant is valid only for the same authored node. Ignore
    // physical displacement, but include its owner, anchors and witness list.
    pub(crate) fn historical_identity(node: &AstNode) -> Result<String> {
        let mut node = node.clone();
        node.line_number = 0;
        Ok(blake3::hash(&serde_json::to_vec(&node)?)
            .to_hex()
            .to_string())
    }

    fn retained_identities(
        conn: &Connection,
        case: &str,
        nodes: &[AstNode],
    ) -> Result<HashMap<String, String>> {
        let mut query = conn.prepare_cached(
            "SELECT id,identity FROM cause_points WHERE case_id=?1 AND identity IS NOT NULL",
        )?;
        let mut prior = query
            .query_map([case], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<HashMap<String, String>>>()?;
        let mut retained = HashMap::new();
        if prior.is_empty() {
            return Ok(retained);
        }
        for node in nodes {
            if let Some(old) = prior.get(&node.id) {
                let key = Self::historical_identity(node)?;
                if old == &key {
                    prior.remove(&node.id);
                    retained.insert(node.id.clone(), key);
                }
            }
        }
        // Revoke only derived bindings, including those in other cases.
        for id in prior.keys() {
            conn.prepare_cached(
                "UPDATE cause_proofs SET bound_lhs=NULL,bound_rhs=NULL
                 WHERE cause=?1 AND bound_lhs IS NOT NULL",
            )?
            .execute([id])?;
            conn.prepare_cached(
                "UPDATE cause_sources SET binding=NULL,status=0 WHERE cause=?1 AND binding IS NOT NULL",
            )?.execute([id])?;
        }
        Ok(retained)
    }

    /// Edges, FTS, and recall all address nodes by (branch, id). A mainline id can
    /// be updated in place, but cannot be claimed by a second Markdown document.
    pub(crate) fn validate_main_ids<'a>(
        conn: &Connection,
        path: &str,
        ids: impl IntoIterator<Item = &'a str>,
    ) -> Result<()> {
        let mut owners = conn.prepare_cached(
            "SELECT CASE WHEN n.tier = 'case' THEN c.file_path ELSE p.file_path END
             FROM nodes n LEFT JOIN cases c ON c.case_id = n.case_id
                          LEFT JOIN principles p ON p.id = n.id
             WHERE n.id = ?1 AND n.branch_id = ?2",
        )?;
        let mut seen = HashSet::new();
        for raw in ids {
            let id = normalize_node_id(raw);
            if !is_valid_node_id(&id) {
                return Err(KeystaveError::InvalidInput(format!(
                    "Invalid node id #{id} in {path}"
                )));
            }
            let duplicate = |paths: String| {
                KeystaveError::InvalidInput(format!(
                    "Duplicate node id #{id} in {paths}. Give each node a unique ID and check references to #{id}."
                ))
            };
            if !seen.insert(id.clone()) {
                return Err(duplicate(format!(".keystave/{path}")));
            }
            let owner: Option<String> = owners
                .query_row(params![id, MAIN_BRANCH], |r| r.get(0))
                .optional()?;
            if let Some(other) = owner.filter(|other| other != path) {
                return Err(duplicate(format!(".keystave/{path} and .keystave/{other}")));
            }
        }
        Ok(())
    }

    // A legacy index may still have a matching file hash after another document
    // silently replaced one of its rows. Revalidate that document on the next sync.
    fn indexed_node_count(&self, case_id: &str, tier: &str) -> Result<usize> {
        Ok(self
            .conn
            .prepare_cached(
                "SELECT COUNT(*) FROM nodes WHERE case_id = ?1 AND branch_id = ?2 AND tier = ?3",
            )?
            .query_row(params![case_id, MAIN_BRANCH, tier], |r| r.get(0))?)
    }

    pub fn sync_case_doc(
        &mut self,
        rel_file_path: &str,
        content_hash: &str,
        doc: &ParsedCaseDoc,
        mode_schema: &ModeSchema,
    ) -> Result<bool> {
        let changed = self.index_case_doc(rel_file_path, content_hash, doc, mode_schema)?;
        if changed {
            self.recompute_falsification_cascades(MAIN_BRANCH)?;
        }
        Ok(changed)
    }

    // Disk imports may contain suspended claims. The vault projects all
    // current evidence before propagating any stale status across them.
    pub(crate) fn index_case_doc(
        &mut self,
        rel_file_path: &str,
        content_hash: &str,
        doc: &ParsedCaseDoc,
        mode_schema: &ModeSchema,
    ) -> Result<bool> {
        let case_id = &doc.frontmatter.case_id;
        // A file hash identifies the bytes, not the parser that read them.
        let existing: Option<(String, String, bool)> = self
            .conn
            .prepare_cached(
                "SELECT file_path, content_hash,
                    EXISTS(SELECT 1 FROM cause_points WHERE case_id=?1 AND proof_version<2)
                 FROM cases WHERE case_id=?1",
            )?
            .query_row(params![case_id], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .optional()?;

        if let Some((owner, hash, unread)) = &existing {
            if owner != rel_file_path {
                return Err(KeystaveError::InvalidInput(format!(
                    "Duplicate case_id {case_id} in {rel_file_path} and {owner}"
                )));
            }
            if !unread
                && hash == content_hash
                && self.indexed_node_count(case_id, "case")? == doc.nodes.len()
            {
                return Ok(false);
            }
        }

        let tags_json = serde_json::to_string(&doc.frontmatter.tags)?;
        let tags_joined = doc.frontmatter.tags.join(" ");

        let tx = self.conn.savepoint()?;
        Self::validate_main_ids(&tx, rel_file_path, doc.nodes.iter().map(|n| n.id.as_str()))?;

        tx.prepare_cached(
            r#"
            INSERT INTO cases (case_id, title, file_path, content_hash, track, tags_json, status, summary, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
            ON CONFLICT(case_id) DO UPDATE SET
                title = excluded.title,
                file_path = excluded.file_path,
                content_hash = excluded.content_hash,
                track = excluded.track,
                tags_json = excluded.tags_json,
                status = excluded.status,
                summary = excluded.summary,
                updated_at = excluded.updated_at
            "#,
        )?
        .execute(params![
            case_id,
            doc.frontmatter.title,
            rel_file_path,
            content_hash,
            doc.frontmatter.track,
            tags_json,
            doc.frontmatter.status,
            doc.frontmatter.summary,
            DETERMINISTIC_EPOCH,
        ])?;

        tx.prepare_cached(
            "DELETE FROM nodes WHERE case_id = ?1 AND branch_id = ?2 AND tier = 'case'",
        )?
        .execute(params![case_id, MAIN_BRANCH])?;
        tx.prepare_cached("DELETE FROM edges WHERE case_id = ?1 AND branch_id = ?2")?
            .execute(params![case_id, MAIN_BRANCH])?;
        tx.prepare_cached("DELETE FROM node_entities WHERE case_id = ?1 AND branch_id = ?2")?
            .execute(params![case_id, MAIN_BRANCH])?;
        tx.prepare_cached("DELETE FROM nodes_fts WHERE case_id = ?1 AND branch_id = ?2")?
            .execute(params![case_id, MAIN_BRANCH])?;
        tx.prepare_cached("DELETE FROM nodes_fts_words WHERE case_id = ?1 AND branch_id = ?2")?
            .execute(params![case_id, MAIN_BRANCH])?;

        // Preserve a suspended edge across unrelated edits of its author.
        // The vault verifies new evidence against source files before commit.
        let mut old_sources = HashSet::new();
        {
            let mut q = tx.prepare_cached(
                "SELECT s.cause,s.effect,s.path FROM cause_points p
                CROSS JOIN cause_sources s ON p.id=s.effect WHERE p.case_id=?1",
            )?;
            let mut rows = q.query([case_id])?;
            while let Some(row) = rows.next()? {
                old_sources.insert((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ));
            }
        }
        let organized = doc
            .frontmatter
            .tags
            .iter()
            .any(|s| s == "keystave-organizer-v1");
        // Parser v1 did not always understand compound stamps, and its
        // cached historical bindings may predate observation verification.
        let reuse = organized && !existing.is_some_and(|(_, _, unread)| unread);
        let retained =
            Self::retained_identities(&tx, case_id, if reuse { &doc.nodes } else { &[] })?;
        tx.execute("DELETE FROM cause_points WHERE case_id=?1", [case_id])?;
        let mut prior = HashSet::new();
        {
            let mut stmt =
                tx.prepare_cached("SELECT cause,effect FROM cause_proofs WHERE case_id=?1")?;
            let mut rows = stmt.query([case_id])?;
            while let Some(row) = rows.next()? {
                prior.insert((row.get::<_, String>(0)?, row.get::<_, String>(1)?));
            }
        }
        for (idx, node) in doc.nodes.iter().enumerate() {
            Self::insert_ast_node_in_tx(
                &tx,
                case_id,
                MAIN_BRANCH,
                &tags_joined,
                &doc.frontmatter.title,
                &doc.frontmatter.summary,
                idx,
                node,
                mode_schema,
            )?;
            if !organized || !node.id.contains("-org-") {
                continue;
            }
            // Missing anchors are still endpoints and must fail verification.
            let citation = node.sources.first().map_or("", String::as_str);
            let identity = retained.get(&node.id);
            let (path, anchor) = citation.rsplit_once('#').unwrap_or((citation, ""));
            tx.prepare_cached(
                "INSERT INTO cause_points(id,path,case_id,anchor,identity,label,proof_version)
                 VALUES (?1,?2,?3,?4,?5,?6,2)",
            )?
            .execute(params![
                node.id,
                path,
                case_id,
                anchor,
                identity,
                crate::ast::summary_text(&node.content)
            ])?;
            for item in &node.inactive_causes {
                let stamps = node.cause_proofs.get(&item.cause);
                tx.prepare_cached(
                    "INSERT OR IGNORE INTO cause_reservations(effect,cause,lhs,rhs)
                     VALUES (?1,?2,?3,?4)",
                )?
                .execute(params![
                    node.id,
                    item.cause,
                    stamps.map(|s| &s[0]),
                    stamps.map(|s| &s[1])
                ])?;
            }
            // A pending assertion keeps all its reporting sources.
            for (cause, sources) in &node.cause_sources {
                for (citation, stamp) in sources {
                    let Some((path, anchor)) = citation.rsplit_once('#') else {
                        continue;
                    };
                    if old_sources.remove(&(cause.clone(), node.id.clone(), path.to_owned()))
                        && identity.is_some()
                    {
                        continue;
                    }
                    // The same signed account stays attached during an owner
                    // dispute. Do not erase its live line or its binding.
                    tx.prepare_cached("INSERT INTO cause_sources(cause,effect,path,anchor,stamp) VALUES (?1,?2,?3,?4,?5)
                        ON CONFLICT(cause,effect,path) DO UPDATE SET anchor=excluded.anchor, stamp=excluded.stamp,status=0,binding=NULL
                        WHERE stamp!=excluded.stamp")?
                        .execute(params![cause,node.id,path,anchor,stamp])?;
                }
            }
            for cause in node
                .edge_groups
                .iter()
                .filter(|g| g.relation == crate::ast::EdgeRelation::Causes)
                .flat_map(|g| &g.target_ids)
                .filter(|id| id.contains("-org-"))
            {
                let (lhs, rhs) = node
                    .cause_proofs
                    .get(cause)
                    .map_or(("", ""), |[a, b]| (a.as_str(), b.as_str()));
                if prior.remove(&(cause.clone(), node.id.clone())) && identity.is_some() {
                    continue;
                }
                tx.prepare_cached("INSERT INTO cause_proofs(cause,effect,case_id,lhs,rhs,blocked) VALUES (?1,?2,?3,?4,?5,0)
                    ON CONFLICT(cause,effect) DO UPDATE SET lhs=excluded.lhs,rhs=excluded.rhs,blocked=0,bound_lhs=NULL,bound_rhs=NULL
                    WHERE lhs!=excluded.lhs OR rhs!=excluded.rhs OR bound_lhs IS NOT NULL")?
                    .execute(params![cause,node.id,case_id,lhs,rhs])?;
            }
        }
        for (a, b, path) in old_sources {
            tx.prepare_cached(
                "DELETE FROM cause_sources WHERE cause=?1 AND effect=?2 AND path=?3",
            )?
            .execute([a, b, path])?;
        }
        if organized {
            for n in doc
                .nodes
                .iter()
                .filter(|n| !n.cause_sources.is_empty() && n.id.contains("-org-"))
            {
                Self::publish_reports(&tx, &n.id)?;
            }
        }
        for (a, b) in prior {
            tx.prepare_cached("DELETE FROM cause_proofs WHERE cause=?1 AND effect=?2")?
                .execute([a, b])?;
        }
        tx.prepare_cached("DELETE FROM edges WHERE branch_id='main' AND relation='CAUSES'
            AND (source_id,target_id) IN (SELECT cause,effect FROM cause_proofs WHERE case_id=?1 AND blocked!=0)")?
            .execute([case_id])?;

        tx.commit()?;
        Ok(true)
    }

    /// Re-classifies all indexed nodes when the project's active `ModeSchema` changes.
    pub fn reclassify_nodes_with_mode(&mut self, mode_schema: &ModeSchema) -> Result<()> {
        let rows: Vec<(String, String, String, String)> = {
            let mut stmt = self
                .conn
                .prepare("SELECT id, branch_id, tier, kind FROM nodes")?;
            let mapped =
                stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
            mapped.collect::<std::result::Result<Vec<_>, _>>()?
        };
        let tx = self.conn.savepoint()?;
        {
            let mut upd = tx.prepare_cached(
                "UPDATE nodes SET class = ?1, rank = ?2 WHERE id = ?3 AND branch_id = ?4",
            )?;
            for (id, branch_id, tier, kind) in rows {
                let (cls, rank) = if tier == "principle" {
                    (NodeClass::Principle, NodeClass::Principle.default_rank())
                } else {
                    let res = mode_schema.resolve_kind(&kind);
                    (res.class, res.rank)
                };
                upd.execute(params![cls.as_str(), rank, id, branch_id])?;
            }
        }
        super::schema::rebuild_fts_tables_in_active_tx(&tx)?;
        Self::record_mode_projection(&tx, mode_schema)?;
        tx.commit()?;
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn insert_ast_node_in_tx(
        tx: &rusqlite::Connection,
        case_id: &str,
        branch_id: &str,
        case_tags_joined: &str,
        case_title: &str,
        case_summary: &str,
        idx: usize,
        node: &AstNode,
        mode_schema: &ModeSchema,
    ) -> Result<()> {
        let resolved = mode_schema.resolve_kind(&node.kind);
        let effective_maturity = node.maturity.unwrap_or(resolved.maturity_default);
        let effective_event_time = node.effective_event_time();
        let recorded_at = node
            .recorded_at
            .clone()
            .or_else(|| effective_event_time.clone())
            .unwrap_or_else(|| DETERMINISTIC_EPOCH.to_string());

        let layout_x = idx as f64 * 10.0;
        let layout_y = resolved.rank as f64 * 5.0;
        let layout_z = if branch_id == MAIN_BRANCH { 0.0 } else { 15.0 };
        // Preserve authored reports on every branch. Only managed mainline
        // nodes can have newer locations in the evidence index.
        let sources_json = if node.cause_sources.is_empty() {
            serde_json::to_string(&node.sources)?
        } else {
            let reports = node
                .cause_sources
                .values()
                .flat_map(|s| s.keys())
                .collect::<std::collections::BTreeSet<_>>();
            serde_json::to_string(&node.sources.iter().chain(reports).collect::<Vec<_>>())?
        };

        // Only an overlay may shadow its own copy of a baseline node.
        if branch_id != MAIN_BRANCH {
            tx.prepare_cached("DELETE FROM nodes WHERE id = ?1 AND branch_id = ?2")?
                .execute(params![node.id, branch_id])?;
        }
        tx.prepare_cached(
            r#"
            INSERT INTO nodes (
                id, branch_id, case_id, tier, kind, class, maturity, rank,
                event_time, recorded_at, invalidated_at, revalidated_at, status, is_folded,
                content, section_heading, line_number, sources_json,
                layout_x, layout_y, layout_z, is_branch_step
            ) VALUES (?1, ?2, ?3, 'case', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)
            "#,
        )?
        .execute(params![
            node.id,
            branch_id,
            case_id,
            resolved.kind,
            resolved.class.as_str(),
            effective_maturity.as_str(),
            resolved.rank,
            effective_event_time,
            recorded_at,
            node.invalidated_at,
            node.revalidated_at,
            node.status.as_str(),
            if node.is_folded { 1 } else { 0 },
            node.content,
            node.section_heading,
            node.line_number as i64,
            sources_json,
            layout_x,
            layout_y,
            layout_z,
            branch_id != MAIN_BRANCH,
        ])?;

        for entity in &node.entities {
            tx.prepare_cached(
                r#"
                INSERT OR REPLACE INTO node_entities (node_id, branch_id, entity_name, case_id, event_time)
                VALUES (?1, ?2, ?3, ?4, ?5)
                "#,
            )?
            .execute(params![
                node.id,
                branch_id,
                entity,
                case_id,
                effective_event_time
            ])?;
        }

        for edge in node.resolved_edges() {
            tx.prepare_cached(
                r#"
                INSERT OR REPLACE INTO edges (source_id, target_id, branch_id, case_id, polarity, relation, created_at)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                "#,
            )?
            .execute(params![
                edge.source_id,
                edge.target_id,
                branch_id,
                case_id,
                edge.polarity.as_str(),
                edge.relation.as_sql_str(),
                DETERMINISTIC_EPOCH,
            ])?;
        }

        let entities_joined = node.entities.join(" ");
        tx.prepare_cached(
            r#"
            INSERT INTO nodes_fts (
                node_id, branch_id, case_id, kind, class, entities, tags, case_title, case_summary, content
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            "#,
        )?
        .execute(params![
            node.id,
            branch_id,
            case_id,
            resolved.kind,
            resolved.class.as_str(),
            entities_joined,
            case_tags_joined,
            case_title,
            case_summary,
            node.content,
        ])?;

        tx.prepare_cached(
            r#"
            INSERT INTO nodes_fts_words (
                node_id, branch_id, case_id, kind, class, entities, tags, case_title, case_summary, content
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            "#,
        )?
        .execute(params![
            node.id,
            branch_id,
            case_id,
            resolved.kind,
            resolved.class.as_str(),
            entities_joined,
            case_tags_joined,
            case_title,
            case_summary,
            node.content,
        ])?;

        Ok(())
    }

    /// The scene uses each set's declared identity, even when the file has been renamed.
    /// Include empty documents, which have no rows in `principles`.
    pub fn indexed_principle_sets(&self) -> Result<HashMap<String, String>> {
        let mut stmt = self
            .conn
            .prepare_cached("SELECT file_path, principles_set FROM principle_docs")?;
        let sets = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<std::result::Result<_, _>>()?;
        Ok(sets)
    }

    pub fn indexed_document_paths(&self) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT file_path FROM cases UNION SELECT file_path FROM principle_docs ORDER BY 1",
        )?;
        let paths = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(paths)
    }

    pub fn forget_document(&mut self, rel_file_path: &str) -> Result<bool> {
        if let Some(rest) = rel_file_path.strip_prefix("what-if/") {
            let slug = rest.trim_end_matches(".md");
            let branch_id = format!("what-if/{slug}");
            return self.forget_what_if_branch(&branch_id);
        }
        let tx = self.conn.savepoint()?;
        let case_id: Option<String> = tx
            .query_row(
                "SELECT case_id FROM cases WHERE file_path = ?1",
                params![rel_file_path],
                |r| r.get(0),
            )
            .optional()?;
        let principles_set: Option<String> = tx
            .query_row(
                "SELECT principles_set FROM principle_docs WHERE file_path = ?1",
                params![rel_file_path],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(case_id) = &case_id {
            tx.execute("DELETE FROM cases WHERE case_id = ?1", params![case_id])?;
            tx.execute("DELETE FROM cause_sources WHERE effect IN (SELECT id FROM cause_points WHERE case_id=?1)", [case_id])?;
            Self::retained_identities(&tx, case_id, &[])?;
            tx.execute("DELETE FROM cause_points WHERE case_id=?1", [case_id])?;
            tx.execute("DELETE FROM cause_proofs WHERE case_id=?1", [case_id])?;
            tx.execute(
                "DELETE FROM nodes WHERE case_id = ?1 AND branch_id = ?2 AND tier = 'case'",
                params![case_id, MAIN_BRANCH],
            )?;
            for table in ["edges", "node_entities", "nodes_fts", "nodes_fts_words"] {
                tx.execute(
                    &format!("DELETE FROM {table} WHERE case_id = ?1 AND branch_id = ?2"),
                    params![case_id, MAIN_BRANCH],
                )?;
            }
        }
        if let Some(set) = &principles_set {
            for table in ["principles", "principle_docs"] {
                tx.execute(
                    &format!("DELETE FROM {table} WHERE file_path = ?1"),
                    params![rel_file_path],
                )?;
            }
            tx.execute(
                "DELETE FROM nodes WHERE case_id = ?1 AND branch_id = ?2 AND tier = 'principle'",
                params![set, MAIN_BRANCH],
            )?;
            tx.execute(
                "DELETE FROM nodes_fts WHERE case_id = ?1 AND branch_id = ?2 AND class = 'principle'",
                params![set, MAIN_BRANCH],
            )?;
            tx.execute(
                "DELETE FROM nodes_fts_words WHERE case_id = ?1 AND branch_id = ?2 AND class = 'principle'",
                params![set, MAIN_BRANCH],
            )?;
        }
        tx.commit()?;
        if case_id.is_some() {
            self.recompute_falsification_cascades(MAIN_BRANCH)?;
        }
        Ok(case_id.is_some() || principles_set.is_some())
    }

    pub fn sync_principles_doc(
        &mut self,
        rel_file_path: &str,
        content_hash: &str,
        doc: &ParsedPrinciplesDoc,
    ) -> Result<bool> {
        let existing_hash: Option<String> = self
            .conn
            .query_row(
                "SELECT content_hash FROM principle_docs WHERE file_path = ?1",
                params![rel_file_path],
                |row| row.get(0),
            )
            .optional()?;

        let set = &doc.frontmatter.principles_set;
        let other: Option<String> = self.conn.query_row(
            "SELECT file_path FROM principle_docs WHERE principles_set = ?1 AND file_path != ?2",
            params![set, rel_file_path],
            |row| row.get(0),
        ).optional()?;
        if let Some(owner) = other {
            return Err(KeystaveError::InvalidInput(format!(
                "Duplicate principles_set {set} in {rel_file_path} and {owner}"
            )));
        }
        if existing_hash.as_deref() == Some(content_hash)
            && self.indexed_node_count(set, "principle")? == doc.principles.len()
        {
            return Ok(false);
        }

        let tx = self.conn.savepoint()?;
        Self::validate_main_ids(
            &tx,
            rel_file_path,
            doc.principles.iter().map(|p| p.id.as_str()),
        )?;
        tx.execute(
            "DELETE FROM principles WHERE file_path = ?1",
            params![rel_file_path],
        )?;
        tx.execute(
            "DELETE FROM nodes WHERE case_id = ?1 AND branch_id = ?2 AND tier = 'principle'",
            params![doc.frontmatter.principles_set, MAIN_BRANCH],
        )?;
        tx.execute(
            "DELETE FROM nodes_fts WHERE case_id = ?1 AND branch_id = ?2 AND class = 'principle'",
            params![doc.frontmatter.principles_set, MAIN_BRANCH],
        )?;
        tx.execute(
            "DELETE FROM nodes_fts_words WHERE case_id = ?1 AND branch_id = ?2 AND class = 'principle'",
            params![doc.frontmatter.principles_set, MAIN_BRANCH],
        )?;

        for (idx, p) in doc.principles.iter().enumerate() {
            let tags_json = serde_json::to_string(&p.tags)?;
            let df_json = serde_json::to_string(&p.derived_from)?;
            let tags_joined = p.tags.join(" ");

            tx.execute(
                r#"
                INSERT INTO principles (
                    id, principles_set, file_path, content_hash,
                    kind, class, title, tags_json, derived_from_json, content, line_number
                ) VALUES (?1, ?2, ?3, ?4, ?5, 'principle', ?6, ?7, ?8, ?9, ?10)
                "#,
                params![
                    p.id,
                    doc.frontmatter.principles_set,
                    rel_file_path,
                    content_hash,
                    p.kind,
                    p.title,
                    tags_json,
                    df_json,
                    p.content,
                    p.line_number as i64,
                ],
            )?;

            let full_text = if p.title.is_empty() {
                p.content.clone()
            } else {
                format!("{}: {}", p.title, p.content)
            };
            tx.execute(
                r#"
                INSERT INTO nodes (
                    id, branch_id, case_id, tier, kind, class, maturity, rank,
                    event_time, recorded_at, invalidated_at, status, is_folded,
                    content, section_heading, line_number,
                    layout_x, layout_y, layout_z
                ) VALUES (?1, ?2, ?3, 'principle', ?4, 'principle', 'settled', 6, NULL, ?5, NULL, 'active', 0, ?6, ?7, ?8, ?9, 30.0, 0.0)
                "#,
                params![
                    p.id,
                    MAIN_BRANCH,
                    doc.frontmatter.principles_set,
                    p.kind,
                    DETERMINISTIC_EPOCH,
                    full_text,
                    p.title,
                    p.line_number as i64,
                    idx as f64 * 15.0,
                ],
            )?;

            tx.execute(
                r#"
                INSERT INTO nodes_fts (
                    node_id, branch_id, case_id, kind, class, entities, tags, case_title, case_summary, content
                ) VALUES (?1, ?2, ?3, ?4, 'principle', '', ?5, ?6, '', ?7)
                "#,
                params![
                    p.id,
                    MAIN_BRANCH,
                    doc.frontmatter.principles_set,
                    p.kind,
                    tags_joined,
                    p.title,
                    full_text,
                ],
            )?;

            tx.execute(
                r#"
                INSERT INTO nodes_fts_words (
                    node_id, branch_id, case_id, kind, class, entities, tags, case_title, case_summary, content
                ) VALUES (?1, ?2, ?3, ?4, 'principle', '', ?5, ?6, '', ?7)
                "#,
                params![
                    p.id,
                    MAIN_BRANCH,
                    doc.frontmatter.principles_set,
                    p.kind,
                    tags_joined,
                    p.title,
                    full_text,
                ],
            )?;
        }

        tx.execute(
            "INSERT OR REPLACE INTO principle_docs (file_path, principles_set, content_hash) VALUES (?1, ?2, ?3)",
            params![rel_file_path, doc.frontmatter.principles_set, content_hash],
        )?;
        tx.commit()?;
        Ok(true)
    }
}
