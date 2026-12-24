//! MCP server instructions (`initialize` & `server/discover`) telling external agents when and how
//! to use Keystave: recall before acting, record settled decisions, and falsify only with the user.

const ABOUT: &str = "Keystave is a bi-temporal causal notebook kept as Markdown: cases of dated nodes joined by polarized edges (causes, supports, depends_on, links, falsifies, supersedes), plus principles reused across cases.";

const SAFETY: &str = "Writes are recorded and undoable, falsifying never deletes a node, and what-if branches persist in .keystave/what-if/*.md sandboxes without changing mainline cases.";

/// The moments an external agent uses Keystave over MCP, as Markdown bullets.
pub fn agent_contract() -> String {
    [
        "- Before acting: when a task changes a design, chooses between options, debugs a recurring failure or asks about an earlier decision, call keystave_recall with a short topic query plus 2-4 bilingual/synonym keywords in `queries` when notes may differ in language or wording; if `nodes` is empty, inspect `vault_hints` and retry once with matching `case_ids` or `entities`. Follow the principles it returns, do not retry an approach marked falsified, and tell the user before you build on a node marked stale.",
        "- Desktop context is not shared automatically. For a pasted canvas selection, check the project scope, then use its keystave_recall arguments separately for each branch and as_of_time. Check returned IDs before citing them. Reading a document returns current Markdown. You cannot navigate the canvas directly. Never write just to move it.",
        "- Onboarding a newly imported project: if keystave_overview reports unextracted notes in sources/ (especially when cases is empty), call keystave_list_sources and read the key notes with keystave_read_document, propose a topic-grouped extraction plan to the user, and wait for their confirmation before batch-writing cases with keystave_upsert.",
        "- After deciding: when the user settles a decision or a root cause is confirmed, record it with keystave_upsert: the conclusion as a node, edges to the nodes it rests on (depends_on, supports, causes), the evidence in its content, and notes from the vault's sources/ folder in sources as sources/<file>.md#L<start>-L<end>. Then tell the user what you wrote.",
        "- When disproven: if a test, log or measurement contradicts a recorded node, name the node and the evidence and ask the user. Call keystave_invalidate only after they agree (record the evidence node with keystave_upsert first): it marks every node that depends on it stale.",
        "- Comparing options: when the user weighs two or more options, keystave_branch_what_if explores one in a .keystave/what-if/*.md sandbox without changing mainline Markdown.",
        "- Undoing a recorded change: only when the user explicitly asks, call keystave_overview to identify the exact mutation_id in recent_mutations, then call keystave_undo with that ID. It restores the prior bytes only when no later edit changed the affected files.",
        "- Skip Keystave when the task has nothing to do with what it records.",
    ]
    .join("\n")
}

/// The `instructions` of `initialize` and `server/discover`: what Keystave is, when to call it,
/// and how projects are addressed over MCP.
pub fn mcp_server_instructions() -> String {
    format!(
        "{ABOUT}\n\nWhen to use it:\n{}\n\nProjects: one workspace hosts several. keystave_overview lists available_projects and active_project_id. Name a project with project_id and pass switch_project: false so the user's active project in Keystave stays put; keystave_recall also takes project_id: 'all' (or cross_project: true) to search every project.\n\n{SAFETY}",
        agent_contract()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mcp_server_instructions_cover_contract_and_project_addressing() {
        let instructions = mcp_server_instructions();
        assert!(instructions.contains(ABOUT));
        assert!(instructions.contains("Desktop context is not shared automatically"));
        assert!(instructions.contains("Never write just to move it"));
        assert!(instructions.contains(SAFETY));
        assert!(instructions.contains("keystave_recall"));
        assert!(instructions.contains("keystave_list_sources"));
        assert!(instructions.contains("keystave_upsert"));
        assert!(instructions.contains("keystave_invalidate"));
        assert!(instructions.contains("keystave_branch_what_if"));
        assert!(instructions.contains("switch_project: false"));
    }
}
