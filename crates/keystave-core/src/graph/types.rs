use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::ast::UpsertNodeInput;
use crate::mode::{NodeClass, NodeMaturity};

use super::MAIN_BRANCH;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExternalRecallSeed {
    pub node_id: String,
    /// Positive relevance / similarity score supplied by an external or semantic seed provider.
    pub score: f64,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub provider: String,
    /// Optional causal hop limit for semantic-only seeds (defaults to `1`, clamped to `req.hop_depth`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_hops: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecallVaultHints {
    pub reason: String,
    pub total_cases: usize,
    pub total_active_nodes: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cases: Vec<RelatedCaseSummary>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub top_entities: Vec<EntityStat>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub available_tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecallRequest {
    #[serde(default)]
    pub query: Option<String>,
    /// Additional search phrases or bilingual/synonym keywords merged with `query`.
    #[serde(default)]
    pub queries: Vec<String>,
    #[serde(default)]
    pub entities: Vec<String>,
    #[serde(default)]
    pub case_ids: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub classes: Vec<NodeClass>,
    #[serde(default)]
    pub maturity: Vec<NodeMaturity>,
    #[serde(default)]
    pub as_of_time: Option<String>,
    #[serde(default = "default_hop_depth")]
    pub hop_depth: usize,
    #[serde(default = "default_true")]
    pub include_principles: bool,
    #[serde(default = "default_main_branch")]
    pub branch_id: String,
    #[serde(default)]
    pub include_folded: bool,
    /// Optional cap on fused lexical/semantic seeds before N-hop causal expansion (defaults to 24 when query-driven).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seed_limit: Option<usize>,
    /// Optional externally-scored seed candidates supplied by semantic/vector recall plugins.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub external_seeds: Vec<ExternalRecallSeed>,
}

fn default_hop_depth() -> usize {
    2
}

fn default_true() -> bool {
    true
}

fn default_main_branch() -> String {
    MAIN_BRANCH.to_string()
}

impl Default for RecallRequest {
    fn default() -> Self {
        Self {
            query: None,
            queries: Vec::new(),
            entities: Vec::new(),
            case_ids: Vec::new(),
            tags: Vec::new(),
            classes: Vec::new(),
            maturity: Vec::new(),
            as_of_time: None,
            hop_depth: 2,
            include_principles: true,
            branch_id: MAIN_BRANCH.to_string(),
            include_folded: false,
            seed_limit: None,
            external_seeds: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectSummary {
    pub project_id: String,
    pub name: String,
    pub mode: String,
    pub description: String,
    pub case_count: usize,
    pub node_count: usize,
    pub edge_count: usize,
    #[serde(default)]
    pub root_path: String,
    #[serde(default)]
    pub path_missing: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MatchedPrinciple {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub id: String,
    pub kind: String,
    pub title: String,
    pub content: String,
    pub tags: Vec<String>,
    pub derived_from: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecalledNode {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub id: String,
    pub case_id: String,
    pub branch_id: String,
    pub kind: String,
    pub class: NodeClass,
    pub maturity: NodeMaturity,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_principle_candidate: bool,
    pub event_time: Option<String>,
    pub recorded_at: String,
    pub invalidated_at: Option<String>,
    pub status: String,
    pub is_folded: bool,
    pub entities: Vec<String>,
    pub content: String,
    #[serde(default)]
    pub sources: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecalledEdge {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub source_id: String,
    pub target_id: String,
    pub polarity: String,
    pub relation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntityTrajectoryPoint {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub case_id: String,
    pub node_id: String,
    pub kind: String,
    pub class: NodeClass,
    pub event_time: Option<String>,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub invalidated_at: Option<String>,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RelatedCaseSummary {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub case_id: String,
    pub title: String,
    pub track: String,
    pub tags: Vec<String>,
    pub status: String,
    pub summary: String,
}

/// A citation into a free-form `sources/` document returned by the optional semantic source
/// index. The path is logical and the line range is one-based and inclusive.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SourceRecallHit {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub rel_path: String,
    pub line_start: usize,
    pub line_end: usize,
    pub score: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecallResponse {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub searched_projects: Vec<String>,
    pub matched_principles: Vec<MatchedPrinciple>,
    pub entity_trajectories: BTreeMap<String, Vec<EntityTrajectoryPoint>>,
    pub nodes: Vec<RecalledNode>,
    pub edges: Vec<RecalledEdge>,
    pub related_cases: Vec<RelatedCaseSummary>,
    /// Ranked source-document chunks. This remains separate from graph nodes and is empty unless
    /// the active project explicitly opts into the source chunk index.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub source_hits: Vec<SourceRecallHit>,
    /// Compact catalog fallback returned when a scoped/query recall matches zero case nodes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vault_hints: Option<RecallVaultHints>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InvalidateRequest {
    pub case_id: String,
    #[serde(default = "default_main_branch")]
    pub branch_id: String,
    pub target_node_id: String,
    #[serde(default)]
    pub falsified_by_node_id: Option<String>,
    #[serde(default)]
    pub invalidated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InvalidateResponse {
    pub case_id: String,
    pub branch_id: String,
    pub falsified_node: String,
    pub target_node_id: String,
    pub invalidated_at: String,
    pub stale_downstream_nodes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RevalidateRequest {
    pub case_id: String,
    #[serde(default = "default_main_branch")]
    pub branch_id: String,
    pub target_node_id: String,
    #[serde(default)]
    pub revalidated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RevalidateResponse {
    pub case_id: String,
    pub branch_id: String,
    pub target_node_id: String,
    pub revalidated_at: String,
    pub cleared_downstream_nodes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BranchWhatIfRequest {
    pub branch_id: String,
    #[serde(default = "default_main_branch")]
    pub parent_branch_id: String,
    pub pivot_node_id: String,
    pub case_id: String,
    pub title: String,
    #[serde(default)]
    pub hypothesis: String,
    #[serde(default)]
    pub nodes: Vec<UpsertNodeInput>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BranchWhatIfResponse {
    pub branch_id: String,
    pub parent_branch_id: String,
    pub pivot_node_id: String,
    pub inserted_node_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntityStat {
    pub entity_name: String,
    pub node_count: usize,
    pub case_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MutationFileSnapshot {
    pub rel_path: String,
    /// `None` means the file did not exist prior to the mutation and should be deleted on undo.
    /// Require an explicit null so that a missing field in a damaged log cannot delete a file.
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub previous_markdown: Option<String>,
}

/// The tree itself is renamed, never serialized into history. Its digest
/// prevents an undo from relocating files edited or added since the move.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SourceMove {
    pub from: String,
    pub to: String,
    pub directory: bool,
    pub digest: String,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
pub(crate) enum MutationFiles<T> {
    Documents(Vec<T>),
    Move {
        source_move: SourceMove,
        files: Vec<T>,
    },
}

impl<T> MutationFiles<T> {
    pub fn split(self) -> (Option<SourceMove>, Vec<T>) {
        match self {
            Self::Documents(files) => (None, files),
            Self::Move { source_move, files } => (Some(source_move), files),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MutationCanvasTarget {
    /// A sandbox can invalidate a mainline node without owning a local step.
    #[serde(default)]
    pub inherited: bool,
    pub branch_id: String,
    pub generation_id: String,
    pub node_ids: Vec<String>,
    pub principle_ids: Vec<String>,
    pub principles_set: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MutationRecord {
    /// Concrete identities written by MCP. Never derived from user-authored summary text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canvas_target: Option<MutationCanvasTarget>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_move: Option<SourceMove>,
    pub mutation_id: String,
    pub case_id: String,
    pub file_path: String,
    pub source_channel: String,
    pub summary: String,
    pub after_hash: String,
    pub undone: bool,
    pub created_at: String,
    /// A damaged snapshot is never an empty-file before-image.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub snapshot_unavailable: bool,
    #[serde(default)]
    pub previous_markdown: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WhatIfBranchDetail {
    pub branch_id: String,
    #[serde(default)]
    pub generation_id: String,
    pub parent_branch_id: String,
    pub pivot_node_id: String,
    pub case_id: String,
    pub title: String,
    pub hypothesis: String,
    pub node_count: usize,
    #[serde(default)]
    pub baseline_changed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UnclassifiedKindUse {
    pub kind: String,
    pub count: usize,
    pub case_ids: Vec<String>,
}

/// Non-blocking structural / semantic lint finding for `Vault::overview` (`include_findings: true`) and `keystave lint`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SchemaFinding {
    pub code: String,
    pub severity: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub case_id: Option<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OverviewResponse {
    pub total_cases: usize,
    pub active_nodes: usize,
    pub falsified_nodes: usize,
    pub stale_nodes: usize,
    pub total_edges: usize,
    pub total_principles: usize,
    pub tracks: Vec<String>,
    pub cases: Vec<RelatedCaseSummary>,
    pub top_entities: Vec<EntityStat>,
    pub branches: Vec<String>,
    #[serde(default)]
    pub what_if_details: Vec<WhatIfBranchDetail>,
    pub recent_mutations: Vec<MutationRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp_project_scope: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub available_projects: Vec<ProjectSummary>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unclassified_kinds: Vec<UnclassifiedKindUse>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_inventory: Option<SourceInventorySummary>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schema_findings: Option<Vec<SchemaFinding>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceFileSummary {
    pub rel_path: String,
    pub title: String,
    pub size_bytes: u64,
    pub modified_at_ms: u64,
    pub extracted: bool,
    pub citation_count: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourceInventorySummary {
    pub total_sources: usize,
    pub extracted_sources: usize,
    pub unextracted_sources: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub recent_unextracted: Vec<SourceFileSummary>,
}
