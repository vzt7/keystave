use rusqlite::{params, OptionalExtension};

use crate::error::Result;

use super::types::MutationFileSnapshot;
use super::GraphDb;

impl GraphDb {
    #[allow(clippy::too_many_arguments)]
    pub fn record_mutation(
        &self,
        mutation_id: &str,
        case_id: &str,
        rel_file_path: &str,
        source_channel: &str,
        summary: &str,
        previous_markdown: &str,
        after_hash: &str,
    ) -> Result<()> {
        self.record_mutation_with_snapshots(
            mutation_id,
            case_id,
            rel_file_path,
            source_channel,
            summary,
            previous_markdown,
            &[],
            after_hash,
            "",
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn record_mutation_with_what_if(
        &self,
        mutation_id: &str,
        case_id: &str,
        rel_file_path: &str,
        source_channel: &str,
        summary: &str,
        previous_markdown: &str,
        after_hash: &str,
        what_if_snapshot_json: &str,
    ) -> Result<()> {
        self.record_mutation_with_snapshots(
            mutation_id,
            case_id,
            rel_file_path,
            source_channel,
            summary,
            previous_markdown,
            &[],
            after_hash,
            what_if_snapshot_json,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn record_mutation_with_snapshots(
        &self,
        mutation_id: &str,
        case_id: &str,
        rel_file_path: &str,
        source_channel: &str,
        summary: &str,
        previous_markdown: &str,
        files_snapshots: &[MutationFileSnapshot],
        after_hash: &str,
        what_if_snapshot_json: &str,
    ) -> Result<()> {
        let files_json = if files_snapshots.is_empty() {
            "[]".to_string()
        } else {
            serde_json::to_string(files_snapshots)?
        };
        self.conn.execute(
            r#"
            INSERT INTO mutation_log (
                mutation_id, case_id, file_path, source_channel, summary,
                previous_markdown, files_snapshot_json, after_hash, what_if_snapshot_json, undone
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0)
            "#,
            params![
                mutation_id,
                case_id,
                rel_file_path,
                source_channel,
                summary,
                previous_markdown,
                files_json,
                after_hash,
                what_if_snapshot_json
            ],
        )?;
        Ok(())
    }

    pub fn pop_latest_undoable_mutation(&self) -> Result<Option<(String, String, String, String)>> {
        self.pop_undoable_mutation_by_id(None)
    }

    pub fn pop_undoable_mutation_by_id(
        &self,
        mutation_id: Option<&str>,
    ) -> Result<Option<(String, String, String, String)>> {
        Ok(self
            .pop_undoable_mutation_full(mutation_id)?
            .map(|(mid, cid, fpath, prev_md, _, _, _)| (mid, cid, fpath, prev_md)))
    }

    #[allow(clippy::type_complexity)]
    pub fn pop_undoable_mutation_full(
        &self,
        mutation_id: Option<&str>,
    ) -> Result<
        Option<(
            String,
            String,
            String,
            String,
            String,
            String,
            Vec<MutationFileSnapshot>,
        )>,
    > {
        if let Some(target_id) = mutation_id.filter(|s| !s.trim().is_empty()) {
            let row = self
                .conn
                .query_row(
                    r#"
                    SELECT mutation_id, case_id, file_path, previous_markdown, source_channel,
                           COALESCE(what_if_snapshot_json, ''), COALESCE(files_snapshot_json, '[]')
                    FROM mutation_log
                    WHERE mutation_id = ?1 AND undone = 0
                    LIMIT 1
                    "#,
                    params![target_id],
                    |r| {
                        let files_raw: String = r.get(6)?;
                        let files: Vec<MutationFileSnapshot> =
                            serde_json::from_str(&files_raw).unwrap_or_default();
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, String>(4)?,
                            r.get::<_, String>(5)?,
                            files,
                        ))
                    },
                )
                .optional()?;
            if row.is_some() {
                return Ok(row);
            }
        }
        let row = self
            .conn
            .query_row(
                r#"
                SELECT mutation_id, case_id, file_path, previous_markdown, source_channel,
                       COALESCE(what_if_snapshot_json, ''), COALESCE(files_snapshot_json, '[]')
                FROM mutation_log
                WHERE undone = 0
                ORDER BY rowid DESC
                LIMIT 1
                "#,
                [],
                |r| {
                    let files_raw: String = r.get(6)?;
                    let files: Vec<MutationFileSnapshot> =
                        serde_json::from_str(&files_raw).unwrap_or_default();
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        files,
                    ))
                },
            )
            .optional()?;
        Ok(row)
    }

    pub fn mark_mutation_undone(&self, mutation_id: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE mutation_log SET undone = 1 WHERE mutation_id = ?1",
            params![mutation_id],
        )?;
        Ok(())
    }

    pub fn clear_mutation_log(&self) -> Result<usize> {
        let deleted = self.conn.execute("DELETE FROM mutation_log", [])?;
        Ok(deleted)
    }

    pub fn snapshot_hash(&self) -> Result<String> {
        let mut hasher = blake3::Hasher::new();

        // 1. cases
        let mut s1 = self.conn.prepare(
            "SELECT case_id, title, file_path, content_hash, track, tags_json, status, summary, updated_at FROM cases ORDER BY case_id",
        )?;
        let r1 = s1.query_map([], |r| {
            Ok(format!(
                "CASE|{}|{}|{}|{}|{}|{}|{}|{}|{}\n",
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, String>(8)?,
            ))
        })?;
        for line in r1 {
            hasher.update(line?.as_bytes());
        }

        // 2. nodes
        let mut s2 = self.conn.prepare(
            r#"
            SELECT id, branch_id, case_id, tier, kind, class, maturity, rank,
                   COALESCE(event_time, ''), recorded_at, COALESCE(invalidated_at, ''),
                   status, is_folded, content, COALESCE(section_heading, ''), COALESCE(line_number, 0),
                   layout_x, layout_y, layout_z
            FROM nodes
            ORDER BY id, branch_id
            "#,
        )?;
        let r2 = s2.query_map([], |r| {
            Ok(format!(
                "NODE|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{:.2}|{:.2}|{:.2}\n",
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, i64>(7)?,
                r.get::<_, String>(8)?,
                r.get::<_, String>(9)?,
                r.get::<_, String>(10)?,
                r.get::<_, String>(11)?,
                r.get::<_, i64>(12)?,
                r.get::<_, String>(13)?,
                r.get::<_, String>(14)?,
                r.get::<_, i64>(15)?,
                r.get::<_, f64>(16)?,
                r.get::<_, f64>(17)?,
                r.get::<_, f64>(18)?,
            ))
        })?;
        for line in r2 {
            hasher.update(line?.as_bytes());
        }

        // 3. edges
        let mut s3 = self.conn.prepare(
            "SELECT source_id, target_id, branch_id, case_id, polarity, relation FROM edges ORDER BY source_id, target_id, relation, branch_id",
        )?;
        let r3 = s3.query_map([], |r| {
            Ok(format!(
                "EDGE|{}|{}|{}|{}|{}|{}\n",
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
            ))
        })?;
        for line in r3 {
            hasher.update(line?.as_bytes());
        }

        // 4. node_entities
        let mut s4 = self.conn.prepare(
            "SELECT node_id, branch_id, entity_name, case_id, COALESCE(event_time, '') FROM node_entities ORDER BY node_id, branch_id, entity_name",
        )?;
        let r4 = s4.query_map([], |r| {
            Ok(format!(
                "ENTITY|{}|{}|{}|{}|{}\n",
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
            ))
        })?;
        for line in r4 {
            hasher.update(line?.as_bytes());
        }

        // 5. principles
        let mut s5 = self.conn.prepare(
            "SELECT id, principles_set, file_path, content_hash, kind, class, title, tags_json, derived_from_json, content FROM principles ORDER BY id",
        )?;
        let r5 = s5.query_map([], |r| {
            Ok(format!(
                "PRIN|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}\n",
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, String>(8)?,
                r.get::<_, String>(9)?,
            ))
        })?;
        for line in r5 {
            hasher.update(line?.as_bytes());
        }

        Ok(hasher.finalize().to_hex().to_string())
    }
}
