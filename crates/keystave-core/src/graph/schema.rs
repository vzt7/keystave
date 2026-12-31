use std::collections::BTreeSet;

use rusqlite::Connection;

use crate::error::{KeystaveError, Result};
use crate::format_versions::GRAPH_DB_VERSION;

use super::GraphDb;

pub(super) fn writable_version(conn: &Connection) -> Result<i32> {
    let version = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version > GRAPH_DB_VERSION {
        return Err(KeystaveError::InvalidInput(
            "Graph database was written by a newer version of Keystave and is read-only".into(),
        ));
    }
    Ok(version)
}

const EXPECTED_SQLITE_TABLES: &[(&str, &[&str])] = &[
    ("cause_reservations", &["effect", "cause", "lhs", "rhs"]),
    (
        "cause_sources",
        &[
            "cause", "effect", "path", "anchor", "stamp", "status", "binding",
        ],
    ),
    (
        "cause_points",
        &[
            "id",
            "path",
            "case_id",
            "anchor",
            "identity",
            "moved_at",
            "label",
            "proof_version",
        ],
    ),
    (
        "cause_proofs",
        &[
            "cause",
            "effect",
            "case_id",
            "lhs",
            "rhs",
            "blocked",
            "bound_lhs",
            "bound_rhs",
        ],
    ),
    ("project_revision", &["id", "generation", "graph", "files"]),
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
            "cascade_stale",
            "is_folded",
            "is_branch_step",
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
            "projection_hash",
            "generation_id",
            "created_at",
        ],
    ),
    ("mutation_blocks", &["digest", "data"]),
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
            "canvas_target_json",
            "snapshot_root",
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

// Rebuilds replace the derived tables in place. Keep this row monotonic across
// rebuilds so an already-open workbench can distinguish the new projection.
fn ensure_project_revision(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS project_revision (
            id INTEGER PRIMARY KEY CHECK(id = 1),
            generation INTEGER NOT NULL, graph INTEGER NOT NULL, files INTEGER NOT NULL
        );
        INSERT OR IGNORE INTO project_revision(id, generation, graph, files) VALUES(1, 0, 0, 0);",
    )?;
    Ok(())
}

fn upgrade_history_columns(conn: &Connection) -> Result<()> {
    if table_columns(conn, "mutation_log")?.is_empty() {
        return Ok(());
    }
    ensure_additive_column_in_tx(conn, "mutation_log", "snapshot_root", "BLOB")?;
    // History survives a projection rebuild. Blocks can be shared by any
    // two entries, including undone ones still visible in the diff viewer.
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS mutation_blocks (
            digest BLOB PRIMARY KEY, data BLOB NOT NULL
        );
        CREATE TRIGGER IF NOT EXISTS clear_mutation_blocks
        AFTER DELETE ON mutation_log WHEN NOT EXISTS (SELECT 1 FROM mutation_log)
        BEGIN DELETE FROM mutation_blocks; END;",
    )?;
    ensure_additive_column_in_tx(conn, "mutation_log", "canvas_target_json", "TEXT")?;
    ensure_additive_column_in_tx(
        conn,
        "mutation_log",
        "files_snapshot_json",
        "TEXT NOT NULL DEFAULT '[]'",
    )?;
    ensure_additive_column_in_tx(
        conn,
        "mutation_log",
        "what_if_snapshot_json",
        "TEXT NOT NULL DEFAULT ''",
    )
}

// The public graph contains only usable links. The organizer also needs
// access to the original directed pair when processing a correction.
fn ensure_cause_index(conn: &Connection) -> Result<()> {
    // The original stamps never change. A binding is cached for a specific
    // directed claim or reporting source, not inferred from its endpoints.
    // Current stamps bind the complete event at write time. A suspended
    // current claim does not need a historical migration on every poll.
    let primary = "bound_lhs IS NULL AND (substr(lhs,17,1)<'f' OR substr(rhs,17,1)<'f')";
    // Early V5 signed a borrowed claim (bit 26) without signing its
    // observation. Only cross-note pairs need a checkpoint for that point.
    let observation = "blocked!=0 AND bound_lhs IS NULL AND (
        (length(lhs)=64 AND substr(lhs,17,2) GLOB 'f[4-7c-f]') OR
        (length(rhs)=64 AND substr(rhs,17,2) GLOB 'f[4-7c-f]'))";
    let report = "binding IS NULL AND substr(stamp,17,1)<'f'";
    conn.execute_batch(&format!(
        "CREATE INDEX IF NOT EXISTS cases_to_sync ON cases(case_id) WHERE content_hash='';
         CREATE TABLE IF NOT EXISTS cause_points (
           id TEXT PRIMARY KEY, path TEXT NOT NULL, case_id TEXT NOT NULL,
           anchor TEXT NOT NULL DEFAULT '', identity TEXT
         ) WITHOUT ROWID;
         CREATE INDEX IF NOT EXISTS cause_points_path ON cause_points(path);
         CREATE INDEX IF NOT EXISTS cause_points_case ON cause_points(case_id);
         CREATE TABLE IF NOT EXISTS cause_reservations (
           effect TEXT NOT NULL REFERENCES cause_points(id) ON DELETE CASCADE,
           cause TEXT NOT NULL, rhs TEXT, PRIMARY KEY(effect,cause)
         ) WITHOUT ROWID;
         CREATE TABLE IF NOT EXISTS cause_sources (
           cause TEXT NOT NULL,effect TEXT NOT NULL,path TEXT NOT NULL,
           anchor TEXT NOT NULL,stamp TEXT NOT NULL,status INTEGER NOT NULL DEFAULT 0,binding TEXT,
           PRIMARY KEY(cause,effect,path)
         ) WITHOUT ROWID;
         CREATE INDEX IF NOT EXISTS cause_sources_path ON cause_sources(path);
         CREATE INDEX IF NOT EXISTS cause_sources_effect ON cause_sources(effect);
         CREATE TABLE IF NOT EXISTS cause_proofs (
           cause TEXT NOT NULL, effect TEXT NOT NULL, case_id TEXT NOT NULL,
           lhs TEXT NOT NULL, rhs TEXT NOT NULL, blocked INTEGER NOT NULL, bound_lhs TEXT, bound_rhs TEXT,
           PRIMARY KEY(cause,effect)
         ) WITHOUT ROWID;
         CREATE INDEX IF NOT EXISTS cause_proofs_effect ON cause_proofs(effect);
         CREATE INDEX IF NOT EXISTS cause_proofs_case ON cause_proofs(case_id);
         CREATE INDEX IF NOT EXISTS cause_proofs_blocked ON cause_proofs(effect,cause) WHERE blocked != 0;
         DROP INDEX IF EXISTS cause_proofs_unverified;
         CREATE INDEX IF NOT EXISTS cause_proofs_pending_v5 ON cause_proofs(effect,cause) WHERE {primary};
         CREATE INDEX IF NOT EXISTS cause_proofs_pending_observation ON cause_proofs(effect,cause) WHERE {observation};
         CREATE INDEX IF NOT EXISTS cause_sources_pending_v5 ON cause_sources(effect,cause) WHERE {report};
         DROP VIEW IF EXISTS unbound_causes;
         CREATE VIEW unbound_causes AS
           SELECT cause,effect FROM cause_proofs WHERE {primary}
           UNION ALL SELECT p.cause,p.effect FROM cause_proofs p
             CROSS JOIN cause_points a ON a.id=p.cause CROSS JOIN cause_points b ON b.id=p.effect
             WHERE {observation} AND a.path!=b.path
           UNION ALL SELECT s.cause,s.effect FROM cause_sources s WHERE {report}
             AND EXISTS (SELECT 1 FROM cause_proofs p WHERE p.cause=s.cause AND p.effect=s.effect);
         CREATE VIEW IF NOT EXISTS organizer_edges AS
           SELECT source_id,target_id,branch_id,polarity,relation FROM edges
           UNION ALL
           SELECT cause,effect,'main','positive','CAUSES' FROM cause_proofs WHERE blocked != 0;",
    ))?;
    ensure_additive_column_in_tx(conn, "cause_reservations", "lhs", "TEXT")?;
    ensure_additive_column_in_tx(conn, "cause_reservations", "rhs", "TEXT")?;
    ensure_additive_column_in_tx(conn, "cause_points", "label", "TEXT NOT NULL DEFAULT ''")?;
    // Older writers replace the endpoints but cannot say which proofs
    // they understood. Only a current parser can mark a case as read.
    ensure_additive_column_in_tx(
        conn,
        "cause_points",
        "proof_version",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    conn.execute_batch(
        "DROP INDEX IF EXISTS cause_points_label;
         DROP INDEX IF EXISTS cause_reservations_cause;
         CREATE INDEX IF NOT EXISTS cause_reservations_by_cause ON cause_reservations(cause);
         DROP INDEX IF EXISTS cause_points_unread;
         CREATE INDEX IF NOT EXISTS cause_points_unread_v2 ON cause_points(case_id) WHERE proof_version<2;
         CREATE INDEX IF NOT EXISTS cause_points_by_label ON cause_points(label,path);",
    )?;
    ensure_additive_column_in_tx(conn, "cause_points", "moved_at", "INTEGER")?;
    conn.execute_batch("CREATE INDEX IF NOT EXISTS cause_points_moved ON cause_points(moved_at) WHERE moved_at IS NOT NULL;")?;
    Ok(())
}

/// Recheck under the writer lock in case another opener has already updated the schema.
pub(super) fn apply_additive_column_upgrades(conn: &Connection) -> Result<()> {
    let missing_cascade = table_missing_column(conn, "nodes", "cascade_stale")?;
    ensure_additive_column_in_tx(conn, "nodes", "cascade_stale", "INTEGER NOT NULL DEFAULT 0")?;
    let legacy = !has_source_index(conn)? || table_columns(conn, "cause_points")?.is_empty();
    let missing_ownership = table_missing_column(conn, "nodes", "is_branch_step")?;
    ensure_additive_column_in_tx(
        conn,
        "nodes",
        "is_branch_step",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    ensure_additive_column_in_tx(conn, "branches", "case_id", "TEXT NOT NULL DEFAULT ''")?;
    ensure_additive_column_in_tx(conn, "branches", "projection_hash", "BLOB")?;
    ensure_additive_column_in_tx(
        conn,
        "branches",
        "generation_id",
        "TEXT NOT NULL DEFAULT ''",
    )?;
    if missing_ownership && table_columns(conn, "branches")?.contains("branch_id") {
        conn.execute(
            "UPDATE branches SET generation_id='' WHERE branch_id!='main'",
            [],
        )?;
    }
    ensure_project_revision(conn)?;
    let columns = table_columns(conn, "cause_reservations")?;
    let missing_claims = !columns.contains("lhs")
        || !columns.contains("rhs")
        || table_missing_column(conn, "cause_points", "label")?
        || !conn
            .prepare("SELECT 1 FROM sqlite_schema WHERE name='cause_reservations_by_cause'")?
            .exists([])?;
    let migrate_anchors = legacy || table_missing_column(conn, "cause_points", "anchor")?;
    let split = table_missing_column(conn, "cause_proofs", "bound_lhs")?;
    let old_scope: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name IN ('cause_proofs_unbound','cause_proofs_legacy','cause_proofs_pending'))",
        [],
        |row| row.get(0),
    )?;
    if migrate_anchors
        || split
        || old_scope
        || table_missing_column(conn, "cause_sources", "binding")?
    {
        conn.execute_batch(
            "DROP VIEW IF EXISTS unbound_causes;
            DROP INDEX IF EXISTS cause_proofs_unbound;
            DROP INDEX IF EXISTS cause_sources_unbound;
            DROP INDEX IF EXISTS cause_proofs_legacy;
            DROP INDEX IF EXISTS cause_sources_legacy;
            DROP INDEX IF EXISTS cause_proofs_pending;
            DROP INDEX IF EXISTS cause_sources_pending;",
        )?;
        ensure_additive_column_in_tx(conn, "cause_proofs", "bound_lhs", "TEXT")?;
        ensure_additive_column_in_tx(conn, "cause_proofs", "bound_rhs", "TEXT")?;
        ensure_additive_column_in_tx(conn, "cause_sources", "binding", "TEXT")?;
        if old_scope {
            // Invalidate only derived bindings from older parsers once. The signed
            // Markdown and its original SQLite stamps remain unchanged.
            conn.execute_batch(
                "UPDATE cause_proofs SET bound_lhs=NULL,bound_rhs=NULL WHERE substr(bound_lhs,17,1)>='8';
                 UPDATE cause_sources SET binding=NULL WHERE substr(binding,17,1)>='8';",
            )?;
        }
    }
    ensure_cause_index(conn)?;
    ensure_additive_column_in_tx(conn, "cause_points", "anchor", "TEXT NOT NULL DEFAULT ''")?;
    ensure_additive_column_in_tx(conn, "cause_points", "identity", "TEXT")?;
    if split && tables_match(conn, true, true)? {
        // Older caches replaced (and sometimes cleared) the original stamp.
        // Reload just those cases from Markdown during the next sync.
        conn.execute_batch(
            "UPDATE cases SET content_hash='' WHERE case_id IN (
               SELECT case_id FROM cause_proofs WHERE length(lhs)!=64 OR length(rhs)!=64
               UNION SELECT p.case_id FROM cause_sources s JOIN cause_points p ON p.id=s.effect
                    WHERE length(s.stamp)!=64);
             UPDATE cause_points SET identity=NULL WHERE case_id IN (SELECT case_id FROM cases WHERE content_hash='');",
        )?;
    }
    upgrade_history_columns(conn)?;
    if fts_tables_need_upgrade(conn)? && tables_match(conn, false, true)? {
        rebuild_fts_tables_in_active_tx(conn)?;
    }
    if missing_cascade && tables_match(conn, true, true)? {
        // Only old stale rows have ambiguous provenance. Re-index just their
        // documents on the next sync to recover the authored state.
        conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_edges_negative ON edges(branch_id, target_id) WHERE polarity='negative';
             UPDATE cases SET content_hash='' WHERE case_id IN (
                SELECT case_id FROM nodes WHERE branch_id='main' AND status='stale'
             );",
        )?;
    }
    if legacy && tables_match(conn, true, true)? {
        // No case rewrite or resubmission on upgrade. An old organizer
        // edge is unverified until the host supplies an authenticated baseline.
        conn.execute_batch(
            "INSERT OR IGNORE INTO cause_points(id,path,case_id)
             SELECT n.id, coalesce(substr(json_extract(n.sources_json,'$[0]'),1,
                instr(json_extract(n.sources_json,'$[0]')||'#L','#L')-1),''), n.case_id
             FROM nodes n JOIN cases c ON n.case_id=c.case_id
             WHERE n.branch_id='main' AND n.id LIKE '%-org-%'
             AND EXISTS(SELECT 1 FROM json_each(c.tags_json) WHERE value='keystave-organizer-v1');
             INSERT OR IGNORE INTO cause_proofs(cause,effect,case_id,lhs,rhs,blocked)
             SELECT e.source_id,e.target_id,e.case_id,'','',0 FROM edges e
             JOIN cause_points p ON p.id=e.target_id JOIN cause_points q ON q.id=e.source_id
             WHERE e.branch_id='main' AND e.relation='CAUSES';",
        )?;
    }
    if missing_claims && tables_match(conn, true, true)? {
        // If only part of the projection was replaced, the endpoint
        // version may have survived even though its claims did not.
        conn.execute(
            "UPDATE cause_points SET proof_version=0 WHERE proof_version!=0",
            [],
        )?;
    }
    if migrate_anchors && tables_match(conn, true, true)? {
        conn.execute(
            "UPDATE cause_points SET anchor=coalesce((
                SELECT substr(json_extract(n.sources_json,'$[0]'),length(cause_points.path)+2)
                FROM nodes n WHERE n.branch_id='main' AND n.id=cause_points.id
            ),'')",
            [],
        )?;
    }
    Ok(())
}

fn tables_match(conn: &Connection, include_fts: bool, require_blocks: bool) -> Result<bool> {
    for &(table, expected_cols) in EXPECTED_SQLITE_TABLES {
        if !include_fts && matches!(table, "nodes_fts" | "nodes_fts_words") {
            continue;
        }
        if !require_blocks
            && matches!(
                table,
                "mutation_blocks"
                    | "cause_points"
                    | "cause_proofs"
                    | "cause_sources"
                    | "cause_reservations"
            )
        {
            continue;
        }
        let cols = table_columns(conn, table)?;
        if expected_cols.iter().any(|col| {
            !cols.contains(*col)
                && (require_blocks
                    || !matches!(
                        (table, *col),
                        ("mutation_log", "snapshot_root") | ("nodes", "cascade_stale")
                    ))
        }) {
            return Ok(false);
        }
    }
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM branches WHERE branch_id = 'main')",
        [],
        |r| r.get(0),
    )?)
}

fn has_source_index(conn: &Connection) -> Result<bool> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name='cause_sources_effect')",
        [],
        |r| r.get(0),
    )?)
}

pub(super) fn sqlite_schema_matches_current(conn: &Connection) -> Result<bool> {
    Ok(has_source_index(conn)?
        && conn.query_row(
            "SELECT count(*)=7 FROM sqlite_schema
             WHERE name IN ('cause_points_unread_v2','cause_reservations_by_cause','cause_points_by_label',
                            'unbound_causes','cause_proofs_pending_v5','cause_sources_pending_v5',
                            'cause_proofs_pending_observation')",
            [],
            |r| r.get::<_, bool>(0),
        )?
        && tables_match(conn, true, true)?)
}

pub(super) fn sqlite_schema_readable(conn: &Connection) -> Result<bool> {
    tables_match(conn, true, false)
}

/// A read-only connection can span an additive upgrade by another process.
/// Resolve the optional field at each history query instead of at open.
pub(super) fn snapshot_root_expr(conn: &Connection) -> Result<&'static str> {
    Ok(
        if table_missing_column(conn, "mutation_log", "snapshot_root")? {
            "NULL"
        } else {
            "snapshot_root"
        },
    )
}

impl GraphDb {
    pub(crate) fn check_index_version(&self) -> Result<()> {
        writable_version(&self.conn)?;
        Ok(())
    }

    /// Called under the writer lock. A full rebuild by an older client
    /// can replace the schema while this connection is still open.
    pub(crate) fn unread_proof_cases(&self, external: bool) -> Result<BTreeSet<String>> {
        // A pre-proof rebuild can leave the proof index present while
        // replacing nodes and edges with an older schema.
        let upgrade = if external {
            !sqlite_schema_matches_current(&self.conn)?
        } else {
            !self
                .conn
                .prepare_cached("SELECT 1 FROM sqlite_schema WHERE name='cause_points_unread_v2'")?
                .exists([])?
        };
        if upgrade {
            apply_additive_column_upgrades(&self.conn)?;
        }
        let mut paths = BTreeSet::new();
        if external {
            // Pre-proof writers replace cases and edges but leave newer
            // proof tables intact. A blocked edge can be physically present
            // even though its verdict and parser version are both current.
            // They can also stop parsing at a proof and lose @source. A
            // relocated line is fine, a missing or different owner is not.
            // Reindex only inconsistent authors, retaining verified identities.
            self.conn.execute(
                "UPDATE cases SET content_hash='' WHERE case_id IN (
                    SELECT p.case_id FROM cause_proofs p
                    WHERE (p.blocked=0) != EXISTS (
                        SELECT 1 FROM edges e WHERE e.branch_id='main' AND e.relation='CAUSES'
                        AND e.source_id=p.cause AND e.target_id=p.effect
                    )
                    UNION ALL
                    SELECT p.case_id FROM cause_points p LEFT JOIN nodes n
                        ON n.id=p.id AND n.case_id=p.case_id AND n.is_branch_step=0
                    WHERE p.path!='' AND substr(json_extract(n.sources_json,'$[0]'),1,length(p.path)+1)
                        IS NOT (p.path || '#')
                )",
                [],
            )?;
            // Additive migrations can also invalidate an authored stale
            // status or a historical binding. Replay them in this transaction.
            let mut stale = self
                .conn
                .prepare_cached("SELECT file_path FROM cases WHERE content_hash=''")?;
            for path in stale.query_map([], |r| r.get::<_, String>(0))? {
                paths.insert(path?);
            }
        }
        let mut query = self.conn.prepare_cached(
            "SELECT DISTINCT c.file_path FROM cause_points p CROSS JOIN cases c
                ON c.case_id=p.case_id WHERE p.proof_version<2",
        )?;
        for path in query.query_map([], |row| row.get::<_, String>(0))? {
            paths.insert(path?);
        }
        if !paths.is_empty() {
            // A legacy parser can lose inherited citations while computing
            // the same branch digest from unchanged Markdown and verdicts.
            // Invalidate only projections that inherit from a replayed case.
            self.conn.execute(
                "UPDATE branches SET projection_hash=NULL
                 WHERE branch_id!='main' AND case_id IN (
                    SELECT case_id FROM cases WHERE content_hash=''
                    UNION ALL SELECT case_id FROM cause_points WHERE proof_version<2
                 )",
                [],
            )?;
        }
        Ok(paths)
    }

    pub(crate) fn reset_derived_schema(&self, mode: &crate::mode::ModeSchema) -> Result<()> {
        reset_derived_schema(&self.conn)?;
        // The cold replay already applies this mode to every inserted document.
        Self::record_mode_projection(&self.conn, mode)
    }
}

/// Called under a write transaction or on a fresh, private in-memory connection. Keep the
/// operation log and commit markers in place so that undo order and recovery survive a rebuild.
pub(super) fn reset_derived_schema(conn: &Connection) -> Result<()> {
    writable_version(conn)?;
    conn.execute_batch(&format!(
        r#"
            DROP TABLE IF EXISTS nodes_fts;
            DROP TABLE IF EXISTS nodes_fts_words;
            DROP TABLE IF EXISTS node_entities;
            DROP VIEW IF EXISTS organizer_edges;
            DROP VIEW IF EXISTS unbound_causes;
            DROP TABLE IF EXISTS cause_sources;
            DROP TABLE IF EXISTS cause_reservations;
            DROP TABLE IF EXISTS cause_proofs;
            DROP TABLE IF EXISTS cause_points;
            DROP TABLE IF EXISTS edges;
            DROP TABLE IF EXISTS nodes;
            DROP TABLE IF EXISTS cases;
            DROP TABLE IF EXISTS principles;
            DROP TABLE IF EXISTS principle_docs;
            DROP TABLE IF EXISTS branches;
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
                cascade_stale INTEGER NOT NULL DEFAULT 0,
                is_folded INTEGER NOT NULL DEFAULT 0,
                is_branch_step INTEGER NOT NULL DEFAULT 0,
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
            CREATE INDEX IF NOT EXISTS idx_edges_negative ON edges(branch_id, target_id) WHERE polarity='negative';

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
                projection_hash BLOB,
                generation_id TEXT NOT NULL DEFAULT '',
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
                canvas_target_json TEXT,
                snapshot_root BLOB,
                undone INTEGER NOT NULL DEFAULT 0,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            "#
        ))?;
    ensure_project_revision(conn)?;
    ensure_cause_index(conn)?;
    upgrade_history_columns(conn)?;
    conn.execute(
        "INSERT INTO branches (branch_id, parent_branch_id, case_id, pivot_node_id, title, hypothesis, created_at)
         VALUES ('main', 'main', '', NULL, 'Sacred Timeline (Main)', 'Ground truth main timeline', '1970-01-01T00:00:00Z')",
        [],
    )?;
    if !sqlite_schema_matches_current(conn)? {
        return Err(KeystaveError::InvalidInput(
            "Cannot rebuild the graph without preserving the existing mutation_log schema".into(),
        ));
    }
    Ok(())
}
