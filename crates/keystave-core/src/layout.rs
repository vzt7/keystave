use std::collections::{BTreeMap, HashMap};
use std::time::Instant;

use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::graph::{GraphDb, MAIN_BRANCH};
use crate::mode::ModeSchema;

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
    pub track: String,
    pub layer: u8,
    pub node_type: String,
    pub status: String,
    pub mesh_shape: String,
    pub event_time: Option<String>,
    pub recorded_at: String,
    pub invalidated_at: Option<String>,
    pub content: String,
    pub line_number: usize,
    #[serde(default)]
    pub sources: Vec<String>,
    pub pos_2d: Vec3,
    pub pos_2_5d: Vec3,
    pub pos_3d: Vec3,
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
    pub nodes: Vec<NodeSpatialLayout>,
    pub edges: Vec<EdgeCurveLayout>,
    pub entity_ribbons: BTreeMap<String, EntityThreadRibbon>,
    pub compute_elapsed_micros: u128,
}

#[derive(Debug, Clone)]
struct RawNodeRow {
    id: String,
    branch_id: String,
    case_id: String,
    track: String,
    layer: u8,
    node_type: String,
    status: String,
    event_time: Option<String>,
    recorded_at: String,
    invalidated_at: Option<String>,
    content: String,
    line_number: i64,
    sources: Vec<String>,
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
            SELECT id, branch_id, case_id, layer, node_type, status,
                   event_time, recorded_at, invalidated_at, COALESCE(line_number, 0), COALESCE(content, ''), COALESCE(sources_json, '[]')
            FROM nodes
            WHERE is_folded = 0 OR status = 'falsified'
            "#
        } else {
            r#"
            SELECT id, branch_id, case_id, layer, node_type, status,
                   event_time, recorded_at, invalidated_at, COALESCE(line_number, 0), COALESCE(content, ''), COALESCE(sources_json, '[]')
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
                let sources_raw = r.get_ref(11)?.as_str().unwrap_or("");
                let sources: Vec<String> = if sources_raw.is_empty() || sources_raw == "[]" {
                    Vec::new()
                } else {
                    serde_json::from_str(sources_raw).unwrap_or_default()
                };
                Ok(RawNodeRow {
                    id: r.get(0)?,
                    branch_id: r.get(1)?,
                    case_id,
                    track,
                    layer: r.get(3)?,
                    node_type: r.get(4)?,
                    status: r.get(5)?,
                    event_time: r.get(6)?,
                    recorded_at: r.get(7)?,
                    invalidated_at: r.get(8)?,
                    line_number: r.get(9)?,
                    content: r.get(10)?,
                    sources,
                })
            })?;
            mapped.collect::<std::result::Result<Vec<_>, _>>()?
        };

        // Sort deterministically in Rust (faster than SQLite temp B-tree sort over joined strings)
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

        // 1. Resolve deterministic track, branch, and time bucket indices without cloning strings.
        // `raw_nodes` is already sorted by `event_time`, so distinct `Some(event_time)` ranks are
        // assigned in a single linear pass without a `BTreeSet` or `HashMap`.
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

        let mut layer_shapes: [&str; 6] = [
            "sphere",
            "sphere",
            "octahedron",
            "capsule",
            "monolith",
            "hex_prism",
        ];
        let mut layer_elevations: [f64; 6] = [0.0; 6];
        for l in 1..=5u8 {
            if let Some(cfg) = mode_schema.layers.get(&l) {
                layer_shapes[l as usize] = cfg.mesh_shape.as_str();
                layer_elevations[l as usize] = cfg.elevation_offset;
            }
        }

        // 2. Compute non-overlapping (pos_2d, pos_2_5d, pos_3d) for each node, moving strings by value
        let mut bucket_occupancy: HashMap<(usize, usize, usize), usize> =
            HashMap::with_capacity(raw_nodes.len());
        let mut node_layouts: Vec<NodeSpatialLayout> = Vec::with_capacity(raw_nodes.len());

        for (r, (t_idx, b_idx, x_bucket)) in raw_nodes.into_iter().zip(resolved_buckets) {
            let slot_entry = bucket_occupancy
                .entry((b_idx, t_idx, x_bucket))
                .or_insert(0);
            let slot = *slot_entry;
            *slot_entry += 1;

            let l_idx = (r.layer as usize).min(5);
            let mesh_shape = layer_shapes[l_idx].to_string();
            let elevation_offset = layer_elevations[l_idx];

            let base_x = (x_bucket as f64) * 18.0 + (slot as f64) * 3.8;

            // 2D Orthographic Blueprint: strictly Z = 0.0, distinct (X, Y) per (branch, track, layer, slot)
            let pos_2d = Vec3::new(
                base_x,
                (t_idx as f64) * 32.0
                    + (r.layer as f64 - 1.0) * 4.5
                    + (slot as f64) * 2.2
                    + (b_idx as f64) * 160.0,
                0.0,
            );

            // 2.5D Tactical Sandbox: main branch on base plane + layer elevation; what-if branches elevated at Z >= +4.0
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

            // 3D Chronos Corridor: full 3D perspective depth across tracks and what-if branches
            let branch_z_3d = if b_idx == 0 {
                0.0
            } else {
                12.0 + (b_idx as f64) * 10.0
            };
            let pos_3d = Vec3::new(
                base_x,
                (r.layer as f64 - 2.5) * 6.0 + (slot as f64) * 2.4,
                (t_idx as f64) * 20.0 + branch_z_3d,
            );

            node_layouts.push(NodeSpatialLayout {
                node_id: r.id,
                branch_id: r.branch_id,
                case_id: r.case_id,
                track: r.track,
                layer: r.layer,
                node_type: r.node_type,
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

        // Build zero-allocation borrowed lookup table `(&str, &str) -> usize`
        let mut node_lookup: HashMap<(&str, &str), usize> =
            HashMap::with_capacity(node_layouts.len());
        for (idx, nl) in node_layouts.iter().enumerate() {
            node_lookup.insert((nl.node_id.as_str(), nl.branch_id.as_str()), idx);
        }

        // 3. Optionally persist computed 3D coordinates back to SQLite `nodes`
        if persist_to_sqlite && !node_layouts.is_empty() {
            let tx = self.conn.transaction()?;
            {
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
            tx.commit()?;
        }

        // 4. Generate 3D Cubic Bézier control points for all edges (scanning primary key order without temp sort)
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

        // 5. Generate `@entity` Thread Ribbons across chronological nodes on main branch
        let mut entity_ribbons = BTreeMap::new();
        {
            let mut ent_stmt = self.conn.prepare_cached(
                "SELECT entity_name, node_id FROM node_entities WHERE branch_id = 'main'",
            )?;
            let mut rows = ent_stmt.query([])?;

            let mut grouped: BTreeMap<String, Vec<usize>> = BTreeMap::new();
            while let Some(r) = rows.next()? {
                let nid = row_str(r, 1)?;
                if let Some(&idx) = node_lookup.get(&(nid, MAIN_BRANCH)) {
                    let ename = row_str(r, 0)?;
                    if let Some(vec) = grouped.get_mut(ename) {
                        vec.push(idx);
                    } else {
                        grouped.insert(ename.to_string(), vec![idx]);
                    }
                }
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

        Ok(SceneLayout {
            nodes: node_layouts,
            edges: edge_layouts,
            entity_ribbons,
            compute_elapsed_micros: start.elapsed().as_micros(),
        })
    }
}
