//! MCP adapters. HTTP prefetch and standalone stdio share query embeddings,
//! while the host and CLI retain their separate background worker lifecycles.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Value};

use crate::error::Result;
use crate::graph::{
    ExternalRecallSeed, RecallRequest, RecallSeedProvider, SourceRecallHit, MAIN_BRANCH,
};
use crate::projects;

use super::config::{canonical_or_logical_path, load_semantic_config, SEMANTIC_RECALL_PLUGIN_ID};
use super::scheduler::schedule_cli_background_sync;
use super::search::{collect_query_phrases, search_semantic_seeds_detailed, SemanticQueryVecCache};
use super::source_index::search_source_vectors;

/// Precomputed semantic seeds collected off the `WorkbenchController` mutex before handling
/// `POST /api/mcp` `keystave_recall` requests, preventing network I/O from stalling desktop IPC.
#[derive(Debug, Clone, Default)]
pub struct PrecomputedSemanticRecall {
    seeds_by_root: HashMap<PathBuf, Vec<ExternalRecallSeed>>,
    source_hits_by_root: HashMap<PathBuf, Vec<SourceRecallHit>>,
}

impl PrecomputedSemanticRecall {
    pub fn seeds_for_root(&self, root: &Path) -> Option<&[ExternalRecallSeed]> {
        let key = canonical_or_logical_path(root);
        self.seeds_by_root.get(&key).map(Vec::as_slice)
    }

    pub fn insert(&mut self, root: &Path, seeds: Vec<ExternalRecallSeed>) {
        self.seeds_by_root
            .insert(canonical_or_logical_path(root), seeds);
    }

    pub fn source_hits_for_root(&self, root: &Path) -> Option<&[SourceRecallHit]> {
        let key = canonical_or_logical_path(root);
        self.source_hits_by_root.get(&key).map(Vec::as_slice)
    }

    pub fn insert_source_hits(&mut self, root: &Path, hits: Vec<SourceRecallHit>) {
        self.source_hits_by_root
            .insert(canonical_or_logical_path(root), hits);
    }

    pub fn is_empty(&self) -> bool {
        self.seeds_by_root.is_empty() && self.source_hits_by_root.is_empty()
    }
}

/// Pre-fetches semantic recall seeds for an incoming `POST /api/mcp` JSON-RPC `keystave_recall`
/// call completely outside `WorkbenchController`'s mutex, sharing one query-embedding cache across
/// projects and returning `(project_root, force_rebuild)` pairs needing background bulk indexing.
pub fn prefetch_mcp_recall_seeds(
    ks_home: &Path,
    active_project_root: Option<&Path>,
    rpc_payload: &Value,
) -> (Option<PrecomputedSemanticRecall>, Vec<(PathBuf, bool)>) {
    if rpc_payload.get("method").and_then(Value::as_str) != Some("tools/call") {
        return (None, Vec::new());
    }
    let Some(params_obj) = rpc_payload.get("params") else {
        return (None, Vec::new());
    };
    if params_obj.get("name").and_then(Value::as_str) != Some("keystave_recall") {
        return (None, Vec::new());
    }
    let args = params_obj
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let Ok(mut req) = serde_json::from_value::<RecallRequest>(args.clone()) else {
        return (None, Vec::new());
    };
    req.external_seeds.clear();
    if collect_query_phrases(&req).is_empty() {
        return (None, Vec::new());
    }

    // Fast exit if plugin is disabled globally or `ks_home` points inside a project vault.
    if !load_semantic_config(ks_home, active_project_root).enabled {
        return (None, Vec::new());
    }

    let (mcp_project_scope, _, _, _) = projects::read_mcp_tray_config_in_home(ks_home);
    let arg_project_id = args
        .get("project_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let arg_project_ids: Vec<String> = args
        .get("project_ids")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();
    let arg_cross_project = args
        .get("cross_project")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let is_cross = mcp_project_scope == "all"
        && (arg_cross_project
            || !arg_project_ids.is_empty()
            || matches!(arg_project_id.as_deref(), Some("all" | "*")));

    let mut target_roots: Vec<PathBuf> = Vec::new();
    if is_cross {
        let all_projects = projects::list_projects_in_home(ks_home, active_project_root);
        let filter_all =
            arg_project_ids.is_empty() || arg_project_ids.iter().any(|p| p == "all" || p == "*");
        for proj in all_projects {
            if proj.path_missing {
                continue;
            }
            if filter_all
                || arg_project_ids.iter().any(|req_pid| {
                    let clean = projects::sanitize_project_slug(req_pid, "");
                    proj.project_id == *req_pid || (!clean.is_empty() && proj.project_id == clean)
                })
            {
                target_roots.push(PathBuf::from(proj.root_path));
            }
        }
    } else if mcp_project_scope != "all" {
        let Ok(root) = crate::mcp::pinned_mcp_target(ks_home, &mcp_project_scope, &args) else {
            return (None, Vec::new());
        };
        target_roots.push(root);
    } else if let Some(ref req_pid) = arg_project_id {
        let clean = projects::sanitize_project_slug(req_pid, "");
        if let Some(root) =
            projects::resolve_project_root_in_home(ks_home, &clean, active_project_root)
        {
            target_roots.push(root);
        }
    } else if let Some(root) = active_project_root {
        // Mirror `agent_mcp.rs`: desktop's active mounted vault takes precedence over `tray-config.json`.
        target_roots.push(root.to_path_buf());
    } else if let Some(first_valid) = projects::read_registered_projects_in_home(ks_home)
        .into_iter()
        .map(|e| PathBuf::from(e.path))
        .find(|p| projects::is_initialized_vault_dir(p))
    {
        // Mirror `agent_mcp.rs`: when no vault is open yet, desktop mounts the first valid
        // registered project (overwriting tray-config `active_project_id`), not `persisted_active_pid`.
        target_roots.push(first_valid);
    }

    if target_roots.is_empty() {
        return (None, Vec::new());
    }

    let branch_id = if req.branch_id.trim().is_empty() {
        MAIN_BRANCH.to_string()
    } else {
        req.branch_id.trim().to_string()
    };

    let mut precomputed = PrecomputedSemanticRecall::default();
    let mut needs_bg_roots = Vec::new();
    let mut query_cache = SemanticQueryVecCache::new();

    for root in target_roots {
        if !projects::is_initialized_vault_dir(&root) {
            continue;
        }
        let (seeds, needs_bg, needs_force) = search_semantic_seeds_detailed(
            &root,
            ks_home,
            &req,
            &branch_id,
            None,
            None,
            Some(&mut query_cache),
        )
        .unwrap_or_default();
        precomputed.insert(&root, seeds);
        let cfg = load_semantic_config(ks_home, Some(&root));
        let source_query = collect_query_phrases(&req).join(" ");
        let source_hits = if cfg.index_sources {
            search_source_vectors(&root, ks_home, true, &source_query, None, None, None)
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        precomputed.insert_source_hits(
            &root,
            source_hits
                .into_iter()
                .map(|hit| SourceRecallHit {
                    project_id: None,
                    rel_path: hit.rel_path,
                    line_start: hit.line_start,
                    line_end: hit.line_end,
                    score: hit.score,
                })
                .collect(),
        );
        if needs_bg {
            needs_bg_roots.push((canonical_or_logical_path(&root), needs_force));
        }
        if !needs_bg
            && cfg.enabled
            && cfg.auto_index
            && cfg.index_sources
            && !source_query.is_empty()
            && !super::source_index::source_vectors_db_path(&root).is_file()
        {
            needs_bg_roots.push((canonical_or_logical_path(&root), false));
        }
    }

    (Some(precomputed), needs_bg_roots)
}

/// [`RecallSeedProvider`] implementation used by standalone headless MCP (`keystave mcp` stdio)
/// when `ext.semantic-recall` is enabled in `~/.keystave/plugins.json`.
pub struct SemanticSeedProvider {
    project_root: PathBuf,
    ks_home: PathBuf,
    query_cache: Mutex<SemanticQueryVecCache>,
}

impl SemanticSeedProvider {
    pub fn for_project_if_enabled(project_root: &Path, ks_home: &Path) -> Option<Self> {
        let cfg = load_semantic_config(ks_home, Some(project_root));
        if !cfg.enabled {
            return None;
        }
        Some(Self {
            project_root: project_root.to_path_buf(),
            ks_home: ks_home.to_path_buf(),
            query_cache: Mutex::new(SemanticQueryVecCache::new()),
        })
    }

    pub fn new(project_root: PathBuf, ks_home: PathBuf) -> Self {
        Self {
            project_root,
            ks_home,
            query_cache: Mutex::new(SemanticQueryVecCache::new()),
        }
    }
}

impl RecallSeedProvider for SemanticSeedProvider {
    fn provider_id(&self) -> &str {
        SEMANTIC_RECALL_PLUGIN_ID
    }

    fn find_seeds(&self, req: &RecallRequest, branch_id: &str) -> Result<Vec<ExternalRecallSeed>> {
        let mut cache_guard = self.query_cache.lock().unwrap_or_else(|p| p.into_inner());
        let (seeds, needs_bg, needs_force) = search_semantic_seeds_detailed(
            &self.project_root,
            &self.ks_home,
            req,
            branch_id,
            None,
            None,
            Some(&mut cache_guard),
        )?;
        if needs_bg {
            schedule_cli_background_sync(&self.project_root, &self.ks_home, needs_force);
        }
        Ok(seeds)
    }
}
