//! `save_canvas_theme`: writes a theme from the settings panel to the primary root's
//! `.keystave/themes/<id>.yml`, after checking it exactly as the loader will read it
//! (`docs/modules/canvas-themes.md` §6.5).

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::{
    builtin_layers, parse_layer, resolve_layer, themes_dir, vault_layers, CanvasThemeName,
    CanvasThemeSource, BUILTIN_THEME_FILES, CANVAS_THEME_SCHEMA, THEME_ID_ALIASES,
};

/// A theme as the settings panel sends it: a name, the theme it extends, and only the tokens and
/// modules that differ from that theme.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CanvasThemeDraft {
    pub id: String,
    pub name: CanvasThemeName,
    pub extends: String,
    #[serde(default)]
    pub tokens: BTreeMap<String, String>,
    #[serde(default)]
    pub modules: BTreeMap<String, String>,
}

#[derive(Serialize)]
struct DraftFile<'a> {
    schema: u32,
    id: &'a str,
    extends: &'a str,
    name: &'a CanvasThemeName,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    tokens: &'a BTreeMap<String, String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    modules: &'a BTreeMap<String, String>,
}

/// Checks `draft` against the built-ins and the vault's other themes, then writes it and returns the
/// file's path. Built-in ids and their former ids are refused, so a saved theme never silently
/// replaces a built-in; a vault theme of the same id is overwritten. Warnings the loader would only
/// report (an unknown token or slot) are errors here, and a rejected draft writes nothing.
pub fn save_vault_theme(vault_root: &Path, draft: &CanvasThemeDraft) -> Result<PathBuf, String> {
    let id = draft.id.as_str();
    if BUILTIN_THEME_FILES
        .iter()
        .any(|(builtin, _)| *builtin == id)
        || THEME_ID_ALIASES.iter().any(|(former, _)| *former == id)
    {
        return Err(format!(
            "`{id}` is a built-in theme id; save the theme under another id"
        ));
    }
    let yaml = serde_yaml::to_string(&DraftFile {
        schema: CANVAS_THEME_SCHEMA,
        id,
        extends: &draft.extends,
        name: &draft.name,
        tokens: &draft.tokens,
        modules: &draft.modules,
    })
    .map_err(|err| format!("cannot write the theme file: {err}"))?;
    let body = format!(
        "# Canvas theme saved from the Keystave settings panel (schema 1, docs/modules/canvas-themes.md).\n{yaml}"
    );

    let file = format!(".keystave/themes/{id}.yml");
    let mut diagnostics = Vec::new();
    let layer = parse_layer(&body, id, &file, CanvasThemeSource::Vault, &mut diagnostics)?
        .ok_or_else(|| "the theme is not a schema 1 file".to_string())?;
    if let Some(problem) = diagnostics.first() {
        return Err(problem.message.clone());
    }
    let builtins = builtin_layers(&mut Vec::new());
    let mut vault = vault_layers(vault_root, &mut Vec::new());
    vault.insert(layer.id.clone(), layer.clone());
    resolve_layer(&layer, &builtins, &vault)?;

    let dir = themes_dir(vault_root);
    fs::create_dir_all(&dir).map_err(|err| format!("cannot create {}: {err}", dir.display()))?;
    let path = dir.join(format!("{id}.yml"));
    // Written next to the target and renamed over it, so the 2 s snapshot poll never reads half a file.
    let staging = dir.join(format!(".{id}.yml.tmp"));
    fs::write(&staging, body)
        .and_then(|()| fs::rename(&staging, &path))
        .map_err(|err| format!("cannot write {}: {err}", path.display()))?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::super::CanvasThemeCatalog;
    use super::*;
    use tempfile::TempDir;

    fn draft(id: &str, tokens: &[(&str, &str)], modules: &[(&str, &str)]) -> CanvasThemeDraft {
        CanvasThemeDraft {
            id: id.to_string(),
            name: CanvasThemeName {
                zh: "我的主题".to_string(),
                en: "My Theme".to_string(),
            },
            extends: "cosmos".to_string(),
            tokens: tokens
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
            modules: modules
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
        }
    }

    #[test]
    fn a_saved_theme_loads_as_written_and_can_be_overwritten() {
        let tmp = TempDir::new().expect("tempdir");
        let path = save_vault_theme(
            tmp.path(),
            &draft(
                "my-theme",
                &[("accent.primary", "#7AA2F7")],
                &[("edge", "packet")],
            ),
        )
        .expect("save");
        assert!(path.ends_with(".keystave/themes/my-theme.yml"));
        let catalog = CanvasThemeCatalog::load(tmp.path());
        assert!(catalog.diagnostics.is_empty(), "{:?}", catalog.diagnostics);
        let theme = catalog.get("my-theme").expect("saved theme");
        assert_eq!(theme.source, CanvasThemeSource::Vault);
        assert_eq!(theme.name.en, "My Theme");
        assert_eq!(theme.token("accent.primary"), "#7AA2F7");
        assert_eq!(
            theme.token("canvas.ground"),
            "#070B17",
            "inherited from cosmos"
        );
        assert_eq!(theme.modules.edge, "packet");

        save_vault_theme(
            tmp.path(),
            &draft("my-theme", &[("accent.primary", "#8BB4FF")], &[]),
        )
        .expect("overwrite");
        let catalog = CanvasThemeCatalog::load(tmp.path());
        let theme = catalog.get("my-theme").expect("saved theme");
        assert_eq!(theme.token("accent.primary"), "#8BB4FF");
        assert_eq!(theme.modules.edge, "filament");
        let leftovers: Vec<_> = fs::read_dir(themes_dir(tmp.path()))
            .expect("themes dir")
            .flatten()
            .map(|entry| entry.file_name())
            .collect();
        assert_eq!(
            leftovers,
            ["my-theme.yml"],
            "no staging file is left behind"
        );
    }

    #[test]
    fn a_rejected_theme_writes_nothing() {
        let cases: [(CanvasThemeDraft, &str); 5] = [
            (draft("cosmos", &[], &[]), "built-in"),
            (draft("glass", &[], &[]), "built-in"),
            (draft("bad", &[("accent.primary", "#F59E0B")], &[]), "stale"),
            (
                draft("bad", &[("accent.secondary", "#FFFFFF")], &[]),
                "unknown token",
            ),
            (draft("Bad Id", &[], &[]), "lower-case"),
        ];
        for (theme, expected) in cases {
            let tmp = TempDir::new().expect("tempdir");
            let error = save_vault_theme(tmp.path(), &theme).expect_err("rejected");
            assert!(
                error.contains(expected),
                "expected `{expected}`, got `{error}`"
            );
            assert!(
                !themes_dir(tmp.path()).exists()
                    || fs::read_dir(themes_dir(tmp.path()))
                        .expect("dir")
                        .next()
                        .is_none(),
                "nothing written for `{}`",
                theme.id
            );
        }
    }
}
