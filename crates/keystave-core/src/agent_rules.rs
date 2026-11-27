//! When an external agent should use Keystave: recall before acting, record what was decided,
//! falsify only with the user. One text serves the MCP server instructions (`server/discover`),
//! `keystave rules` (a block for AGENTS.md, CLAUDE.md or a Cursor rule) and the desktop HUD's
//! copy button, so the three never drift apart.

use crate::error::{KeystaveError, Result};

/// Opens the block `keystave rules --write` keeps up to date inside a rules file.
pub const RULES_BEGIN_MARKER: &str = "<!-- keystave:rules:begin -->";
/// Closes the block opened by [`RULES_BEGIN_MARKER`].
pub const RULES_END_MARKER: &str = "<!-- keystave:rules:end -->";

const CURSOR_FRONTMATTER: &str = "---\ndescription: When to recall, record and falsify decisions in Keystave (causal memory over MCP)\nalwaysApply: true\n---\n\n";

const ABOUT: &str = "Keystave is a bi-temporal causal notebook kept as Markdown: cases of dated nodes joined by polarized edges (causes, supports, depends_on, links, falsifies, supersedes), plus principles reused across cases.";

const SAFETY: &str = "Writes are recorded and undoable, falsifying never deletes a node, and what-if branches persist in .keystave/what-if/*.md sandboxes without changing mainline cases.";

/// Where rules text goes: plain Markdown (AGENTS.md, CLAUDE.md) or a Cursor rule (`.mdc`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RulesFormat {
    Markdown,
    Cursor,
}

/// The moments an agent uses Keystave, as Markdown bullets. With a `project_id` the calls name
/// that project and leave the user's active project alone.
pub fn agent_contract(project_id: Option<&str>) -> String {
    let target = project_id.map_or_else(String::new, |id| {
        format!(" (project_id: \"{id}\", switch_project: false)")
    });
    [
        format!("- Before acting: when a task changes a design, chooses between options, debugs a recurring failure or asks about an earlier decision, call keystave_recall once with a short topic query{target}. Follow the principles it returns, do not retry an approach marked falsified, and tell the user before you build on a node marked stale."),
        format!("- Onboarding a newly imported project: if keystave_overview reports unextracted notes in sources/ (especially when cases is empty), call keystave_list_sources{target} and read the key notes with keystave_read_document, propose a topic-grouped extraction plan to the user, and wait for their confirmation before batch-writing cases with keystave_upsert."),
        "- After deciding: when the user settles a decision or a root cause is confirmed, record it with keystave_upsert: the conclusion as a node, edges to the nodes it rests on (depends_on, supports, causes), the evidence in its content, and notes from the vault's sources/ folder in sources as sources/<file>.md#L<start>-L<end>. Then tell the user what you wrote.".to_string(),
        "- When disproven: if a test, log or measurement contradicts a recorded node, name the node and the evidence and ask the user. Call keystave_invalidate only after they agree (record the evidence node with keystave_upsert first): it marks every node that depends on it stale.".to_string(),
        "- Comparing options: when the user weighs two or more options, keystave_branch_what_if explores one in a .keystave/what-if/*.md sandbox without changing mainline Markdown.".to_string(),
        "- Skip Keystave when the task has nothing to do with what it records.".to_string(),
    ]
    .join("\n")
}

/// The `instructions` of `server/discover`: what Keystave is, when to call it, and how projects
/// are addressed.
pub fn mcp_server_instructions() -> String {
    format!(
        "{ABOUT}\n\nWhen to use it:\n{}\n\nProjects: one workspace hosts several. keystave_overview lists available_projects and active_project_id. Name a project with project_id and pass switch_project: false so the user's active project in Keystave stays put; keystave_recall also takes project_id: 'all' (or cross_project: true) to search every project.\n\n{SAFETY}",
        agent_contract(None)
    )
}

/// The rules block for a repository whose decisions live in Keystave project `project_id`,
/// wrapped in the begin/end markers (and, for Cursor, preceded by the rule's frontmatter).
pub fn render_agent_rules(project_id: &str, format: RulesFormat) -> String {
    let block = format!(
        "{RULES_BEGIN_MARKER}\n## Keystave (causal memory over MCP)\n\nDecisions for this work, their causal chains and what has been disproven live in Keystave project `{project_id}` (MCP server `keystave`).\n\n{}\n\n{SAFETY}\n{RULES_END_MARKER}\n",
        agent_contract(Some(project_id))
    );
    match format {
        RulesFormat::Markdown => block,
        RulesFormat::Cursor => format!("{CURSOR_FRONTMATTER}{block}"),
    }
}

/// Puts `rendered` (from [`render_agent_rules`]) into a rules file's `existing` text: replaces
/// the marked block when there is one, appends it otherwise, and writes the whole rendering into
/// an empty or missing file. Text outside the markers is never touched, so running it again
/// changes nothing. Refuses a file whose markers are unbalanced rather than guess where the
/// block ends.
pub fn upsert_agent_rules(existing: Option<&str>, rendered: &str) -> Result<String> {
    let block = marked_range(rendered)
        .map(|(start, end)| &rendered[start..end])
        .ok_or_else(|| unbalanced("the rendered rules"))?;
    let Some(existing) = existing.filter(|text| !text.trim().is_empty()) else {
        return Ok(rendered.to_string());
    };
    let has_begin = existing.contains(RULES_BEGIN_MARKER);
    let has_end = existing.contains(RULES_END_MARKER);
    if !has_begin && !has_end {
        let separator = if existing.ends_with("\n\n") {
            ""
        } else if existing.ends_with('\n') {
            "\n"
        } else {
            "\n\n"
        };
        return Ok(format!("{existing}{separator}{block}\n"));
    }
    let (start, end) = marked_range(existing).ok_or_else(|| unbalanced("the file"))?;
    Ok(format!("{}{block}{}", &existing[..start], &existing[end..]))
}

/// Byte range from the begin marker through the end marker, when both appear once and in order.
fn marked_range(text: &str) -> Option<(usize, usize)> {
    if text.matches(RULES_BEGIN_MARKER).count() != 1 || text.matches(RULES_END_MARKER).count() != 1
    {
        return None;
    }
    let start = text.find(RULES_BEGIN_MARKER)?;
    let end = text.find(RULES_END_MARKER)? + RULES_END_MARKER.len();
    (start < end).then_some((start, end))
}

fn unbalanced(what: &str) -> KeystaveError {
    KeystaveError::InvalidInput(format!(
        "{what} must hold exactly one `{RULES_BEGIN_MARKER}` followed by one `{RULES_END_MARKER}`; fix or remove them and run again"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn contract_names_the_project_only_when_given_one() {
        assert!(!agent_contract(None).contains("project_id"));
        let pinned = agent_contract(Some("proj-api"));
        assert!(pinned.contains("(project_id: \"proj-api\", switch_project: false)"));
    }

    #[test]
    fn markdown_rules_are_one_marked_block() {
        let rules = render_agent_rules("proj-api", RulesFormat::Markdown);
        assert!(rules.starts_with(RULES_BEGIN_MARKER));
        assert!(rules.ends_with(&format!("{RULES_END_MARKER}\n")));
        assert!(rules.contains("Keystave project `proj-api`"));
        assert!(rules.contains(&agent_contract(Some("proj-api"))));
    }

    #[test]
    fn cursor_rules_lead_with_always_applied_frontmatter() {
        let rules = render_agent_rules("proj-api", RulesFormat::Cursor);
        assert!(rules.starts_with("---\ndescription: "));
        assert!(rules.contains("alwaysApply: true\n---\n\n<!-- keystave:rules:begin -->"));
    }

    #[test]
    fn upsert_fills_an_empty_file_with_the_whole_rendering() {
        let rules = render_agent_rules("proj-api", RulesFormat::Cursor);
        assert_eq!(upsert_agent_rules(None, &rules).unwrap(), rules);
        assert_eq!(upsert_agent_rules(Some("  \n"), &rules).unwrap(), rules);
    }

    #[test]
    fn upsert_appends_after_the_user_text_then_replaces_in_place() {
        let rules = render_agent_rules("proj-api", RulesFormat::Markdown);
        let first = upsert_agent_rules(Some("# Repo\n\nKeep tests green."), &rules).unwrap();
        assert_eq!(first, format!("# Repo\n\nKeep tests green.\n\n{rules}"));
        assert_eq!(upsert_agent_rules(Some(&first), &rules).unwrap(), first);

        let edited =
            first.replace("Keystave (causal memory", "Old heading (causal memory") + "\nAfter.\n";
        let refreshed = upsert_agent_rules(Some(&edited), &rules).unwrap();
        assert_eq!(
            refreshed,
            format!("# Repo\n\nKeep tests green.\n\n{rules}\nAfter.\n")
        );
    }

    #[test]
    fn upsert_keeps_the_frontmatter_a_cursor_rule_already_has() {
        let custom = format!(
            "---\nalwaysApply: false\n---\n\n{}",
            render_agent_rules("old", RulesFormat::Markdown)
        );
        let next = upsert_agent_rules(
            Some(&custom),
            &render_agent_rules("proj-api", RulesFormat::Cursor),
        )
        .unwrap();
        assert!(next.starts_with("---\nalwaysApply: false\n---\n\n"));
        assert!(next.contains("`proj-api`"));
        assert!(!next.contains("`old`"));
    }

    #[test]
    fn upsert_refuses_unbalanced_markers() {
        let rules = render_agent_rules("proj-api", RulesFormat::Markdown);
        for broken in [
            format!("intro\n{RULES_BEGIN_MARKER}\nno end"),
            format!("{RULES_END_MARKER}\n{RULES_BEGIN_MARKER}"),
            format!("{rules}{rules}"),
        ] {
            assert!(
                upsert_agent_rules(Some(&broken), &rules).is_err(),
                "{broken}"
            );
        }
    }
}
