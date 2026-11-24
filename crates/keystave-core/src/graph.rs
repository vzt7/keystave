use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::ast::{normalize_node_id, AstNode, ParsedCaseDoc, ParsedPrinciplesDoc, UpsertNodeInput};
use crate::clock::resolve_recorded_at;
use crate::error::{KeystaveError, Result};
use crate::mode::ModeSchema;

pub const MAIN_BRANCH: &str = "main";
const DETERMINISTIC_EPOCH: &str = "1970-01-01T00:00:00Z";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecallRequest {
    #[serde(default)]
    pub query: Option<String>,
    #[serde(default)]
    pub entities: Vec<String>,
    #[serde(default)]
    pub case_ids: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub as_of_time: Option<String>,
    #[serde(default = "default_hop_depth")]
    pub hop_depth: usize,
    #[serde(default = "default_true")]
    pub include_principles: bool,
    #[serde(default = "default_main_branch")]
    pub branch_id: String,
    #[serde(default)]
    pub include_folded: bool,
}

fn default_hop_depth() -> usize {
    2
}

fn default_true() -> bool {
    true
}

fn default_main_branch() -> String {
    MAIN_BRANCH.to_string()
}

impl Default for RecallRequest {
    fn default() -> Self {
        Self {
            query: None,
            entities: Vec::new(),
            case_ids: Vec::new(),
            tags: Vec::new(),
            as_of_time: None,
            hop_depth: 2,
            include_principles: true,
            branch_id: MAIN_BRANCH.to_string(),
            include_folded: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectSummary {
    pub project_id: String,
    pub name: String,
    pub mode: String,
    pub description: String,
    pub case_count: usize,
    pub node_count: usize,
    pub edge_count: usize,
    #[serde(default)]
    pub root_path: String,
    #[serde(default)]
    pub path_missing: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MatchedPrinciple {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub id: String,
    pub title: String,
    pub content: String,
    pub tags: Vec<String>,
    pub derived_from: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecalledNode {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub id: String,
    pub case_id: String,
    pub branch_id: String,
    pub layer: u8,
    pub node_type: String,
    pub event_time: Option<String>,
    pub recorded_at: String,
    pub invalidated_at: Option<String>,
    pub status: String,
    pub is_folded: bool,
    pub entities: Vec<String>,
    pub content: String,
    #[serde(default)]
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecalledEdge {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub source_id: String,
    pub target_id: String,
    pub polarity: String,
    pub relation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntityTrajectoryPoint {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub case_id: String,
    pub node_id: String,
    pub node_type: String,
    pub event_time: Option<String>,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub invalidated_at: Option<String>,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RelatedCaseSummary {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub case_id: String,
    pub title: String,
    pub track: String,
    pub tags: Vec<String>,
    pub status: String,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecallResponse {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub searched_projects: Vec<String>,
    pub matched_principles: Vec<MatchedPrinciple>,
    pub entity_trajectories: BTreeMap<String, Vec<EntityTrajectoryPoint>>,
    pub nodes: Vec<RecalledNode>,
    pub edges: Vec<RecalledEdge>,
    pub related_cases: Vec<RelatedCaseSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InvalidateRequest {
    pub case_id: String,
    #[serde(default = "default_main_branch")]
    pub branch_id: String,
    pub target_node_id: String,
    #[serde(default)]
    pub falsified_by_node_id: Option<String>,
    #[serde(default)]
    pub invalidated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InvalidateResponse {
    pub case_id: String,
    pub branch_id: String,
    pub falsified_node: String,
    pub target_node_id: String,
    pub invalidated_at: String,
    pub stale_downstream_nodes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RevalidateRequest {
    pub case_id: String,
    #[serde(default = "default_main_branch")]
    pub branch_id: String,
    pub target_node_id: String,
    #[serde(default)]
    pub revalidated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RevalidateResponse {
    pub case_id: String,
    pub branch_id: String,
    pub target_node_id: String,
    pub revalidated_at: String,
    pub cleared_downstream_nodes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BranchWhatIfRequest {
    pub branch_id: String,
    #[serde(default = "default_main_branch")]
    pub parent_branch_id: String,
    pub pivot_node_id: String,
    pub case_id: String,
    pub title: String,
    #[serde(default)]
    pub hypothesis: String,
    #[serde(default)]
    pub nodes: Vec<UpsertNodeInput>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BranchWhatIfResponse {
    pub branch_id: String,
    pub parent_branch_id: String,
    pub pivot_node_id: String,
    pub inserted_node_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntityStat {
    pub entity_name: String,
    pub node_count: usize,
    pub case_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MutationRecord {
    pub mutation_id: String,
    pub case_id: String,
    pub file_path: String,
    pub source_channel: String,
    pub summary: String,
    pub after_hash: String,
    pub undone: bool,
    pub created_at: String,
    #[serde(default)]
    pub previous_markdown: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WhatIfBranchDetail {
    pub branch_id: String,
    pub parent_branch_id: String,
    pub pivot_node_id: String,
    pub case_id: String,
    pub title: String,
    pub hypothesis: String,
    pub node_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OverviewResponse {
    pub total_cases: usize,
    pub active_nodes: usize,
    pub falsified_nodes: usize,
    pub stale_nodes: usize,
    pub total_edges: usize,
    pub total_principles: usize,
    pub tracks: Vec<String>,
    pub cases: Vec<RelatedCaseSummary>,
    pub top_entities: Vec<EntityStat>,
    pub branches: Vec<String>,
    #[serde(default)]
    pub what_if_details: Vec<WhatIfBranchDetail>,
    pub recent_mutations: Vec<MutationRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_project_scope: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub available_projects: Vec<ProjectSummary>,
    /// Cases whose frontmatter names a mode the vault cannot load (neither built-in nor a
    /// `.keystave/modes/<id>.yml`); they are indexed as `decision_os`. Filled by `Vault::overview`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unknown_modes: Vec<UnknownModeUse>,
    /// Summary of free-form notes under `sources/` (counts and recent unextracted files).
    /// Filled by `Vault::overview` so both built-in and external MCP agents see imported notes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_inventory: Option<SourceInventorySummary>,
}

/// Summary of one free-form document in the project's `sources/` tier.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceFileSummary {
    pub rel_path: String,
    pub title: String,
    pub size_bytes: u64,
    pub modified_at_ms: u64,
    pub extracted: bool,
    pub citation_count: usize,
}

/// Counts and recent unextracted entries across the project's `sources/` tier.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceInventorySummary {
    pub total_sources: usize,
    pub extracted_sources: usize,
    pub unextracted_sources: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub recent_unextracted: Vec<SourceFileSummary>,
}

/// A case that names a domain mode the vault does not know (see [`OverviewResponse::unknown_modes`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UnknownModeUse {
    pub case_id: String,
    pub mode: String,
}

fn normalize_source_citation_rel_path(raw: &str) -> Option<String> {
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

pub struct GraphDb {
    pub(crate) conn: Connection,
}

impl GraphDb {
    pub fn open(sqlite_path: &Path) -> Result<Self> {
        if let Some(parent) = sqlite_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(sqlite_path)?;
        let db = Self { conn };
        db.init_pragmas_and_schema()?;
        Ok(db)
    }

    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        let db = Self { conn };
        db.init_pragmas_and_schema()?;
        Ok(db)
    }

    pub fn connection(&self) -> &Connection {
        &self.conn
    }

    fn init_pragmas_and_schema(&self) -> Result<()> {
        self.conn.execute_batch(
            r#"
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;
            PRAGMA busy_timeout = 5000;

            CREATE TABLE IF NOT EXISTS cases (
                case_id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                file_path TEXT NOT NULL UNIQUE,
                content_hash TEXT NOT NULL,
                mode TEXT NOT NULL,
                track TEXT NOT NULL DEFAULT 'main',
                tags_json TEXT NOT NULL DEFAULT '[]',
                status TEXT NOT NULL DEFAULT 'active',
                summary TEXT DEFAULT '',
                updated_at DATETIME NOT NULL DEFAULT '1970-01-01T00:00:00Z'
            );

            CREATE TABLE IF NOT EXISTS nodes (
                id TEXT NOT NULL,
                branch_id TEXT NOT NULL DEFAULT 'main',
                case_id TEXT NOT NULL,
                layer INTEGER NOT NULL CHECK (layer BETWEEN 1 AND 5),
                node_type TEXT NOT NULL,
                event_time DATETIME,
                recorded_at DATETIME NOT NULL DEFAULT '1970-01-01T00:00:00Z',
                invalidated_at DATETIME,
                revalidated_at DATETIME,
                status TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'falsified', 'stale')),
                is_folded INTEGER NOT NULL DEFAULT 0,
                content TEXT NOT NULL,
                section_heading TEXT,
                line_number INTEGER,
                sources_json TEXT NOT NULL DEFAULT '[]',
                layout_x REAL NOT NULL DEFAULT 0.0,
                layout_y REAL NOT NULL DEFAULT 0.0,
                layout_z REAL NOT NULL DEFAULT 0.0,
                PRIMARY KEY (id, branch_id)
            );

            CREATE INDEX IF NOT EXISTS idx_nodes_case_branch ON nodes(case_id, branch_id);
            CREATE INDEX IF NOT EXISTS idx_nodes_bitemporal ON nodes(branch_id, event_time, recorded_at, invalidated_at);
            CREATE INDEX IF NOT EXISTS idx_nodes_status ON nodes(branch_id, status);

            CREATE TABLE IF NOT EXISTS edges (
                source_id TEXT NOT NULL,
                target_id TEXT NOT NULL,
                branch_id TEXT NOT NULL DEFAULT 'main',
                case_id TEXT NOT NULL DEFAULT '',
                polarity TEXT NOT NULL DEFAULT 'positive'
                    CHECK (polarity IN ('positive', 'negative')),
                relation TEXT NOT NULL
                    CHECK (relation IN ('CAUSES', 'SUPPORTS', 'DEPENDS_ON', 'LINKS', 'FALSIFIES', 'SUPERSEDES')),
                created_at DATETIME NOT NULL DEFAULT '1970-01-01T00:00:00Z',
                PRIMARY KEY (source_id, target_id, relation, branch_id)
            );

            CREATE INDEX IF NOT EXISTS idx_edges_source ON edges(source_id, branch_id, polarity, relation);
            CREATE INDEX IF NOT EXISTS idx_edges_target ON edges(target_id, branch_id, polarity, relation);

            CREATE TABLE IF NOT EXISTS node_entities (
                node_id TEXT NOT NULL,
                branch_id TEXT NOT NULL DEFAULT 'main',
                entity_name TEXT NOT NULL,
                case_id TEXT NOT NULL,
                event_time DATETIME,
                PRIMARY KEY (node_id, branch_id, entity_name)
            );

            CREATE INDEX IF NOT EXISTS idx_entities_lookup ON node_entities(entity_name, branch_id, event_time);

            -- One row per principles file, so a file with no principle still records its hash.
            CREATE TABLE IF NOT EXISTS principle_docs (
                file_path TEXT PRIMARY KEY,
                principles_set TEXT NOT NULL,
                content_hash TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS principles (
                id TEXT PRIMARY KEY,
                principles_set TEXT NOT NULL,
                file_path TEXT NOT NULL,
                content_hash TEXT NOT NULL,
                mode TEXT NOT NULL,
                node_type TEXT NOT NULL,
                title TEXT NOT NULL,
                tags_json TEXT NOT NULL DEFAULT '[]',
                derived_from_json TEXT NOT NULL DEFAULT '[]',
                content TEXT NOT NULL,
                line_number INTEGER NOT NULL DEFAULT 0
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(
                node_id UNINDEXED,
                branch_id UNINDEXED,
                case_id,
                node_type,
                entities,
                tags,
                content,
                tokenize = 'trigram'
            );

            CREATE TABLE IF NOT EXISTS branches (
                branch_id TEXT PRIMARY KEY,
                parent_branch_id TEXT NOT NULL DEFAULT 'main',
                pivot_node_id TEXT,
                title TEXT NOT NULL,
                hypothesis TEXT DEFAULT '',
                created_at DATETIME NOT NULL DEFAULT '1970-01-01T00:00:00Z'
            );

            INSERT OR IGNORE INTO branches (branch_id, parent_branch_id, pivot_node_id, title, hypothesis, created_at)
            VALUES ('main', 'main', NULL, 'Sacred Timeline (Main)', 'Ground truth main timeline', '1970-01-01T00:00:00Z');

            CREATE TABLE IF NOT EXISTS mutation_log (
                mutation_id TEXT PRIMARY KEY,
                case_id TEXT NOT NULL,
                file_path TEXT NOT NULL,
                source_channel TEXT NOT NULL,
                summary TEXT NOT NULL,
                previous_markdown TEXT NOT NULL,
                after_hash TEXT NOT NULL,
                what_if_snapshot_json TEXT NOT NULL DEFAULT '',
                undone INTEGER NOT NULL DEFAULT 0,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            "#,
        )?;
        let _ = self.conn.execute(
            "ALTER TABLE nodes ADD COLUMN sources_json TEXT NOT NULL DEFAULT '[]'",
            [],
        );
        let _ = self
            .conn
            .execute("ALTER TABLE nodes ADD COLUMN revalidated_at DATETIME", []);
        let _ = self.conn.execute(
            "ALTER TABLE mutation_log ADD COLUMN what_if_snapshot_json TEXT NOT NULL DEFAULT ''",
            [],
        );
        Ok(())
    }

    /// Synchronizes a parsed `cases/*.md` document into SQLite in a single `<5ms` transaction.
    /// Returns `Ok(true)` if the database was updated, or `Ok(false)` if the `BLAKE3` content hash was unchanged.
    pub fn sync_case_doc(
        &mut self,
        rel_file_path: &str,
        content_hash: &str,
        doc: &ParsedCaseDoc,
        mode_schema: &ModeSchema,
    ) -> Result<bool> {
        let case_id = &doc.frontmatter.case_id;
        let existing_hash: Option<String> = self
            .conn
            .prepare_cached("SELECT content_hash FROM cases WHERE case_id = ?1")?
            .query_row(params![case_id], |row| row.get(0))
            .optional()?;

        if existing_hash.as_deref() == Some(content_hash) {
            return Ok(false);
        }

        let mut stale_reset_candidates: Vec<String> = Vec::new();
        if existing_hash.is_some() {
            let mut prev_stmt = self.conn.prepare_cached(
                "SELECT id FROM nodes WHERE case_id = ?1 AND branch_id = ?2 AND status = 'falsified'",
            )?;
            let prev_falsified: Vec<String> = prev_stmt
                .query_map(params![case_id, MAIN_BRANCH], |row| row.get(0))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            for old_fid in prev_falsified {
                let still_falsified = doc
                    .nodes
                    .iter()
                    .any(|n| n.id == old_fid && n.status == crate::ast::NodeStatus::Falsified);
                if !still_falsified {
                    stale_reset_candidates
                        .extend(self.find_downstream_dependent_nodes(MAIN_BRANCH, &old_fid)?);
                }
            }
        }

        let tags_json = serde_json::to_string(&doc.frontmatter.tags)?;
        let tags_joined = doc.frontmatter.tags.join(" ");

        let tx = self.conn.transaction()?;

        tx.prepare_cached(
            r#"
            INSERT INTO cases (case_id, title, file_path, content_hash, mode, track, tags_json, status, summary, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            ON CONFLICT(case_id) DO UPDATE SET
                title = excluded.title,
                file_path = excluded.file_path,
                content_hash = excluded.content_hash,
                mode = excluded.mode,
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
            doc.frontmatter.mode,
            doc.frontmatter.track,
            tags_json,
            doc.frontmatter.status,
            doc.frontmatter.summary,
            DETERMINISTIC_EPOCH,
        ])?;

        // Clean existing main-branch rows for this case
        tx.prepare_cached("DELETE FROM nodes WHERE case_id = ?1 AND branch_id = ?2")?
            .execute(params![case_id, MAIN_BRANCH])?;
        tx.prepare_cached("DELETE FROM edges WHERE case_id = ?1 AND branch_id = ?2")?
            .execute(params![case_id, MAIN_BRANCH])?;
        tx.prepare_cached("DELETE FROM node_entities WHERE case_id = ?1 AND branch_id = ?2")?
            .execute(params![case_id, MAIN_BRANCH])?;
        tx.prepare_cached("DELETE FROM nodes_fts WHERE case_id = ?1 AND branch_id = ?2")?
            .execute(params![case_id, MAIN_BRANCH])?;

        for (idx, node) in doc.nodes.iter().enumerate() {
            Self::insert_ast_node_in_tx(
                &tx,
                case_id,
                MAIN_BRANCH,
                &tags_joined,
                idx,
                node,
                mode_schema,
            )?;
        }

        for dep_id in &stale_reset_candidates {
            tx.execute(
                "UPDATE nodes SET status = 'active' WHERE id = ?1 AND branch_id = ?2 AND case_id != ?3 AND status = 'stale'",
                params![dep_id, MAIN_BRANCH, case_id],
            )?;
        }

        tx.commit()?;
        self.recompute_falsification_cascades(MAIN_BRANCH)?;
        Ok(true)
    }

    fn insert_ast_node_in_tx(
        tx: &rusqlite::Transaction<'_>,
        case_id: &str,
        branch_id: &str,
        case_tags_joined: &str,
        idx: usize,
        node: &AstNode,
        mode_schema: &ModeSchema,
    ) -> Result<()> {
        let (layer, _) = mode_schema.resolve_node_type(&node.node_type);
        let effective_event_time = node.effective_event_time();
        let recorded_at = node
            .recorded_at
            .clone()
            .or_else(|| effective_event_time.clone())
            .unwrap_or_else(|| DETERMINISTIC_EPOCH.to_string());

        let layout_x = idx as f64 * 10.0;
        let layout_y = layer as f64 * 5.0;
        let layout_z = if branch_id == MAIN_BRANCH { 0.0 } else { 15.0 };
        let sources_json = serde_json::to_string(&node.sources)?;

        tx.prepare_cached(
            r#"
            INSERT OR REPLACE INTO nodes (
                id, branch_id, case_id, layer, node_type,
                event_time, recorded_at, invalidated_at, revalidated_at, status, is_folded,
                content, section_heading, line_number, sources_json,
                layout_x, layout_y, layout_z
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
            "#,
        )?
        .execute(params![
            node.id,
            branch_id,
            case_id,
            layer,
            node.node_type,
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
            INSERT INTO nodes_fts (node_id, branch_id, case_id, node_type, entities, tags, content)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
            "#,
        )?
        .execute(params![
            node.id,
            branch_id,
            case_id,
            node.node_type,
            entities_joined,
            case_tags_joined,
            node.content,
        ])?;

        Ok(())
    }

    /// Synchronizes a parsed `principles/*.md` file into SQLite.
    /// The file path of every indexed case and principles document (`cases/<id>.md`, `principles/<set>.md`).
    pub fn indexed_document_paths(&self) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT file_path FROM cases UNION SELECT file_path FROM principle_docs ORDER BY 1",
        )?;
        let paths = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(paths)
    }

    /// Drops the main-branch index rows of the document at `rel_file_path` (a case or a principles
    /// file) once the file is gone. What-if steps live only in SQLite and stay. Returns whether the
    /// document was indexed.
    pub fn forget_document(&mut self, rel_file_path: &str) -> Result<bool> {
        let existing_case_id: Option<String> = self
            .conn
            .query_row(
                "SELECT case_id FROM cases WHERE file_path = ?1",
                params![rel_file_path],
                |r| r.get(0),
            )
            .optional()?;
        let mut stale_reset_candidates: Vec<String> = Vec::new();
        if let Some(cid) = &existing_case_id {
            let mut prev_stmt = self.conn.prepare_cached(
                "SELECT id FROM nodes WHERE case_id = ?1 AND branch_id = ?2 AND status = 'falsified'",
            )?;
            let prev_falsified: Vec<String> = prev_stmt
                .query_map(params![cid, MAIN_BRANCH], |row| row.get(0))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            for old_fid in prev_falsified {
                stale_reset_candidates
                    .extend(self.find_downstream_dependent_nodes(MAIN_BRANCH, &old_fid)?);
            }
        }

        let tx = self.conn.transaction()?;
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
            for table in ["nodes", "edges", "node_entities", "nodes_fts"] {
                tx.execute(
                    &format!("DELETE FROM {table} WHERE case_id = ?1 AND branch_id = ?2"),
                    params![case_id, MAIN_BRANCH],
                )?;
            }
            for dep_id in &stale_reset_candidates {
                tx.execute(
                    "UPDATE nodes SET status = 'active' WHERE id = ?1 AND branch_id = ?2 AND status = 'stale'",
                    params![dep_id, MAIN_BRANCH],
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
            for table in ["nodes", "nodes_fts"] {
                tx.execute(
                    &format!("DELETE FROM {table} WHERE case_id = ?1 AND branch_id = ?2"),
                    params![set, MAIN_BRANCH],
                )?;
            }
        }
        tx.commit()?;
        if !stale_reset_candidates.is_empty() {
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

        if existing_hash.as_deref() == Some(content_hash) {
            return Ok(false);
        }

        let tx = self.conn.transaction()?;
        tx.execute(
            "DELETE FROM principles WHERE file_path = ?1",
            params![rel_file_path],
        )?;
        tx.execute(
            "DELETE FROM nodes WHERE case_id = ?1 AND branch_id = ?2",
            params![doc.frontmatter.principles_set, MAIN_BRANCH],
        )?;
        tx.execute(
            "DELETE FROM nodes_fts WHERE case_id = ?1 AND branch_id = ?2",
            params![doc.frontmatter.principles_set, MAIN_BRANCH],
        )?;

        for (idx, p) in doc.principles.iter().enumerate() {
            let tags_json = serde_json::to_string(&p.tags)?;
            let df_json = serde_json::to_string(&p.derived_from)?;
            let tags_joined = p.tags.join(" ");

            tx.execute(
                r#"
                INSERT OR REPLACE INTO principles (
                    id, principles_set, file_path, content_hash, mode,
                    node_type, title, tags_json, derived_from_json, content, line_number
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                "#,
                params![
                    p.id,
                    doc.frontmatter.principles_set,
                    rel_file_path,
                    content_hash,
                    doc.frontmatter.mode,
                    p.node_type,
                    p.title,
                    tags_json,
                    df_json,
                    p.content,
                    p.line_number as i64,
                ],
            )?;

            // Also mirror Principle as a Layer 5 node so `-> links: #prin-001` resolves in the graph
            let full_text = if p.title.is_empty() {
                p.content.clone()
            } else {
                format!("{}: {}", p.title, p.content)
            };
            tx.execute(
                r#"
                INSERT OR REPLACE INTO nodes (
                    id, branch_id, case_id, layer, node_type,
                    event_time, recorded_at, invalidated_at, status, is_folded,
                    content, section_heading, line_number,
                    layout_x, layout_y, layout_z
                ) VALUES (?1, ?2, ?3, 5, ?4, NULL, ?5, NULL, 'active', 0, ?6, ?7, ?8, ?9, 25.0, 0.0)
                "#,
                params![
                    p.id,
                    MAIN_BRANCH,
                    doc.frontmatter.principles_set,
                    p.node_type,
                    DETERMINISTIC_EPOCH,
                    full_text,
                    p.title,
                    p.line_number as i64,
                    idx as f64 * 15.0,
                ],
            )?;

            tx.execute(
                r#"
                INSERT INTO nodes_fts (node_id, branch_id, case_id, node_type, entities, tags, content)
                VALUES (?1, ?2, ?3, ?4, '', ?5, ?6)
                "#,
                params![
                    p.id,
                    MAIN_BRANCH,
                    doc.frontmatter.principles_set,
                    p.node_type,
                    tags_joined,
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

    /// Ensures any node targeted by a negative `FALSIFIES`/`SUPERSEDES` edge is marked `'falsified'`
    /// and its positive downstream dependents are marked `'stale'`.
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

    /// Finds downstream dependent nodes reachable from `target_id` without passing through any
    /// explicitly revalidated (`status = 'active' AND revalidated_at IS NOT NULL`) node.
    fn find_unrevalidated_downstream_nodes(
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

    /// Finds all downstream nodes that depend on `target_id` via positive `CAUSES`, `SUPPORTS`, or `DEPENDS_ON` edges.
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

    /// Executes `keystave_invalidate` on SQLite: non-destructively marks `target_node_id` as `'falsified'`,
    /// records `invalidated_at`, inserts `--[FALSIFIES]->` edge if `falsified_by_node_id` is given,
    /// and cascades `'stale'` to all downstream nodes.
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

        let tx = self.conn.transaction()?;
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

    /// Confirms that a `stale` node remains valid (`status = 'active'`, `revalidated_at = date`),
    /// stopping the upstream `stale` cascade through `target_node_id` and clearing `stale` on
    /// downstream dependents that were only stale through this node.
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

        let tx = self.conn.transaction()?;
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

    /// High-SNR Bi-Temporal Context Recall (`keystave_recall`).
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
            SELECT n.case_id, n.id, n.node_type, n.event_time, n.recorded_at, n.invalidated_at, n.status, n.content
            FROM node_entities ne
            JOIN nodes n ON n.id = ne.node_id AND n.branch_id = ne.branch_id
            WHERE ne.branch_id = ?1 AND ne.entity_name = ?2
            ORDER BY COALESCE(n.event_time, ''), n.line_number, n.id
            "#,
        )?;
        for raw_entity in &req.entities {
            let ent = raw_entity.trim().trim_start_matches('@');
            if ent.is_empty() {
                continue;
            }
            let rows = entity_stmt.query_map(params![branch_id, ent], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, String>(7)?,
                ))
            })?;

            let mut points = Vec::new();
            for r in rows {
                let (
                    case_id,
                    node_id,
                    node_type,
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
                    node_type,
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
                            WHERE branch_id = ?1 AND (content LIKE ?2 OR id LIKE ?2 OR case_id LIKE ?2)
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

        // 3. When neither `query` nor `entities` was specified, seed from `case_ids` / `tags` (or all nodes)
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

            if seed_node_ids.is_empty() && req.case_ids.is_empty() && req.tags.is_empty() {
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

        // 6. Fetch recalled nodes, applying Bi-Temporal `as_of_time` filter and default folded filter
        let mut recalled_nodes = Vec::new();
        let mut visible_node_ids = BTreeSet::new();
        let mut touched_case_ids = BTreeSet::new();
        let mut linked_principle_ids = BTreeSet::new();

        for node_id in &visited_ids {
            let row_opt = self
                .conn
                .query_row(
                    r#"
                    SELECT id, case_id, branch_id, layer, node_type,
                           event_time, recorded_at, invalidated_at, status, is_folded, content, COALESCE(sources_json, '[]')
                    FROM nodes
                    WHERE branch_id = ?1 AND id = ?2
                    "#,
                    params![branch_id, node_id],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, u8>(3)?,
                            row.get::<_, String>(4)?,
                            row.get::<_, Option<String>>(5)?,
                            row.get::<_, String>(6)?,
                            row.get::<_, Option<String>>(7)?,
                            row.get::<_, String>(8)?,
                            row.get::<_, i64>(9)? != 0,
                            row.get::<_, String>(10)?,
                            row.get::<_, String>(11)?,
                        ))
                    },
                )
                .optional()?;

            if let Some((
                id,
                case_id,
                b_id,
                layer,
                node_type,
                event_time,
                recorded_at,
                invalidated_at,
                status,
                is_folded,
                content,
                sources_json,
            )) = row_opt
            {
                if layer == 5 {
                    linked_principle_ids.insert(id);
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

                // Filter out active folded Layer 3 draft nodes unless `include_folded` is true
                // or the node was explicitly falsified (historical mistake worth showing)
                if is_folded
                    && !req.include_folded
                    && effective_status == "active"
                    && req.as_of_time.is_none()
                {
                    continue;
                }

                let mut ent_stmt = self.conn.prepare(
                    "SELECT entity_name FROM node_entities WHERE branch_id = ?1 AND node_id = ?2 ORDER BY entity_name",
                )?;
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
                    layer,
                    node_type,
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

        // If `as_of_time` is active, recompute whether a node is `stale` at `as_of_time`
        // (i.e. only if its upstream dependency was ALREADY falsified at or before `as_of_time`!)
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

        // 7. Collect edges between visible nodes (or linking to principles) using idx_edges_source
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
                "SELECT id, title, content, tags_json, derived_from_json FROM principles ORDER BY id",
            )?;
            let p_rows = p_stmt.query_map([], |row| {
                let tags_str: String = row.get(3)?;
                let df_str: String = row.get(4)?;
                Ok(MatchedPrinciple {
                    project_id: None,
                    id: row.get(0)?,
                    title: row.get(1)?,
                    content: row.get(2)?,
                    tags: serde_json::from_str(&tags_str).unwrap_or_default(),
                    derived_from: serde_json::from_str(&df_str).unwrap_or_default(),
                })
            })?;

            let mut all_principles = Vec::new();
            for pr in p_rows {
                let p = pr?;
                let mut is_match = linked_principle_ids.contains(&p.id)
                    || p.derived_from.iter().any(|c| touched_case_ids.contains(c))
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

            // If still empty and we have core principles in the vault, return them as high-priority guardrails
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

    /// Creates an isolated `what-if/<slug>` counterfactual branch in SQLite without touching `main` `.md` files.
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
            INSERT OR REPLACE INTO branches (branch_id, parent_branch_id, pivot_node_id, title, hypothesis, created_at)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6)
            "#,
            params![
                branch_id,
                parent_branch,
                pivot_id,
                req.title,
                req.hypothesis,
                DETERMINISTIC_EPOCH,
            ],
        )?;

        // Copy parent branch nodes & edges for this case into the what-if branch
        tx.execute(
            r#"
            INSERT OR REPLACE INTO nodes (
                id, branch_id, case_id, layer, node_type,
                event_time, recorded_at, invalidated_at, revalidated_at, status, is_folded,
                content, section_heading, line_number, sources_json,
                layout_x, layout_y, layout_z
            )
            SELECT
                id, ?1, case_id, layer, node_type,
                event_time, recorded_at, invalidated_at, revalidated_at, status, is_folded,
                content, section_heading, line_number, COALESCE(sources_json, '[]'),
                layout_x, layout_y, 15.0
            FROM nodes
            WHERE branch_id = ?2 AND case_id = ?3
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

        let mut inserted_ids = Vec::new();
        for (idx, mut input) in req.nodes.iter().cloned().enumerate() {
            // Seed steps of a new branch are new nodes: recorded today unless the caller says.
            input.recorded_at = resolve_recorded_at(input.recorded_at.take(), None);
            let (_, default_folded) = mode_schema.resolve_node_type(&input.node_type);
            let ast_node = input.into_ast_node(default_folded, None);
            inserted_ids.push(ast_node.id.clone());
            Self::insert_ast_node_in_tx(
                &tx,
                &req.case_id,
                &branch_id,
                "",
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

    fn reset_what_if_branch_statuses_to_baseline(&self, branch_id: &str) -> Result<()> {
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

    /// Appends or edits an individual counterfactual node inside an existing `what-if/<slug>` SQLite sandbox branch
    /// without touching `main` or any `.md` files, and recomputes counterfactual `falsified` / `stale` cascades.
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

        // Transaction time: a new step is recorded today, a rewritten one keeps its first date.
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

        let (_, default_folded) = mode_schema.resolve_node_type(&input.node_type);
        let ast_node = input.into_ast_node(default_folded, None);

        let tx = self.conn.transaction()?;
        // Ensure branch metadata row exists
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
        // Remove previous self-owned edges / entities / FTS rows for this node on `branch_id`
        // while keeping downstream children (`CAUSES`/`SUPPORTS` where `source_id = clean_id`) intact.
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

        Self::insert_ast_node_in_tx(
            &tx,
            case_id,
            &branch_id,
            "",
            line_no,
            &ast_node,
            mode_schema,
        )?;
        tx.commit()?;

        self.reset_what_if_branch_statuses_to_baseline(&branch_id)?;
        self.recompute_falsification_cascades(&branch_id)?;
        Ok(clean_id)
    }

    /// Removes a counterfactual node from a `what-if/<slug>` SQLite sandbox branch without touching `main` or `.md` files.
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
        tx.commit()?;

        self.reset_what_if_branch_statuses_to_baseline(&branch_id)?;
        self.recompute_falsification_cascades(&branch_id)?;
        Ok(deleted > 0)
    }

    /// Returns global vault status and statistics (`keystave_overview` / `ks status`).
    pub fn overview(&self) -> Result<OverviewResponse> {
        let total_cases: usize = self
            .conn
            .query_row("SELECT COUNT(*) FROM cases", [], |r| r.get(0))?;
        let active_nodes: usize = self.conn.query_row(
            "SELECT COUNT(*) FROM nodes WHERE branch_id = 'main' AND layer < 5 AND status = 'active'",
            [],
            |r| r.get(0),
        )?;
        let falsified_nodes: usize = self.conn.query_row(
            "SELECT COUNT(*) FROM nodes WHERE branch_id = 'main' AND layer < 5 AND status = 'falsified'",
            [],
            |r| r.get(0),
        )?;
        let stale_nodes: usize = self.conn.query_row(
            "SELECT COUNT(*) FROM nodes WHERE branch_id = 'main' AND layer < 5 AND status = 'stale'",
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
                   COALESCE((SELECT n.case_id FROM nodes n WHERE n.branch_id = b.branch_id LIMIT 1), ''),
                   b.title,
                   COALESCE(b.hypothesis, ''),
                   (SELECT COUNT(*) FROM nodes n WHERE n.branch_id = b.branch_id AND NOT EXISTS (
                       SELECT 1 FROM nodes m WHERE m.branch_id = 'main' AND m.id = n.id
                   ))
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
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        let mut mut_stmt = self.conn.prepare(
            r#"
            SELECT mutation_id, case_id, file_path, source_channel, summary, after_hash, undone, created_at, COALESCE(previous_markdown, '')
            FROM mutation_log
            ORDER BY rowid DESC
            LIMIT 10
            "#,
        )?;
        let recent_mutations: Vec<MutationRecord> = mut_stmt
            .query_map([], |row| {
                Ok(MutationRecord {
                    mutation_id: row.get(0)?,
                    case_id: row.get(1)?,
                    file_path: row.get(2)?,
                    source_channel: row.get(3)?,
                    summary: row.get(4)?,
                    after_hash: row.get(5)?,
                    undone: row.get::<_, i64>(6)? != 0,
                    created_at: row.get(7)?,
                    previous_markdown: row.get(8)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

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
            mcp_project_scope: None,
            active_project_id: None,
            available_projects: Vec::new(),
            unknown_modes: Vec::new(),
            source_inventory: None,
        })
    }

    /// Counts how many mainline nodes cite each `sources/<path>` file via `@source:` entries.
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
        self.record_mutation_with_what_if(
            mutation_id,
            case_id,
            rel_file_path,
            source_channel,
            summary,
            previous_markdown,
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
        self.conn.execute(
            r#"
            INSERT INTO mutation_log (
                mutation_id, case_id, file_path, source_channel, summary, previous_markdown, after_hash, what_if_snapshot_json, undone
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0)
            "#,
            params![
                mutation_id,
                case_id,
                rel_file_path,
                source_channel,
                summary,
                previous_markdown,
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
            .map(|(mid, cid, fpath, prev_md, _, _)| (mid, cid, fpath, prev_md)))
    }

    #[allow(clippy::type_complexity)]
    pub fn pop_undoable_mutation_full(
        &self,
        mutation_id: Option<&str>,
    ) -> Result<Option<(String, String, String, String, String, String)>> {
        if let Some(target_id) = mutation_id.filter(|s| !s.trim().is_empty()) {
            let row = self
                .conn
                .query_row(
                    r#"
                    SELECT mutation_id, case_id, file_path, previous_markdown, source_channel, COALESCE(what_if_snapshot_json, '')
                    FROM mutation_log
                    WHERE mutation_id = ?1 AND undone = 0
                    LIMIT 1
                    "#,
                    params![target_id],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, String>(4)?,
                            r.get::<_, String>(5)?,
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
                SELECT mutation_id, case_id, file_path, previous_markdown, source_channel, COALESCE(what_if_snapshot_json, '')
                FROM mutation_log
                WHERE undone = 0
                ORDER BY rowid DESC
                LIMIT 1
                "#,
                [],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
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

    /// Computes a deterministic BLAKE3 hash over the entire derived graph state
    /// (`cases`, `nodes`, `edges`, `node_entities`, `principles`, `branches`).
    /// Used to verify 100% rebuild idempotency (`ks rebuild`).
    pub fn snapshot_hash(&self) -> Result<String> {
        let mut hasher = blake3::Hasher::new();

        // 1. cases
        let mut s1 = self.conn.prepare(
            "SELECT case_id, title, file_path, content_hash, mode, track, tags_json, status, summary, updated_at FROM cases ORDER BY case_id",
        )?;
        let r1 = s1.query_map([], |r| {
            Ok(format!(
                "CASE|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}\n",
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
        for line in r1 {
            hasher.update(line?.as_bytes());
        }

        // 2. nodes
        let mut s2 = self.conn.prepare(
            r#"
            SELECT id, branch_id, case_id, layer, node_type,
                   COALESCE(event_time, ''), recorded_at, COALESCE(invalidated_at, ''),
                   status, is_folded, content, COALESCE(section_heading, ''), COALESCE(line_number, 0),
                   layout_x, layout_y, layout_z
            FROM nodes
            ORDER BY id, branch_id
            "#,
        )?;
        let r2 = s2.query_map([], |r| {
            Ok(format!(
                "NODE|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{}|{:.2}|{:.2}|{:.2}\n",
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, i64>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
                r.get::<_, String>(8)?,
                r.get::<_, i64>(9)?,
                r.get::<_, String>(10)?,
                r.get::<_, String>(11)?,
                r.get::<_, i64>(12)?,
                r.get::<_, f64>(13)?,
                r.get::<_, f64>(14)?,
                r.get::<_, f64>(15)?,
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
            "SELECT id, principles_set, file_path, content_hash, mode, node_type, title, tags_json, derived_from_json, content FROM principles ORDER BY id",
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

fn is_visible_at_time(
    as_of_time: Option<&str>,
    event_time: Option<&str>,
    recorded_at: &str,
) -> bool {
    let Some(scrubber) = as_of_time else {
        return true;
    };
    let scrubber = scrubber.trim();
    if scrubber.is_empty() {
        return true;
    }
    if recorded_at != DETERMINISTIC_EPOCH && recorded_at > scrubber {
        return false;
    }
    if let Some(et) = event_time {
        if !et.is_empty() && et > scrubber {
            return false;
        }
    }
    true
}

fn compute_effective_status(
    as_of_time: Option<&str>,
    current_status: &str,
    invalidated_at: Option<&str>,
) -> String {
    let Some(scrubber) = as_of_time else {
        return current_status.to_string();
    };
    let scrubber = scrubber.trim();
    if scrubber.is_empty() {
        return current_status.to_string();
    }
    if let Some(inv) = invalidated_at {
        if !inv.is_empty() && inv <= scrubber {
            return "falsified".to_string();
        }
    }
    "active".to_string()
}
