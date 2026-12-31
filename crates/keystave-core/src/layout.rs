use std::collections::{BTreeMap, HashMap};
use std::time::Instant;

use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::graph::{is_visible_at_time, status_at, GraphDb, StatusChange, MAIN_BRANCH};
use crate::mode::{ModeSchema, NodeClass, NodeMaturity};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ViewportDimension {
    #[serde(rename = "2d")]
    D2,
    #[serde(rename = "2.5d")]
    D2_5,
    #[serde(rename = "3d")]
    D3,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Vec3 {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

impl Vec3 {
    pub const fn new(x: f64, y: f64, z: f64) -> Self {
        Self { x, y, z }
    }

    pub fn distance_squared(&self, other: &Self) -> f64 {
        let dx = self.x - other.x;
        let dy = self.y - other.y;
        let dz = self.z - other.z;
        dx * dx + dy * dy + dz * dz
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct CubicBezier3D {
    pub p0: Vec3,
    pub p1: Vec3,
    pub p2: Vec3,
    pub p3: Vec3,
}

impl CubicBezier3D {
    pub fn from_endpoints(p0: Vec3, p3: Vec3, arch_z: f64) -> Self {
        let dx = (p3.x - p0.x).abs().max(4.0) * 0.45;
        let sign = if p3.x >= p0.x { 1.0 } else { -1.0 };
        let p1 = Vec3::new(p0.x + sign * dx, p0.y, p0.z + arch_z);
        let p2 = Vec3::new(p3.x - sign * dx, p3.y, p3.z + arch_z);
        Self { p0, p1, p2, p3 }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NodeSpatialLayout {
    pub node_id: String,
    pub branch_id: String,
    pub case_id: String,
    #[serde(default = "default_case_tier")]
    pub tier: String,
    pub track: String,
    pub kind: String,
    pub class: NodeClass,
    #[serde(default)]
    pub maturity: NodeMaturity,
    pub rank: u8,
    pub status: String,
    pub mesh_shape: String,
    pub event_time: Option<String>,
    pub recorded_at: String,
    pub invalidated_at: Option<String>,
    /// Sorted transitions from the default historical state (active). Live uses `status`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub status_changes: Vec<StatusChange>,
    pub content: String,
    pub line_number: usize,
    #[serde(default)]
    pub sources: Vec<String>,
    #[serde(default)]
    pub is_folded: bool,
    /// The branch Markdown owns this step, even if main now has the same ID.
    #[serde(default)]
    pub is_branch_step: bool,
    /// Mainline entities are available in ribbons. A sandbox can have its own
    /// tags for the same ID, so expose them only on sandbox projections.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entities: Option<Vec<String>>,
    pub pos_2d: Vec3,
    pub pos_2_5d: Vec3,
    pub pos_3d: Vec3,
}

impl NodeSpatialLayout {
    pub fn is_visible_at_time(&self, at: Option<&str>) -> bool {
        is_visible_at_time(at, self.event_time.as_deref(), &self.recorded_at)
    }

    pub fn status_at(&self, at: Option<&str>) -> &str {
        status_at(
            at,
            &self.status,
            &self.status_changes,
            self.invalidated_at.as_deref(),
        )
    }
}

fn default_case_tier() -> String {
    "case".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EdgeCurveLayout {
    pub source_id: String,
    pub target_id: String,
    pub branch_id: String,
    pub polarity: String,
    pub relation: String,
    pub curve_2d: CubicBezier3D,
    pub curve_2_5d: CubicBezier3D,
    pub curve_3d: CubicBezier3D,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntityThreadRibbon {
    pub entity_name: String,
    pub node_ids: Vec<String>,
    pub segments_2d: Vec<CubicBezier3D>,
    pub segments_2_5d: Vec<CubicBezier3D>,
    pub segments_3d: Vec<CubicBezier3D>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SceneLayout {
    /// Host-only baseline. Workbench IPC revisions remain monotonic across projects.
    #[serde(skip)]
    pub project_revision: crate::graph::ProjectRevision,
    pub nodes: Vec<NodeSpatialLayout>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub what_if_steps: BTreeMap<String, Vec<crate::graph::WhatIfStepPreview>>,
    pub edges: Vec<EdgeCurveLayout>,
    pub entity_ribbons: BTreeMap<String, EntityThreadRibbon>,
    pub compute_elapsed_micros: u128,
}

#[derive(Debug, Clone)]
struct RawNodeRow {
    id: String,
    branch_id: String,
    case_id: String,
    tier: String,
    track: String,
    kind: String,
    class: NodeClass,
    maturity: NodeMaturity,
    rank: u8,
    status: String,
    event_time: Option<String>,
    recorded_at: String,
    invalidated_at: Option<String>,
    content: String,
    line_number: i64,
    sources: Vec<String>,
    is_folded: bool,
    is_branch_step: bool,
}

fn row_str<'a>(r: &'a rusqlite::Row<'_>, idx: usize) -> rusqlite::Result<&'a str> {
    r.get_ref(idx)?.as_str().map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(idx, rusqlite::types::Type::Text, Box::new(e))
    })
}

impl GraphDb {
    /// Computes deterministic 2D, 2.5D, and 3D coordinates, Cubic Bézier edge curves,
    /// and `@entity` thread ribbons across all visible branches in `<2ms`, and persists
    /// the primary 3D coordinates `(layout_x, layout_y, layout_z)` into the `nodes` table.
    pub fn compute_scene_layout(
        &mut self,
        mode_schema: &ModeSchema,
        include_what_if_branches: bool,
        persist_to_sqlite: bool,
    ) -> Result<SceneLayout> {
        let start = Instant::now();
        // Read the sequence and every scene table from the same SQLite snapshot.
        // Coordinate writes are presentation data and never advance the project.
        let behavior = if persist_to_sqlite {
            rusqlite::TransactionBehavior::Immediate
        } else {
            rusqlite::TransactionBehavior::Deferred
        };
        let tx = rusqlite::Transaction::new_unchecked(&self.conn, behavior)?;
        if persist_to_sqlite {
            self.check_index_version()?;
        }
        let project_revision = self.project_revision()?;

        let mut case_tracks: HashMap<String, String> = HashMap::new();
        {
            let mut c_stmt = self
                .conn
                .prepare_cached("SELECT case_id, track FROM cases")?;
            let c_rows =
                c_stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for cr in c_rows {
                let (cid, trk) = cr?;
                case_tracks.insert(cid, trk);
            }
        }

        let sql = if include_what_if_branches {
            r#"
            SELECT id, branch_id, case_id, tier, kind, class, maturity, rank, status,
                   event_time, recorded_at, invalidated_at, COALESCE(line_number, 0), COALESCE(content, ''), COALESCE(sources_json, '[]'), is_folded, is_branch_step
            FROM nodes
            WHERE is_folded = 0 OR status = 'falsified'
            "#
        } else {
            r#"
            SELECT id, branch_id, case_id, tier, kind, class, maturity, rank, status,
                   event_time, recorded_at, invalidated_at, COALESCE(line_number, 0), COALESCE(content, ''), COALESCE(sources_json, '[]'), is_folded, is_branch_step
            FROM nodes
            WHERE branch_id = 'main' AND (is_folded = 0 OR status = 'falsified')
            "#
        };

        let mut raw_nodes: Vec<RawNodeRow> = {
            let mut stmt = self.conn.prepare_cached(sql)?;
            let mapped = stmt.query_map([], |r| {
                let case_id: String = r.get(2)?;
                let track = case_tracks
                    .get(&case_id)
                    .cloned()
                    .unwrap_or_else(|| MAIN_BRANCH.to_string());
                let class_str = r.get_ref(5)?.as_str().unwrap_or("unclassified");
                let mat_str = r.get_ref(6)?.as_str().unwrap_or("working");
                let sources_raw = r.get_ref(14)?.as_str().unwrap_or("");
                let sources: Vec<String> = if sources_raw.is_empty() || sources_raw == "[]" {
                    Vec::new()
                } else {
                    serde_json::from_str(sources_raw).unwrap_or_default()
                };
                Ok(RawNodeRow {
                    id: r.get(0)?,
                    branch_id: r.get(1)?,
                    case_id,
                    tier: r.get(3)?,
                    track,
                    kind: r.get(4)?,
                    class: NodeClass::parse_any(class_str),
                    maturity: NodeMaturity::parse_opt(mat_str).unwrap_or(NodeMaturity::Working),
                    rank: r.get(7)?,
                    status: r.get(8)?,
                    event_time: r.get(9)?,
                    recorded_at: r.get(10)?,
                    invalidated_at: r.get(11)?,
                    line_number: r.get(12)?,
                    content: r.get(13)?,
                    sources,
                    is_folded: r.get(15)?,
                    is_branch_step: r.get(16)?,
                })
            })?;
            mapped.collect::<std::result::Result<Vec<_>, _>>()?
        };

        // A falsified root is included in the scene even when folded. Skip the history
        // query entirely for branches with no dated invalidations.
        let mut histories = HashMap::new();
        for row in &raw_nodes {
            if row.invalidated_at.is_some() && !histories.contains_key(&row.branch_id) {
                histories.insert(row.branch_id.clone(), self.status_history(&row.branch_id)?);
            }
        }

        raw_nodes.sort_unstable_by(|a, b| {
            let et_a = a.event_time.as_deref().unwrap_or("9999-99-99");
            let et_b = b.event_time.as_deref().unwrap_or("9999-99-99");
            et_a.cmp(et_b)
                .then_with(|| a.recorded_at.cmp(&b.recorded_at))
                .then_with(|| a.case_id.cmp(&b.case_id))
                .then_with(|| a.line_number.cmp(&b.line_number))
                .then_with(|| a.id.cmp(&b.id))
                .then_with(|| a.branch_id.cmp(&b.branch_id))
        });

        let resolved_buckets: Vec<(usize, usize, usize)> = {
            let mut tracks: Vec<&str> = Vec::new();
            let mut branches: Vec<&str> = Vec::new();

            for row in &raw_nodes {
                let t = row.track.as_str();
                if !tracks.contains(&t) {
                    tracks.push(t);
                }
                let b = row.branch_id.as_str();
                if b != MAIN_BRANCH && !branches.contains(&b) {
                    branches.push(b);
                }
            }
            tracks.sort_unstable();
            branches.sort_unstable();

            let mut prev_some_et: Option<&str> = None;
            let mut cur_time_idx = 0usize;
            raw_nodes
                .iter()
                .map(|r| {
                    let t_idx = tracks.binary_search(&r.track.as_str()).unwrap_or(0);
                    let b_idx = if r.branch_id == MAIN_BRANCH {
                        0
                    } else {
                        branches
                            .binary_search(&r.branch_id.as_str())
                            .map(|i| i + 1)
                            .unwrap_or(0)
                    };
                    let x_bucket = match r.event_time.as_deref() {
                        Some(et) => {
                            match prev_some_et {
                                None => {
                                    prev_some_et = Some(et);
                                    cur_time_idx = 0;
                                }
                                Some(prev) if prev != et => {
                                    prev_some_et = Some(et);
                                    cur_time_idx += 1;
                                }
                                _ => {}
                            }
                            cur_time_idx
                        }
                        None => r.line_number as usize,
                    };
                    (t_idx, b_idx, x_bucket)
                })
                .collect()
        };

        // Pre-cache resolved shapes & elevations per distinct kind so 10k-node layouts don't re-scan `kinds`
        let mut kind_cache: HashMap<String, (String, f64)> = HashMap::new();

        let mut bucket_occupancy: HashMap<(usize, usize, usize), usize> =
            HashMap::with_capacity(raw_nodes.len());
        let mut node_layouts: Vec<NodeSpatialLayout> = Vec::with_capacity(raw_nodes.len());

        for (r, (t_idx, b_idx, x_bucket)) in raw_nodes.into_iter().zip(resolved_buckets) {
            let slot_entry = bucket_occupancy
                .entry((b_idx, t_idx, x_bucket))
                .or_insert(0);
            let slot = *slot_entry;
            *slot_entry += 1;

            let (mesh_shape, elevation_offset) = if r.tier == "principle" {
                (
                    NodeClass::Principle.default_mesh_shape().to_string(),
                    NodeClass::Principle.default_elevation_offset(),
                )
            } else if let Some(cached) = kind_cache.get(&r.kind) {
                cached.clone()
            } else {
                let res = mode_schema.resolve_kind(&r.kind);
                let pair = (res.mesh_shape, res.elevation_offset);
                kind_cache.insert(r.kind.clone(), pair.clone());
                pair
            };

            let rank = r.rank.clamp(1, 6);
            let base_x = (x_bucket as f64) * 18.0 + (slot as f64) * 3.8;

            // 2D Orthographic Blueprint
            let pos_2d = Vec3::new(
                base_x,
                (t_idx as f64) * 32.0
                    + (rank as f64 - 1.0) * 4.2
                    + (slot as f64) * 2.2
                    + (b_idx as f64) * 160.0,
                0.0,
            );

            // 2.5D Tactical Sandbox
            let branch_z_2_5d = if b_idx == 0 {
                0.0
            } else {
                4.0 + (b_idx as f64 - 1.0) * 4.5
            };
            let pos_2_5d = Vec3::new(
                base_x,
                (t_idx as f64) * 28.0 + (slot as f64) * 2.5 + (b_idx as f64) * 6.0,
                elevation_offset + branch_z_2_5d,
            );

            // 3D Chronos Corridor
            let branch_z_3d = if b_idx == 0 {
                0.0
            } else {
                12.0 + (b_idx as f64) * 10.0
            };
            let pos_3d = Vec3::new(
                base_x,
                (rank as f64 - 3.0) * 5.2 + (slot as f64) * 2.4,
                (t_idx as f64) * 20.0 + branch_z_3d,
            );

            let status_changes = histories
                .get_mut(&r.branch_id)
                .map(|history| history.take(&r.id))
                .unwrap_or_default();
            node_layouts.push(NodeSpatialLayout {
                status_changes,
                node_id: r.id,
                entities: (r.branch_id != MAIN_BRANCH).then(Vec::new),
                is_folded: r.is_folded,
                is_branch_step: r.is_branch_step,
                branch_id: r.branch_id,
                case_id: r.case_id,
                tier: r.tier,
                track: r.track,
                kind: r.kind,
                class: r.class,
                maturity: r.maturity,
                rank,
                status: r.status,
                mesh_shape,
                event_time: r.event_time,
                recorded_at: r.recorded_at,
                invalidated_at: r.invalidated_at,
                content: r.content,
                line_number: r.line_number.max(0) as usize,
                sources: r.sources,
                pos_2d,
                pos_2_5d,
                pos_3d,
            });
        }

        let mut node_lookup: HashMap<(&str, &str), usize> =
            HashMap::with_capacity(node_layouts.len());
        for (idx, nl) in node_layouts.iter().enumerate() {
            node_lookup.insert((nl.node_id.as_str(), nl.branch_id.as_str()), idx);
        }

        if persist_to_sqlite && !node_layouts.is_empty() {
            let mut update_stmt = tx.prepare_cached(
                    "UPDATE nodes SET layout_x = ?1, layout_y = ?2, layout_z = ?3 WHERE id = ?4 AND branch_id = ?5",
                )?;
            for nl in &node_layouts {
                update_stmt.execute(params![
                    nl.pos_3d.x,
                    nl.pos_3d.y,
                    nl.pos_3d.z,
                    nl.node_id,
                    nl.branch_id,
                ])?;
            }
        }

        let mut edge_layouts = Vec::new();
        {
            let edge_sql = if include_what_if_branches {
                "SELECT source_id, target_id, branch_id, polarity, relation FROM edges"
            } else {
                "SELECT source_id, target_id, branch_id, polarity, relation FROM edges WHERE branch_id = 'main'"
            };
            let mut edge_stmt = self.conn.prepare_cached(edge_sql)?;
            let mut edge_rows = edge_stmt.query([])?;

            while let Some(r) = edge_rows.next()? {
                let source_str = row_str(r, 0)?;
                let target_str = row_str(r, 1)?;
                let branch_str = row_str(r, 2)?;
                let src_idx = node_lookup
                    .get(&(source_str, branch_str))
                    .or_else(|| node_lookup.get(&(source_str, MAIN_BRANCH)));
                let dst_idx = node_lookup
                    .get(&(target_str, branch_str))
                    .or_else(|| node_lookup.get(&(target_str, MAIN_BRANCH)));

                if let (Some(&s_i), Some(&d_i)) = (src_idx, dst_idx) {
                    let s_node = &node_layouts[s_i];
                    let d_node = &node_layouts[d_i];
                    let polarity_str = row_str(r, 3)?;
                    let relation_str = row_str(r, 4)?;
                    let arch = if polarity_str == "negative" { 1.5 } else { 0.0 };

                    edge_layouts.push(EdgeCurveLayout {
                        source_id: source_str.to_string(),
                        target_id: target_str.to_string(),
                        branch_id: branch_str.to_string(),
                        polarity: polarity_str.to_string(),
                        relation: relation_str.to_string(),
                        curve_2d: CubicBezier3D::from_endpoints(s_node.pos_2d, d_node.pos_2d, 0.0),
                        curve_2_5d: CubicBezier3D::from_endpoints(
                            s_node.pos_2_5d,
                            d_node.pos_2_5d,
                            arch,
                        ),
                        curve_3d: CubicBezier3D::from_endpoints(s_node.pos_3d, d_node.pos_3d, arch),
                    });
                }
            }
        }

        let mut entity_ribbons = BTreeMap::new();
        {
            let mut ent_stmt = self.conn.prepare_cached(if include_what_if_branches {
                "SELECT entity_name, node_id, branch_id FROM node_entities"
            } else {
                "SELECT entity_name, node_id, branch_id FROM node_entities WHERE branch_id = 'main'"
            })?;
            let mut branch_entities = Vec::new();
            let mut rows = ent_stmt.query([])?;

            let mut grouped: BTreeMap<String, Vec<usize>> = BTreeMap::new();
            while let Some(r) = rows.next()? {
                let nid = row_str(r, 1)?;
                let branch = row_str(r, 2)?;
                if let Some(&idx) = node_lookup.get(&(nid, branch)) {
                    let ename = row_str(r, 0)?;
                    if branch != MAIN_BRANCH {
                        branch_entities.push((idx, ename.to_string()));
                        continue;
                    }
                    if let Some(vec) = grouped.get_mut(ename) {
                        vec.push(idx);
                    } else {
                        grouped.insert(ename.to_string(), vec![idx]);
                    }
                }
            }

            for (idx, name) in branch_entities {
                node_layouts[idx]
                    .entities
                    .get_or_insert_with(Vec::new)
                    .push(name);
            }
            for (entity_name, mut indices) in grouped {
                indices.sort_unstable();
                let seg_cap = indices.len().saturating_sub(1);
                let mut segments_2d = Vec::with_capacity(seg_cap);
                let mut segments_2_5d = Vec::with_capacity(seg_cap);
                let mut segments_3d = Vec::with_capacity(seg_cap);

                for pair in indices.windows(2) {
                    let s_node = &node_layouts[pair[0]];
                    let d_node = &node_layouts[pair[1]];

                    segments_2d.push(CubicBezier3D::from_endpoints(
                        s_node.pos_2d,
                        d_node.pos_2d,
                        0.0,
                    ));
                    segments_2_5d.push(CubicBezier3D::from_endpoints(
                        s_node.pos_2_5d,
                        d_node.pos_2_5d,
                        0.5,
                    ));
                    segments_3d.push(CubicBezier3D::from_endpoints(
                        s_node.pos_3d,
                        d_node.pos_3d,
                        0.5,
                    ));
                }

                let node_ids = indices
                    .into_iter()
                    .map(|i| node_layouts[i].node_id.clone())
                    .collect();

                entity_ribbons.insert(
                    entity_name.clone(),
                    EntityThreadRibbon {
                        entity_name,
                        node_ids,
                        segments_2d,
                        segments_2_5d,
                        segments_3d,
                    },
                );
            }
        }

        let what_if_steps = self.what_if_step_previews()?;
        tx.commit()?;
        Ok(SceneLayout {
            project_revision,
            what_if_steps,
            nodes: node_layouts,
            edges: edge_layouts,
            entity_ribbons,
            compute_elapsed_micros: start.elapsed().as_micros(),
        })
    }
}
