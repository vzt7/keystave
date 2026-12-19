//! Patch only the requested header fields. A branch name inherited from the
//! filename must not turn a step edit into a rewrite of the author's document.
use super::{escape_yaml_str, split_frontmatter, WhatIfFrontmatter};
use crate::error::{KeystaveError, Result};

pub(super) fn banner(meta: &WhatIfFrontmatter, newline: &str) -> String {
    let title = if meta.title.trim().is_empty() {
        &meta.branch
    } else {
        meta.title.trim()
    };
    let mut banner = format!("# {}", title.lines().collect::<Vec<_>>().join(" "));
    let hypothesis = meta.hypothesis.trim();
    if !hypothesis.is_empty() {
        banner.push_str(newline);
        for line in hypothesis.lines() {
            banner.push_str(newline);
            banner.push_str("> ");
            banner.push_str(line);
        }
    }
    banner
}

pub(super) fn patch(
    raw: String,
    old: &WhatIfFrontmatter,
    new: &WhatIfFrontmatter,
    newline: &str,
) -> Result<String> {
    let mut changes: Vec<_> = [
        ("case_id", &old.case_id, &new.case_id),
        ("title", &old.title, &new.title),
        ("hypothesis", &old.hypothesis, &new.hypothesis),
    ]
    .into_iter()
    .filter(|(_, before, after)| before != after)
    .collect();
    if changes.is_empty() {
        return Ok(raw);
    }
    let (_, body_start, body) = split_frontmatter(&raw)?;
    let mut out = String::with_capacity(raw.len());
    for (index, line) in raw.split_inclusive('\n').take(body_start - 1).enumerate() {
        if index == body_start - 2 {
            // Optional fields may be absent. A nonstandard spelling of an
            // existing key will fail duplicate-key validation on reparse.
            for (key, _, after) in &changes {
                out.push_str(&format!("{key}: \"{}\"{newline}", escape_yaml_str(after)));
            }
        }
        let Some((key, rest)) = line.split_once(':') else {
            out.push_str(line);
            continue;
        };
        let Some(index) = changes.iter().position(|(k, _, _)| *k == key.trim_end()) else {
            out.push_str(line);
            continue;
        };
        let (_, before, after) = changes.remove(index);
        // Keep the exact trailing comment, even when the scalar contains '#'.
        // Do not guess the span of a block scalar, anchor or multiline quote.
        let value = rest.trim_start();
        let end = value
            .match_indices('#')
            .filter(|(i, _)| value[..*i].ends_with(char::is_whitespace))
            .map(|(i, _)| i)
            .chain([value.len()])
            .map(|end| value[..end].trim_end())
            .find(|candidate| {
                !candidate.starts_with(['|', '>', '&', '*'])
                    && serde_yaml::from_str::<String>(candidate).as_ref().ok() == Some(before)
            })
            .ok_or_else(|| {
                KeystaveError::InvalidInput(format!(
                    "Cannot safely edit {key} in this branch header. Use a single-line YAML value."
                ))
            })?;
        let start = line.len() - value.len();
        out.push_str(&line[..start]);
        out.push_str(&format!("\"{}\"", escape_yaml_str(after)));
        out.push_str(&value[end.len()..]);
    }

    // Refresh only the exact generated banner. Hand-written headings, prose
    // and all subsequent bytes stay as they were.
    let old_banner = format!("{newline}{}{newline}", banner(old, newline));
    if let Some(tail) = body.strip_prefix(&old_banner) {
        out.push_str(newline);
        out.push_str(&banner(new, newline));
        out.push_str(newline);
        out.push_str(tail);
    } else {
        out.push_str(body);
    }
    Ok(out)
}

impl super::ParsedWhatIfDoc {
    /// A tolerant read can leave legacy continuation lines, notes or examples
    /// outside the AST. Promotion removes the source, so prove coverage first.
    pub(crate) fn check_promotion_body(&self, raw: &str) -> Result<()> {
        let (_, start, body) = split_frontmatter(raw)?;
        let generated = banner(&self.frontmatter, "\n");
        let mut header = generated.lines().filter(|s| !s.is_empty()).peekable();
        let mut steps = self.nodes.iter().peekable();
        let mut header_allowed = true;
        let mut fields = 0;
        for (index, line) in body.lines().enumerate() {
            let number = start + index;
            if line.trim().is_empty() {
                continue;
            }
            if header_allowed && header.next_if(|s| *s == line).is_some() {
                continue;
            }
            header_allowed = false;
            if let Some(node) = steps.next_if(|node| node.line_number == number) {
                fields = node.edge_groups.len() + node.sources.len();
            } else if fields > 0 {
                // Only consecutive, parsed edge and source rows contribute to this count.
                fields -= 1;
            } else if !line.starts_with("## ") {
                return Err(KeystaveError::InvalidInput(format!(
                    "Cannot promote {}: unstructured text on line {number}. Save it separately or convert it to a step first.",
                    self.frontmatter.branch
                )));
            }
        }
        Ok(())
    }
}
