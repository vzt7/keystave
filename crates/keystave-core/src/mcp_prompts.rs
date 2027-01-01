//! Built-in MCP Prompts (`prompts/list`, `prompts/get`) exposing Keystave's high-frequency
//! workflows directly to external MCP clients (e.g. Cursor, VS Code, Windsurf,
//! Zed, OpenCode).
//!
//! Each prompt keeps 0-2 optional string arguments for maximum cross-client compatibility and
//! dynamically injects the active project's mode vocabulary when a vault is open.

use std::collections::BTreeMap;
use std::path::Path;

use serde_json::{json, Value};

use crate::mode::NodeClass;
use crate::projects::{
    effective_ks_home_for_vault, is_initialized_vault_dir, resolve_project_root_in_home,
    resolve_registered_project, resolve_vault_project_id_from_root, sanitize_project_slug,
    try_read_mcp_tray_config_in_home,
};
use crate::Vault;

pub const MCP_PROMPT_NAMES: [&str; 6] = [
    "onboard-sources",
    "recall-before-task",
    "record-decision",
    "diagnose-stale",
    "explore-what-if",
    "distill-principle",
];

/// Catalog returned by `prompts/list`.
pub fn mcp_prompt_definitions() -> Value {
    json!([
        {
            "name": "onboard-sources",
            "title": "Onboard and extract source notes",
            "description": "Two-phase onboarding: scan unextracted sources/ notes read-only and propose a topic-grouped cases/ extraction plan for user confirmation before writing nodes with @source citations.",
            "arguments": [
                {
                    "name": "project_id",
                    "description": "Optional target project ID (defaults to the active Keystave project).",
                    "required": false
                },
                {
                    "name": "dir",
                    "description": "Optional subdirectory under sources/ to focus on.",
                    "required": false
                }
            ]
        },
        {
            "name": "recall-before-task",
            "title": "Recall vault context before acting",
            "description": "Query Keystave with bilingual/synonym keywords before changing a design, picking an option, or debugging a recurring failure; surfaces principles, active decisions, stale warnings, and falsified dead ends.",
            "arguments": [
                {
                    "name": "topic",
                    "description": "Topic, design decision, or @entity to recall before taking action.",
                    "required": false
                },
                {
                    "name": "project_id",
                    "description": "Optional project ID, or 'all' for cross-project recall.",
                    "required": false
                }
            ]
        },
        {
            "name": "record-decision",
            "title": "Record a settled decision or root cause",
            "description": "Archive a settled conclusion or confirmed root cause into cases/<case_id>.md using the project's active mode kinds, polarized causal edges, @entities, and @source citations.",
            "arguments": [
                {
                    "name": "topic",
                    "description": "Brief summary of the settled decision, root cause, or target case.",
                    "required": false
                },
                {
                    "name": "project_id",
                    "description": "Optional target project ID (writes with switch_project: false so the user's active project stays put).",
                    "required": false
                }
            ]
        },
        {
            "name": "diagnose-stale",
            "title": "Diagnose falsified and stale causal chains",
            "description": "Audit falsified nodes and downstream stale dependencies, explain what invalidated them, and recommend concrete revalidation or follow-up actions without modifying the vault until approved.",
            "arguments": [
                {
                    "name": "topic",
                    "description": "Optional topic, case ID, or @entity to narrow the stale audit.",
                    "required": false
                },
                {
                    "name": "project_id",
                    "description": "Optional target project ID.",
                    "required": false
                }
            ]
        },
        {
            "name": "explore-what-if",
            "title": "Explore an option in a what-if sandbox",
            "description": "Compare competing options or stress-test an assumption inside an isolated .keystave/what-if/<slug>.md branch without modifying mainline cases/*.md.",
            "arguments": [
                {
                    "name": "hypothesis",
                    "description": "Option, alternative strategy, or counterfactual assumption to explore.",
                    "required": false
                },
                {
                    "name": "project_id",
                    "description": "Optional target project ID.",
                    "required": false
                }
            ]
        },
        {
            "name": "distill-principle",
            "title": "Distill a reusable principle",
            "description": "Synthesize recurring lessons from falsified nodes, stale warnings, and settled decisions into a draft principle with derived_from links for user confirmation before saving into principles/.",
            "arguments": [
                {
                    "name": "topic",
                    "description": "Optional theme or lesson area to distill into a reusable principle.",
                    "required": false
                },
                {
                    "name": "project_id",
                    "description": "Optional target project ID.",
                    "required": false
                }
            ]
        }
    ])
}

#[derive(Default)]
struct VaultPromptContext {
    project_id: Option<String>,
    mode_id: Option<String>,
    mode_kinds_summary: Option<String>,
    unextracted_sources: Option<usize>,
    total_sources: Option<usize>,
    stale_nodes: Option<usize>,
    falsified_nodes: Option<usize>,
}

fn format_mode_kinds_summary(vault: &mut Vault) -> Option<(String, String)> {
    let schema = vault.active_mode_schema().ok()?;
    let mut by_class: BTreeMap<NodeClass, Vec<String>> = BTreeMap::new();
    for (kind, spec) in &schema.kinds {
        by_class.entry(spec.class).or_default().push(kind.clone());
    }
    let mut parts = Vec::new();
    for class in NodeClass::AUTHORED_CLASSES {
        if let Some(kinds) = by_class.get(&class) {
            let preview: Vec<&str> = kinds.iter().take(4).map(String::as_str).collect();
            parts.push(format!("{}({})", class.as_str(), preview.join("/")));
        }
    }
    if parts.is_empty() {
        return Some((schema.id, String::new()));
    }
    Some((schema.id, parts.join(", ")))
}

fn collect_vault_context(
    vault: Option<&mut Vault>,
    workspace: Option<&Path>,
    arguments: &Value,
) -> Result<VaultPromptContext, String> {
    let current = vault.as_deref().map(Vault::root);
    let Some(home) = workspace
        .map(Path::to_path_buf)
        .or_else(|| current.map(effective_ks_home_for_vault))
    else {
        return Ok(VaultPromptContext::default());
    };
    let req_pid = crate::mcp::named_project_id(arguments);
    let unavailable = || "The requested MCP project is unavailable.".to_string();
    let (scope, active, ..) = try_read_mcp_tray_config_in_home(&home).map_err(|e| e.to_string())?;
    // Direct callers can supply a standalone vault, but once a registry
    // exists the same ID checks as tool dispatch apply to their prompts.
    let registered = workspace.is_some() || home.join("projects.json").try_exists().unwrap_or(true);
    let target = if scope != "all" {
        // Never combine one project's mode and inventory with instructions
        // that name a different project or suggest a cross-project call.
        Some(
            crate::mcp::pinned_mcp_target(&home, &scope, arguments)
                .map_err(|err| err.to_string())?,
        )
    } else if registered {
        req_pid
            .map(|pid| sanitize_project_slug(pid, ""))
            .or(active)
            .or_else(|| {
                current
                    .filter(|_| workspace.is_none())
                    .map(resolve_vault_project_id_from_root)
            })
            .and_then(|pid| resolve_registered_project(&home, &pid))
    } else if let Some(pid) = req_pid {
        resolve_project_root_in_home(&home, pid, current)
            .filter(|root| is_initialized_vault_dir(root))
    } else {
        current.map(Path::to_path_buf)
    };
    let Some(root) = target else {
        if req_pid.is_some() {
            return Err(unavailable());
        }
        return Ok(VaultPromptContext::default());
    };
    let pid = resolve_vault_project_id_from_root(&root);
    let root = std::fs::canonicalize(&root).unwrap_or(root);
    let Some(vault) = vault.filter(|v| v.root() == root) else {
        return Vault::open(&root)
            .map(|mut other| collect_from_single_vault(&mut other, Some(pid)))
            .map_err(|_| unavailable());
    };
    // A prompt can be the first request after a format upgrade. Do not
    // read context from future tables or change the caller's live scene.
    let mut projection = vault.read_only_after_upgrade().map_err(|_| unavailable())?;
    Ok(collect_from_single_vault(
        projection.as_mut().unwrap_or(vault),
        Some(pid),
    ))
}

fn collect_from_single_vault(vault: &mut Vault, project_id: Option<String>) -> VaultPromptContext {
    let mut ctx = VaultPromptContext {
        project_id,
        ..VaultPromptContext::default()
    };
    if let Some((mode_id, kinds)) = format_mode_kinds_summary(vault) {
        ctx.mode_id = Some(mode_id);
        if !kinds.is_empty() {
            ctx.mode_kinds_summary = Some(kinds);
        }
    }
    if let Ok(inv) = vault.source_inventory_summary(0) {
        ctx.total_sources = Some(inv.total_sources);
        ctx.unextracted_sources = Some(inv.unextracted_sources);
    }
    if let Ok(ov) = vault.overview() {
        ctx.stale_nodes = Some(ov.stale_nodes);
        ctx.falsified_nodes = Some(ov.falsified_nodes);
    }
    ctx
}

fn arg_str<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn format_project_clause(requested_pid: Option<&str>, ctx: &VaultPromptContext) -> String {
    if let Some(pid) = requested_pid {
        if pid == "all" || pid == "*" {
            return "Target scope: all registered Keystave projects (`project_id: \"all\"`)."
                .to_string();
        }
        return format!(
            "Target project: `project_id: \"{pid}\"` (always pass `switch_project: false` so the user's active project in Keystave stays put)."
        );
    }
    if let Some(ref pid) = ctx.project_id {
        return format!(
            "Active Keystave project: `{pid}` (pass `project_id: \"{pid}\", switch_project: false` if targeting explicitly)."
        );
    }
    "No Keystave project folder is open yet; call `keystave_overview` first or ask the user to open/initialize a vault folder.".to_string()
}

fn format_mode_clause(ctx: &VaultPromptContext) -> Option<String> {
    let mode = ctx.mode_id.as_deref()?;
    match ctx.mode_kinds_summary.as_deref() {
        Some(kinds) if !kinds.is_empty() => {
            Some(format!("Active domain mode `{mode}` kinds: {kinds}."))
        }
        _ => Some(format!("Active domain mode: `{mode}`.")),
    }
}

/// Renders one MCP Prompt (`prompts/get`) into `{ description, messages }`.
/// Unknown names and invalid project selections return an error (JSON-RPC `-32602`).
pub fn render_mcp_prompt(
    vault: Option<&mut Vault>,
    name: &str,
    arguments: &Value,
) -> std::result::Result<Value, String> {
    render_mcp_prompt_in_home(vault, None, name, arguments)
}

pub(crate) fn render_mcp_prompt_in_home(
    vault: Option<&mut Vault>,
    workspace: Option<&Path>,
    name: &str,
    arguments: &Value,
) -> std::result::Result<Value, String> {
    let requested_pid = arg_str(arguments, "project_id");
    let ctx = collect_vault_context(vault, workspace, arguments)?;
    let project_line = format_project_clause(requested_pid, &ctx);
    let mode_line = format_mode_clause(&ctx);

    let (description, body) = match name {
        "onboard-sources" => {
            let dir = arg_str(arguments, "dir");
            let inventory_line = match (ctx.total_sources, ctx.unextracted_sources) {
                (Some(total), Some(unextracted)) => Some(format!(
                    "Current source inventory: {unextracted} unextracted out of {total} total notes in `sources/`."
                )),
                _ => None,
            };
            let scope_step = match dir {
                Some(d) => format!(
                    "Call `keystave_list_sources` with `dir: \"{d}\"` and `unextracted_only: true`, then read the key notes using `keystave_read_document`."
                ),
                None => "Call `keystave_list_sources` with `unextracted_only: true`, then read the most representative notes using `keystave_read_document`.".to_string(),
            };
            let mut lines = vec![
                "Run Phase 1 (strictly read-only) of Keystave source onboarding:".to_string(),
                project_line,
            ];
            if let Some(m) = mode_line {
                lines.push(m);
            }
            if let Some(inv) = inventory_line {
                lines.push(inv);
            }
            lines.extend([
                String::new(),
                "Steps:".to_string(),
                "1. Call `keystave_overview` to inspect existing `cases/*.md`, principles, and active mode vocabulary.".to_string(),
                format!("2. {scope_step}"),
                "3. Propose a concise, topic-grouped Extraction Plan covering: (a) which points route into existing `cases/*.md` vs new `cases/<slug>.md`, (b) which `sources/` files to digest first, (c) key `@entities`, facts/hypotheses/decisions, and causal links.".to_string(),
                "4. Stay strictly read-only in this turn—do NOT call `keystave_upsert` until I confirm or adjust the plan. Once confirmed, attach exact `@source: sources/<file>.md#L<start>-L<end>` citations and polarized causal edges to each node.".to_string(),
            ]);
            (
                "Read-only source scan and topic-grouped extraction plan before writing cases",
                lines.join("\n"),
            )
        }
        "recall-before-task" => {
            let topic = arg_str(arguments, "topic");
            let topic_line = match topic {
                Some(t) => format!("Focus topic: \"{t}\"."),
                None => "Focus topic: use the current task or question from this conversation."
                    .to_string(),
            };
            let mut lines = vec![
                "Recall relevant Keystave causal memory before proposing changes or answering:"
                    .to_string(),
                project_line,
                topic_line,
            ];
            if let Some(m) = mode_line {
                lines.push(m);
            }
            lines.extend([
                String::new(),
                "Steps:".to_string(),
                "1. Call `keystave_recall` with a concise `query` plus 2-4 bilingual/synonym terms in `queries` (and `entities` if specific people, systems, or components are involved).".to_string(),
                "2. If `nodes` is empty, inspect `vault_hints` (`cases`, `top_entities`, `available_tags`) and retry once with matching `case_ids` or `entities`.".to_string(),
                "3. Summarize: (a) applicable principles to follow, (b) active decisions and their supporting evidence, (c) any `falsified` approaches we must NOT retry, and (d) any `stale` nodes we must flag before building on them.".to_string(),
            ]);
            (
                "Recall prior decisions, principles, stale warnings, and falsified dead ends before acting",
                lines.join("\n"),
            )
        }
        "record-decision" => {
            let topic = arg_str(arguments, "topic");
            let topic_line = match topic {
                Some(t) => format!("Decision / root cause to record: \"{t}\"."),
                None => "Record the settled decision or confirmed root cause from our current discussion.".to_string(),
            };
            let mut lines = vec![
                "Archive a settled decision or confirmed root cause into Keystave:".to_string(),
                project_line,
                topic_line,
            ];
            if let Some(m) = mode_line {
                lines.push(m);
            }
            lines.extend([
                String::new(),
                "Steps:".to_string(),
                "1. Call `keystave_overview` or `keystave_recall` first to locate the right `case_id` and existing `#node-id` anchors so new nodes connect into the causal graph (never drop existing edges when rewriting a node ID).".to_string(),
                "2. Call `keystave_upsert` with dated nodes using the active mode's `kind` tags, polarized causal edges (`causes`, `supports`, `depends_on`, `links`), `@entities`, and `sources` as `sources/<file>.md#L<start>-L<end>` for vault source notes (cite code/logs/tests in `content`).".to_string(),
                "3. If this decision disproves a prior recorded node, do NOT call `keystave_invalidate` yet—record the new evidence node first, name the contradicted node, and ask for my explicit confirmation.".to_string(),
                "4. Summarize the exact `case_id`, written `#node-id`s, and causal links added.".to_string(),
            ]);
            (
                "Write settled decisions or root causes with causal edges and @source provenance",
                lines.join("\n"),
            )
        }
        "diagnose-stale" => {
            let topic = arg_str(arguments, "topic");
            let status_line = match (ctx.falsified_nodes, ctx.stale_nodes) {
                (Some(f), Some(s)) => Some(format!(
                    "Current mainline truth status: {f} falsified node(s), {s} stale downstream node(s)."
                )),
                _ => None,
            };
            let mut lines = vec![
                "Audit falsified and stale causal chains in Keystave (read-only first):"
                    .to_string(),
                project_line,
            ];
            if let Some(t) = topic {
                lines.push(format!("Focus area: \"{t}\"."));
            }
            if let Some(st) = status_line {
                lines.push(st);
            }
            lines.extend([
                String::new(),
                "Steps:".to_string(),
                "1. Call `keystave_overview` (optionally with `include_findings: true`) and `keystave_recall` to inspect all `falsified` and `stale` nodes and their connecting edges.".to_string(),
                "2. For each stale chain, identify the upstream falsified root node, the affected downstream decisions/claims, and whether any new evidence resolves or invalidates them.".to_string(),
                "3. Present a prioritized remediation list. Do NOT call `keystave_invalidate` or mutate mainline cases until I explicitly approve each invalidation.".to_string(),
            ]);
            (
                "Inspect falsified nodes, stale cascades, and recommended truth-maintenance actions",
                lines.join("\n"),
            )
        }
        "explore-what-if" => {
            let hypothesis = arg_str(arguments, "hypothesis");
            let hyp_line = match hypothesis {
                Some(h) => format!("Hypothesis / option to simulate: \"{h}\"."),
                None => "Choose the highest-leverage competing option or fragile assumption from our current discussion.".to_string(),
            };
            let mut lines = vec![
                "Simulate an alternative path in a Keystave what-if sandbox without touching mainline Markdown:".to_string(),
                project_line,
                hyp_line,
            ];
            if let Some(m) = mode_line {
                lines.push(m);
            }
            lines.extend([
                String::new(),
                "Steps:".to_string(),
                "1. Call `keystave_recall` (or `keystave_overview`) to ground the best pivot `#node-id` and `case_id`.".to_string(),
                "2. Call `keystave_branch_what_if` with a clear `branch_id` (`what-if/<ascii-slug>`), `pivot_node_id`, `case_id`, `title`, `hypothesis`, and initial scenario nodes (stored strictly under `.keystave/what-if/<slug>.md`, leaving mainline `cases/*.md` untouched).".to_string(),
                "3. Compare trade-offs, affected assumptions, and risks between the what-if branch and `main`.".to_string(),
            ]);
            (
                "Create or extend an isolated what-if/* counterfactual branch without modifying mainline cases",
                lines.join("\n"),
            )
        }
        "distill-principle" => {
            let topic = arg_str(arguments, "topic");
            let topic_line = match topic {
                Some(t) => format!("Principle theme: \"{t}\"."),
                None => "Identify the highest-value recurring lesson across falsified nodes, stale warnings, and settled decisions.".to_string(),
            };
            let mut lines = vec![
                "Distill a reusable principle from Keystave case history:".to_string(),
                project_line,
                topic_line,
            ];
            if let Some(m) = mode_line {
                lines.push(m);
            }
            lines.extend([
                String::new(),
                "Steps:".to_string(),
                "1. Call `keystave_recall` (`include_principles: true`) to gather supporting falsified lessons, settled decisions, and existing principles (avoid duplicating an existing principle).".to_string(),
                "2. Draft 1 concise, actionable principle with: `id` (e.g. `prin-NNN`), `title`, `content`, `tags`, and `derived_from` source `#node-id`s.".to_string(),
                "3. Show me the draft for confirmation first; once approved, save it via `keystave_upsert` (`principles[]` or `promote_node_ids[]`).".to_string(),
            ]);
            (
                "Synthesize a reusable principle with derived_from evidence links",
                lines.join("\n"),
            )
        }
        other => {
            return Err(format!("Unknown prompt: {other}"));
        }
    };

    Ok(json!({
        "description": description,
        "messages": [
            {
                "role": "user",
                "content": {
                    "type": "text",
                    "text": body
                }
            }
        ]
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prompt_catalog_lists_all_six_workflows_with_optional_args() {
        let catalog = mcp_prompt_definitions();
        let arr = catalog.as_array().expect("prompt array");
        assert_eq!(arr.len(), MCP_PROMPT_NAMES.len());
        for expected in MCP_PROMPT_NAMES {
            let entry = arr
                .iter()
                .find(|p| p["name"] == expected)
                .unwrap_or_else(|| panic!("missing prompt {expected}"));
            let args = entry["arguments"].as_array().expect("arguments array");
            assert!(
                args.len() <= 2,
                "prompt {expected} should keep <= 2 args for cross-client compatibility"
            );
            for arg in args {
                assert_eq!(
                    arg["required"], false,
                    "prompt {expected} arg {} should be optional",
                    arg["name"]
                );
            }
        }
    }

    #[test]
    fn render_prompt_handles_empty_vault_and_unknown_name() {
        let rendered =
            render_mcp_prompt(None, "onboard-sources", &json!({})).expect("render without vault");
        let text = rendered["messages"][0]["content"]["text"]
            .as_str()
            .expect("message text");
        assert!(text.contains("keystave_overview"));
        assert!(text.contains("keystave_list_sources"));
        assert!(text.contains("do NOT call `keystave_upsert`"));

        let err = render_mcp_prompt(None, "does-not-exist", &json!({})).unwrap_err();
        assert!(err.contains("Unknown prompt"));
    }
}
