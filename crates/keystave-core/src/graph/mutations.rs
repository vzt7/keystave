use rusqlite::params;

use crate::error::{KeystaveError, Result};

use super::types::MutationFileSnapshot;
use super::{undo_blocks, GraphDb, MutationFiles};

pub(crate) fn is_external_mcp(channel: &str) -> bool {
    channel == "mcp" || channel.starts_with("mcp:") || channel.starts_with("mcp-")
}

pub(crate) struct UndoableMutation {
    pub mutation_id: String,
    pub case_id: String,
    pub file_path: String,
    pub previous_markdown: String,
    pub source_channel: String,
    pub what_if_snapshot_json: String,
    pub snapshots: Vec<MutationFileSnapshot>,
    pub source_move: Option<super::SourceMove>,
    pub after_hash: String,
}

impl GraphDb {
    /// Digest of the intended file versions in snapshot order. Keep the original single-file
    /// content hash for compatibility. A missing file and an empty file have distinct digests.
    pub fn mutation_after_hash<'a>(
        files: impl IntoIterator<Item = (&'a str, Option<&'a str>)>,
    ) -> String {
        let mut files = files.into_iter().peekable();
        let Some(first) = files.next() else {
            return String::new();
        };
        if files.peek().is_none() {
            return match first.1 {
                Some(text) => blake3::hash(text.as_bytes()).to_hex().to_string(),
                None => "absent".into(),
            };
        }

        let mut hash = blake3::Hasher::new();
        for (path, contents) in std::iter::once(first).chain(files) {
            hash.update(&(path.len() as u64).to_le_bytes());
            hash.update(path.as_bytes());
            hash.update(&[u8::from(contents.is_some())]);
            if let Some(text) = contents {
                hash.update(blake3::hash(text.as_bytes()).as_bytes());
            }
        }
        format!("v1:{}", hash.finalize().to_hex())
    }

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
        self.record_mutation_files(
            mutation_id,
            case_id,
            rel_file_path,
            source_channel,
            summary,
            previous_markdown,
            &MutationFiles::Documents(files_snapshots.iter().collect()),
            after_hash,
            what_if_snapshot_json,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn record_mutation_files(
        &self,
        mutation_id: &str,
        case_id: &str,
        rel_file_path: &str,
        source_channel: &str,
        summary: &str,
        previous_markdown: &str,
        files: &MutationFiles<&MutationFileSnapshot>,
        after_hash: &str,
        what_if_snapshot_json: &str,
    ) -> Result<()> {
        // Only compact an exact, present single-file before-image within
        // the organizer's transaction. Missing and empty stay distinct.
        let compact = source_channel == "organizer"
            && !self.conn.is_autocommit()
            && !previous_markdown.is_empty()
            && what_if_snapshot_json.is_empty()
            && matches!(files, MutationFiles::Documents(docs)
                if matches!(docs.as_slice(), [doc] if doc.rel_path == rel_file_path &&
                    doc.previous_markdown.as_deref() == Some(previous_markdown)));
        let (previous_markdown, files_json, root) = if compact {
            let root = undo_blocks::store(&self.conn, previous_markdown)?;
            ("", undo_blocks::manifest(rel_file_path, &root), Some(root))
        } else {
            (previous_markdown, serde_json::to_string(files)?, None)
        };
        let inserted = self.conn.execute(
            r#"
            INSERT INTO mutation_log (
                mutation_id, case_id, file_path, source_channel, summary,
                previous_markdown, files_snapshot_json, after_hash, what_if_snapshot_json, snapshot_root, undone
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 0)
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
                what_if_snapshot_json,
                root
            ],
        )?;
        if inserted != 1 {
            return Err(KeystaveError::InvalidInput(format!(
                "Failed to record mutation {mutation_id}"
            )));
        }
        Ok(())
    }

    /// Attach only committed, normalized write identities in the same vault write
    /// batch. Never put live desktop state or navigation data in undo snapshots.
    pub(crate) fn record_mcp_target(
        &self,
        mutation_id: &str,
        channel: &str,
        branch_id: &str,
        node_ids: &[String],
        principles: Option<(&str, &[String])>,
    ) -> Result<()> {
        if !is_external_mcp(channel) {
            return Ok(());
        }
        let (set, principle_ids) = principles.unwrap_or_default();
        // Only an invalidation can target an inherited case node. Upserts and
        // branch creations always name their own steps, including remapped IDs.
        let (generation_id, inherited) = if branch_id == super::MAIN_BRANCH {
            (String::new(), false)
        } else {
            self.conn.query_row(
                "SELECT generation_id, EXISTS(
                    SELECT 1 FROM nodes WHERE branch_id=?1 AND id=?2 AND is_branch_step=0
                 ) FROM branches WHERE branch_id=?1",
                params![branch_id, node_ids.first()],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?
        };
        let target = super::MutationCanvasTarget {
            inherited,
            branch_id: branch_id.to_owned(),
            generation_id,
            node_ids: node_ids.to_vec(),
            principle_ids: principle_ids.to_vec(),
            principles_set: set.to_owned(),
        };
        let updated = self.conn.execute(
            "UPDATE mutation_log SET canvas_target_json=?1 WHERE mutation_id=?2",
            params![serde_json::to_string(&target)?, mutation_id],
        )?;
        if updated != 1 {
            return Err(KeystaveError::InvalidInput(format!(
                "Failed to record MCP target for {mutation_id}"
            )));
        }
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
        Ok(self.undoable_mutation(mutation_id)?.map(|entry| {
            (
                entry.mutation_id,
                entry.case_id,
                entry.file_path,
                entry.previous_markdown,
                entry.source_channel,
                entry.what_if_snapshot_json,
                entry.snapshots,
            )
        }))
    }

    pub(crate) fn undoable_mutation(
        &self,
        mutation_id: Option<&str>,
    ) -> Result<Option<UndoableMutation>> {
        // Only an omitted ID means "latest". A stale, blank or already undone ID must
        // never select an unrelated mutation, even when a new write has arrived.
        let root = super::schema::snapshot_root_expr(&self.conn)?;
        let mut stmt = self.conn.prepare_cached(&format!(
            r#"
            SELECT mutation_id, case_id, file_path, previous_markdown, source_channel,
                   what_if_snapshot_json, files_snapshot_json, after_hash, {root}
            FROM mutation_log
            WHERE undone = 0 AND mutation_id = COALESCE(?1, (
                SELECT mutation_id FROM mutation_log WHERE undone = 0 ORDER BY rowid DESC LIMIT 1
            ))
            "#,
        ))?;
        let mut rows = stmt.query(params![mutation_id])?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        let file_path: String = row.get(2)?;
        let mut previous_markdown: String = row.get(3)?;
        let source_channel: String = row.get(4)?;
        let what_if_snapshot_json: String = row.get(5)?;
        let files: String = row.get(6)?;
        let (source_move, snapshots) = if let Some(root) = row.get::<_, Option<Vec<u8>>>(8)? {
            if !previous_markdown.is_empty()
                || source_channel != "organizer"
                || !what_if_snapshot_json.is_empty()
            {
                return Err(KeystaveError::InvalidInput(
                    "Invalid organizer snapshot".into(),
                ));
            }
            previous_markdown =
                undo_blocks::Reader::default().read(&self.conn, &file_path, &files, &root)?;
            let snapshot = MutationFileSnapshot {
                rel_path: file_path.clone(),
                previous_markdown: Some(previous_markdown.clone()),
            };
            (None, vec![snapshot])
        } else {
            serde_json::from_str::<MutationFiles<MutationFileSnapshot>>(&files)?.split()
        };
        Ok(Some(UndoableMutation {
            mutation_id: row.get(0)?,
            case_id: row.get(1)?,
            file_path,
            previous_markdown,
            source_channel,
            what_if_snapshot_json,
            // A damaged multi-file snapshot must never degrade into a single-file undo.
            snapshots,
            source_move,
            after_hash: row.get(7)?,
        }))
    }

    pub fn mark_mutation_undone(&self, mutation_id: &str) -> Result<()> {
        let changed = self.conn.execute(
            "UPDATE mutation_log SET undone = 1 WHERE mutation_id = ?1 AND undone = 0",
            params![mutation_id],
        )?;
        if changed != 1 {
            return Err(KeystaveError::NothingToUndo);
        }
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
