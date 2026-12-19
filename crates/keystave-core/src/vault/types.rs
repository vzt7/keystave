use serde::{Deserialize, Serialize};

use crate::ast::{CaseMetaPatch, UpsertNodeInput};
use crate::graph::MAIN_BRANCH;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpsertPrincipleInput {
    pub id: String,
    #[serde(default = "default_principle_kind", alias = "node_type")]
    pub kind: String,
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub derived_from: Vec<String>,
}

fn default_principle_kind() -> String {
    "principle".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DistillPrincipleResponse {
    pub file_path: String,
    pub principle_id: String,
    pub mutation_id: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpsertCaseRequest {
    #[serde(default)]
    pub case_id: String,
    #[serde(default)]
    pub case_meta: Option<CaseMetaPatch>,
    #[serde(default = "default_branch")]
    pub branch_id: String,
    #[serde(default)]
    pub section_heading: Option<String>,
    #[serde(default)]
    pub nodes: Vec<UpsertNodeInput>,
    #[serde(default)]
    pub principles_file: Option<String>,
    #[serde(default)]
    pub principles: Vec<UpsertPrincipleInput>,
    #[serde(default)]
    pub promote_node_ids: Vec<String>,
    /// Set by structured UI node edits when the caller intentionally replaces all edges of a node
    /// (including clearing its last edge). Defaults to `false` for MCP/agent tool calls.
    #[serde(default)]
    pub allow_replace_edges: bool,
}

fn default_branch() -> String {
    MAIN_BRANCH.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpsertCaseResponse {
    pub case_id: String,
    pub file_path: String,
    pub upserted_node_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub remapped_node_ids: std::collections::BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub upserted_principle_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unclassified_kinds: Vec<String>,
    pub mutation_id: String,
    pub sync_elapsed_micros: u128,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RebuildStats {
    pub cases_synced: usize,
    pub principles_synced: usize,
    pub snapshot_hash: String,
    pub elapsed_micros: u128,
}

/// Non-destructive impact preview of switching or customizing a project's domain mode.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModeChangePreview {
    pub target_mode_id: String,
    pub valid: bool,
    #[serde(default)]
    pub errors: Vec<String>,
    #[serde(default)]
    pub warnings: Vec<String>,
    pub total_nodes: usize,
    pub newly_classified: usize,
    pub class_changed: usize,
    pub becoming_unclassified: usize,
    pub remaining_unclassified: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceTreeScan {
    pub files: Vec<String>,
    pub dirs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UndoResponse {
    pub mutation_id: String,
    pub case_id: String,
    pub file_path: String,
}
