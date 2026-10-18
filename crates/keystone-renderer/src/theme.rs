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
            "glass" => Self {
                id: "glass".to_string(),
                name: "玻璃光体 (Frosted Glass)".to_string(),
                background_color: hex_to_rgba("#090A0F", 1.0),
                grid_color: hex_to_rgba("#7DD3FC", 0.14),
                positive_edge_color: hex_to_rgba("#7DD3FC", 1.0),
                negative_edge_color: hex_to_rgba("#FB7185", 1.0),
                what_if_branch_color: hex_to_rgba("#A78BFA", 0.90),
                entity_ribbon_color: hex_to_rgba("#38BDF8", 0.95),
                stale_border_color: hex_to_rgba("#FBBF24", 1.0),
                bloom_intensity: 0.72,
                dof_aperture: 0.38,
            },
            "tabletop" => Self {
                id: "tabletop".to_string(),
                name: "桌游棋子 (Tabletop Pieces)".to_string(),
                background_color: hex_to_rgba("#17120E", 1.0),
                grid_color: hex_to_rgba("#D97706", 0.16),
                positive_edge_color: hex_to_rgba("#D97706", 1.0),
                negative_edge_color: hex_to_rgba("#DC2626", 1.0),
                what_if_branch_color: hex_to_rgba("#8B5CF6", 0.88),
                entity_ribbon_color: hex_to_rgba("#F59E0B", 0.95),
                stale_border_color: hex_to_rgba("#FBBF24", 1.0),
                bloom_intensity: 0.18,
                dof_aperture: 0.25,
            },
            "terrain" => Self {
                id: "terrain".to_string(),
                name: "地形等高线 (Topographic Relief)".to_string(),
                background_color: hex_to_rgba("#0B131E", 1.0),
                grid_color: hex_to_rgba("#38BDF8", 0.20),
                positive_edge_color: hex_to_rgba("#38BDF8", 1.0),
                negative_edge_color: hex_to_rgba("#F97316", 1.0),
                what_if_branch_color: hex_to_rgba("#818CF8", 0.85),
                entity_ribbon_color: hex_to_rgba("#34D399", 0.95),
                stale_border_color: hex_to_rgba("#FBBF24", 1.0),
                bloom_intensity: 0.12,
                dof_aperture: 0.15,
            },
            _ => Self {
                id: "maquette".to_string(),
                name: "白膜建筑模型 (Plaster Maquette)".to_string(),
                background_color: hex_to_rgba("#121214", 1.0),
                grid_color: hex_to_rgba("#E8D9B5", 0.12),
                positive_edge_color: hex_to_rgba("#E8D9B5", 1.0),
                negative_edge_color: hex_to_rgba("#E14D43", 1.0),
                what_if_branch_color: hex_to_rgba("#818CF8", 0.88),
                entity_ribbon_color: hex_to_rgba("#D4AF37", 0.95),
                stale_border_color: hex_to_rgba("#F59E0B", 1.0),
                bloom_intensity: 0.22,
                dof_aperture: 0.28,
            },
        }
    }

    pub fn theme_code(&self) -> f32 {
        match self.id.as_str() {
            "glass" => 1.0,
            "tabletop" => 2.0,
            "terrain" => 3.0,
            _ => 0.0,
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
