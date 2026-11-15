//! `save_canvas_theme`: writes a theme from the settings panel to the primary root's
//! `.keystave/themes/<id>.yml`, after checking it exactly as the loader will read it
//! (`docs/modules/canvas-themes.md` §6.5).

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::params::module_entry_yaml;
use super::{
    builtin_layers, canonical_canvas_theme_id, ks_dir_layers, parse_layer, resolve_layer,
    token_kind, CanvasThemeModuleParams, CanvasThemeName, CanvasThemeSource, ThemeLayer, TokenKind,
    BUILTIN_THEME_FILES, CANVAS_THEME_SCHEMA, THEME_ID_ALIASES,
};

/// A theme as the settings panel sends it: a name, the theme it extends, and only the tokens,
/// modules and module params that differ from that theme. `extends` equal to `id` updates that
/// vault theme in place: the draft is laid over its file, which keeps its own `extends`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CanvasThemeDraft {
    pub id: String,
    pub name: CanvasThemeName,
    pub extends: String,
    #[serde(default)]
    pub tokens: BTreeMap<String, String>,
    #[serde(default)]
    pub modules: BTreeMap<String, String>,
    #[serde(default)]
    pub module_params: BTreeMap<String, CanvasThemeModuleParams>,
}

/// The parts of a schema 1 file, in the order they are written.
pub(super) struct ThemeFileBody {
    pub(super) id: String,
    pub(super) extends: Option<String>,
    pub(super) name: Option<CanvasThemeName>,
    pub(super) tokens: BTreeMap<String, Option<String>>,
    pub(super) modules: BTreeMap<String, String>,
    pub(super) module_params: BTreeMap<String, CanvasThemeModuleParams>,
}

impl ThemeFileBody {
    fn from_draft(draft: &CanvasThemeDraft) -> Self {
        Self {
            id: draft.id.clone(),
            extends: Some(draft.extends.clone()),
            name: Some(draft.name.clone()),
            tokens: BTreeMap::new(),
            modules: BTreeMap::new(),
            module_params: BTreeMap::new(),
        }
        .overlay(draft)
    }

    pub(super) fn from_layer(layer: &ThemeLayer) -> Self {
        Self {
            id: layer.id.clone(),
            extends: layer.extends.clone(),
            name: layer.name.clone(),
            tokens: layer.tokens.clone(),
            modules: layer.modules.clone(),
            module_params: layer.module_params.clone(),
        }
    }

    /// The draft's name, tokens, modules and params over this file. A slot switched to another
    /// module drops the params written for the old one.
    fn overlay(mut self, draft: &CanvasThemeDraft) -> Self {
        self.name = Some(draft.name.clone());
        for (key, value) in &draft.tokens {
            self.tokens.insert(key.clone(), Some(value.clone()));
        }
        for (slot, module) in &draft.modules {
            if self.modules.insert(slot.clone(), module.clone()).as_ref() != Some(module) {
                self.module_params.remove(slot);
            }
        }
        for (slot, params) in &draft.module_params {
            self.module_params
                .entry(slot.clone())
                .or_default()
                .extend(params.clone());
        }
        self
    }

    /// The file text, with number tokens written as YAML numbers.
    pub(super) fn to_yaml(&self, header: &str) -> Result<String, String> {
        let mut file = serde_yaml::Mapping::new();
        file.insert("schema".into(), u64::from(CANVAS_THEME_SCHEMA).into());
        file.insert("id".into(), self.id.as_str().into());
        if let Some(extends) = &self.extends {
            file.insert("extends".into(), extends.as_str().into());
        }
        if let Some(name) = &self.name {
            let name = serde_yaml::to_value(name).map_err(|err| err.to_string())?;
            file.insert("name".into(), name);
        }
        if !self.tokens.is_empty() {
            let tokens: serde_yaml::Mapping = self
                .tokens
                .iter()
                .map(|(key, value)| {
                    let value = match (value, token_kind(key)) {
                        (None, _) => serde_yaml::Value::Null,
                        (Some(text), Some(TokenKind::Number)) => text
                            .parse::<f64>()
                            .map_or_else(|_| text.as_str().into(), serde_yaml::Value::from),
                        (Some(text), _) => text.as_str().into(),
                    };
                    (key.as_str().into(), value)
                })
                .collect();
            file.insert("tokens".into(), tokens.into());
        }
        let slots: std::collections::BTreeSet<&String> = self
            .modules
            .keys()
            .chain(self.module_params.keys())
            .collect();
        if !slots.is_empty() {
            let modules: serde_yaml::Mapping = slots
                .into_iter()
                .map(|slot| {
                    let entry = module_entry_yaml(
                        self.modules.get(slot).map(String::as_str),
                        self.module_params.get(slot),
                    );
                    (slot.as_str().into(), entry)
                })
                .collect();
            file.insert("modules".into(), modules.into());
        }
        let yaml = serde_yaml::to_string(&file)
            .map_err(|err| format!("cannot write the theme file: {err}"))?;
        Ok(format!("{header}{yaml}"))
    }
}

pub(super) fn is_builtin_id(id: &str) -> bool {
    BUILTIN_THEME_FILES
        .iter()
        .any(|(builtin, _)| *builtin == id)
        || THEME_ID_ALIASES.iter().any(|(former, _)| *former == id)
}

/// Writes `body` to `<ks_dir>/themes/<id>.yml` through a staging file and a rename, so the 2 s snapshot
/// poll never reads half a file.
pub(super) fn write_theme_file_in_ks_dir(
    ks_dir: &Path,
    id: &str,
    body: &str,
) -> Result<PathBuf, String> {
    let dir = ks_dir.join("themes");
    fs::create_dir_all(&dir).map_err(|err| format!("cannot create {}: {err}", dir.display()))?;
    let path = dir.join(format!("{id}.yml"));
    let staging = dir.join(format!(".{id}.yml.tmp"));
    fs::write(&staging, body)
        .and_then(|()| fs::rename(&staging, &path))
        .map_err(|err| format!("cannot write {}: {err}", path.display()))?;
    Ok(path)
}

pub(super) fn layer_path_in_ks_dir(ks_dir: &Path, layer_file: &str) -> PathBuf {
    ks_dir.join(layer_file.strip_prefix(".keystave/").unwrap_or(layer_file))
}

/// Checks `draft` against the built-ins and `<vault_root>/.keystave/themes/*.yml`, then writes it.
pub fn save_vault_theme(vault_root: &Path, draft: &CanvasThemeDraft) -> Result<PathBuf, String> {
    save_theme_in_ks_dir(&vault_root.join(".keystave"), draft)
}

/// Checks `draft` against the built-ins and `<ks_dir>/themes/*.yml`, then writes it and returns the
/// file's path. Former built-in ids are refused, and a canonical built-in id is only accepted when
/// the draft extends that same built-in id (customizing the built-in in place); a custom theme of the
/// same id is overwritten, or updated in place when the draft extends its own id. Warnings the
/// loader would only report (an unknown token or slot) are errors here, and a rejected draft writes
/// nothing.
pub fn save_theme_in_ks_dir(ks_dir: &Path, draft: &CanvasThemeDraft) -> Result<PathBuf, String> {
    let id = draft.id.as_str();
    if THEME_ID_ALIASES.iter().any(|(former, _)| *former == id) {
        return Err(format!(
            "`{id}` is a former built-in theme id; use `{}`",
            canonical_canvas_theme_id(id)
        ));
    }
    if is_builtin_id(id) && draft.extends.trim() != id {
        return Err(format!(
            "`{id}` is a built-in theme id; save the theme under another id"
        ));
    }
    let mut vault = ks_dir_layers(ks_dir, &mut Vec::new());
    let updated = vault
        .get(id)
        .filter(|_| canonical_canvas_theme_id(draft.extends.trim()) == id)
        .cloned();
    let header = "# Canvas theme saved from the Keystave settings panel (schema 1, docs/modules/canvas-themes.md).\n";
    let draft_body = match &updated {
        Some(existing) => ThemeFileBody::from_layer(existing).overlay(draft),
        None => ThemeFileBody::from_draft(draft),
    }
    .to_yaml(header)?;

    let file = format!(".keystave/themes/{id}.yml");
    let mut diagnostics = Vec::new();
    let layer = parse_layer(
        &draft_body,
        id,
        &file,
        CanvasThemeSource::Vault,
        &mut diagnostics,
    )?
    .ok_or_else(|| "the theme is not a schema 1 file".to_string())?;
    if let Some(problem) = diagnostics.first() {
        return Err(problem.message.clone());
    }
    // Written from the parsed layer, so colors and numbers land in the file normalized.
    let body = ThemeFileBody::from_layer(&layer).to_yaml(header)?;
    let builtins = builtin_layers(&mut Vec::new());
    vault.insert(layer.id.clone(), layer.clone());
    resolve_layer(&layer, &builtins, &vault)?;

    let path = write_theme_file_in_ks_dir(ks_dir, id, &body)?;
    // An updated `<id>.yaml` (or a former-id file) is replaced by the `<id>.yml` just written.
    if let Some(existing) = updated {
        let previous = layer_path_in_ks_dir(ks_dir, &existing.file);
        if previous != path {
            fs::remove_file(&previous)
                .map_err(|err| format!("cannot remove {}: {err}", previous.display()))?;
        }
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::super::{themes_dir, CanvasThemeCatalog, CanvasThemeParam};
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
            module_params: BTreeMap::new(),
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
            "#0B0E15",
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
            (draft("sky", &[], &[]), "built-in"),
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

    #[test]
    fn module_params_and_number_tokens_round_trip() {
        let tmp = TempDir::new().expect("tempdir");
        let mut theme = draft(
            "dune",
            &[("motion.transitionSec", "0.8")],
            &[("territory3d", "sandstone")],
        );
        theme.module_params.insert(
            "territory3d".to_string(),
            BTreeMap::from([
                ("deckOpacity".to_string(), CanvasThemeParam::Number(0.4)),
                (
                    "top".to_string(),
                    CanvasThemeParam::Color("#3a2e22".to_string()),
                ),
            ]),
        );
        let path = save_vault_theme(tmp.path(), &theme).expect("save");
        let written = fs::read_to_string(path).expect("read");
        assert!(written.contains("motion.transitionSec: 0.8"), "{written}");
        assert!(
            written.contains("territory3d:\n    use: sandstone\n    params:\n      deckOpacity: 0.4\n      top: '#3A2E22'"),
            "{written}"
        );
        let catalog = CanvasThemeCatalog::load(tmp.path());
        let dune = catalog.get("dune").expect("dune");
        assert_eq!(dune.token("motion.transitionSec"), "0.8");
        assert_eq!(dune.token("material.accentMix"), "0.38", "shared default");
        assert_eq!(
            dune.module_params["territory3d"]["top"],
            CanvasThemeParam::Color("#3A2E22".to_string())
        );
    }

    #[test]
    fn a_draft_that_extends_its_own_id_updates_the_file_in_place() {
        let tmp = TempDir::new().expect("tempdir");
        let mut first = draft(
            "dune",
            &[("caption.pillStroke", "rgba(1, 2, 3, 0.5)")],
            &[("territory3d", "sandstone")],
        );
        first.extends = "oasis".to_string();
        first.module_params.insert(
            "territory3d".to_string(),
            BTreeMap::from([("deckOpacity".to_string(), CanvasThemeParam::Number(0.4))]),
        );
        save_vault_theme(tmp.path(), &first).expect("save");

        let mut update = draft("dune", &[("accent.primary", "#7AA2F7")], &[]);
        update.extends = "dune".to_string();
        update.name.en = "Dune".to_string();
        update.module_params.insert(
            "territory3d".to_string(),
            BTreeMap::from([("patternWeight".to_string(), CanvasThemeParam::Number(0.5))]),
        );
        save_vault_theme(tmp.path(), &update).expect("update");
        let catalog = CanvasThemeCatalog::load(tmp.path());
        assert!(catalog.diagnostics.is_empty(), "{:?}", catalog.diagnostics);
        let dune = catalog.get("dune").expect("dune");
        assert_eq!(dune.name.en, "Dune");
        assert_eq!(dune.token("accent.primary"), "#7AA2F7");
        assert_eq!(
            dune.token("caption.pillStroke"),
            "rgba(1, 2, 3, 0.5)",
            "kept"
        );
        assert_eq!(dune.modules.backdrop3d, "flagstone", "still extends oasis");
        assert_eq!(dune.module_params["territory3d"].len(), 2, "params merged");

        let mut switch = draft("dune", &[], &[("territory3d", "graphite")]);
        switch.extends = "dune".to_string();
        save_vault_theme(tmp.path(), &switch).expect("switch module");
        let catalog = CanvasThemeCatalog::load(tmp.path());
        let dune = catalog.get("dune").expect("dune");
        assert_eq!(dune.modules.territory3d, "graphite");
        assert!(
            !dune.module_params.contains_key("territory3d"),
            "params of the old module are dropped"
        );
    }

    #[test]
    fn a_builtin_theme_can_be_customized_in_place_and_restored() {
        let tmp = TempDir::new().expect("tempdir");
        let mut customize = draft("cosmos", &[("accent.primary", "#7AA2F7")], &[]);
        customize.name = CanvasThemeName {
            zh: "深空星图".to_string(),
            en: "Deep Cosmos".to_string(),
        };
        save_vault_theme(tmp.path(), &customize).expect("customize builtin in place");
        let catalog = CanvasThemeCatalog::load(tmp.path());
        assert!(catalog.diagnostics.is_empty(), "{:?}", catalog.diagnostics);
        let cosmos = catalog.get("cosmos").expect("cosmos");
        assert_eq!(cosmos.source, CanvasThemeSource::Vault);
        assert_eq!(cosmos.token("accent.primary"), "#7AA2F7");

        super::super::delete_vault_theme(tmp.path(), "cosmos").expect("restore default");
        let restored = CanvasThemeCatalog::load(tmp.path());
        let cosmos = restored.get("cosmos").expect("cosmos");
        assert_eq!(cosmos.source, CanvasThemeSource::Builtin);
        assert_eq!(cosmos.token("accent.primary"), "#5AB8F5");
    }
}
