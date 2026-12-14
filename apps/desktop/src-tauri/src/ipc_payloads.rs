use std::path::PathBuf;

use anyhow::{bail, Context, Result};
use keystave_core::{CanvasThemeDraft, CanvasThemeName, UpsertNodeInput};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};

pub(crate) fn parse_payload<T: DeserializeOwned>(command: &str, payload: Value) -> Result<T> {
    let normalized = if payload.is_null() {
        json!({})
    } else {
        payload
    };
    serde_json::from_value(normalized)
        .with_context(|| format!("Invalid IPC payload for '{command}'"))
}

pub(crate) fn require_str<'a>(value: &'a Option<String>, field: &str) -> Result<&'a str> {
    value
        .as_deref()
        .with_context(|| format!("Missing '{field}' string"))
}

pub(crate) fn require_branch_id<'a>(
    branch_id: Option<&'a str>,
    branch_slug: Option<&'a str>,
) -> Result<&'a str> {
    branch_id
        .or(branch_slug)
        .filter(|s| !s.trim().is_empty())
        .context("Missing 'branch_id' string: name the what-if branch")
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct DimensionPayload {
    #[serde(default)]
    pub dimension: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct CameraOrbitPayload {
    #[serde(default)]
    pub yaw: Option<f32>,
    #[serde(default)]
    pub pitch: Option<f32>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ScrubberTimestampPayload {
    #[serde(default)]
    pub timestamp: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct HighlightEntityPayload {
    #[serde(default)]
    pub entity_name: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ThemeIdPayload {
    #[serde(default)]
    pub theme_id: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct SaveCanvasThemePayload {
    #[serde(default)]
    pub theme: Option<CanvasThemeDraft>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct RenameCanvasThemePayload {
    #[serde(default)]
    pub theme_id: Option<String>,
    #[serde(default)]
    pub new_id: Option<String>,
    #[serde(default)]
    pub name: Option<CanvasThemeName>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct SetActiveBranchPayload {
    #[serde(default)]
    pub branch_id: Option<String>,
    #[serde(default, alias = "compare_with_main")]
    pub show_what_if_overlay: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct SubmitCmdKDumpPayload {
    #[serde(default)]
    pub case_id: Option<String>,
    #[serde(default)]
    pub raw_text: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct UndoLastMutationPayload {
    #[serde(default)]
    pub mutation_id: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct RelPathPayload {
    #[serde(default)]
    pub rel_path: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct SaveMarkdownFilePayload {
    #[serde(default)]
    pub rel_path: Option<String>,
    #[serde(default)]
    pub content: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct UpsertStructuredNodePayload {
    #[serde(default)]
    pub case_id: Option<String>,
    #[serde(default)]
    pub branch_id: Option<String>,
    #[serde(default)]
    pub section_heading: Option<String>,
    #[serde(default)]
    pub node: Option<UpsertNodeInput>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct DeleteStructuredNodePayload {
    #[serde(default)]
    pub case_id: Option<String>,
    #[serde(default)]
    pub node_id: Option<String>,
    #[serde(default)]
    pub branch_id: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct PromoteNodeToPrinciplePayload {
    #[serde(default)]
    pub case_id: Option<String>,
    #[serde(default)]
    pub node_id: Option<String>,
    #[serde(default)]
    pub principles_file: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ModeYamlPayload {
    #[serde(default)]
    pub yaml: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ModeIdPayload {
    #[serde(default)]
    pub mode_id: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ModeChangePayload {
    #[serde(default)]
    pub mode_id: Option<String>,
    #[serde(default)]
    pub yaml: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ClassifyUnclassifiedKindPayload {
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub target_class: Option<String>,
    #[serde(default)]
    pub alias_to_kind: Option<String>,
    #[serde(default)]
    pub label_zh: Option<String>,
    #[serde(default)]
    pub label_en: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct CreateMarkdownFilePayload {
    #[serde(default)]
    pub case_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ProjectIdPayload {
    #[serde(default)]
    pub project_id: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct PathPayload {
    #[serde(default)]
    pub path: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct OpenOrInitProjectDirectoryPayload {
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct RelocateProjectDirectoryPayload {
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub new_path: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct DistillPrinciplePayload {
    #[serde(default)]
    pub principle_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default, alias = "linked_nodes")]
    pub derived_from: Option<Vec<String>>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct CreateWhatIfBranchPayload {
    #[serde(default)]
    pub branch_slug: Option<String>,
    #[serde(default)]
    pub case_id: Option<String>,
    #[serde(default)]
    pub pivot_node_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub hypothesis: Option<String>,
    #[serde(default)]
    pub decision_content: Option<String>,
    #[serde(default)]
    pub initial_relation: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct PromoteWhatIfBranchPayload {
    #[serde(default)]
    pub branch_id: Option<String>,
    #[serde(default)]
    pub branch_slug: Option<String>,
    #[serde(default)]
    pub case_id: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct BranchRefPayload {
    #[serde(default)]
    pub branch_id: Option<String>,
    #[serde(default)]
    pub branch_slug: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct UpdateWhatIfBranchMetaPayload {
    #[serde(default)]
    pub branch_id: Option<String>,
    #[serde(default)]
    pub branch_slug: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub hypothesis: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct CloneWhatIfBranchPayload {
    #[serde(default)]
    pub source_branch_id: Option<String>,
    #[serde(default)]
    pub branch_slug: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub hypothesis: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct UpsertWhatIfNodePayload {
    #[serde(default)]
    pub branch_id: Option<String>,
    #[serde(default)]
    pub branch_slug: Option<String>,
    #[serde(default)]
    pub case_id: Option<String>,
    #[serde(default)]
    pub node_id: Option<String>,
    #[serde(default, alias = "node_type")]
    pub kind: Option<String>,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub target_node_id: Option<String>,
    #[serde(default)]
    pub relation: Option<String>,
    #[serde(default)]
    pub event_time: Option<String>,
    #[serde(default)]
    pub entities: Option<Vec<String>>,
    #[serde(default)]
    pub sources: Option<Vec<String>>,
    #[serde(default)]
    pub causes: Option<Vec<String>>,
    #[serde(default)]
    pub supports: Option<Vec<String>>,
    #[serde(default)]
    pub depends_on: Option<Vec<String>>,
    #[serde(default)]
    pub links: Option<Vec<String>>,
    #[serde(default)]
    pub falsifies: Option<Vec<String>>,
    #[serde(default)]
    pub supersedes: Option<Vec<String>>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct DeleteWhatIfNodePayload {
    #[serde(default)]
    pub branch_id: Option<String>,
    #[serde(default)]
    pub branch_slug: Option<String>,
    #[serde(default)]
    pub node_id: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct RevalidateStaleNodePayload {
    #[serde(default)]
    pub case_id: Option<String>,
    #[serde(default, alias = "target_node_id")]
    pub node_id: Option<String>,
    #[serde(default)]
    pub branch_id: Option<String>,
    #[serde(default)]
    pub revalidated_at: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct InvalidateNodePayload {
    #[serde(default)]
    pub case_id: Option<String>,
    #[serde(default, alias = "node_id")]
    pub target_node_id: Option<String>,
    #[serde(default)]
    pub falsified_by_node_id: Option<String>,
    #[serde(default)]
    pub invalidated_at: Option<String>,
    #[serde(default)]
    pub branch_id: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct CreateSourceFilePayload {
    #[serde(default)]
    pub source_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub linked_case_id: Option<String>,
    #[serde(default)]
    pub parent_dir: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct CreateSourceDirectoryPayload {
    #[serde(default)]
    pub rel_dir: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct MoveSourceEntryPayload {
    #[serde(default, alias = "from_rel_path")]
    pub from_rel: Option<String>,
    #[serde(default)]
    pub to_rel: Option<String>,
    #[serde(default)]
    pub to_dir: Option<String>,
    #[serde(default)]
    pub new_name: Option<String>,
}

impl MoveSourceEntryPayload {
    /// Resolves either canonical `{ from_rel, to_rel }` or legacy
    /// `{ from_rel_path, to_dir, new_name? }` into `(from_rel, to_rel)`.
    pub(crate) fn resolve_paths(self) -> Result<(String, String)> {
        let from_rel = self
            .from_rel
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .context("Missing 'from_rel' string")?
            .to_string();

        if let Some(to_rel) = self
            .to_rel
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Ok((from_rel, to_rel.to_string()));
        }

        if self.to_dir.is_some() || self.new_name.is_some() {
            let clean_from = from_rel.replace('\\', "/");
            let clean_from = clean_from.trim_matches('/');
            let fallback_leaf = clean_from
                .rsplit('/')
                .next()
                .filter(|s| !s.is_empty())
                .context("Missing 'to_rel' string")?;
            let leaf = match self
                .new_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(name) => {
                    if name.contains('/') || name.contains('\\') || name == "." || name == ".." {
                        bail!("Invalid source entry name `{name}`");
                    }
                    name
                }
                None => fallback_leaf,
            };
            let raw_dir = self.to_dir.as_deref().unwrap_or("").replace('\\', "/");
            let trimmed_dir = raw_dir.trim_matches('/');
            let sub_dir = if trimmed_dir == "sources" {
                ""
            } else {
                trimmed_dir.strip_prefix("sources/").unwrap_or(trimmed_dir)
            };
            let to_rel = if sub_dir.is_empty() {
                format!("sources/{leaf}")
            } else {
                format!("sources/{sub_dir}/{leaf}")
            };
            return Ok((from_rel, to_rel));
        }

        bail!("Missing 'to_rel' string")
    }
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ImportExternalPathsPayload {
    #[serde(default)]
    pub external_paths: Option<Vec<PathBuf>>,
    #[serde(default)]
    pub target_dir: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ExtractFromSourcePayload {
    #[serde(default)]
    pub source_path: Option<String>,
    #[serde(default)]
    pub case_id: Option<String>,
    #[serde(default)]
    pub raw_excerpt: Option<String>,
    #[serde(default)]
    pub line_range: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ConfigureByokProviderPayload {
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub override_global: Option<bool>,
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub models: Option<Vec<String>>,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub api_key_env: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct AppRuntimeModePayload {
    #[serde(default)]
    pub mode: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct CloseToTrayPayload {
    #[serde(default)]
    pub enabled: Option<bool>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct SemanticStatusPayload {
    #[serde(default)]
    pub settings_override: Option<keystave_core::SemanticConfigOverride>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct SemanticSetApiKeyPayload {
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub base_url: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct SemanticTestPayload {
    #[serde(default)]
    pub settings_override: Option<keystave_core::SemanticConfigOverride>,
    #[serde(default)]
    pub draft_api_key: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct SemanticSyncPayload {
    #[serde(default)]
    pub force_rebuild: Option<bool>,
    #[serde(default)]
    pub wait: Option<bool>,
    #[serde(default)]
    pub settings_override: Option<keystave_core::SemanticConfigOverride>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct SemanticSeedsPayload {
    #[serde(default)]
    pub branch_id: Option<String>,
    #[serde(default)]
    pub query: Option<String>,
    #[serde(default)]
    pub queries: Option<Vec<String>>,
    #[serde(default)]
    pub case_ids: Option<Vec<String>>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub classes: Option<Vec<String>>,
    #[serde(default)]
    pub maturity: Option<Vec<String>>,
    #[serde(default)]
    pub as_of_time: Option<String>,
    #[serde(default)]
    pub hop_depth: Option<usize>,
    #[serde(default)]
    pub include_principles: Option<bool>,
    #[serde(default)]
    pub include_folded: Option<bool>,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub settings_override: Option<keystave_core::SemanticConfigOverride>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ProjectModePayload {
    #[serde(default)]
    pub mode: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct McpProjectScopePayload {
    #[serde(default)]
    pub scope: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct ConfigureSystemTrayDisplayPayload {
    #[serde(default)]
    pub icon_status_mode: Option<String>,
    #[serde(default)]
    pub menu_show_status: Option<bool>,
    #[serde(default)]
    pub mcp_project_scope: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct PermissionLevelPayload {
    #[serde(default)]
    pub level: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct AgentToolCallPayload {
    #[serde(default)]
    pub tool: Option<String>,
    #[serde(default)]
    pub arguments: Option<Value>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct DispatchBuiltinMcpRpcPayload {
    #[serde(default)]
    pub agent_name: Option<String>,
    #[serde(default)]
    pub rpc: Option<Value>,
}
