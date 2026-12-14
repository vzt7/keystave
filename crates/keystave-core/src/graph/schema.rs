use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use rusqlite::Connection;

use crate::error::Result;
use crate::format_versions::GRAPH_DB_VERSION;

use super::GraphDb;

fn sqlite_sidecar_path(sqlite_path: &Path, suffix: &str) -> std::path::PathBuf {
    let mut os = sqlite_path.as_os_str().to_os_string();
    os.push(suffix);
    std::path::PathBuf::from(os)
}

pub(super) fn remove_sqlite_with_sidecars(sqlite_path: &Path) {
    let _ = fs::remove_file(sqlite_path);
    let _ = fs::remove_file(sqlite_sidecar_path(sqlite_path, "-wal"));
    let _ = fs::remove_file(sqlite_sidecar_path(sqlite_path, "-shm"));
}

const EXPECTED_SQLITE_TABLES: &[(&str, &[&str])] = &[
    (
        "cases",
        &[
            "case_id",
            "title",
            "file_path",
            "content_hash",
            "track",
            "tags_json",
            "status",
            "summary",
            "updated_at",
        ],
    ),
    (
        "nodes",
        &[
            "id",
            "branch_id",
            "case_id",
            "tier",
            "kind",
            "class",
            "maturity",
            "rank",
            "event_time",
            "recorded_at",
            "invalidated_at",
            "revalidated_at",
            "status",
            "is_folded",
            "content",
            "section_heading",
            "line_number",
            "sources_json",
            "layout_x",
            "layout_y",
            "layout_z",
        ],
    ),
    (
        "edges",
        &[
            "source_id",
            "target_id",
            "branch_id",
            "case_id",
            "polarity",
            "relation",
            "created_at",
        ],
    ),
    (
        "node_entities",
        &[
            "node_id",
            "branch_id",
            "entity_name",
            "case_id",
            "event_time",
        ],
    ),
    (
        "principle_docs",
        &["file_path", "principles_set", "content_hash"],
    ),
    (
        "principles",
        &[
            "id",
            "principles_set",
            "file_path",
            "content_hash",
            "kind",
            "class",
            "title",
            "tags_json",
            "derived_from_json",
            "content",
            "line_number",
        ],
    ),
    (
        "nodes_fts",
        &[
            "node_id",
            "branch_id",
            "case_id",
            "kind",
            "class",
            "entities",
            "tags",
            "case_title",
            "case_summary",
            "content",
        ],
    ),
    (
        "nodes_fts_words",
        &[
            "node_id",
            "branch_id",
            "case_id",
            "kind",
            "class",
            "entities",
            "tags",
            "case_title",
            "case_summary",
            "content",
        ],
    ),
    (
        "branches",
        &[
            "branch_id",
            "parent_branch_id",
            "case_id",
            "pivot_node_id",
            "title",
            "hypothesis",
            "created_at",
        ],
    ),
    (
        "mutation_log",
        &[
            "mutation_id",
            "case_id",
            "file_path",
            "source_channel",
            "summary",
            "previous_markdown",
            "files_snapshot_json",
            "after_hash",
            "what_if_snapshot_json",
            "undone",
            "created_at",
        ],
    ),
];

fn table_columns(conn: &Connection, table: &str) -> Result<BTreeSet<String>> {
    let mut cols = BTreeSet::new();
    let mut stmt = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(1))?;
    for name in rows {
        cols.insert(name?);
    }
    Ok(cols)
}

fn table_missing_column(conn: &Connection, table: &str, column: &str) -> Result<bool> {
    let cols = table_columns(conn, table)?;
    Ok(!cols.is_empty() && !cols.contains(column))
}

fn ensure_additive_column_in_tx(
    conn: &Connection,
    table: &str,
    column: &str,
    column_def: &str,
) -> Result<()> {
    if table_missing_column(conn, table, column)? {
        conn.execute(
            &format!("ALTER TABLE {table} ADD COLUMN {column} {column_def}"),
            [],
        )?;
    }
    Ok(())
}

fn fts_tables_need_upgrade(conn: &Connection) -> Result<bool> {
    let fts_cols = table_columns(conn, "nodes_fts")?;
    let words_cols = table_columns(conn, "nodes_fts_words")?;
    Ok(!fts_cols.contains("case_title")
        || !fts_cols.contains("case_summary")
        || !words_cols.contains("case_title")
        || !words_cols.contains("case_summary"))
}

/// Drops, recreates, and repopulates `nodes_fts` and `nodes_fts_words` from `nodes` / `cases` /
/// `principles` / `node_entities` on `conn`. Caller must already hold an active write transaction.
pub(super) fn rebuild_fts_tables_in_active_tx(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        r#"
        DROP TABLE IF EXISTS nodes_fts;
        DROP TABLE IF EXISTS nodes_fts_words;

        CREATE VIRTUAL TABLE nodes_fts USING fts5(
            node_id UNINDEXED,
            branch_id UNINDEXED,
            case_id,
            kind,
            class,
            entities,
            tags,
            case_title,
            case_summary,
            content,
            tokenize = 'trigram'
        );

        CREATE VIRTUAL TABLE nodes_fts_words USING fts5(
            node_id UNINDEXED,
            branch_id UNINDEXED,
            case_id,
            kind,
            class,
            entities,
            tags,
            case_title,
            case_summary,
            content,
            tokenize = 'porter unicode61'
        );
        "#,
    )?;

    let mut stmt = conn.prepare(
        r#"
        SELECT n.id, n.branch_id, n.case_id, n.tier, n.kind, n.class, n.content,
               COALESCE(c.title, ''), COALESCE(c.summary, ''), COALESCE(c.tags_json, '[]'),
               COALESCE(p.title, ''), COALESCE(p.tags_json, '[]')
        FROM nodes n
        LEFT JOIN cases c ON c.case_id = n.case_id AND n.tier = 'case'
        LEFT JOIN principles p ON p.id = n.id AND n.tier = 'principle'
        "#,
    )?;
    let mut ent_stmt = conn.prepare(
        "SELECT entity_name FROM node_entities WHERE branch_id = ?1 AND node_id = ?2 ORDER BY entity_name",
    )?;
    let mut ins_trigram = conn.prepare(
        r#"
        INSERT INTO nodes_fts (
            node_id, branch_id, case_id, kind, class, entities, tags, case_title, case_summary, content
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
        "#,
    )?;
    let mut ins_words = conn.prepare(
        r#"
        INSERT INTO nodes_fts_words (
            node_id, branch_id, case_id, kind, class, entities, tags, case_title, case_summary, content
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
        "#,
    )?;

    let rows = stmt.query_map([], |r| {
        Ok((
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
            r.get::<_, String>(10)?,
            r.get::<_, String>(11)?,
        ))
    })?;

    for row in rows {
        let (
            node_id,
            branch_id,
            case_id,
            tier,
            kind,
            class,
            content,
            case_title,
            case_summary,
            case_tags_json,
            prin_title,
            prin_tags_json,
        ) = row?;
        let entities_joined = if tier == "case" {
            let ents: Vec<String> = ent_stmt
                .query_map(rusqlite::params![&branch_id, &node_id], |r| r.get(0))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            ents.join(" ")
        } else {
            String::new()
        };
        let (title, summary, tags_json) = if tier == "principle" {
            (prin_title, String::new(), prin_tags_json)
        } else {
            (case_title, case_summary, case_tags_json)
        };
        let tags_joined = serde_json::from_str::<Vec<String>>(&tags_json)
            .unwrap_or_default()
            .join(" ");
        ins_trigram.execute(rusqlite::params![
            &node_id,
            &branch_id,
            &case_id,
            &kind,
            &class,
            &entities_joined,
            &tags_joined,
            &title,
            &summary,
            &content,
        ])?;
        ins_words.execute(rusqlite::params![
            &node_id,
            &branch_id,
            &case_id,
            &kind,
            &class,
            &entities_joined,
            &tags_joined,
            &title,
            &summary,
            &content,
        ])?;
    }
    Ok(())
}

fn core_tables_ready_for_fts_upgrade(conn: &Connection) -> Result<bool> {
    let nodes_cols = table_columns(conn, "nodes")?;
    let cases_cols = table_columns(conn, "cases")?;
    Ok([
        "id",
        "branch_id",
        "case_id",
        "tier",
        "kind",
        "class",
        "content",
    ]
    .iter()
    .all(|c| nodes_cols.contains(*c))
        && ["case_id", "title", "summary", "tags_json"]
            .iter()
            .all(|c| cases_cols.contains(*c)))
}

pub(super) fn apply_additive_column_upgrades(conn: &Connection) -> Result<()> {
    // Fast read-only pre-check so already-current DBs avoid taking a write lock on open.
    let needs_branches_case_id = table_missing_column(conn, "branches", "case_id")?;
    let needs_files_snapshot = table_missing_column(conn, "mutation_log", "files_snapshot_json")?;
    let needs_fts_upgrade =
        core_tables_ready_for_fts_upgrade(conn)? && fts_tables_need_upgrade(conn)?;
    if !needs_branches_case_id && !needs_files_snapshot && !needs_fts_upgrade {
        return Ok(());
    }

    // Acquire write lock up front (`BEGIN IMMEDIATE`) and re-check inside the lock so two
    // concurrent processes opening a legacy DB serialize cleanly and never hit duplicate-column DDL races.
    conn.execute_batch("BEGIN IMMEDIATE;")?;
    let outcome = (|| -> Result<()> {
        ensure_additive_column_in_tx(conn, "branches", "case_id", "TEXT NOT NULL DEFAULT ''")?;
        ensure_additive_column_in_tx(
            conn,
            "mutation_log",
            "files_snapshot_json",
            "TEXT NOT NULL DEFAULT '[]'",
        )?;
        // Upgrade FTS5 indexes in place (preserving `mutation_log`) only when core tables already
        // match the current schema (pre-v2 incompatible DBs fall through to full Markdown rebuild).
        if core_tables_ready_for_fts_upgrade(conn)? && fts_tables_need_upgrade(conn)? {
            rebuild_fts_tables_in_active_tx(conn)?;
        }
        Ok(())
    })();

    match outcome {
        Ok(()) => {
            conn.execute_batch("COMMIT;")?;
            Ok(())
        }
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(err)
        }
    }
}

pub(super) fn sqlite_schema_matches_current(conn: &Connection) -> Result<bool> {
    for &(table, expected_cols) in EXPECTED_SQLITE_TABLES {
        let cols = table_columns(conn, table)?;
        if expected_cols.iter().any(|col| !cols.contains(*col)) {
            return Ok(false);
        }
    }
    Ok(true)
}

impl GraphDb {
    pub(super) fn init_pragmas_and_schema(&self) -> Result<()> {
        self.conn.execute_batch(&format!(
            r#"
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;
            PRAGMA busy_timeout = 5000;
            PRAGMA user_version = {GRAPH_DB_VERSION};

            CREATE TABLE IF NOT EXISTS cases (
                case_id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                file_path TEXT NOT NULL UNIQUE,
                content_hash TEXT NOT NULL,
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
                tier TEXT NOT NULL DEFAULT 'case'
                    CHECK (tier IN ('case', 'principle')),
                kind TEXT NOT NULL,
                class TEXT NOT NULL
                    CHECK (class IN ('evidence', 'claim', 'question', 'option', 'decision', 'outcome', 'goal', 'principle', 'unclassified')),
                maturity TEXT NOT NULL DEFAULT 'working'
                    CHECK (maturity IN ('draft', 'working', 'settled')),
                rank INTEGER NOT NULL DEFAULT 2,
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
            CREATE INDEX IF NOT EXISTS idx_nodes_class ON nodes(branch_id, class, status);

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
                kind TEXT NOT NULL,
                class TEXT NOT NULL DEFAULT 'principle',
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
                kind,
                class,
                entities,
                tags,
                case_title,
                case_summary,
                content,
                tokenize = 'trigram'
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts_words USING fts5(
                node_id UNINDEXED,
                branch_id UNINDEXED,
                case_id,
                kind,
                class,
                entities,
                tags,
                case_title,
                case_summary,
                content,
                tokenize = 'porter unicode61'
            );

            CREATE TABLE IF NOT EXISTS branches (
                branch_id TEXT PRIMARY KEY,
                parent_branch_id TEXT NOT NULL DEFAULT 'main',
                case_id TEXT NOT NULL DEFAULT '',
                pivot_node_id TEXT,
                title TEXT NOT NULL,
                hypothesis TEXT DEFAULT '',
                created_at DATETIME NOT NULL DEFAULT '1970-01-01T00:00:00Z'
            );

            CREATE TABLE IF NOT EXISTS mutation_log (
                mutation_id TEXT PRIMARY KEY,
                case_id TEXT NOT NULL,
                file_path TEXT NOT NULL,
                source_channel TEXT NOT NULL,
                summary TEXT NOT NULL,
                previous_markdown TEXT NOT NULL,
                files_snapshot_json TEXT NOT NULL DEFAULT '[]',
                after_hash TEXT NOT NULL,
                what_if_snapshot_json TEXT NOT NULL DEFAULT '',
                undone INTEGER NOT NULL DEFAULT 0,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            "#
        ))?;
        apply_additive_column_upgrades(&self.conn)?;
        self.conn.execute(
            "INSERT OR IGNORE INTO branches (branch_id, parent_branch_id, case_id, pivot_node_id, title, hypothesis, created_at)
             VALUES ('main', 'main', '', NULL, 'Sacred Timeline (Main)', 'Ground truth main timeline', '1970-01-01T00:00:00Z')",
            [],
        )?;
        Ok(())
    }
}
