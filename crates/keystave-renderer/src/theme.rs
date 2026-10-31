use keystave_core::{CanvasThemeCatalog, ResolvedCanvasTheme, DEFAULT_CANVAS_THEME_ID};
use serde::{Deserialize, Serialize};

/// Status and branch colors shared with the HUD (`statusAccentColor`, what-if dock).
const FALSIFIED_HEX: &str = "#F43F5E";
const STALE_HEX: &str = "#F59E0B";
const WHAT_IF_HEX: &str = "#A78BFA";
const ENTITY_RIBBON_HEX: &str = "#FBBF24";

/// GPU-ready colors for one canvas theme, derived from its resolved tokens
/// (`keystave_core::canvas_theme`), so the renderer never matches on a theme id.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VisualTheme {
    pub id: String,
    pub name: String,
    pub background_color: [f32; 4],
    pub grid_color: [f32; 4],
    pub positive_edge_color: [f32; 4],
    pub negative_edge_color: [f32; 4],
    pub what_if_branch_color: [f32; 4],
    pub entity_ribbon_color: [f32; 4],
    pub stale_border_color: [f32; 4],
    /// Territory slab fill (`surface.deck`).
    pub slab_color: [f32; 4],
    /// Node body style; the HUD module id of the theme's Canvas2D mesh family.
    pub mesh_family: String,
    pub bloom_intensity: f32,
    pub dof_aperture: f32,
}

impl VisualTheme {
    pub fn from_canvas_theme(theme: &ResolvedCanvasTheme) -> Self {
        let accent = theme.token("accent.primary");
        Self {
            id: theme.id.clone(),
            name: format!("{} ({})", theme.name.zh, theme.name.en),
            background_color: hex_to_rgba(theme.token("canvas.ground"), 1.0),
            grid_color: hex_to_rgba(accent, 0.15),
            positive_edge_color: hex_to_rgba(accent, 1.0),
            negative_edge_color: hex_to_rgba(FALSIFIED_HEX, 1.0),
            what_if_branch_color: hex_to_rgba(WHAT_IF_HEX, 0.90),
            entity_ribbon_color: hex_to_rgba(ENTITY_RIBBON_HEX, 0.95),
            stale_border_color: hex_to_rgba(STALE_HEX, 1.0),
            slab_color: hex_to_rgba(theme.token("surface.deck"), 0.92),
            mesh_family: theme.modules.mesh_family.clone(),
            bloom_intensity: theme.fx.bloom,
            dof_aperture: theme.fx.dof,
        }
    }

    /// The default built-in theme, for a renderer that has no vault yet.
    pub fn default_builtin() -> Self {
        Self::from_canvas_theme(
            CanvasThemeCatalog::builtin().resolve_or_default(DEFAULT_CANVAS_THEME_ID),
        )
    }
}

pub fn hex_to_rgba(hex: &str, alpha: f32) -> [f32; 4] {
    let clean = hex.trim().trim_start_matches('#');
    if clean.len() == 6 {
        let r = u8::from_str_radix(&clean[0..2], 16).unwrap_or(0) as f32 / 255.0;
        let g = u8::from_str_radix(&clean[2..4], 16).unwrap_or(0) as f32 / 255.0;
        let b = u8::from_str_radix(&clean[4..6], 16).unwrap_or(0) as f32 / 255.0;
        [r, g, b, alpha]
    } else {
        [0.05, 0.06, 0.08, alpha]
    }
}
