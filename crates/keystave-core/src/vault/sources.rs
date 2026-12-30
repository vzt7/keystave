use std::fs;
use std::path::Path;

use uuid::Uuid;

pub use crate::ast::source_line_bounds;
use crate::ast::{parse_case_markdown, parse_cause_source, parse_inline_source_line};
use crate::error::{KeystaveError, Result};
use crate::graph::{MutationFileSnapshot, SourceFileSummary, SourceInventorySummary};

use super::batch::read_optional;
use super::{scan_source_tree, DistillPrincipleResponse, UpsertPrincipleInput, Vault};

#[derive(serde::Deserialize)]
pub(crate) struct SourceSelection {
    source_path: String,
    line_range: String,
    excerpt: String,
}

impl SourceSelection {
    fn verify(&self, vault: &Vault, req: &super::UpsertCaseRequest) -> Result<()> {
        let invalid = || {
            KeystaveError::InvalidInput(
            "The selected source has changed or its citation does not match. Select the passage again.".into()
        )
        };
        let anchor = format!("{}#{}", self.source_path, self.line_range);
        if !self.source_path.starts_with("sources/")
            || req.nodes.is_empty()
            || req.nodes.iter().any(|node| {
                !node
                    .sources
                    .iter()
                    .any(|s| s.split_once(" \"").map_or(s.as_str(), |(path, _)| path) == anchor)
            })
        {
            return Err(invalid());
        }
        let raw = fs::read_to_string(vault.mutation_path(&self.source_path)?)?;
        let lines: Vec<_> = raw.trim_start_matches('\u{feff}').lines().collect();
        let (start, end) = source_line_bounds(&self.line_range, lines.len())?;
        let text = self.excerpt.trim().replace("\r\n", "\n");
        if text.is_empty() || !lines[start - 1..end].join("\n").contains(&text) {
            return Err(invalid());
        }
        Ok(())
    }
}

pub(super) struct CitationUpdate {
    pub rel_path: String,
    case_id: String,
    previous: String,
    updated: String,
}

pub(super) fn tool_citation(raw: &str) -> String {
    raw.trim()
        .trim_start_matches('-')
        .trim()
        .trim_start_matches("@source:")
        .trim()
        .split(" \"")
        .next()
        .unwrap()
        .trim()
        .replace('\\', "/")
}

impl Vault {
    pub(crate) fn upsert_tool(
        &mut self,
        req: &super::UpsertCaseRequest,
        channel: &str,
        selected: Option<&SourceSelection>,
    ) -> Result<super::UpsertCaseResponse> {
        self.with_write_batch(|vault| {
            vault.validate_tool_sources(req)?;
            if let Some(selection) = selected {
                selection.verify(vault, req)?;
            }
            if req.allow_replace_edges {
                return Err(KeystaveError::InvalidInput(
                    "Only an explicit editor action can replace existing edges".into(),
                ));
            }
            vault.upsert_checked(req, channel, false, None, super::mutations::CaseWrite::Tool)
        })
    }

    pub(super) fn validate_tool_sources(&self, req: &super::UpsertCaseRequest) -> Result<()> {
        let mut counts = std::collections::HashMap::new();
        for source in req.nodes.iter().flat_map(|n| &n.sources) {
            let spec = tool_citation(source);
            if !spec.starts_with("sources/") {
                continue;
            }
            let spec = spec.as_str();
            let (rel, anchor) = spec
                .split_once('#')
                .map_or((spec, None), |(path, a)| (path, Some(a)));
            let count = if let Some(count) = counts.get(rel) {
                *count
            } else {
                let path = self.mutation_path(rel)?;
                if !path.is_file() {
                    return Err(KeystaveError::InvalidInput(format!(
                        "Missing source: {rel}"
                    )));
                }
                let n = fs::read_to_string(path)?.lines().count();
                counts.insert(rel.to_string(), n);
                n
            };
            if let Some(range) = anchor {
                source_line_bounds(range, count)?;
            }
        }
        Ok(())
    }

    /// Check absence inside the same write batch as the new file and undo record.
    pub fn create_source_document(&mut self, rel_path: &str, content: &str) -> Result<String> {
        if !rel_path.starts_with("sources/") {
            return Err(KeystaveError::InvalidInput(
                "Only sources can be created as notes".into(),
            ));
        }
        self.with_write_batch(|vault| {
            vault.write_document_inner(rel_path, content, true, None, "create-source")
        })
    }

    /// Persist a note and its exact before-image in one batch. Both editors and
    /// assistants supply their baseline so stale replacements fail.
    pub fn save_source_document(
        &mut self,
        rel_path: &str,
        content: &str,
        expected: Option<&str>,
        source_channel: &str,
    ) -> Result<String> {
        if !rel_path.starts_with("sources/") {
            return Err(KeystaveError::InvalidInput(
                "Only sources can be edited as text".into(),
            ));
        }
        self.with_write_batch(|vault| {
            vault.write_document_inner(rel_path, content, false, expected, source_channel)
        })
    }

    pub(super) fn write_document_inner(
        &mut self,
        rel_path: &str,
        content: &str,
        create_only: bool,
        expected: Option<&str>,
        source_channel: &str,
    ) -> Result<String> {
        let path = self.mutation_path(rel_path)?;
        let previous = read_optional(&path)?;
        if create_only && previous.is_some() {
            return Err(KeystaveError::InvalidInput(format!(
                "Document already exists: {rel_path}"
            )));
        }
        if expected.is_some() && expected != previous.as_deref() {
            return Err(KeystaveError::InvalidInput(format!(
                "Write conflict: {rel_path} changed since it was read"
            )));
        }
        if previous.as_deref() == Some(content) {
            return Ok(String::new());
        }
        self.replace_file(rel_path, previous.as_deref(), Some(content))?;
        if !rel_path.starts_with("sources/") {
            self.sync_file(&path)?;
        }
        let case_id = path.file_stem().and_then(|s| s.to_str()).unwrap_or("doc");
        let (prefix, action) = if source_channel == "agent" {
            ("agent", "Assistant edited")
        } else {
            ("edit", "Edited")
        };
        let mutation_id = format!("mut-{prefix}-{}", Uuid::new_v4().simple());
        let snapshot = MutationFileSnapshot {
            rel_path: rel_path.to_owned(),
            previous_markdown: previous,
        };
        self.db.record_mutation_with_snapshots(
            &mutation_id,
            case_id,
            rel_path,
            source_channel,
            &format!("{action} {rel_path}"),
            snapshot.previous_markdown.as_deref().unwrap_or_default(),
            std::slice::from_ref(&snapshot),
            blake3::hash(content.as_bytes()).to_hex().as_ref(),
            "",
        )?;
        Ok(mutation_id)
    }

    /// Desktop distillation is create-only. Keep its existing Markdown convention for
    /// derived_from (the values can be unprefixed case IDs as well as node references).
    pub fn distill_principle(
        &mut self,
        mut input: UpsertPrincipleInput,
    ) -> Result<DistillPrincipleResponse> {
        self.with_write_batch(|vault| {
            let rel = "principles/core-principles.md";
            let path = vault.mutation_path(rel)?;
            let previous = read_optional(&path)?;
            input.id = crate::ast::normalize_node_id(&input.id);
            if input.id.is_empty() {
                if previous.is_some() {
                    vault.sync_file(&path)?;
                }
                input.id = vault.next_free_id("prin", &mut 1, 3)?;
            }
            if let Some(raw) = previous.as_deref() {
                let doc = crate::ast::parse_principles_markdown(raw)?;
                if doc.principles.iter().any(|item| item.id == input.id) {
                    return Err(KeystaveError::InvalidInput(format!(
                        "Principle #{} already exists",
                        input.id
                    )));
                }
            }
            let header =
                "---\nprinciples_set: \"core-principles\"\n---\n\n# 核心经验与决策原则库\n";
            if input.title.contains(['\r', '\n']) || !crate::ast::is_valid_node_id(&input.id) {
                return Err(KeystaveError::InvalidInput(
                    "Use a valid principle ID and a single-line title".into(),
                ));
            }
            // Keep plain prose readable. Quote values that could introduce
            // Markdown records or be mistaken for quoted strings by the parser.
            let content = input.content.trim();
            let encoded = if content.contains(['\r', '\n'])
                || content.starts_with('"')
                || content.ends_with('"')
            {
                serde_json::to_string(content)?
            } else {
                content.to_owned()
            };
            let quoted_list = |items: &[String]| {
                items
                    .iter()
                    .map(|s| serde_json::Value::String(s.clone()).to_string())
                    .collect::<Vec<_>>()
                    .join(", ")
            };
            let updated = format!(
                "{}\n## [principle] #{} {}\n- tags: [{}]\n- derived_from: [{}]\n- content: {}\n",
                previous.as_deref().unwrap_or(header),
                input.id,
                input.title,
                quoted_list(&input.tags),
                quoted_list(&input.derived_from),
                encoded
            );
            let parsed = crate::ast::parse_principles_markdown(&updated)?;
            if !parsed.principles.last().is_some_and(|item| {
                item.id == input.id
                    && item.title == input.title.trim()
                    && item.content == input.content.trim()
                    && item.derived_from == input.derived_from
                    && item.tags == input.tags
            }) {
                return Err(KeystaveError::InvalidInput(
                    "Could not preserve the principle in Markdown".into(),
                ));
            }
            vault.replace_file(rel, previous.as_deref(), Some(&updated))?;
            vault.sync_file(&path)?;
            let snapshot = MutationFileSnapshot {
                rel_path: rel.to_string(),
                previous_markdown: previous,
            };
            let mutation_id = format!("mut-prin-{}", Uuid::new_v4().simple());
            vault.db.record_mutation_with_snapshots(
                &mutation_id,
                "principles",
                rel,
                "agent-assistant",
                &format!("Distilled principle #{} ({})", input.id, input.title),
                snapshot.previous_markdown.as_deref().unwrap_or_default(),
                std::slice::from_ref(&snapshot),
                blake3::hash(updated.as_bytes()).to_hex().as_ref(),
                "",
            )?;
            Ok(DistillPrincipleResponse {
                file_path: rel.to_string(),
                principle_id: input.id,
                mutation_id,
            })
        })
    }

    pub fn list_sources(
        &self,
        dir: Option<&str>,
        unextracted_only: bool,
        query: Option<&str>,
        limit: usize,
    ) -> Result<Vec<SourceFileSummary>> {
        let scan = scan_source_tree(&self.root)?;
        let citations = self.db.source_citation_counts()?;
        let dir_prefix = dir
            .map(|d| d.trim().replace('\\', "/"))
            .map(|d| {
                d.trim_start_matches("sources/")
                    .trim_matches('/')
                    .to_string()
            })
            .filter(|d| !d.is_empty());
        let query_lower = query
            .map(|q| q.trim().to_lowercase())
            .filter(|q| !q.is_empty());

        let mut items: Vec<SourceFileSummary> = Vec::with_capacity(scan.files.len());
        for rel_path in scan.files {
            if let Some(ref prefix) = dir_prefix {
                let sub = rel_path.strip_prefix("sources/").unwrap_or(&rel_path);
                let prefix_slash = format!("{prefix}/");
                if sub != prefix && !sub.starts_with(&prefix_slash) {
                    continue;
                }
            }
            let citation_count = citations.get(&rel_path).copied().unwrap_or(0);
            let extracted = citation_count > 0;
            if unextracted_only && extracted {
                continue;
            }
            let title = Path::new(&rel_path)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or(&rel_path)
                .to_string();
            if let Some(ref q) = query_lower {
                if !rel_path.to_lowercase().contains(q) && !title.to_lowercase().contains(q) {
                    continue;
                }
            }
            let (size_bytes, modified_at_ms) =
                Self::resolve_rel_path_in_root(&self.root, &rel_path)
                    .ok()
                    .and_then(|abs| fs::metadata(abs).ok())
                    .map(|meta| {
                        let mtime = meta
                            .modified()
                            .ok()
                            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                            .map(|d| d.as_millis() as u64)
                            .unwrap_or(0);
                        (meta.len(), mtime)
                    })
                    .unwrap_or((0, 0));
            items.push(SourceFileSummary {
                rel_path,
                title,
                size_bytes,
                modified_at_ms,
                extracted,
                citation_count,
            });
        }

        items.sort_by(|a, b| {
            b.modified_at_ms
                .cmp(&a.modified_at_ms)
                .then_with(|| a.rel_path.cmp(&b.rel_path))
        });
        if limit > 0 && items.len() > limit {
            items.truncate(limit);
        }
        Ok(items)
    }

    pub fn source_inventory_summary(&self, recent_limit: usize) -> Result<SourceInventorySummary> {
        let all = self.list_sources(None, false, None, 0)?;
        let total_sources = all.len();
        let extracted_sources = all.iter().filter(|s| s.extracted).count();
        let unextracted_sources = total_sources.saturating_sub(extracted_sources);
        let recent_unextracted = all
            .into_iter()
            .filter(|s| !s.extracted)
            .take(recent_limit)
            .collect();
        Ok(SourceInventorySummary {
            total_sources,
            extracted_sources,
            unextracted_sources,
            recent_unextracted,
        })
    }

    pub fn read_document(
        &self,
        rel_path: &str,
        max_bytes: usize,
    ) -> Result<(String, String, bool)> {
        let clean_rel = rel_path.trim().replace('\\', "/");
        let abs_path = Self::resolve_rel_path_in_root(&self.root, &clean_rel)?;
        let text = fs::read_to_string(&abs_path).map_err(|_| {
            KeystaveError::InvalidInput(format!("Document `{clean_rel}` does not exist"))
        })?;
        let truncated = max_bytes > 0 && text.len() > max_bytes;
        let content = if truncated {
            let mut end = max_bytes.min(text.len());
            while !text.is_char_boundary(end) {
                end -= 1;
            }
            text[..end].to_string()
        } else {
            text
        };
        Ok((clean_rel, content, truncated))
    }

    pub fn rewrite_source_citations_on_move(
        &mut self,
        old_source_rel: &str,
        new_source_rel: &str,
        is_dir: bool,
        source_channel: &str,
    ) -> Result<usize> {
        self.with_write_batch(|vault| {
            vault.rewrite_source_citations_on_move_inner(
                old_source_rel,
                new_source_rel,
                is_dir,
                source_channel,
                None,
            )
        })
    }

    pub(super) fn rewrite_source_citations_on_move_inner(
        &mut self,
        old_source_rel: &str,
        new_source_rel: &str,
        is_dir: bool,
        source_channel: &str,
        movement: Option<crate::graph::SourceMove>,
    ) -> Result<usize> {
        self.check_writable()?;
        let old_norm = old_source_rel.trim().trim_end_matches('/');
        let new_norm = new_source_rel.trim().trim_end_matches('/');
        if old_norm.is_empty() || new_norm.is_empty() || old_norm == new_norm {
            return Ok(0);
        }
        let mut snapshots = Vec::new();
        let mut last_case_id = String::new();
        let mut last_rel_path = String::new();
        for update in self.citation_updates(old_norm, new_norm, is_dir)? {
            let CitationUpdate {
                rel_path,
                case_id,
                previous,
                updated,
            } = update;
            self.replace_file(&rel_path, Some(&previous), Some(&updated))?;
            self.sync_file_inner(&self.mutation_path(&rel_path)?, false)?;
            snapshots.push(MutationFileSnapshot {
                rel_path: rel_path.clone(),
                previous_markdown: Some(previous),
            });
            last_case_id = case_id;
            last_rel_path = rel_path;
        }

        if !snapshots.is_empty() {
            self.refresh_all_causes(true)?;
            self.sync_what_if_branches()?;
        }
        if movement.is_some() || !snapshots.is_empty() {
            let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
            let summary = format!("Updated @source citations: {old_norm} -> {new_norm}");
            if last_rel_path.is_empty() {
                last_rel_path = new_norm.to_string();
            }
            let previous = snapshots
                .last()
                .and_then(|s| s.previous_markdown.as_deref())
                .unwrap_or_default();
            let mut hash = self.snapshot_hash_after(&snapshots)?;
            let docs = snapshots.iter().collect::<Vec<_>>();
            let files = if let Some(source_move) = movement {
                hash = source_move.after_hash(&hash, &snapshots)?;
                crate::graph::MutationFiles::Move {
                    source_move,
                    files: docs,
                }
            } else {
                crate::graph::MutationFiles::Documents(docs)
            };
            self.db.record_mutation_files(
                &mutation_id,
                &last_case_id,
                &last_rel_path,
                source_channel,
                &summary,
                previous,
                &files,
                &hash,
                "",
            )?;
        }
        Ok(snapshots.len())
    }

    pub(super) fn citation_updates(
        &self,
        old_norm: &str,
        new_norm: &str,
        is_dir: bool,
    ) -> Result<Vec<CitationUpdate>> {
        let mut entries = Vec::new();
        for dir in ["cases", "what-if"] {
            let path = self.root.join(".keystave").join(dir);
            if !path.try_exists()? {
                continue;
            }
            for entry in fs::read_dir(path)? {
                let entry = entry?;
                let name = entry.file_name();
                if !name.to_string_lossy().starts_with('.')
                    && entry.path().extension().is_some_and(|s| s == "md")
                {
                    entries.push((dir, entry.path()));
                }
            }
        }
        entries.sort();

        let mut updates = Vec::new();
        for (dir, case_path) in entries {
            let name = case_path
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or_else(|| KeystaveError::InvalidInput("Invalid citation file path".into()))?;
            let rel_path = format!("{dir}/{name}");
            let previous_markdown = fs::read_to_string(self.mutation_path(&rel_path)?)?;
            if !previous_markdown.contains(old_norm) {
                continue;
            }
            let (case_id, nodes) = if dir == "what-if" {
                let doc = super::sync::parse_branch(&case_path, &previous_markdown)?;
                (doc.frontmatter.case_id, doc.nodes)
            } else {
                let doc = parse_case_markdown(&previous_markdown)?;
                (doc.frontmatter.case_id, doc.nodes)
            };
            let Some(updated_markdown) = rewrite_case_source_citations(
                &previous_markdown,
                &nodes,
                old_norm,
                new_norm,
                is_dir,
            ) else {
                continue;
            };
            updates.push(CitationUpdate {
                case_id,
                rel_path,
                previous: previous_markdown,
                updated: updated_markdown,
            });
        }
        Ok(updates)
    }
}

fn rewrite_case_source_citations(
    raw: &str,
    nodes: &[crate::ast::AstNode],
    old_norm: &str,
    new_norm: &str,
    is_dir: bool,
) -> Option<String> {
    let dir_prefix = is_dir.then(|| format!("{old_norm}/"));
    let new_dir_prefix = is_dir.then(|| format!("{new_norm}/"));
    let mut changed = false;
    let mut out = String::with_capacity(raw.len() + 64);

    // Rewrite only citation rows owned by parsed node blocks, never fenced
    // examples, quoted templates or unrelated prose.
    let mut blocks = nodes.iter().peekable();
    let mut remaining = 0;
    for (idx, chunk) in raw.split_inclusive('\n').enumerate() {
        if blocks.peek().is_some_and(|n| n.line_number == idx + 1) {
            let node = blocks.next().unwrap();
            remaining = node.metadata_rows();
            out.push_str(chunk);
            continue;
        }
        if remaining == 0 || chunk.trim().is_empty() {
            out.push_str(chunk);
            continue;
        }
        remaining -= 1;
        let (line, ending) = if let Some(stripped) = chunk.strip_suffix("\r\n") {
            (stripped, "\r\n")
        } else if let Some(stripped) = chunk.strip_suffix('\n') {
            (stripped, "\n")
        } else {
            (chunk, "")
        };

        if let Some(rewritten) = rewrite_single_source_line(
            line,
            old_norm,
            new_norm,
            dir_prefix.as_deref(),
            new_dir_prefix.as_deref(),
        ) {
            changed = true;
            out.push_str(&rewritten);
            out.push_str(ending);
        } else {
            out.push_str(chunk);
        }
    }

    changed.then_some(out)
}

fn rewrite_single_source_line(
    line: &str,
    old_norm: &str,
    new_norm: &str,
    dir_prefix: Option<&str>,
    new_dir_prefix: Option<&str>,
) -> Option<String> {
    if !(line.starts_with("  - ") || line.starts_with("\t- ")) {
        return None;
    }
    let citation = if let Some((_, source, _)) = parse_cause_source(line.trim()) {
        // A cause source has no optional caption. A space belongs to the path.
        if dir_prefix.is_none() && source.rsplit_once('#')?.0 != old_norm {
            return None;
        }
        source
    } else {
        parse_inline_source_line(line.trim())?
    };
    let val_idx = line.trim_end().len() - citation.len();
    let val = &line[val_idx..];

    if let (Some(old_p), Some(new_p)) = (dir_prefix, new_dir_prefix) {
        if let Some(rest) = val.strip_prefix(old_p) {
            let mut next = String::with_capacity(line.len() + new_p.len());
            next.push_str(&line[..val_idx]);
            next.push_str(new_p);
            next.push_str(rest);
            return Some(next);
        }
        return None;
    }

    if let Some(rest) = val.strip_prefix(old_norm) {
        let boundary_ok = rest.is_empty()
            || rest.starts_with('#')
            || rest.chars().next().is_some_and(char::is_whitespace);
        if boundary_ok {
            let mut next = String::with_capacity(line.len() + new_norm.len());
            next.push_str(&line[..val_idx]);
            next.push_str(new_norm);
            next.push_str(rest);
            return Some(next);
        }
    }
    None
}

#[cfg(test)]
mod citation_tests {
    use super::*;

    #[test]
    fn moving_a_cause_source_preserves_stamps_ranges_and_unrelated_prose() {
        let hash = "f".repeat(64);
        let raw = format!(
            "---
case_id: case
title: Test
---
- [fact] #e Event
  - <- causes: #a
  - @cause-source: #a {hash} sources/day 1/log 1.md#L3-L5
  - @cause-source: #a {hash} sources/day 1/log 1.md copy.md#L1
  - @source: sources/day 1/log 1.md#L1
  - @cause-source: #a bad sources/day 1/log 1.md#L1
"
        )
        .replace('\n', "\r\n");
        let doc = parse_case_markdown(&raw).unwrap();
        assert_eq!(doc.nodes[0].metadata_rows(), 4);
        let moved = rewrite_case_source_citations(
            &raw,
            &doc.nodes,
            "sources/day 1/log 1.md",
            "sources/new file.md",
            false,
        )
        .unwrap();
        assert_eq!(
            moved,
            raw.replacen("sources/day 1/log 1.md#", "sources/new file.md#", 2)
        );
        let directory =
            rewrite_case_source_citations(&raw, &doc.nodes, "sources/day 1", "sources/day 2", true)
                .unwrap();
        assert_eq!(
            directory,
            raw.replacen("sources/day 1/", "sources/day 2/", 3)
        );
    }
}
