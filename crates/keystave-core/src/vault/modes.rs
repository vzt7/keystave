use std::path::Path;

use uuid::Uuid;

use crate::error::{KeystaveError, Result};
use crate::graph::{MutationFileSnapshot, OverviewResponse, SchemaFinding, MAIN_BRANCH};
use crate::mode::{
    is_valid_mode_id, normalize_kind_key, KindSpec, LocalizedText, ModeSchema, NodeClass,
};

use super::batch::read_optional;
use super::{ModeChangePreview, UndoResponse, Vault};

enum ModeSource<'a> {
    Apply(Option<&'a str>),
    Switch,
}

impl Vault {
    pub fn overview(&self) -> Result<OverviewResponse> {
        self.overview_with_findings(false)
    }

    pub fn overview_with_findings(&self, include_findings: bool) -> Result<OverviewResponse> {
        let mut overview = self.db.overview()?;
        overview.active_mode = Some(self.active_mode_id());
        overview.source_inventory = Some(self.source_inventory_summary(12)?);
        if include_findings {
            overview.schema_findings = Some(self.lint_findings(MAIN_BRANCH)?);
        }
        Ok(overview)
    }

    /// Evaluates streamlined high-confidence schema & structural lint findings for `branch_id`.
    pub fn lint_findings(&self, branch_id: &str) -> Result<Vec<SchemaFinding>> {
        let mode_id = self.active_mode_id();
        let mode_schema = ModeSchema::load_from_vault(&self.root, &mode_id)?;
        self.db.lint_findings(branch_id, &mode_schema)
    }

    /// Previews how switching to `mode_id` (or applying `custom_yaml`) will reclassify mainline case nodes.
    pub fn preview_mode_change(
        &self,
        mode_id: &str,
        custom_yaml: Option<&str>,
        home_dir: Option<&Path>,
    ) -> Result<ModeChangePreview> {
        let home_fallback;
        let effective_home = match home_dir {
            Some(h) => Some(h),
            None => {
                home_fallback = crate::mcp::resolve_keystave_home_dir();
                home_fallback.as_deref()
            }
        };
        let clean_mode = mode_id.trim();
        let (candidate, errors, warnings, target_id) = if let Some(raw) = custom_yaml {
            let v = ModeSchema::validate_draft_in_home(raw, Some(&self.root), effective_home);
            let tid = if clean_mode.is_empty() {
                v.id.clone()
            } else {
                clean_mode.to_string()
            };
            if let Some(resolved) = v.resolved {
                (Some(resolved), v.errors, v.warnings, tid)
            } else {
                (None, v.errors, v.warnings, tid)
            }
        } else {
            ModeSchema::require_known_with_home(&self.root, effective_home, clean_mode)?;
            let schema =
                ModeSchema::load_from_vault_with_home(&self.root, clean_mode, effective_home)?;
            let warnings = schema.diagnostics.clone();
            (Some(schema), Vec::new(), warnings, clean_mode.to_string())
        };

        let Some(candidate_schema) = candidate else {
            return Ok(ModeChangePreview {
                target_mode_id: target_id,
                valid: false,
                errors,
                warnings,
                total_nodes: 0,
                newly_classified: 0,
                class_changed: 0,
                becoming_unclassified: 0,
                remaining_unclassified: 0,
            });
        };

        let mut stmt = self
            .db
            .connection()
            .prepare("SELECT kind, class FROM nodes WHERE branch_id = 'main' AND tier = 'case'")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut total_nodes = 0usize;
        let mut newly_classified = 0usize;
        let mut class_changed = 0usize;
        let mut becoming_unclassified = 0usize;
        let mut remaining_unclassified = 0usize;

        for row in rows {
            let (kind, prev_class) = row?;
            total_nodes += 1;
            let next_class = candidate_schema.resolve_kind(&kind).class;
            if next_class == NodeClass::Unclassified {
                remaining_unclassified += 1;
                if prev_class != "unclassified" {
                    becoming_unclassified += 1;
                }
            } else if prev_class == "unclassified" {
                newly_classified += 1;
            } else if next_class.as_str() != prev_class {
                class_changed += 1;
            }
        }

        Ok(ModeChangePreview {
            target_mode_id: target_id,
            valid: true,
            errors,
            warnings,
            total_nodes,
            newly_classified,
            class_changed,
            becoming_unclassified,
            remaining_unclassified,
        })
    }

    /// Applies `mode_id` (and optional custom YAML) to this project: snapshots previous
    /// `.keystave/project.json` + `.keystave/modes/<id>.yml` into `mutation_log`, writes the
    /// flattened snapshot YAML, updates `project.json`, and reclassifies all indexed SQLite nodes.
    pub fn apply_mode_schema(
        &mut self,
        mode_id: &str,
        custom_yaml: Option<&str>,
        home_dir: Option<&Path>,
        source_channel: &str,
    ) -> Result<UndoResponse> {
        self.with_write_batch(|vault| {
            vault.apply_mode_schema_inner(
                mode_id,
                ModeSource::Apply(custom_yaml),
                home_dir,
                source_channel,
            )
        })
    }

    /// Switch modes without replacing an existing project-local snapshot from the library.
    pub fn switch_mode_schema(
        &mut self,
        mode_id: &str,
        home_dir: Option<&Path>,
        source_channel: &str,
    ) -> Result<UndoResponse> {
        self.with_write_batch(|vault| {
            vault.apply_mode_schema_inner(mode_id, ModeSource::Switch, home_dir, source_channel)
        })
    }

    fn apply_mode_schema_inner(
        &mut self,
        mode_id: &str,
        source: ModeSource<'_>,
        home_dir: Option<&Path>,
        source_channel: &str,
    ) -> Result<UndoResponse> {
        let home_fallback;
        let effective_home = match home_dir {
            Some(h) => Some(h),
            None => {
                home_fallback = crate::mcp::resolve_keystave_home_dir();
                home_fallback.as_deref()
            }
        };
        let clean_id = mode_id.trim();
        if !is_valid_mode_id(clean_id) {
            return Err(KeystaveError::InvalidInput(format!(
                "invalid mode id \"{clean_id}\""
            )));
        }

        let pj_rel = ".keystave/project.json".to_string();
        let prev_pj = read_optional(&self.mutation_path(&pj_rel)?)?;
        let mode_rel = format!(".keystave/modes/{clean_id}.yml");
        let prev_mode = read_optional(&self.mutation_path(&mode_rel)?)?;
        if let Some(raw) = &prev_mode {
            let draft = ModeSchema::validate_draft_in_home(raw, Some(&self.root), effective_home);
            if draft.schema > crate::MODE_SCHEMA {
                return Err(KeystaveError::InvalidInput(draft.errors.join("; ")));
            }
        }
        let flattened_yaml = if let (ModeSource::Switch, Some(existing)) = (&source, &prev_mode) {
            existing.clone()
        } else if let ModeSource::Apply(Some(raw)) = source {
            let v = ModeSchema::validate_draft_in_home(raw, Some(&self.root), effective_home);
            if !v.valid {
                return Err(KeystaveError::InvalidInput(v.errors.join("; ")));
            }
            let resolved = v.resolved.ok_or_else(|| {
                KeystaveError::InvalidInput("mode draft failed to resolve".to_string())
            })?;
            if resolved.id != clean_id {
                return Err(KeystaveError::InvalidInput(format!(
                    "mode draft id \"{}\" does not match target mode_id \"{clean_id}\"",
                    resolved.id
                )));
            }
            let hash = &blake3::hash(raw.as_bytes()).to_hex().to_string()[..12];
            resolved.to_flattened_snapshot_yaml(Some(format!("custom:{clean_id}@{hash}")))?
        } else if let Some(yaml) =
            Self::library_mode_snapshot(&self.root, clean_id, effective_home)?
        {
            yaml
        } else {
            let raw = prev_mode.as_deref().ok_or_else(|| {
                KeystaveError::InvalidInput(format!("unknown mode \"{clean_id}\""))
            })?;
            let resolved = ModeSchema::parse_and_resolve_yaml_with_home(
                raw,
                Some(&self.root),
                effective_home,
            )?;
            resolved.to_flattened_snapshot_yaml(resolved.origin.clone())?
        };

        let summary_meta = crate::mcp::read_project_summary(&self.root, "project", "project");
        let after_pj = crate::mcp::render_project_meta_preserving_extra(
            prev_pj.as_deref(),
            &summary_meta.project_id,
            &summary_meta.name,
            clean_id,
            &summary_meta.description,
        )
        .map_err(|e| KeystaveError::InvalidInput(e.to_string()))?;

        self.replace_file(&mode_rel, prev_mode.as_deref(), Some(&flattened_yaml))?;
        self.replace_file(&pj_rel, prev_pj.as_deref(), Some(&after_pj))?;
        let snapshots = vec![
            MutationFileSnapshot {
                rel_path: pj_rel.clone(),
                previous_markdown: prev_pj.clone(),
            },
            MutationFileSnapshot {
                rel_path: mode_rel,
                previous_markdown: prev_mode,
            },
        ];

        let after_hash = self.snapshot_hash_after(&snapshots)?;
        let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
        let summary = format!("Applied domain mode \"{clean_id}\" to project");
        self.db.record_mutation_with_snapshots(
            &mutation_id,
            "__mode__",
            &pj_rel,
            source_channel,
            &summary,
            prev_pj.as_deref().unwrap_or(""),
            &snapshots,
            &after_hash,
            "",
        )?;

        self.invalidate_mode_cache();
        let active_schema = self.active_mode_schema()?;
        if active_schema.read_only_newer_schema {
            return Err(KeystaveError::InvalidInput(format!(
                "mode \"{clean_id}\" uses a newer schema version and is read-only"
            )));
        }
        self.db.reclassify_nodes_with_mode(&active_schema)?;
        self.sync_what_if_branches()?;

        Ok(UndoResponse {
            mutation_id,
            case_id: "__mode__".to_string(),
            file_path: pj_rel,
        })
    }

    /// Maps an `unclassified` `raw_kind` into the active project mode (`.keystave/modes/<active>.yml`)
    /// either as an alias on `alias_to_kind` or as a new canonical `KindSpec` for `target_class`,
    /// reclassifies SQLite nodes, and records an undoable snapshot in `mutation_log`.
    #[allow(clippy::too_many_arguments)]
    pub fn classify_unclassified_kind(
        &mut self,
        raw_kind: &str,
        target_class: NodeClass,
        alias_to_kind: Option<&str>,
        label_zh: Option<&str>,
        label_en: Option<&str>,
        home_dir: Option<&Path>,
        source_channel: &str,
    ) -> Result<UndoResponse> {
        self.with_write_batch(|vault| {
            vault.classify_unclassified_kind_inner(
                raw_kind,
                target_class,
                alias_to_kind,
                label_zh,
                label_en,
                home_dir,
                source_channel,
            )
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn classify_unclassified_kind_inner(
        &mut self,
        raw_kind: &str,
        target_class: NodeClass,
        alias_to_kind: Option<&str>,
        label_zh: Option<&str>,
        label_en: Option<&str>,
        home_dir: Option<&Path>,
        source_channel: &str,
    ) -> Result<UndoResponse> {
        if target_class == NodeClass::Unclassified {
            return Err(KeystaveError::InvalidInput(
                "target_class must be one of the 8 authored classes, not unclassified".to_string(),
            ));
        }
        let clean_kind = normalize_kind_key(raw_kind);
        if clean_kind.is_empty() {
            return Err(KeystaveError::InvalidInput(
                "kind must not be empty".to_string(),
            ));
        }
        let home_fallback;
        let effective_home = match home_dir {
            Some(h) => Some(h),
            None => {
                home_fallback = crate::mcp::resolve_keystave_home_dir();
                home_fallback.as_deref()
            }
        };

        let active_id = self.active_mode_id();
        let mode_rel = format!(".keystave/modes/{active_id}.yml");
        let prev_yaml = read_optional(&self.mutation_path(&mode_rel)?)?;
        let initial;
        let raw = if let Some(yaml) = &prev_yaml {
            yaml
        } else {
            initial = Self::library_mode_snapshot(&self.root, &active_id, effective_home)?
                .ok_or_else(|| {
                    KeystaveError::InvalidInput(format!("unknown mode \"{active_id}\""))
                })?;
            &initial
        };
        let mut schema =
            ModeSchema::parse_and_resolve_yaml_with_home(raw, Some(&self.root), effective_home)?;
        if schema.read_only_newer_schema {
            return Err(KeystaveError::InvalidInput(format!(
                "active mode \"{active_id}\" uses a newer schema version and is read-only"
            )));
        }

        // Remove any conflicting alias copy before updating
        for spec in schema.kinds.values_mut() {
            spec.aliases.retain(|a| normalize_kind_key(a) != clean_kind);
        }

        if let Some(target_canon) = alias_to_kind
            .map(normalize_kind_key)
            .filter(|s| !s.is_empty())
        {
            let matched_key = schema
                .kinds
                .keys()
                .find(|k| normalize_kind_key(k) == target_canon)
                .cloned()
                .ok_or_else(|| {
                    KeystaveError::InvalidInput(format!(
                        "cannot alias \"{clean_kind}\" to unknown kind \"{target_canon}\" in mode \"{active_id}\""
                    ))
                })?;
            if normalize_kind_key(&matched_key) != clean_kind {
                let spec = schema.kinds.get_mut(&matched_key).expect("matched key");
                if !spec
                    .aliases
                    .iter()
                    .any(|a| normalize_kind_key(a) == clean_kind)
                {
                    spec.aliases.push(clean_kind.clone());
                }
            }
        } else {
            let existing_key = schema
                .kinds
                .keys()
                .find(|k| normalize_kind_key(k) == clean_kind)
                .cloned()
                .unwrap_or_else(|| raw_kind.trim().to_string());
            let zh = label_zh
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&existing_key)
                .to_string();
            let en = label_en
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(zh.as_str())
                .to_string();
            schema.kinds.insert(
                existing_key,
                KindSpec {
                    class: target_class,
                    aliases: Vec::new(),
                    label: Some(LocalizedText::new(zh, en)),
                    maturity: None,
                    shape: None,
                    rank: None,
                    emphasis: None,
                },
            );
        }

        let updated_yaml = schema.to_flattened_snapshot_yaml(schema.origin.clone())?;
        let validated = ModeSchema::parse_and_resolve_yaml_with_home(
            &updated_yaml,
            Some(&self.root),
            effective_home,
        )?;

        self.replace_file(&mode_rel, prev_yaml.as_deref(), Some(&updated_yaml))?;
        let mutation_id = format!("mut-{}", Uuid::new_v4().simple());
        let summary = format!(
            "Classified kind [{clean_kind}] as {} in mode \"{active_id}\"",
            target_class.as_str()
        );
        let snapshots = vec![MutationFileSnapshot {
            rel_path: mode_rel.clone(),
            previous_markdown: prev_yaml.clone(),
        }];
        let after_hash = self.snapshot_hash_after(&snapshots)?;
        self.db.record_mutation_with_snapshots(
            &mutation_id,
            "__mode__",
            &mode_rel,
            source_channel,
            &summary,
            prev_yaml.as_deref().unwrap_or(""),
            &snapshots,
            &after_hash,
            "",
        )?;

        self.invalidate_mode_cache();
        self.db.reclassify_nodes_with_mode(&validated)?;
        self.sync_what_if_branches()?;

        Ok(UndoResponse {
            mutation_id,
            case_id: "__mode__".to_string(),
            file_path: mode_rel,
        })
    }
}
