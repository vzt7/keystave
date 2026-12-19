use std::fs;
use std::path::{Path, PathBuf};

use uuid::Uuid;

use crate::ast::parse_case_markdown;
use crate::error::{KeystaveError, Result};
use crate::graph::{MutationFileSnapshot, SourceFileSummary, SourceInventorySummary};

use super::batch::read_optional;
use super::{scan_source_tree, DistillPrincipleResponse, UpsertPrincipleInput, Vault};

impl Vault {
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
            let quoted_list = |items: &[String]| {
                items
                    .iter()
                    .map(|s| serde_json::Value::String(s.clone()).to_string())
                    .collect::<Vec<_>>()
                    .join(", ")
            };
            let updated = format!(
                "{}\n## [principle] #{} {}\n- tags: [{}]\n- derived_from: [{}]\n- content: {}\n",
                previous.as_deref().unwrap_or(header).trim_end(),
                input.id,
                input.title,
                quoted_list(&input.tags),
                quoted_list(&input.derived_from),
                input.content
            );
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
            )
        })
    }

    fn rewrite_source_citations_on_move_inner(
        &mut self,
        old_source_rel: &str,
        new_source_rel: &str,
        is_dir: bool,
        source_channel: &str,
    ) -> Result<usize> {
        self.check_writable()?;
        let old_norm = old_source_rel.trim().trim_end_matches('/');
        let new_norm = new_source_rel.trim().trim_end_matches('/');
        if old_norm.is_empty() || new_norm.is_empty() || old_norm == new_norm {
            return Ok(0);
        }
        let cases_dir = self.root.join(".keystave").join("cases");
        if !cases_dir.is_dir() {
            return Ok(0);
        }
        let mut entries: Vec<PathBuf> = fs::read_dir(&cases_dir)?
            .collect::<std::io::Result<Vec<_>>>()?
            .into_iter()
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("md"))
            .collect();
        entries.sort();

        let mut snapshots = Vec::new();
        let mut last_case_id = String::new();
        let mut last_rel_path = String::new();

        let mut first_prev = String::new();

        for case_path in entries {
            let previous_markdown = fs::read_to_string(&case_path)?;
            let Some(updated_markdown) =
                rewrite_case_source_citations(&previous_markdown, old_norm, new_norm, is_dir)
            else {
                continue;
            };
            let case_id = parse_case_markdown(&updated_markdown)
                .map(|doc| doc.frontmatter.case_id)
                .unwrap_or_else(|_| {
                    case_path
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("case")
                        .to_string()
                });
            let rel_path = Self::rel_path_from_abs(&self.root, &case_path)
                .ok_or_else(|| KeystaveError::InvalidInput("Invalid citation file path".into()))?;
            self.replace_file(&rel_path, Some(&previous_markdown), Some(&updated_markdown))?;
            if first_prev.is_empty() {
                first_prev = previous_markdown.clone();
            }
            snapshots.push(MutationFileSnapshot {
                rel_path: rel_path.clone(),
                previous_markdown: Some(previous_markdown),
            });

            last_case_id = case_id;
            last_rel_path = rel_path;
            self.sync_file(&case_path)?;
        }

        if !snapshots.is_empty() {
            let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
            let summary = format!("Updated @source citations: {old_norm} -> {new_norm}");
            self.db.record_mutation_with_snapshots(
                &mutation_id,
                &last_case_id,
                &last_rel_path,
                source_channel,
                &summary,
                &first_prev,
                &snapshots,
                &self.snapshot_hash_after(&snapshots)?,
                "",
            )?;
        }

        Ok(snapshots.len())
    }
}

fn rewrite_case_source_citations(
    raw: &str,
    old_norm: &str,
    new_norm: &str,
    is_dir: bool,
) -> Option<String> {
    let dir_prefix = is_dir.then(|| format!("{old_norm}/"));
    let new_dir_prefix = is_dir.then(|| format!("{new_norm}/"));
    let mut changed = false;
    let mut out = String::with_capacity(raw.len() + 64);

    for chunk in raw.split_inclusive('\n') {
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
    let indent_len = line.find("- ")? + 2;
    let after_dash = &line[indent_len..];
    let ws_before_tag = after_dash.len() - after_dash.trim_start().len();
    let tag_slice = &after_dash[ws_before_tag..];
    let tag_len = if tag_slice.starts_with("@source:") {
        "@source:".len()
    } else if tag_slice.starts_with("source:") {
        "source:".len()
    } else {
        return None;
    };
    let after_tag_idx = indent_len + ws_before_tag + tag_len;
    let after_tag = &line[after_tag_idx..];
    let ws_after_tag = after_tag.len() - after_tag.trim_start().len();
    let val_idx = after_tag_idx + ws_after_tag;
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
