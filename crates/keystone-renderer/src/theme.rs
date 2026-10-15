use std::fs;
use std::path::Path;

use anyhow::Result;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThemeYamlConfig {
    pub id: String,
    pub name: String,
    pub background_color: String,
    pub positive_edge_color: String,
    pub negative_edge_color: String,
    #[serde(default)]
    pub bloom_intensity: Option<f32>,
    #[serde(default)]
    pub dof_aperture: Option<f32>,
}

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
    pub bloom_intensity: f32,
    pub dof_aperture: f32,
}

impl VisualTheme {
    pub fn builtin(theme_id: &str) -> Self {
        match theme_id {
            "blueprint_cad" => Self {
                id: "blueprint_cad".to_string(),
                name: "Architectural Blueprint (工程蓝图)".to_string(),
                background_color: hex_to_rgba("#0B2545", 1.0),
                grid_color: hex_to_rgba("#38BDF8", 0.25),
                positive_edge_color: hex_to_rgba("#38BDF8", 1.0),
                negative_edge_color: hex_to_rgba("#FB7185", 1.0),
                what_if_branch_color: hex_to_rgba("#818CF8", 0.85),
                entity_ribbon_color: hex_to_rgba("#FACC15", 0.95),
                stale_border_color: hex_to_rgba("#FBBF24", 1.0),
                bloom_intensity: 0.0,
                dof_aperture: 0.0,
            },
            "outer_wilds_stars" => Self {
                id: "outer_wilds_stars".to_string(),
                name: "Outer Wilds Rumor Map (深空星图)".to_string(),
                background_color: hex_to_rgba("#090D16", 1.0),
                grid_color: hex_to_rgba("#34D399", 0.15),
                positive_edge_color: hex_to_rgba("#34D399", 1.0),
                negative_edge_color: hex_to_rgba("#F97316", 1.0),
                what_if_branch_color: hex_to_rgba("#C084FC", 0.90),
                entity_ribbon_color: hex_to_rgba("#38BDF8", 0.95),
                stale_border_color: hex_to_rgba("#F59E0B", 1.0),
                bloom_intensity: 0.65,
                dof_aperture: 0.45,
            },
            _ => Self {
                id: "tva_timeline".to_string(),
                name: "TVA Sacred Timeline (暗黑金线)".to_string(),
                background_color: hex_to_rgba("#07090E", 1.0),
                grid_color: hex_to_rgba("#F5A623", 0.18),
                positive_edge_color: hex_to_rgba("#F5A623", 1.0),
                negative_edge_color: hex_to_rgba("#FF3B30", 1.0),
                what_if_branch_color: hex_to_rgba("#A855F7", 0.90),
                entity_ribbon_color: hex_to_rgba("#22D3EE", 0.95),
                stale_border_color: hex_to_rgba("#FBBF24", 1.0),
                bloom_intensity: 0.85,
                dof_aperture: 0.35,
            },
        }
    }

    pub fn load_from_vault(vault_root: &Path, theme_id: &str) -> Result<Self> {
        let mut base = Self::builtin(theme_id);
        let yml_path = vault_root
            .join(".keystone")
            .join("themes")
            .join(format!("{theme_id}.yml"));
        if yml_path.exists() {
            let raw = fs::read_to_string(&yml_path)?;
            let cfg: ThemeYamlConfig = serde_yaml::from_str(&raw)?;
            base.id = cfg.id;
            base.name = cfg.name;
            base.background_color = hex_to_rgba(&cfg.background_color, 1.0);
            base.positive_edge_color = hex_to_rgba(&cfg.positive_edge_color, 1.0);
            base.negative_edge_color = hex_to_rgba(&cfg.negative_edge_color, 1.0);
            if let Some(b) = cfg.bloom_intensity {
                base.bloom_intensity = b;
            }
            if let Some(d) = cfg.dof_aperture {
                base.dof_aperture = d;
            }
        }
        Ok(base)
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
