use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::templates;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LayerConfig {
    pub label: String,
    pub node_types: Vec<String>,
    #[serde(default)]
    pub default_folded: bool,
    #[serde(default = "default_mesh_shape")]
    pub mesh_shape: String,
    #[serde(default)]
    pub elevation_offset: f64,
}

fn default_mesh_shape() -> String {
    "sphere".to_string()
}

fn default_entity_label() -> String {
    "Entity".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModeSchema {
    pub id: String,
    pub name: String,
    pub description: String,
    #[serde(default = "default_entity_label")]
    pub entity_label: String,
    pub layers: BTreeMap<u8, LayerConfig>,
    #[serde(default)]
    pub structuring_guide: String,
}

impl ModeSchema {
    /// Resolves a `node_type` (case-insensitive) to its layer number (1..=5) and `default_folded` setting.
    pub fn resolve_node_type(&self, node_type: &str) -> (u8, bool) {
        let lower = node_type.to_ascii_lowercase();
        for (&layer_num, cfg) in &self.layers {
            if cfg
                .node_types
                .iter()
                .any(|t| t.eq_ignore_ascii_case(&lower))
            {
                return (layer_num, cfg.default_folded);
            }
        }
        // Fallback universal mapping across all built-in modes
        match lower.as_str() {
            "fact" | "canon" | "metric" | "incident" => (1, false),
            "note" | "foreshadow" | "thread" | "hypothesis" => (2, false),
            "idea" | "draft" | "workaround" => (3, true),
            "decision" | "outcome" | "scene" | "payoff" | "milestone" => (4, false),
            "principle" | "world_lore" | "guideline" => (5, false),
            _ => (2, false),
        }
    }

    pub fn load_from_vault(vault_root: &Path, mode_id: &str) -> Result<Self> {
        let mode_path = vault_root
            .join(".keystone")
            .join("modes")
            .join(format!("{mode_id}.yml"));
        if mode_path.exists() {
            let raw = fs::read_to_string(mode_path)?;
            let schema: ModeSchema = serde_yaml::from_str(&raw)?;
            return Ok(schema);
        }
        Self::builtin(mode_id)
    }

    pub fn builtin(mode_id: &str) -> Result<Self> {
        let raw = match mode_id {
            "narrative_engine" => templates::MODE_NARRATIVE_ENGINE_YML,
            "adr_architect" => templates::MODE_ADR_ARCHITECT_YML,
            _ => templates::MODE_DECISION_OS_YML,
        };
        let schema: ModeSchema = serde_yaml::from_str(raw)?;
        Ok(schema)
    }
}
