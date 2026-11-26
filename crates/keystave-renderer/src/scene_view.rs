//! Host-side view state of the workbench canvas: camera rig, resolved theme, time scrubber and
//! entity highlight.
//!
//! The canvas itself renders in the webview (WebGL2 SDF + Canvas 2D, `sdfStudioRenderer.ts`). The
//! host keeps this state so snapshots can report it, and answers frame telemetry by counting the
//! scene on the CPU. It never creates a GPU device: the desktop host must start on machines
//! without a usable adapter, and lightweight mode must hold no GPU resources.

use std::time::Instant;

use keystave_core::{SceneLayout, ViewportDimension};
use serde::{Deserialize, Serialize};

use crate::camera::CameraRig;
use crate::theme::VisualTheme;

/// Scrubber position meaning "live" (no historical snapshot).
const LIVE_SCRUBBER_DAY: f32 = 1_000_000_000.0;

/// What one step of the host-side scene state reports to the HUD.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FrameTelemetry {
    /// Microseconds the host spent stepping the camera and counting the scene. Nothing is
    /// rendered host-side; the webview measures its own frames.
    pub frame_time_micros: u128,
    pub node_count: usize,
    pub edge_count: usize,
    /// Nodes the scrubber shows, all nodes when live: recorded on or before its day and, when they
    /// have an event time, happened on or before it (the `as_of_time` filter, storage-and-schema §5).
    pub active_visible_nodes_at_scrubber: usize,
    /// Nodes falsified now but still standing at the scrubber (`invalidated_at > scrubber`).
    pub restored_falsified_nodes_at_scrubber: usize,
    pub active_theme_id: String,
    pub active_dimension: ViewportDimension,
}

/// The canvas state the host owns, with no rendering resources.
#[derive(Debug, Clone)]
pub struct SceneView {
    pub camera: CameraRig,
    pub theme: VisualTheme,
    pub scrubber_timestamp: Option<String>,
    pub highlighted_entity: Option<String>,
    pub elapsed_time_seconds: f32,
}

impl SceneView {
    pub fn new(width: u32, height: u32) -> Self {
        Self {
            camera: CameraRig::new(
                ViewportDimension::D2_5,
                width.max(1) as f32 / height.max(1) as f32,
            ),
            theme: VisualTheme::default_builtin(),
            scrubber_timestamp: None,
            highlighted_entity: None,
            elapsed_time_seconds: 0.0,
        }
    }

    /// Switches the resolved theme and returns how long that took, in microseconds.
    pub fn apply_theme(&mut self, theme: VisualTheme) -> u128 {
        let start = Instant::now();
        self.theme = theme;
        start.elapsed().as_micros()
    }

    pub fn set_scrubber_timestamp(&mut self, timestamp: Option<String>) {
        self.scrubber_timestamp = timestamp;
    }

    pub fn set_highlighted_entity(&mut self, entity_name: Option<String>) {
        self.highlighted_entity = entity_name;
    }

    /// Advances the camera by `dt_seconds` and counts what the scrubber shows of `scene`.
    pub fn step(&mut self, scene: &SceneLayout, dt_seconds: f32) -> FrameTelemetry {
        let start = Instant::now();
        self.elapsed_time_seconds += dt_seconds.max(0.0);
        self.camera.step(dt_seconds);

        let scrubber_day = self
            .scrubber_timestamp
            .as_deref()
            .map(date_to_day_index)
            .unwrap_or(LIVE_SCRUBBER_DAY);
        let live = scrubber_day >= LIVE_SCRUBBER_DAY;
        let (mut visible, mut restored) = (0usize, 0usize);
        for node in &scene.nodes {
            if live {
                visible += 1;
                continue;
            }
            let happened_later = node
                .event_time
                .as_deref()
                .is_some_and(|t| date_to_day_index(t) > scrubber_day);
            if date_to_day_index(&node.recorded_at) > scrubber_day || happened_later {
                continue;
            }
            visible += 1;
            let invalidated_day = node
                .invalidated_at
                .as_deref()
                .map(date_to_day_index)
                .unwrap_or(LIVE_SCRUBBER_DAY);
            if node.status == "falsified" && invalidated_day > scrubber_day {
                restored += 1;
            }
        }

        FrameTelemetry {
            frame_time_micros: start.elapsed().as_micros(),
            node_count: scene.nodes.len(),
            edge_count: scene.edges.len(),
            active_visible_nodes_at_scrubber: visible,
            restored_falsified_nodes_at_scrubber: restored,
            active_theme_id: self.theme.id.clone(),
            active_dimension: self.camera.active_dimension,
        }
    }
}

/// `YYYY-MM-DD` (or a longer ISO timestamp) as a sortable day number; missing parts default.
pub fn date_to_day_index(date_str: &str) -> f32 {
    let prefix = date_str.trim().get(0..10).unwrap_or(date_str.trim());
    let mut parts = prefix.split('-');
    let year: i32 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(2026);
    let month: i32 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1);
    let day: i32 = parts.next().and_then(|s| s.parse().ok()).unwrap_or(1);
    ((year - 2000) * 10_000 + month * 100 + day) as f32
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use keystave_core::{NodeClass, NodeMaturity, NodeSpatialLayout, SceneLayout, Vec3};

    use super::SceneView;

    fn node(id: &str, event_time: Option<&str>, recorded_at: &str) -> NodeSpatialLayout {
        NodeSpatialLayout {
            node_id: id.to_string(),
            branch_id: "main".to_string(),
            case_id: "case".to_string(),
            track: String::new(),
            tier: "case".to_string(),
            kind: "fact".to_string(),
            class: NodeClass::Evidence,
            maturity: NodeMaturity::Working,
            rank: 0,
            status: "active".to_string(),
            mesh_shape: String::new(),
            event_time: event_time.map(str::to_string),
            recorded_at: recorded_at.to_string(),
            invalidated_at: None,
            content: String::new(),
            line_number: 0,
            sources: vec![],
            pos_2d: Vec3::new(0.0, 0.0, 0.0),
            pos_2_5d: Vec3::new(0.0, 0.0, 0.0),
            pos_3d: Vec3::new(0.0, 0.0, 0.0),
        }
    }

    /// The scrubber count follows the `as_of_time` filter: a node must be both recorded and
    /// (when dated) have happened by the scrubber's day, like the canvas draws it.
    #[test]
    fn the_scrubber_counts_nodes_known_and_happened_by_its_day() {
        let scene = SceneLayout {
            nodes: vec![
                node("known-and-happened", Some("2026-06-10"), "2026-06-12"),
                node("recorded-later", Some("2026-06-10"), "2026-07-01"),
                node("happens-later", Some("2026-06-20"), "2026-06-01"),
                node("undated", None, "1970-01-01T00:00:00Z"),
                node("recorded-that-day", None, "2026-06-15T09:30:00Z"),
            ],
            edges: vec![],
            entity_ribbons: BTreeMap::new(),
            compute_elapsed_micros: 0,
        };
        let mut view = SceneView::new(640, 360);
        assert_eq!(view.step(&scene, 0.0).active_visible_nodes_at_scrubber, 5);

        view.set_scrubber_timestamp(Some("2026-06-15".to_string()));
        assert_eq!(view.step(&scene, 0.0).active_visible_nodes_at_scrubber, 3);
    }
}
